"""Experimental single-attempt Tencent dynamic-slide HTTP protocol client.

Python owns all network I/O. Proofs are attempt-bound, one-use and memory-only.
No browser, emulator, third-party solving service, ticket replay or retry loop.
Server acceptance is not implied by a local TDC/image result.
"""
from __future__ import annotations

import base64
from contextlib import contextmanager
from dataclasses import dataclass, field
import hashlib
import http.cookiejar
import io
import json
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import threading
import time
from typing import Any, Callable, Mapping
import urllib.error
import urllib.parse
import urllib.request
import zlib

from account_pool_lock import pool_lock
from login_diagnostics import LoginStageError, safe_code
from runtime_paths import runtime_root

API = 'https://turing.captcha.qcloud.com'
ENTRY = 'https://h5.37.com/sdkpage/verify.html'
ASSET_HOSTS = frozenset({'turing.captcha.qcloud.com', 'turing.captcha.gtimg.com'})
DEFAULT_APP_ID = '190330050'  # Observed 37 verify wrapper appstyle=4, 2026-10-19.
DEFAULT_USER_AGENT = 'Mozilla/5.0 (Linux; Android 15; SM-A156E)'
_GATE_LOCK = threading.Lock()


def error(status: str, message: str, code: Any = None,
          substage: str | None = None) -> LoginStageError:
    return LoginStageError('captcha', status, code, message, substage=substage)


@contextmanager
def captcha_step(substage: str):
    """Keep fixed stage evidence, never an exception's text or remote payload."""
    try:
        yield
    except LoginStageError as exc:
        if exc.phase == 'captcha' and exc.substage is None:
            exc.substage = substage
        raise
    except Exception:
        raise error('failed', '验证码子阶段未完成，已停止且未重试', substage=substage) from None


def decode_http_body(data: bytes, encoding: str, limit: int) -> bytes:
    """Bound output during decompression, not after allocating the full body."""
    encoding = encoding.strip().lower()
    if encoding not in ('', 'identity', 'gzip', 'x-gzip', 'deflate'):
        raise error('invalid_response', '验证码资源压缩格式不受支持', substage='asset_fetch')
    if len(data) > limit:
        raise error('invalid_response', '验证码资源超过大小预算', substage='asset_fetch')
    is_gzip = encoding in ('gzip', 'x-gzip') or data[:2] == b'\x1f\x8b'
    if not is_gzip and encoding != 'deflate':
        return data

    def inflate(wbits):
        decoder = zlib.decompressobj(wbits)
        result = decoder.decompress(data, limit + 1)
        if len(result) > limit or decoder.unconsumed_tail:
            raise error('invalid_response', '验证码资源解压后超过大小预算', substage='asset_fetch')
        # Accept exactly one complete stream, not partial or appended payloads.
        if not decoder.eof or decoder.unused_data:
            raise error('invalid_response', '验证码资源压缩流不完整或有额外数据', substage='asset_fetch')
        return result

    try:
        if is_gzip:
            return inflate(zlib.MAX_WBITS | 16)
        try:
            return inflate(zlib.MAX_WBITS)
        except zlib.error:
            return inflate(-zlib.MAX_WBITS)
    except zlib.error:
        raise error('invalid_response', '验证码资源解压失败', substage='asset_fetch') from None


def explicit_frequency_message(value: Mapping[str, Any]) -> bool:
    # Numeric code 12 alone is not a universal explanation of its cause.
    for key in ('errMessage', 'errorMessage', 'errMsg'):
        text = value.get(key)
        if isinstance(text, str) and any(marker in text.lower() for marker in ('频繁', 'too many', 'rate limit')):
            return True
    return False


def parse_jsonp(text: str) -> dict[str, Any]:
    if not isinstance(text, str) or len(text) > 2_000_000:
        raise error('invalid_response', '验证码响应过大或类型无效')
    text = text.strip()
    wrapped = re.fullmatch(r'[A-Za-z_$][\w$]*\s*\((.*)\)\s*;?', text, re.S)
    try:
        value = json.loads(wrapped.group(1) if wrapped else text)
    except (ValueError, TypeError):
        raise error('invalid_response', '验证码响应不是有效 JSON/JSONP') from None
    if not isinstance(value, dict):
        raise error('invalid_response', '验证码响应结构无效')
    return value


