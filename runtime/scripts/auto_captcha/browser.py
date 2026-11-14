"""Standalone, one-shot Tencent slider CAPTCHA driver.

This module deliberately owns a fresh Chromium process and browser context.  It
does not accept account credentials, persist capture material, or reuse a user
profile.  Importing the module is offline-safe; Playwright and the capture model
are imported only when a solve is requested.
"""
from __future__ import annotations

import json
import math
import os
import struct
import time
from collections.abc import Callable, Mapping
from numbers import Real
from typing import Any
from urllib.parse import urlsplit

from .common import CaptchaFailure


APPID = '190330050'
SDK_URL = 'https://turing.captcha.qcloud.com/TCaptcha.js'
FRAME_ORIGIN = 'https://turing.captcha.gtimg.com'
FRAME_PATH = '/1/template/drag_ele.html'
SHELL_URL = 'http://127.0.0.1:53871/__standalone_captcha_shell__'
VIEWPORT = {'width': 1280, 'height': 900}
_MAX_SECONDS = 180.0
_STABILITY_ROUNDS = 30
_POLL_MS = 100
_EXPECTED_FRAME_URL = FRAME_ORIGIN + FRAME_PATH
_VERIFY_HOSTS = frozenset({'turing.captcha.qcloud.com', 'turing.captcha.gtimg.com'})
_VERIFY_PATH = '/cap_union_new_verify'
# Parsing/acceptance cap; Playwright still buffers the complete HTTP response.
_MAX_VERIFY_BYTES = 16384

_SHELL_HTML = f'''<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<script src="{SDK_URL}"></script>
<script>
(() => {{
  const captcha = new TencentCaptcha('{APPID}', function (proof) {{
    window.__standaloneCaptchaCallback(proof);
  }}, {{}});
  captcha.show();
}})();
</script>
</body></html>'''

_OUTER_GEOMETRY_JS = r'''() => {
  const el = document.querySelector('#tcaptcha_iframe_dy');
  if (!el || el.tagName !== 'IFRAME') return null;
  const r = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  if (s.display === 'none' || s.visibility === 'hidden' || r.width <= 0 || r.height <= 0)
    return null;
  let effectiveTransform = 'none';
  for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
    const ancestorStyle = getComputedStyle(node);
    const zoom = ancestorStyle.zoom;
    if (ancestorStyle.transform !== 'none' || ancestorStyle.perspective !== 'none'
        || (zoom && zoom !== '1' && zoom !== 'normal')) {
      effectiveTransform = 'unsupported';
      break;
    }
  }
  const visualScale = window.visualViewport ? window.visualViewport.scale : 1;
  if (visualScale !== 1) effectiveTransform = 'unsupported';
  return {
    frame: {x:r.x, y:r.y, width:r.width, height:r.height},
    viewport: {width:window.innerWidth, height:window.innerHeight},
    device_pixel_ratio: window.devicePixelRatio,
    frame_border: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth]
      .map(v => Number.parseFloat(v)),
    frame_transform: effectiveTransform
  };
}'''

_INNER_GEOMETRY_JS = r'''() => {
  const root = document.querySelector('#tcOperation');
  if (!root) return null;
  const rect = el => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {x:r.x, y:r.y, width:r.width, height:r.height};
  };
  const background = root.querySelector('#slideBg');
  const handle = root.querySelector('.tc-slider-normal');
  const watermark = root.querySelector('#watermark');
  if (!background || !handle || !watermark) return null;
  const visible = el => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden'
      && s.opacity !== '0' && r.width > 0 && r.height > 0;
  };
  if (![background, handle, watermark].every(visible)) return null;
  let hash = 2166136261;
  for (const ch of getComputedStyle(background).backgroundImage) {
    hash ^= ch.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return {
    viewport: {width:window.innerWidth, height:window.innerHeight},
    background: rect(background),
    handle: rect(handle),
    watermark: rect(watermark),
    background_fingerprint: (hash >>> 0).toString(16),
    candidates: [...root.querySelectorAll('.tc-fg-item')]
      .map(el => ({is_handle:el === handle, rect:rect(el)}))
  };
}'''

# Opt-in observation reads rectangles/booleans only. Never inspect SDK internals,
# document text, URLs, image bytes, account data or callback proof fields.
_OBSERVATION_JS = r'''point => {
  const root = document.querySelector('#tcOperation');
  const handle = root && root.querySelector('.tc-slider-normal');
  const background = root && root.querySelector('#slideBg');
  if (!root || !handle || !background) return {available:false};
  const rect = el => {
    const r = el.getBoundingClientRect();
    return {x:r.x, y:r.y, width:r.width, height:r.height};
  };
  const hit = document.elementFromPoint(point[0], point[1]);
  return {
    handle:rect(handle), background:rect(background),
    hit_handle:!!hit && (hit === handle || handle.contains(hit)),
    candidates:[...root.querySelectorAll('.tc-fg-item')].slice(0,16)
      .map(el => ({is_handle:el === handle, rect:rect(el)}))
  };
}'''