def asset_url(value: str, base: str = API) -> str:
    if not isinstance(value, str) or not value or len(value) > 16384:
        raise error('invalid_response', '验证码资源地址无效')
    url = urllib.parse.urljoin(base, value)
    try:
        parsed = urllib.parse.urlsplit(url)
        valid = (parsed.scheme == 'https' and parsed.hostname in ASSET_HOSTS
                 and parsed.port in (None, 443) and not parsed.username
                 and not parsed.password and not parsed.fragment)
    except ValueError:
        valid = False
    if not valid:
        raise error('invalid_response', '验证码资源不在允许的 HTTPS 域名内')
    return url


def _pair(value: Any, *, positive: bool = False) -> tuple[int, int]:
    if (not isinstance(value, (list, tuple)) or len(value) != 2
            or any(type(x) is not int or not 0 <= x <= 4096 for x in value)
            or (positive and min(value) <= 0)):
        raise error('invalid_response', '验证码图形坐标或尺寸无效')
    return int(value[0]), int(value[1])


@dataclass(repr=False)
class CaptchaProof:
    appid: str
    ticket: str
    randstr: str
    attempt_id: str
    created: float = field(default_factory=time.monotonic)
    _used: bool = False
    _lock: Any = field(default_factory=threading.Lock, repr=False)

    def __repr__(self):
        return '<CaptchaProof redacted>'

    def consume(self, attempt_id: str, expected_appid: str, *, now: float | None = None) -> dict[str, str]:
        with self._lock:
            age = (time.monotonic() if now is None else now) - self.created
            if (self._used or self.attempt_id != attempt_id or self.appid != expected_appid
                    or not 0 <= age < 240 or not self.ticket or not self.randstr
                    or self.ticket.startswith('trerror_')):
                raise error('rejected', '验证码证明无效、过期、已消费或不属于本次登录', substage='proof_consume')
            self._used = True  # Consume before network I/O; failures do not permit replay.
            return {'img_appid': self.appid, 'img_ticket': self.ticket, 'img_randstr': self.randstr}


def proof_from_response(value: Mapping[str, Any], appid: str, attempt_id: str) -> CaptchaProof:
    code = safe_code(value.get('errorCode'))
    ticket, randstr = value.get('ticket'), value.get('randstr')
    if code != 0:
        status = 'risk_control' if explicit_frequency_message(value) else 'rejected'
        raise error(status, '验证码服务拒绝验证，已停止且不自动重试', code, substage='verify_response')
    if (not isinstance(ticket, str) or not 1 <= len(ticket) <= 8192
            or ticket.startswith('trerror_') or not isinstance(randstr, str)
            or not 1 <= len(randstr) <= 256):
        raise error('invalid_response', '验证码未返回有效的正常验证证明', code, substage='verify_response')
    return CaptchaProof(appid, ticket, randstr, attempt_id)


@dataclass(frozen=True, repr=False)
class Challenge:
    sess: str
    background_url: str
    sprite_url: str
    tdc_url: str
    piece_id: int
    sprite_pos: tuple[int, int]
    size: tuple[int, int]
    initial_pos: tuple[int, int]
    pow_config: Mapping[str, Any]
    track_bounds: tuple[int, int] | None = None


def parse_challenge(value: Mapping[str, Any]) -> Challenge:
    code = safe_code(value.get('errorCode'))
    if code not in (None, 0):
        raise error('risk_control' if explicit_frequency_message(value) else 'rejected', '验证码初始化被拒绝', code)
    sess = value.get('sess')
    data = value.get('data')
    if not isinstance(sess, str) or not sess or len(sess) > 16384 or not isinstance(data, Mapping):
        raise error('invalid_response', '验证码初始化缺少新会话或题面')
    dyn, common = data.get('dyn_show_info'), data.get('comm_captcha_cfg')
    if not isinstance(dyn, Mapping) or not isinstance(common, Mapping):
        raise error('invalid_response', '仅支持已捕获的动态滑动拼图协议')
    pieces = []
    elements = dyn.get('fg_elem_list')
    if not isinstance(elements, list) or len(elements) > 20:
        raise error('invalid_response', '验证码前景列表无效')
    for item in elements:
        if not isinstance(item, Mapping):
            continue
        move = item.get('move_cfg')
        if (isinstance(move, Mapping) and isinstance(move.get('data_type'), list)
                and 'DynAnswerType_POS' in move['data_type']):
            pieces.append(item)
    if len(pieces) != 1:
        raise error('captcha_required', '当前题型不是单块位置拼图，停止自动处理')
    piece = pieces[0]
    if piece['move_cfg'].get('move_factor') != [1, 0] or type(piece.get('id')) is not int:
        raise error('captcha_required', '当前拼图移动规则不受支持')
    bounds = None
    limit = piece['move_cfg'].get('track_limit')
    if limit is not None:
        match = re.fullmatch(r'\s*x\s*>=\s*(\d{1,4})\s*&&\s*x\s*<=\s*(\d{1,4})\s*', str(limit))
        if not match or not 0 <= int(match[1]) <= int(match[2]) <= 4096:
            raise error('captcha_required', '当前拼图行程规则不受支持')
        bounds = (int(match[1]), int(match[2]))
    bg = dyn.get('bg_elem_cfg')
    if not isinstance(bg, Mapping):
        raise error('invalid_response', '验证码缺少背景图配置')
    return Challenge(
        sess=sess, background_url=asset_url(bg.get('img_url')),
        sprite_url=asset_url(dyn.get('sprite_url')), tdc_url=asset_url(common.get('tdc_path')),
        piece_id=piece['id'], sprite_pos=_pair(piece.get('sprite_pos')),
        size=_pair(piece.get('size_2d'), positive=True), initial_pos=_pair(piece.get('init_pos')),
        pow_config=common.get('pow_cfg') if isinstance(common.get('pow_cfg'), Mapping) else {},
        track_bounds=bounds,
    )


def solve_pow(config: Mapping[str, Any], *, max_iterations: int = 500_000,
              timeout: float = 2.0, cancelled: Callable[[], bool] = lambda: False) -> dict[str, str]:
    prefix, target = config.get('prefix'), config.get('md5')
    if not prefix and not target:
        return {}
    if (not isinstance(prefix, str) or len(prefix) > 1024 or not isinstance(target, str)
            or not re.fullmatch(r'[0-9a-fA-F]{32}', target)):
        raise error('invalid_response', '验证码 PoW 配置无效')
    started = time.monotonic()
    for nonce in range(max_iterations):
        if nonce % 1024 == 0 and (time.monotonic() - started > timeout or cancelled()):
            break
        answer = prefix + str(nonce)
        if hashlib.md5(answer.encode()).hexdigest() == target.lower():
            return {'pow_answer': answer, 'pow_calc_time': str(int((time.monotonic() - started) * 1000))}
    raise error('failed', '验证码 PoW 超出本地预算，未提交验证', substage='pow')


class ImageConfidenceError(LoginStageError):
    """Only a low absolute score is eligible for the same-image v2 fallback."""
    def __init__(self):
        super().__init__('captcha', 'failed', message='验证码图片定位绝对分数不足，未提交验证',
                         substage='image_locate_low_score')


def _load_slide_images(background: bytes, sprite: bytes, challenge: Challenge):
    try:
        import numpy as np
        from PIL import Image
    except ImportError:
        raise error('failed', '纯协议识别缺少 numpy/Pillow，未提交验证', substage='image_locate_dependency') from None
    try:
        with Image.open(io.BytesIO(background)) as image:
            if max(image.size) > 2048:
                raise ValueError()
            bg = np.asarray(image.convert('L'), dtype=np.float32)
        with Image.open(io.BytesIO(sprite)) as image:
            if max(image.size) > 2048:
                raise ValueError()
            sx, sy = challenge.sprite_pos
            width, height = challenge.size
            if min(sx, sy) < 0 or sx + width > image.width or sy + height > image.height:
                raise ValueError()
            rgba = np.asarray(image.convert('RGBA').crop((sx, sy, sx + width, sy + height)))
    except Exception:
        raise error('invalid_response', '验证码图片无法按题面解析', substage='image_locate_bad_input') from None
    if max(width, height) > 256 or bg.shape[1] < width or bg.shape[0] < height:
        raise error('invalid_response', '验证码图形尺寸不受支持', substage='image_locate_bad_input')
    mask = rgba[:, :, 3] > 200
    for _ in range(2):
        mask = (mask & np.roll(mask, 1, 0) & np.roll(mask, -1, 0)
                & np.roll(mask, 1, 1) & np.roll(mask, -1, 1))
        mask[[0, -1], :] = False
        mask[:, [0, -1]] = False
    if int(mask.sum()) < 25:
        raise error('failed', '验证码拼图有效像素不足，未提交验证', substage='image_locate_bad_input')
    gray = np.asarray(Image.fromarray(rgba).convert('L'), dtype=np.float32)
    return np, bg, gray, mask, width, height