class _CallbackState:
    """Keep only a validated, minimized proof; never retain the raw SDK object."""

    __slots__ = ('called', 'result', 'failure', 'signal_source')

    def __init__(self) -> None:
        self.called = False
        self.result: dict[str, Any] | None = None
        self.failure: str | None = None
        self.signal_source: str | None = None


class _CallbackProofReady(Exception):
    """Internal non-error exit used to stop all work on an early SDK success."""

    def __init__(self, proof: dict[str, Any]):
        self.proof = proof


class _VerifyState:
    """Retain only one request identity and a bounded rejection code."""

    __slots__ = ('started', 'request', 'finished', 'code')

    def __init__(self) -> None:
        self.started = False
        self.request = None
        self.finished = False
        self.code: int | None = None


def _verify_url_matches(url: Any) -> bool:
    if not isinstance(url, str):
        return False
    try:
        parsed = urlsplit(url)
        return (parsed.scheme == 'https' and parsed.netloc in _VERIFY_HOSTS
                and parsed.path == _VERIFY_PATH and not parsed.fragment)
    except (TypeError, ValueError):
        return False


def _verify_rejection_code(body: Any) -> int | None:
    if type(body) is not bytes or not 0 < len(body) <= _MAX_VERIFY_BYTES:
        return None

    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError('duplicate JSON key')
            result[key] = value
        return result

    def reject_constant(_value):
        raise ValueError('invalid JSON constant')

    try:
        payload = json.loads(body.decode('utf-8'), object_pairs_hook=unique_object,
                             parse_constant=reject_constant)
        if type(payload) is not dict:
            return None
        code = payload.get('errorCode')
        if type(code) is str:
            if not code or not code.isascii() or not code.isdigit():
                return None
            digits = code.lstrip('0')
            if len(digits) > 6:
                return None
            code = int(digits or '0')
        return code if type(code) is int and 1 <= code <= 999999 else None
    except (UnicodeError, ValueError, TypeError, RecursionError):
        return None


def _number(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, Real):
        raise ValueError('invalid geometry')
    number = float(value)
    if not math.isfinite(number):
        raise ValueError('invalid geometry')
    return number


def _rect(value: Any) -> dict[str, float]:
    if not isinstance(value, Mapping):
        raise ValueError('invalid rectangle')
    result = {key: _number(value[key]) for key in ('x', 'y', 'width', 'height')}
    if result['width'] <= 0 or result['height'] <= 0:
        raise ValueError('invalid rectangle')
    return result


def _png_dimensions(png: bytes) -> tuple[int, int]:
    if (not isinstance(png, bytes) or len(png) < 24
            or png[:8] != b'\x89PNG\r\n\x1a\n' or png[12:16] != b'IHDR'):
        raise ValueError('invalid PNG')
    width, height = struct.unpack('>II', png[16:24])
    if width <= 0 or height <= 0:
        raise ValueError('invalid PNG')
    return width, height


def _validate_geometry(geometry: Any, png: bytes) -> None:
    """Enforce the sole supported 1:1 iframe/viewport layout."""
    if not isinstance(geometry, Mapping):
        raise ValueError('invalid geometry')
    outer, inner = geometry.get('outer'), geometry.get('inner')
    if not isinstance(outer, Mapping) or not isinstance(inner, Mapping):
        raise ValueError('invalid geometry')
    frame = _rect(outer.get('frame'))
    viewport = outer.get('viewport')
    child_viewport = inner.get('viewport')
    if not isinstance(viewport, Mapping) or not isinstance(child_viewport, Mapping):
        raise ValueError('invalid geometry')
    vw, vh = _number(viewport.get('width')), _number(viewport.get('height'))
    cw, ch = _number(child_viewport.get('width')), _number(child_viewport.get('height'))
    if (vw != VIEWPORT['width'] or vh != VIEWPORT['height']
            or _number(outer.get('device_pixel_ratio')) != 1
            or _number(frame['x']) < 0 or _number(frame['y']) < 0
            or frame['x'] + frame['width'] > vw
            or frame['y'] + frame['height'] > vh
            or cw != frame['width'] or ch != frame['height']):
        raise ValueError('unsupported frame geometry')
    if outer.get('frame_transform') != 'none':
        raise ValueError('unsupported frame transform')
    border = outer.get('frame_border')
    if (not isinstance(border, (list, tuple)) or len(border) != 4
            or any(_number(value) != 0 for value in border)):
        raise ValueError('unsupported frame border')
    if _png_dimensions(png) != (int(vw), int(vh)):
        raise ValueError('screenshot and viewport mismatch')

    for key in ('background', 'handle', 'watermark'):
        _rect(inner.get(key))
    if not isinstance(inner.get('background_fingerprint'), str):
        raise ValueError('invalid background fingerprint')
    candidates = inner.get('candidates')
    if not isinstance(candidates, (list, tuple)):
        raise ValueError('invalid candidates')
    for candidate in candidates:
        if (not isinstance(candidate, Mapping)
                or type(candidate.get('is_handle')) is not bool):
            raise ValueError('invalid candidate')
        _rect(candidate.get('rect'))