def _scan_slide(image, template_image, mask, challenge: Challenge, width: int, height: int, *, radius: int):
    import numpy as np
    template = template_image[mask]
    centered = template - template.mean()
    norm = float(np.sqrt((centered * centered).sum()))
    if norm < 1:
        return None
    scores = []
    y0 = challenge.initial_pos[1]
    x_start, x_end = 0, image.shape[1] - width
    if challenge.track_bounds is not None:
        x_start, x_end = max(x_start, challenge.track_bounds[0]), min(x_end, challenge.track_bounds[1])
    if x_start > x_end:
        return None
    for y in range(max(0, y0 - radius), min(image.shape[0] - height, y0 + radius) + 1):
        windows = np.lib.stride_tricks.sliding_window_view(image[y:y + height], (height, width))[0][x_start:x_end + 1]
        pixels = windows[:, mask]
        pixels = pixels - pixels.mean(axis=1, keepdims=True)
        denom = np.sqrt((pixels * pixels).sum(axis=1)) * norm
        corr = np.divide(pixels @ centered, denom, out=np.zeros_like(denom), where=denom > 0)
        scores.extend((float(v), x, y) for x, v in enumerate(corr, start=x_start))
    if not scores:
        return None
    scores.sort(reverse=True)
    best, x, y = scores[0]
    second = max((v for v, xx, _yy in scores if abs(xx - x) > 8), default=-1)
    return best, second, x, y


def locate_piece(background: bytes, sprite: bytes, challenge: Challenge) -> tuple[int, int]:
    """Original NCC acceptance rule, with a typed low-score-only failure."""
    _np, bg, gray, mask, width, height = _load_slide_images(background, sprite, challenge)
    hit = _scan_slide(bg, gray, mask, challenge, width, height, radius=2)
    if hit is None:
        raise error('failed', '验证码没有可识别纹理或可搜索位置', substage='image_locate_bad_input')
    best, second, x, _y = hit
    if not all(math.isfinite(v) for v in (best, second)) or best - second < 0.03:
        raise error('failed', '验证码位置置信度不足或有歧义，未提交验证', substage='image_locate_ambiguous')
    if best < 0.78:
        raise ImageConfidenceError()
    # A horizontal-only element cannot change its response Y; the small row
    # search is image alignment tolerance, not permission to move vertically.
    return x, challenge.initial_pos[1]


def locate_piece_v2(background: bytes, sprite: bytes, challenge: Challenge) -> tuple[int, int]:
    """V1 first; a conservative dual-metric fallback on the same input only."""
    try:
        return locate_piece(background, sprite, challenge)
    except ImageConfidenceError:
        pass
    np, bg, gray, mask, width, height = _load_slide_images(background, sprite, challenge)
    gray_hit = _scan_slide(bg, gray, mask, challenge, width, height, radius=5)
    gy, gx = np.gradient(gray)
    bgy, bgx = np.gradient(bg)
    gradient_hit = _scan_slide(np.hypot(bgx, bgy), np.hypot(gx, gy), mask,
                               challenge, width, height, radius=5)
    if gray_hit is not None and gradient_hit is not None:
        gb, gs, x, _gy = gray_hit
        rb, rs, rx, _ry = gradient_hit
        if not all(math.isfinite(v) for v in (gb, gs, rb, rs)):
            raise error('failed', '验证码双指标位置分数无效，未提交验证',
                        substage='image_locate_dual_mismatch')
        if abs(x - rx) > 4:
            raise error('failed', '验证码双指标位置不一致，未提交验证',
                        substage='image_locate_dual_mismatch')
        if (gb >= 0.68 and gb - gs >= 0.08
                and rb >= 0.55 and rb - rs >= 0.10):
            return x, challenge.initial_pos[1]
        raise error('failed', '验证码双指标位置置信度不足，未提交验证',
                    substage='image_locate_low_score')
    raise error('failed', '验证码没有可识别纹理或可搜索位置，未提交验证',
                substage='image_locate_bad_input')