def _frame_matches(url: Any) -> bool:
    if not isinstance(url, str):
        return False
    try:
        parsed = urlsplit(url)
        return (parsed.scheme == 'https' and parsed.netloc == 'turing.captcha.gtimg.com'
                and parsed.path == FRAME_PATH and parsed.username is None
                and parsed.password is None and parsed.port is None)
    except (TypeError, ValueError):
        return False


def _proof_reason(proof: Any) -> str | None:
    """Return a fixed error code or None; never stringify SDK-controlled data."""
    if not isinstance(proof, dict):
        return 'sdk_rejected'
    if any(type(key) is not str for key in proof):
        return 'sdk_rejected'
    # Descriptive SDK text is not a verification result. Validate the
    # structured status and proof below, irrespective of message wording.
    if any(key.casefold() == 'trerror' or key.casefold().startswith('trerror_')
           for key in proof):
        return 'sdk_rejected'
    ret = proof.get('ret')
    if type(ret) is not int or ret != 0:
        return 'sdk_rejected'
    if 'errorCode' in proof:
        error_code = proof.get('errorCode')
        if type(error_code) is not int or error_code != 0:
            return 'sdk_rejected'
    ticket, randstr = proof.get('ticket'), proof.get('randstr')
    if (not _visible_ascii(ticket, 4096)
            or not _visible_ascii(randstr, 512)):
        return 'sdk_rejected'
    return None


def _visible_ascii(value: Any, maximum: int) -> bool:
    return (isinstance(value, str) and 0 < len(value) <= maximum
            and all(0x21 <= ord(char) <= 0x7e for char in value)
            and 'trerror_' not in value.lower())


class StandaloneBrowserSolver:
    """Run exactly one headed-by-default challenge in a fresh Chromium context."""

    def __init__(self, *, headless: bool = False, proxy: dict | None = None,
                 cancelled: Callable[[], bool] | None = None,
                 on_stage: Callable[[str], Any] | None = None,
                 timeout_seconds: float = 180):
        if type(headless) is not bool:
            raise CaptchaFailure('invalid_configuration')
        if proxy is not None and type(proxy) is not dict:
            raise CaptchaFailure('invalid_configuration')
        if cancelled is not None and not callable(cancelled):
            raise CaptchaFailure('invalid_configuration')
        if on_stage is not None and not callable(on_stage):
            raise CaptchaFailure('invalid_configuration')
        if (isinstance(timeout_seconds, bool) or not isinstance(timeout_seconds, Real)
                or not math.isfinite(float(timeout_seconds))
                or float(timeout_seconds) <= 0 or float(timeout_seconds) > _MAX_SECONDS):
            raise CaptchaFailure('invalid_configuration')
        self._headless = headless
        self._proxy = proxy
        self._cancelled = cancelled
        self._on_stage = on_stage
        self._timeout_seconds = float(timeout_seconds)

    @staticmethod
    def _load_playwright():
        # Intentionally lazy: importing the browser driver never imports or starts
        # Playwright, Chromium, or any network-related dependency.
        from playwright.sync_api import sync_playwright
        return sync_playwright

    @staticmethod
    def _load_model():
        from .model import (assert_capture_matches, capture_fingerprint,
                            plan_capture)
        return plan_capture, capture_fingerprint, assert_capture_matches

    @staticmethod
    def _claim_observation():
        # A local, expiring marker is the only opt-in. No request field or
        # worker environment capability alone can turn observation on. Only an
        # explicit website JSON refresh is allowed to consume that marker.
        if os.environ.get('XDDQ_AUTO_CAPTCHA_OBSERVE_ALLOWED') != '1':
            return None
        from .observation import claim_observation
        return claim_observation()

    @staticmethod
    def _observe_call(observation, method: str, *args, **kwargs) -> None:
        if observation is not None:
            try:
                getattr(observation, method)(*args, **kwargs)
            except Exception:
                # Diagnostic failure must never replace a real solver result.
                pass

    def _observe_frame(self, observation, stage: str, frame: Any,
                       point: tuple[float, float]) -> None:
        if observation is None:
            return
        try:
            payload = frame.evaluate(_OBSERVATION_JS, list(point))
        except Exception:
            payload = {'available': False}
        self._observe_call(observation, 'snapshot', stage, payload)

    @staticmethod
    def _monotonic() -> float:
        return time.monotonic()

    def _check_abort(self, deadline: float) -> None:
        if self._cancelled is not None:
            try:
                if self._cancelled():
                    raise CaptchaFailure('cancelled')
            except CaptchaFailure:
                raise
            except Exception:
                # A broken cancellation signal must fail closed without exposing
                # its exception text.
                raise CaptchaFailure('cancelled') from None
        if self._monotonic() >= deadline:
            raise CaptchaFailure('timeout')

    @staticmethod
    def _check_callback_state(state: _CallbackState) -> None:
        if state.failure is not None:
            raise CaptchaFailure(state.failure, signal_source=state.signal_source)
        if state.result is not None:
            raise _CallbackProofReady(state.result)

    def _emit(self, stage: str) -> None:
        if self._on_stage is not None:
            self._on_stage(stage)

    @staticmethod
    def _remaining_ms(deadline: float) -> int:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise CaptchaFailure('timeout')
        return max(1, int(remaining * 1000))

    def _resolve_frame(self, page: Any, deadline: float,
                       state: _CallbackState) -> Any:
        iframe = page.locator('#tcaptcha_iframe_dy')
        main = page.main_frame
        for round_index in range(_STABILITY_ROUNDS):
            self._check_callback_state(state)
            self._check_abort(deadline)
            self._check_callback_state(state)
            try:
                count = iframe.count()
                self._check_callback_state(state)
                if count > 1:
                    raise CaptchaFailure('unsupported_layout')
                src = None
                if count == 1:
                    outer = page.evaluate(_OUTER_GEOMETRY_JS)
                    self._check_callback_state(state)
                    if outer is not None:
                        src = iframe.get_attribute('src')
                        self._check_callback_state(state)
            except _CallbackProofReady:
                raise
            except CaptchaFailure:
                raise
            except Exception:
                self._check_callback_state(state)
                raise CaptchaFailure('browser_error') from None
            if src is not None and not _frame_matches(src):
                raise CaptchaFailure('unsupported_layout')
            if src is not None:
                matches = [frame for frame in page.frames
                           if frame is not main and _frame_matches(getattr(frame, 'url', None))]
                if len(matches) > 1:
                    raise CaptchaFailure('unsupported_layout')
                if matches:
                    if getattr(matches[0], 'parent_frame', None) is not main:
                        raise CaptchaFailure('unsupported_layout')
                    return matches[0]
            try:
                page.wait_for_timeout(min(_POLL_MS, self._remaining_ms(deadline)))
                self._check_callback_state(state)
            except _CallbackProofReady:
                raise
            except CaptchaFailure:
                raise
            except Exception:
                self._check_callback_state(state)
                if self._monotonic() >= deadline:
                    raise CaptchaFailure('timeout') from None
                raise CaptchaFailure('browser_error') from None
        raise CaptchaFailure('timeout')

    def _ensure_frame_current(self, page: Any, frame: Any,
                              state: _CallbackState) -> None:
        """Rebind the iframe without overriding a concurrently delivered proof."""
        self._check_callback_state(state)
        try:
            iframe = page.locator('#tcaptcha_iframe_dy')
            self._check_callback_state(state)
            if (getattr(frame, 'parent_frame', None) is not page.main_frame
                    or not _frame_matches(getattr(frame, 'url', None))):
                raise CaptchaFailure('challenge_changed')
            count = iframe.count()
            self._check_callback_state(state)
            if count != 1:
                raise CaptchaFailure('challenge_changed')
            src = iframe.get_attribute('src')
            self._check_callback_state(state)
            if not _frame_matches(src):
                raise CaptchaFailure('challenge_changed')
        except _CallbackProofReady:
            raise
        except CaptchaFailure:
            raise
        except Exception:
            self._check_callback_state(state)
            raise CaptchaFailure('challenge_changed') from None

    def _wait_for_challenge_ready(self, page: Any, frame: Any, deadline: float,
                                  state: _CallbackState) -> None:
        for _ in range(_STABILITY_ROUNDS):
            self._check_callback_state(state)
            self._check_abort(deadline)
            self._check_callback_state(state)
            try:
                ready = frame.evaluate(_INNER_GEOMETRY_JS)
                self._check_callback_state(state)
            except _CallbackProofReady:
                raise
            except CaptchaFailure:
                raise
            except Exception:
                self._check_callback_state(state)
                raise CaptchaFailure('unsupported_layout') from None
            if ready is not None:
                return
            try:
                page.wait_for_timeout(min(_POLL_MS, self._remaining_ms(deadline)))
                self._check_callback_state(state)
            except _CallbackProofReady:
                raise
            except CaptchaFailure:
                raise
            except Exception:
                self._check_callback_state(state)
                if self._monotonic() >= deadline:
                    raise CaptchaFailure('timeout') from None
                raise CaptchaFailure('browser_error') from None
        raise CaptchaFailure('timeout')

    def _capture_once(self, page: Any, frame: Any, deadline: float,
                      capture_fingerprint: Callable[[bytes, dict], Any],
                      state: _CallbackState):
        self._check_callback_state(state)
        self._check_abort(deadline)
        self._ensure_frame_current(page, frame, state)
        self._check_callback_state(state)
        try:
            png = page.screenshot(type='png', full_page=False,
                                  timeout=self._remaining_ms(deadline))
            self._check_callback_state(state)
            outer = page.evaluate(_OUTER_GEOMETRY_JS)
            self._check_callback_state(state)
            inner = frame.evaluate(_INNER_GEOMETRY_JS)
            self._check_callback_state(state)
        except _CallbackProofReady:
            raise
        except CaptchaFailure:
            raise
        except Exception:
            self._check_callback_state(state)
            if self._monotonic() >= deadline:
                raise CaptchaFailure('timeout') from None
            raise CaptchaFailure('unsupported_layout') from None
        if outer is None or inner is None:
            raise CaptchaFailure('unsupported_layout')
        geometry = {'outer': outer, 'inner': inner}
        try:
            _validate_geometry(geometry, png)
            fingerprint = capture_fingerprint(png, geometry)
        except CaptchaFailure:
            raise
        except Exception:
            raise CaptchaFailure('unsupported_layout') from None
        self._check_abort(deadline)
        return png, geometry, fingerprint

    def _stable_capture(self, page: Any, frame: Any, deadline: float,
                        capture_fingerprint: Callable[[bytes, dict], Any],
                        state: _CallbackState):
        previous_fingerprint = None
        previous_geometry = None
        for round_index in range(_STABILITY_ROUNDS):
            self._check_callback_state(state)
            self._check_abort(deadline)
            self._check_callback_state(state)
            capture = self._capture_once(
                page, frame, deadline, capture_fingerprint, state)
            _, geometry, fingerprint = capture
            if (round_index > 0 and fingerprint == previous_fingerprint
                    and geometry == previous_geometry):
                return capture, self._monotonic()
            previous_fingerprint, previous_geometry = fingerprint, geometry
            try:
                page.wait_for_timeout(min(_POLL_MS, self._remaining_ms(deadline)))
                self._check_callback_state(state)
            except _CallbackProofReady:
                raise
            except CaptchaFailure:
                raise
            except Exception:
                self._check_callback_state(state)
                if self._monotonic() >= deadline:
                    raise CaptchaFailure('timeout') from None
                raise CaptchaFailure('browser_error') from None
        raise CaptchaFailure('challenge_changed')

    @staticmethod
    def _plan_points(plan: Any, geometry: dict) -> tuple[tuple[float, float], tuple[float, float]]:
        try:
            start = getattr(plan, 'start_child_css_xy')
            end = getattr(plan, 'end_child_css_xy')
            if (not isinstance(start, (tuple, list)) or len(start) != 2
                    or not isinstance(end, (tuple, list)) or len(end) != 2):
                raise ValueError('invalid points')
            s = (_number(start[0]), _number(start[1]))
            e = (_number(end[0]), _number(end[1]))
            outer = geometry['outer']
            inner = geometry['inner']
            frame = _rect(outer['frame'])
            root = outer['viewport']
            child = inner['viewport']
            root_width, root_height = _number(root['width']), _number(root['height'])
            child_width, child_height = _number(child['width']), _number(child['height'])
            if (frame['x'] < 0 or frame['y'] < 0
                    or frame['x'] + frame['width'] > root_width
                    or frame['y'] + frame['height'] > root_height
                    or frame['width'] != child_width or frame['height'] != child_height):
                raise ValueError('frame is outside the root viewport')
            if any(x < 0 or y < 0 or x > child_width or y > child_height
                   for x, y in (s, e)):
                raise ValueError('out of range')
            root_points = (
                (frame['x'] + s[0], frame['y'] + s[1]),
                (frame['x'] + e[0], frame['y'] + e[1]),
            )
            if any(x < 0 or y < 0 or x > root_width or y > root_height
                   for x, y in root_points):
                raise ValueError('root point is outside the root viewport')
            return root_points
        except Exception:
            raise CaptchaFailure('model_invalid') from None

    def _dispatch_one_gesture(self, context: Any, frame: Any,
                              start: tuple[float, float], end: tuple[float, float],
                              deadline: float, page: Any,
                              state: _CallbackState, verify: _VerifyState,
                              observe: Callable[[str], None] | None = None) -> None:
        self._ensure_frame_current(page, frame, state)
        if observe is not None:
            observe('before_drag')
        self._check_callback_state(state)
        self._check_abort(deadline)
        try:
            # A cross-origin iframe is not guaranteed to have a separate CDP
            # target. Input is dispatched once through the page target using
            # the root-viewport coordinates computed from the validated frame.
            session = context.new_cdp_session(page)
        except Exception:
            self._check_callback_state(state)
            raise CaptchaFailure('unsupported_layout') from None
        press_attempted = False
        error: str | None = None
        error_source: str | None = None
        try:
            self._check_callback_state(state)
            self._check_abort(deadline)
            session.send('Input.dispatchMouseEvent', {
                'type': 'mouseMoved', 'x': start[0], 'y': start[1], 'buttons': 0,
            })
            self._check_callback_state(state)
            self._check_abort(deadline)
            press_attempted = True
            session.send('Input.dispatchMouseEvent', {
                'type': 'mousePressed', 'x': start[0], 'y': start[1],
                'button': 'left', 'buttons': 1, 'clickCount': 1,
            })
            self._check_callback_state(state)
            self._check_abort(deadline)
            session.send('Input.dispatchMouseEvent', {
                'type': 'mouseMoved', 'x': end[0], 'y': end[1],
                'button': 'left', 'buttons': 1,
            })
            self._check_callback_state(state)
            self._check_abort(deadline)
            if observe is not None:
                observe('before_release')
            self._check_callback_state(state)
            self._check_abort(deadline)
        except _CallbackProofReady:
            # The finally block below still releases a possibly pressed pointer.
            pass
        except CaptchaFailure as exc:
            error = exc.reason
            error_source = exc.signal_source
        except Exception:
            error = 'browser_error'
        finally:
            if press_attempted:
                try:
                    # Ignore verify traffic before this attempt's release, but
                    # accept a request dispatched synchronously by this send.
                    verify.started = True
                    session.send('Input.dispatchMouseEvent', {
                        'type': 'mouseReleased', 'x': end[0], 'y': end[1],
                        'button': 'left', 'buttons': 0, 'clickCount': 1,
                    })
                    if (observe is not None and state.result is None
                            and state.failure is None and verify.code is None):
                        observe('after_release')
                except Exception:
                    if error is None:
                        error = 'browser_error'
            try:
                session.detach()
            except Exception:
                if error is None:
                    error = 'browser_error'
        if error is not None:
            raise CaptchaFailure(error, signal_source=error_source)

    def _callback(self, page: Any, state: _CallbackState,
                  attempt_id: str) -> Callable[..., bool]:
        def accept(source: Any, proof: Any) -> bool:
            try:
                frame = source.get('frame') if isinstance(source, Mapping) else None
                source_page = source.get('page') if isinstance(source, Mapping) else None
                if source_page is not page or frame is not page.main_frame:
                    state.failure = 'sdk_rejected'
                    state.signal_source = None
                    return False
                if state.called:
                    state.failure = 'sdk_rejected'
                    state.signal_source = None
                    return False
                state.called = True
                reason = _proof_reason(proof)
                if reason is not None:
                    state.failure = reason
                    state.signal_source = None
                    return False
                # Retain only the fields required by the shared proof contract.
                # The SDK object and any unknown fields are dropped immediately.
                state.result = {
                    'attemptId': attempt_id,
                    'appid': APPID,
                    'ret': 0,
                    'ticket': proof['ticket'],
                    'randstr': proof['randstr'],
                }
                return True
            except Exception:
                state.failure = 'sdk_rejected'
                state.signal_source = None
                return False
        return accept

    def _watch_verify_response(self, page: Any, frame: Any,
                               state: _CallbackState, verify: _VerifyState) -> None:
        def callback_arrived():
            return state.failure is not None or state.result is not None

        def requested(request):
            if not verify.started or verify.request is not None or callback_arrived():
                return
            try:
                if (not _verify_url_matches(request.url) or request.method != 'POST'
                        or request.resource_type not in {'xhr', 'fetch'}
                        or request.frame is not frame
                        or getattr(frame, 'parent_frame', None) is not page.main_frame
                        or not _frame_matches(getattr(frame, 'url', None))
                        or request.redirected_from is not None
                        or request.redirected_to is not None):
                    return
                if not callback_arrived():
                    verify.request = request
            except Exception:
                # A missing/unreadable event is not an authoritative failure.
                return

        def finished(request):
            if request is not verify.request or verify.finished or callback_arrived():
                return
            verify.finished = True
            try:
                response = request.response()
                if callback_arrived() or response is None:
                    return
                if (response.request is not request or response.status != 200
                        or response.url != request.url
                        or request.redirected_from is not None
                        or request.redirected_to is not None):
                    return
                headers = response.headers
                if callback_arrived():
                    return
                length = headers.get('content-length')
                if length is not None:
                    if (type(length) is not str or not length.isascii()
                            or not length.isdigit() or len(length) > 10
                            or not 0 < int(length) <= _MAX_VERIFY_BYTES):
                        return
                # This reads Playwright's complete received response; the cap
                # bounds JSON parsing/acceptance, not network/body buffering.
                body = response.body()
                if not callback_arrived():
                    verify.code = _verify_rejection_code(body)
            except Exception:
                # Never expose a response body or exception. The driver checks
                # SDK callback, cancellation and its original deadline next.
                return

        page.on('request', requested)
        page.on('requestfinished', finished)

    def _run_browser(self, playwright: Any, challenge: dict, deadline: float,
                     plan_capture: Callable, capture_fingerprint: Callable,
                     assert_capture_matches: Callable) -> dict:
        browser = None
        context = None
        page = None
        result: dict | None = None
        failure: str | None = None
        failure_source: str | None = None
        failure_verify_code: int | None = None
        cleanup_failed = False
        state: _CallbackState | None = None
        verify: _VerifyState | None = None
        observation = None
        try:
            observation = self._claim_observation()
        except Exception:
            pass
        try:
            self._check_abort(deadline)
            launch_options: dict[str, Any] = {'headless': self._headless,
                                             'timeout': self._remaining_ms(deadline)}
            if self._proxy is not None:
                launch_options['proxy'] = self._proxy
            browser = playwright.chromium.launch(**launch_options)
            context = browser.new_context(viewport=dict(VIEWPORT), device_scale_factor=1)
            page = context.new_page()

            def route_shell(route: Any) -> None:
                try:
                    request = route.request
                    if request.url == SHELL_URL:
                        route.fulfill(status=200, content_type='text/html; charset=utf-8',
                                      body=_SHELL_HTML)
                    else:
                        route.continue_()
                except Exception:
                    # The outer operation maps failures to a fixed reason; do not
                    # allow an SDK/route exception string to become an artifact.
                    raise

            page.route('**/*', route_shell)
            state = _CallbackState()
            page.expose_binding('__standaloneCaptchaCallback', self._callback(
                page, state, challenge['attemptId']))
            try:
                page.goto(SHELL_URL, wait_until='domcontentloaded',
                          timeout=self._remaining_ms(deadline))
            except Exception:
                self._check_callback_state(state)
                if self._monotonic() >= deadline:
                    raise CaptchaFailure('timeout') from None
                raise CaptchaFailure('browser_error') from None

            self._check_callback_state(state)
            self._check_abort(deadline)
            self._check_callback_state(state)
            frame = self._resolve_frame(page, deadline, state)
            self._check_callback_state(state)
            verify = _VerifyState()
            self._watch_verify_response(page, frame, state, verify)
            self._wait_for_challenge_ready(page, frame, deadline, state)
            self._check_abort(deadline)
            self._emit('opened')

            stable, stable_at = self._stable_capture(
                page, frame, deadline, capture_fingerprint, state)
            png, geometry, fingerprint = stable
            self._check_callback_state(state)
            self._check_abort(deadline)
            try:
                plan = plan_capture(png, geometry)
            except CaptchaFailure:
                raise
            except Exception:
                raise CaptchaFailure('model_invalid') from None
            self._check_callback_state(state)
            self._check_abort(deadline)
            start, end = self._plan_points(plan, geometry)
            self._observe_call(observation, 'record_plan', start, end, geometry,
                               gap_score=getattr(plan, 'gap_score', None),
                               piece_score=getattr(plan, 'piece_score', None))
            self._emit('planned')

            # Re-capture immediately before dispatch.  The plan is bound both to
            # the model's pixel check and to exact capture geometry/fingerprint.
            self._check_callback_state(state)
            fresh_png, fresh_geometry, fresh_fingerprint = self._capture_once(
                page, frame, deadline, capture_fingerprint, state)
            if (fresh_geometry != geometry or fresh_fingerprint != fingerprint
                    or self._monotonic() - stable_at > _MAX_SECONDS):
                raise CaptchaFailure('challenge_changed')
            try:
                matched = assert_capture_matches(plan, fresh_png, fresh_geometry)
            except CaptchaFailure as exc:
                if exc.reason == 'dependency_missing':
                    raise
                raise CaptchaFailure('challenge_changed') from None
            except Exception:
                raise CaptchaFailure('challenge_changed') from None
            if matched is False:
                raise CaptchaFailure('challenge_changed')
            self._check_callback_state(state)
            self._check_abort(deadline)
            self._check_callback_state(state)

            observe = None
            if observation is not None:
                origin = geometry['outer']['frame']
                child_start = (start[0] - origin['x'], start[1] - origin['y'])
                child_end = (end[0] - origin['x'], end[1] - origin['y'])

                def observe(stage):
                    point = child_start if stage == 'before_drag' else child_end
                    self._observe_frame(observation, stage, frame, point)

            self._dispatch_one_gesture(
                context, frame, start, end, deadline, page, state, verify, observe)
            self._check_callback_state(state)
            if state.failure is not None:
                raise CaptchaFailure(state.failure, signal_source=state.signal_source)
            self._emit('dragged')

            while result is None:
                self._check_callback_state(state)
                self._check_abort(deadline)
                if state.failure is not None:
                    raise CaptchaFailure(state.failure, signal_source=state.signal_source)
                if state.result is not None:
                    # The SDK callback is the end of this driver.  Do not re-plan,
                    # drag again, or call channel/login APIs afterwards.
                    result = state.result
                    break
                self._check_callback_state(state)
                if verify.code is not None:
                    raise CaptchaFailure('sdk_rejected', verify_code=verify.code)
                try:
                    page.wait_for_timeout(min(_POLL_MS, self._remaining_ms(deadline)))
                except Exception:
                    self._check_callback_state(state)
                    if self._monotonic() >= deadline:
                        raise CaptchaFailure('timeout') from None
                    raise CaptchaFailure('browser_error') from None
                self._check_callback_state(state)
        except CaptchaFailure as exc:
            failure = exc.reason
            failure_source = exc.signal_source
            failure_verify_code = exc.verify_code
        except _CallbackProofReady as ready:
            result = ready.proof
        except Exception:
            if self._monotonic() >= deadline:
                failure = 'timeout'
            else:
                failure = 'browser_error'
        finally:
            for resource in (page, context, browser):
                if resource is not None:
                    close = getattr(resource, 'close', None)
                    if callable(close):
                        try:
                            close()
                        except Exception:
                            cleanup_failed = True
        try:
            if failure is not None:
                raise CaptchaFailure(failure, signal_source=failure_source,
                                     verify_code=failure_verify_code) from None
            if cleanup_failed or result is None:
                failure = 'browser_error'
                raise CaptchaFailure('browser_error') from None
            try:
                self._emit('sdk_passed')
            except Exception:
                failure = 'browser_error'
                raise CaptchaFailure('browser_error') from None
            return result
        finally:
            self._observe_call(observation, 'finish', failure or 'success',
                               verify_code=verify.code if verify is not None else None,
                               callback_called=bool(state is not None and state.called),
                               proof_present=bool(state is not None and state.result is not None))

    def __call__(self, challenge: dict) -> dict:
        if (type(challenge) is not dict
                or set(challenge) != {'attemptId', 'appid', 'timeoutSeconds'}
                or not isinstance(challenge.get('attemptId'), str)
                or not challenge['attemptId']
                or challenge.get('appid') != APPID
                or not isinstance(challenge.get('timeoutSeconds'), Real)
                or isinstance(challenge.get('timeoutSeconds'), bool)
                or not math.isfinite(float(challenge['timeoutSeconds']))
                or float(challenge['timeoutSeconds']) <= 0
                or float(challenge['timeoutSeconds']) > _MAX_SECONDS):
            raise CaptchaFailure('invalid_configuration')
        timeout = min(self._timeout_seconds, float(challenge['timeoutSeconds']))
        deadline = self._monotonic() + timeout
        self._check_abort(deadline)
        try:
            playwright_factory = self._load_playwright()
        except ImportError:
            raise CaptchaFailure('dependency_missing') from None
        except Exception:
            raise CaptchaFailure('browser_error') from None
        try:
            plan_capture, capture_fingerprint, assert_capture_matches = self._load_model()
        except ImportError:
            raise CaptchaFailure('dependency_missing') from None
        except Exception:
            raise CaptchaFailure('dependency_missing') from None
        self._check_abort(deadline)
        try:
            with playwright_factory() as playwright:
                return self._run_browser(
                    playwright, challenge, deadline,
                    plan_capture, capture_fingerprint, assert_capture_matches)
        except CaptchaFailure:
            raise
        except Exception:
            if self._monotonic() >= deadline:
                raise CaptchaFailure('timeout') from None
            raise CaptchaFailure('browser_error') from None