@dataclass(frozen=True)
class Settings:
    appid: str = DEFAULT_APP_ID
    timeout: float = 20.0
    minimum_interval: float = 60.0
    risk_cooldown: float = 1200.0  # Local protection policy, not a server TTL claim.
    node: str = 'node'  # Preserve the existing positional constructor arguments.
    global_interval: float = 8.0  # Short spacing between different accounts.
    risk_global_interval: float = 60.0  # Short global pause after a server risk code.


def settings_from_env(environ: Mapping[str, str] | None = None) -> Settings | None:
    env = os.environ if environ is None else environ
    mode = env.get('XDDQ_CAPTCHA_MODE', 'off').strip()
    if mode == 'off':
        return None
    if mode != 'protocol':
        raise error('failed', 'XDDQ_CAPTCHA_MODE 仅支持 off/protocol')
    appid = env.get('XDDQ_CAPTCHA_APP_ID', DEFAULT_APP_ID).strip()
    if not re.fullmatch(r'\d{5,20}', appid):
        raise error('failed', '验证码 AppId 配置无效')
    def _positive(name: str, default: float) -> float:
        raw = env.get(name, '').strip()
        if not raw:
            return default
        try:
            value = float(raw)
        except ValueError:
            raise error('failed', f'{name} 配置无效') from None
        if not math.isfinite(value) or value <= 0:
            raise error('failed', f'{name} 配置无效')
        return value
    return Settings(
        appid=appid,
        node=env.get('XDDQ_CAPTCHA_NODE', 'node').strip() or 'node',
        global_interval=_positive('XDDQ_CAPTCHA_GLOBAL_INTERVAL', 8.0),
        risk_global_interval=_positive('XDDQ_CAPTCHA_RISK_GLOBAL_INTERVAL', 60.0),
    )


class AttemptGate:
    """Shared cross-process gate; no identities/proofs stored, no automatic wait."""
    def __init__(self, directory: Path | None = None, clock: Callable[[], float] = time.time):
        self.directory = directory or runtime_root(__file__) / 'cache' / 'captcha-protocol'
        self.clock = clock

    def _account_path(self, account_key: str | None) -> Path:
        if not account_key:
            return self.directory / 'gate.json'  # Legacy single gate.
        # Only an explicitly marked digest is already hashed. A raw key that
        # happens to be 16 hex characters must still be hashed before storage.
        digest = (account_key.removeprefix('sha256:') if re.fullmatch(r'sha256:[0-9a-f]{16}', account_key)
                  else hashlib.sha256(account_key.encode('utf-8')).hexdigest()[:16])
        return self.directory / f'gate.{digest}.json'

    @staticmethod
    def _read_until(path: Path) -> float:
        try:
            state = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {}
            if not isinstance(state, dict):
                raise ValueError()
            until = state.get('nextAllowedAt', 0)
            if type(until) not in (int, float) or not math.isfinite(until):
                raise ValueError()
            return float(until)
        except LoginStageError:
            raise
        except (OSError, ValueError, TypeError):
            raise error('storage_error', '验证码冷却状态不可用，未发送新挑战') from None

    def _save(self, path: Path, delay: float) -> None:
        self._save_until(path, self.clock() + delay)

    def _save_until(self, path: Path, until: float) -> None:
        # All callers hold the same cross-process lock. Extending a cooldown
        # must never overwrite a longer existing deadline with a shorter one.
        until = max(until, self._read_until(path))
        try:
            temp = path.with_suffix('.tmp')
            temp.write_text(json.dumps({'version': 1, 'nextAllowedAt': until}), encoding='utf-8')
            temp.replace(path)
        except OSError:
            raise error('storage_error', '验证码冷却状态无法保存，已停止') from None

    @contextmanager
    def reserve(self, settings: Settings, account_key: str | None = None):
        if not _GATE_LOCK.acquire(blocking=False):
            raise error('captcha_required', '验证码处理正忙，未发送新挑战')
        try:
            with pool_lock(self.directory / 'gate.json'):
                account_path = self._account_path(account_key)
                global_path = self.directory / 'gate.global.json'
                now = self.clock()
                global_until = self._read_until(global_path)
                # Recheck legacy state on every scoped reservation: an older
                # worker can extend it even after a global file already exists.
                if account_key:
                    legacy_until = self._read_until(self.directory / 'gate.json')
                    if legacy_until > max(now, global_until):
                        self._save_until(global_path, legacy_until)
                        global_until = legacy_until
                if now < self._read_until(account_path):
                    raise error('captcha_required', '验证码处于本地冷却，未发送新挑战')
                # No-key callers retain their 60/1200s gate.json semantics,
                # but cannot bypass a scoped caller's global risk pause.
                if now < global_until:
                    raise error('captcha_required', '验证码处于本地冷却，未发送新挑战')
                self._save(account_path, settings.minimum_interval)
                if account_key:
                    self._save(global_path, settings.global_interval)
                try:
                    yield
                except LoginStageError as exc:
                    if exc.status == 'risk_control' or exc.numeric_code == 12:
                        self._save(account_path, settings.risk_cooldown)
                        if account_key:
                            self._save(global_path, settings.risk_global_interval)
                    raise
        except RuntimeError as exc:
            if isinstance(exc, LoginStageError):
                raise
            if str(exc) == 'Shared account pool is busy':
                raise error('captcha_required', '验证码处理锁被占用，未发送新挑战') from None
            raise error('failed', '验证码本地处理失败，已停止且不自动重试', substage='gate') from None
        finally:
            _GATE_LOCK.release()


def _node_command(node: str) -> tuple[list[str], dict[str, str], Path]:
    executable = shutil.which(node)
    if executable is None:
        raise error('failed', '纯协议 TDC 运行器缺少 Node.js', substage='tdc_runtime')
    # Out-of-tree patch copies must still point at the real repo root/runner.
    root = Path(os.environ.get('XDDQ_CAPTCHA_ROOT') or Path(__file__).resolve().parents[2]).expanduser().resolve()
    # Versioned deployment keeps this runner in persistent runtime/scripts but
    # installs npm dependencies in current/node_modules, not runtime's parents.
    if not os.environ.get('XDDQ_CAPTCHA_ROOT') and (root / 'current' / 'package.json').is_file():
        root = (root / 'current').resolve()
    runner = Path(os.environ.get('XDDQ_CAPTCHA_RUNNER')
                  or Path(__file__).with_name('tdc_protocol_runner.cjs')).expanduser().resolve()
    env = {key: os.environ[key] for key in ('SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATH') if key in os.environ}
    env['NODE_PATH'] = str(root / 'node_modules')
    command = [executable, '--permission', '--max-old-space-size=128',
               f'--allow-fs-read={root / "node_modules"}', f'--allow-fs-read={root / "package.json"}',
               f'--allow-fs-read={runner}', str(runner)]
    return command, env, runner.parent


def check_tdc_runtime(node: str):
    command, env, cwd = _node_command(node)
    try:
        result = subprocess.run([*command, '--check'], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                timeout=8, env=env, cwd=cwd, check=False,
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if result.returncode or result.stdout.strip() != b'{"ready":true}':
            raise ValueError()
    except (OSError, ValueError, subprocess.TimeoutExpired):
        raise error('failed', '纯协议运行依赖不可用，未初始化验证码挑战', substage='tdc_runtime') from None


def run_tdc(source: str, *, iframe_url: str, user_agent: str, context: Mapping[str, Any],
            target: tuple[int, int], initial: tuple[int, int], node: str = 'node',
            timeout: float = 8.0) -> dict[str, Any]:
    command, env, cwd = _node_command(node)
    payload = {'source': source, 'iframeUrl': asset_url(iframe_url), 'userAgent': user_agent,
               'screen': str(context.get('resolution') or '1920*1080'), 'target': target,
               'initial': initial, 'durationMs': 1200}
    try:
        result = subprocess.run(command, input=json.dumps(payload).encode(), stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=timeout, env=env, cwd=cwd,
                                check=False, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if result.returncode or len(result.stdout) > 1_000_000:
            raise ValueError()
        data = json.loads(result.stdout)
    except (OSError, ValueError, subprocess.TimeoutExpired):
        raise error('failed', 'TDC 环境执行失败或超时，未提交验证', substage='tdc_execute') from None
    if not isinstance(data, dict) or data.get('ok') is not True:
        raise error('failed', 'TDC 未生成有效数据，未提交验证', substage='tdc_execute')
    collect, eks = data.get('collect'), data.get('eks')
    if (not isinstance(collect, str) or not 10 <= len(collect) <= 500_000
            or not isinstance(eks, str) or not 1 <= len(eks) <= 16384):
        raise error('failed', 'TDC 输出字段无效，未提交验证', substage='tdc_execute')
    tkid = data.get('tkid')
    return {'collect': collect, 'eks': eks, 'tlg': str(len(collect)),
            **({'tkid': tkid} if isinstance(tkid, str) and 0 < len(tkid) <= 256 else {})}


class CaptchaRedirectGuard(urllib.request.HTTPRedirectHandler):
    handler_order = 100

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not getattr(req, '_xddq_captcha_request', False):
            return None
        asset_url(newurl, req.full_url)  # Before following, not just after fetching.
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if redirected is not None:
            redirected._xddq_captcha_request = True
        return redirected


class ProtocolSolver:
    def __init__(self, settings: Settings, *, opener: Any = None, gate: AttemptGate | None = None,
                 image_solver: Callable = locate_piece_v2, tdc_runner: Callable = run_tdc):
        self.settings = settings
        self.opener = opener or urllib.request.build_opener(
            urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.gate = gate or AttemptGate()
        self.image_solver = image_solver
        self.tdc_runner = tdc_runner
        self._deadline = None
        if hasattr(self.opener, 'add_handler') and not getattr(self.opener, '_xddq_captcha_redirect_guard', False):
            self.opener.add_handler(CaptchaRedirectGuard())
            self.opener._xddq_captcha_redirect_guard = True

    def request(self, url: str, *, user_agent: str, body: Mapping[str, str] | None = None,
                limit: int = 2_000_000, referer: str = ENTRY) -> bytes:
        url = asset_url(url)
        request = urllib.request.Request(url, data=urllib.parse.urlencode(body).encode() if body is not None else None,
                                         headers={'User-Agent': user_agent, 'Referer': referer,
                                                  'Accept': '*/*', 'Accept-Encoding': 'identity'})
        request._xddq_captcha_request = True
        if body is not None:
            request.add_header('Content-Type', 'application/x-www-form-urlencoded; charset=UTF-8')
            request.add_header('Origin', 'https://turing.captcha.gtimg.com')
        try:
            remaining = self._deadline - time.monotonic() if self._deadline is not None else self.settings.timeout
            if remaining <= 0:
                raise error('network_error', '验证码处理超出总时间预算')
            with self.opener.open(request, timeout=min(self.settings.timeout, remaining)) as response:
                # Validate after redirects too. Standard urllib transport does not
                # forward credentials from the channel; no Authorization is set.
                final_url = response.geturl() if hasattr(response, 'geturl') else url
                asset_url(final_url)
                if not 200 <= getattr(response, 'status', 200) < 300:
                    raise error('network_error', '验证码资源未返回成功 HTTP 状态')
                data = response.read(limit + 1)
                # Observed live: /tdc.js returned gzip despite Accept-Encoding: identity.
                encoding = str(response.headers.get('Content-Encoding') or '').lower().strip()
                return decode_http_body(data, encoding, limit)
        except urllib.error.HTTPError as exc:
            raise error('risk_control' if exc.code == 429 else 'network_error',
                        '验证码 HTTP 请求失败，未自动重试', exc.code) from None
        except (urllib.error.URLError, TimeoutError, OSError):
            raise error('network_error', '验证码网络失败，未自动重试') from None

    def solve(self, attempt_id: str, context: Mapping[str, Any], *, cancelled: Callable[[], bool] = lambda: False) -> CaptchaProof:
        ua = str(context.get('captcha_user_agent') or DEFAULT_USER_AGENT)
        def check():
            if cancelled():
                raise error('failed', '验证码处理已取消，未继续请求', substage='cancelled')
        account_key = str(context.get('_captcha_account_key') or '').strip() or None
        with captcha_step('gate'), self.gate.reserve(self.settings, account_key=account_key):
            check()
            if self.tdc_runner is run_tdc:
                with captcha_step('tdc_runtime'):
                    check_tdc_runtime(self.settings.node)
            self._deadline = time.monotonic() + min(60, max(10, self.settings.timeout * 3))
            with captcha_step('challenge_init'):
                loader = self.request(API + '/TCaptcha.js', user_agent=ua).decode('utf-8', 'strict')
                matches = set(re.findall(r'/tcaptcha-frame\.[A-Za-z0-9]+\.js', loader))
                if len(matches) != 1:
                    raise error('invalid_response', '无法确定当前验证码帧版本，未初始化挑战')
            params = {'aid': self.settings.appid, 'protocol': 'https', 'accver': '1', 'showtype': 'popup',
                      'ua': base64.b64encode(ua.encode()).decode(), 'noheader': '1', 'fb': '0', 'aged': '0',
                      'enableAged': '0', 'enableDarkMode': '0', 'grayscale': '1', 'clientype': '1',
                      'lang': 'zh-cn', 'entry_url': ENTRY, 'elder_captcha': '0', 'js': matches.pop(),
                      'login_appid': '', 'wb': '2', 'subsid': '1', 'callback': '_aq_' + secrets.token_hex(4), 'sess': ''}
            check()
            with captcha_step('prehandle'):
                challenge = parse_challenge(parse_jsonp(self.request(API + '/cap_union_prehandle?' + urllib.parse.urlencode(params), user_agent=ua).decode()))
            check()
            with captcha_step('asset_fetch'):
                background = self.request(challenge.background_url, user_agent=ua)
                sprite = self.request(challenge.sprite_url, user_agent=ua)
                source = self.request(challenge.tdc_url, user_agent=ua, limit=1_000_000).decode('utf-8', 'strict')
            check()
            with captcha_step('image_locate'):
                target = self.image_solver(background, sprite, challenge)
            with captcha_step('pow'):
                workload = solve_pow(challenge.pow_config, cancelled=cancelled)
            iframe_url = 'https://turing.captcha.gtimg.com/1/template/drag_ele.html?' + urllib.parse.urlencode(
                {'aid': self.settings.appid, 'sess': challenge.sess, 'clientype': '1', 'accver': '1', 'showtype': 'popup'})
            with captcha_step('tdc_execute'):
                data = self.tdc_runner(source, iframe_url=iframe_url, user_agent=ua, context=context,
                                       target=target, initial=challenge.initial_pos, node=self.settings.node)
                if (not isinstance(data, dict) or not isinstance(data.get('collect'), str) or not data['collect']
                        or not isinstance(data.get('eks'), str) or not data['eks']):
                    raise error('failed', '验证码采集数据无效，未提交验证')
            check()
            body = {'collect': data['collect'], 'eks': data['eks'], 'tlg': str(len(data['collect']))}
            if data.get('tkid'):
                body['tkid'] = str(data['tkid'])
            body.update({'sess': challenge.sess, 'ans': json.dumps([{'elem_id': challenge.piece_id,
                         'type': 'DynAnswerType_POS', 'data': f'{target[0]},{target[1]}'}], separators=(',', ':')), **workload})
            with captcha_step('verify_request'):
                response = self.request(API + '/cap_union_new_verify', user_agent=ua, body=body,
                                        referer='https://turing.captcha.gtimg.com/')
            with captcha_step('verify_response'):
                result = parse_jsonp(response.decode('utf-8', 'strict'))
                return proof_from_response(result, self.settings.appid, attempt_id)
