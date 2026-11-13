"""Offline-only tests for the standalone browser CAPTCHA driver.

All Playwright entry points below are fakes: these tests never start Chromium,
open a socket, load the Tencent SDK, or read account material.
"""
from __future__ import annotations

import struct
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

from . import browser as browser_module
from .common import CaptchaFailure


def png_header(width=1280, height=900):
    return (b'\x89PNG\r\n\x1a\n' + b'\x00\x00\x00\rIHDR'
            + struct.pack('>II', width, height) + b'\x08\x02\x00\x00\x00')


def geometry(frame_x=100):
    return {
        'outer': {
            'frame': {'x': frame_x, 'y': 100, 'width': 400, 'height': 350},
            'viewport': {'width': 1280, 'height': 900},
            'device_pixel_ratio': 1,
            'frame_border': [0, 0, 0, 0],
            'frame_transform': 'none',
        },
        'inner': {
            'viewport': {'width': 400, 'height': 350},
            'background': {'x': 10, 'y': 20, 'width': 300, 'height': 100},
            'handle': {'x': 20, 'y': 300, 'width': 40, 'height': 20},
            'watermark': {'x': 10, 'y': 20, 'width': 50, 'height': 15},
            'background_fingerprint': 'a81f12',
            'candidates': [
                {'is_handle': True,
                 'rect': {'x': 20, 'y': 300, 'width': 40, 'height': 20}},
                {'is_handle': False,
                 'rect': {'x': 10, 'y': 250, 'width': 300, 'height': 12}},
            ],
        },
    }


VALID_PROOF = {'ret': 0, 'ticket': 'ticket-fixture', 'randstr': 'rand-fixture'}


class FakeLocator:
    def __init__(self, page, selector, frame=None):
        self.page = page
        self.selector = selector
        self.frame = frame

    def wait_for(self, *, state, timeout):
        self.page.locator_waits.append((self.selector, state, timeout))

    def count(self):
        self.page.checkpoint('iframe_count')
        if (self.page.scenario.get('missing_iframe_at_count')
                == self.page.operation_counts['iframe_count']):
            return 0
        return 1

    def get_attribute(self, name):
        if name == 'src' and self.selector == '#tcaptcha_iframe_dy':
            self.page.checkpoint('iframe_src')
            if self.page.scenario.get('bad_src'):
                return 'https://example.invalid/not-the-captcha'
            if (self.page.scenario.get('frame_changes_before_dispatch')
                    and self.page.screenshot_count >= 3):
                return 'https://evil.example/drag_ele.html'
            return browser_module._EXPECTED_FRAME_URL
        return None


class FakeFrame:
    def __init__(self, page, url, parent_frame=None, *, is_child=False):
        self.page = page
        self.url = url
        self.parent_frame = parent_frame
        self.is_child = is_child

    def locator(self, selector):
        return FakeLocator(self.page, selector, frame=self)

    def evaluate(self, script):
        if script == browser_module._INNER_GEOMETRY_JS:
            self.page.checkpoint('inner_geometry')
            if (self.page.scenario.get('not_ready_at_inner_count')
                    == self.page.operation_counts['inner_geometry']):
                return None
            inner = geometry()['inner']
            if self.page.scenario.get('bad_child_size'):
                inner['viewport']['width'] = 399
            if self.page.cdp is not None and self.page.cdp.detached:
                self.page.checkpoint('post_drag_geometry')
                fingerprints = self.page.scenario.get('post_drag_fingerprints')
                if fingerprints:
                    index = self.page.operation_counts['post_drag_geometry'] - 1
                    fingerprint = fingerprints[min(index, len(fingerprints) - 1)]
                    if isinstance(fingerprint, Exception):
                        raise fingerprint
                    if fingerprint is None:
                        return None
                    inner['background_fingerprint'] = fingerprint
            return inner
        if 'document.body' in script:
            return self.page.scenario.get('frame_text', '') if self.is_child else ''
        raise AssertionError('unexpected frame evaluate input')


class FakeRoute:
    def __init__(self, url):
        self.request = SimpleNamespace(url=url)
        self.fulfilled = None
        self.continued = False

    def fulfill(self, **kwargs):
        self.fulfilled = kwargs

    def continue_(self):
        self.continued = True


class FakeCDP:
    def __init__(self, page):
        self.page = page
        self.calls = []
        self.detached = False

    def send(self, method, params):
        self.calls.append((method, dict(params)))
        index = len(self.calls)
        if self.page.scenario.get('fail_cdp_at') == index:
            raise RuntimeError('untrusted fake CDP detail')
        if self.page.scenario.get('callback_at_cdp') == index:
            self.page.binding({'page': self.page, 'frame': self.page.main_frame},
                              self.page.scenario.get('proof', VALID_PROOF))
        if (params.get('type') == 'mouseReleased'
                and self.page.scenario.get('callback_on_release', True)):
            proof = self.page.scenario.get('proof', VALID_PROOF)
            source_frame = self.page.main_frame
            if self.page.scenario.get('child_callback_only'):
                self.page.binding({'page': self.page,
                                   'frame': self.page.challenge_frame}, proof)
            else:
                self.page.binding({'page': self.page, 'frame': source_frame}, proof)
            if self.page.scenario.get('duplicate_callback'):
                self.page.binding({'page': self.page, 'frame': source_frame}, proof)
            if self.page.scenario.get('child_callback'):
                self.page.binding({'page': self.page, 'frame': self.page.challenge_frame}, proof)

    def detach(self):
        self.detached = True


class FakePage:
    def __init__(self, scenario):
        self.scenario = scenario
        self.main_frame = FakeFrame(self, browser_module.SHELL_URL)
        self.challenge_frame = FakeFrame(
            self, browser_module._EXPECTED_FRAME_URL,
            parent_frame=self.main_frame, is_child=True)
        self._frames = [self.main_frame, self.challenge_frame]
        self.route_handler = None
        self.route_events = []
        self.binding = None
        self.locator_waits = []
        self.screenshot_count = 0
        self.waits = []
        self.closed = False
        self.cdp = None
        self.operation_counts = {}

    @property
    def frames(self):
        if self.cdp is not None and self.cdp.detached:
            self.checkpoint('post_drag_frames')
        return self._frames

    def checkpoint(self, operation):
        count = self.operation_counts.get(operation, 0) + 1
        self.operation_counts[operation] = count
        if self.scenario.get('advance_clock_at_operation') == (operation, count):
            self.scenario['clock'].now += 180
        if self.scenario.get('callback_at_operation') == (operation, count):
            self.binding({'page': self, 'frame': self.main_frame},
                         self.scenario.get('proof', VALID_PROOF))
            if self.scenario.get('duplicate_callback'):
                self.binding({'page': self, 'frame': self.main_frame},
                             self.scenario.get('proof', VALID_PROOF))
        if self.scenario.get('raise_at_operation') == (operation, count):
            raise RuntimeError('synthetic Frame was detached')

    def route(self, pattern, handler):
        assert pattern == '**/*'
        self.route_handler = handler

    def expose_binding(self, name, handler):
        assert name == '__standaloneCaptchaCallback'
        self.binding = handler

    def goto(self, url, *, wait_until, timeout):
        assert url == browser_module.SHELL_URL
        assert wait_until == 'domcontentloaded'
        local = FakeRoute(browser_module.SHELL_URL)
        self.route_handler(local)
        assert local.fulfilled is not None
        assert 'TencentCaptcha(\'190330050\'' in local.fulfilled['body']
        assert 'captcha.show();' in local.fulfilled['body']
        assert 'attempt-fixture-1' not in local.fulfilled['body']
        assert 'password' not in local.fulfilled['body'].lower()
        sdk = FakeRoute(browser_module.SDK_URL)
        self.route_handler(sdk)
        assert sdk.continued
        self.route_events = [local, sdk]
        if self.scenario.get('callback_on_goto'):
            self.binding({'page': self, 'frame': self.main_frame},
                         self.scenario.get('proof', VALID_PROOF))

    def locator(self, selector):
        return FakeLocator(self, selector)

    def evaluate(self, script):
        if script == browser_module._OUTER_GEOMETRY_JS:
            self.checkpoint('outer_geometry')
            changed = self.scenario.get('prechanged') and self.screenshot_count >= 3
            return geometry(frame_x=101 if changed else 100)['outer']
        if 'document.body' in script:
            return self.scenario.get('page_text', '')
        raise AssertionError('unexpected page evaluate input')

    def screenshot(self, *, type, full_page, timeout):
        assert type == 'png' and full_page is False and timeout > 0
        self.screenshot_count += 1
        self.checkpoint('screenshot')
        if (self.scenario.get('frame_changes_before_dispatch')
                and self.screenshot_count >= 3):
            self.challenge_frame.url = 'https://evil.example/drag_ele.html'
        return png_header()

    def wait_for_timeout(self, milliseconds):
        self.waits.append(milliseconds)
        self.checkpoint('wait')
        if self.scenario.get('clock') is not None:
            self.scenario['clock'].now += milliseconds / 1000
        if self.scenario.get('timeout_wait') and self.cdp is not None:
            time.sleep(milliseconds / 1000 + 0.003)

    def close(self):
        self.closed = True
        if self.scenario.get('page_close_error'):
            raise RuntimeError('raw-cleanup ticket-secret')


class FakeContext:
    def __init__(self, scenario):
        self.scenario = scenario
        self.page = FakePage(scenario)
        self.closed = False
        self.cdp_target = None

    def new_page(self):
        return self.page

    def new_cdp_session(self, target):
        self.cdp_target = target
        self.page.cdp = FakeCDP(self.page)
        self.page.checkpoint('cdp_session')
        return self.page.cdp

    def close(self):
        self.closed = True


class FakeBrowser:
    def __init__(self, scenario):
        self.scenario = scenario
        self.context = None
        self.launch_options = None
        self.context_options = None
        self.closed = False

    def new_context(self, **kwargs):
        self.context_options = kwargs
        self.context = FakeContext(self.scenario)
        return self.context

    def close(self):
        self.closed = True


class FakeChromium:
    def __init__(self, scenario):
        self.scenario = scenario
        self.browser = FakeBrowser(scenario)

    def launch(self, **kwargs):
        self.browser.launch_options = kwargs
        return self.browser


class FakeManager:
    def __init__(self, scenario):
        self.playwright = SimpleNamespace(chromium=FakeChromium(scenario))
        self.entered = False
        self.exited = False

    def __enter__(self):
        self.entered = True
        return self.playwright

    def __exit__(self, exc_type, exc, traceback):
        self.exited = True
        return False


class StandaloneBrowserSolverTests(unittest.TestCase):
    def setUp(self):
        self.scenario = {}
        self.manager = FakeManager(self.scenario)
        self.stages = []
        self.solver = browser_module.StandaloneBrowserSolver(
            headless=True, on_stage=self.stages.append)
        self.model_calls = {'plan': 0, 'fingerprint': 0, 'assert': 0}

        def plan_capture(png, captured_geometry):
            self.model_calls['plan'] += 1
            self.manager.playwright.chromium.browser.context.page.checkpoint('plan')
            if self.scenario.get('plan_error'):
                raise self.scenario['plan_error']
            return SimpleNamespace(
                start_child_css_xy=(20, 310), end_child_css_xy=(100, 310))

        def capture_fingerprint(png, captured_geometry):
            self.model_calls['fingerprint'] += 1
            if self.scenario.get('fingerprint_error'):
                raise self.scenario['fingerprint_error']
            return (png[16:24], captured_geometry['outer']['frame']['x'],
                    captured_geometry['inner']['background_fingerprint'])

        def assert_capture_matches(plan, png, captured_geometry):
            self.model_calls['assert'] += 1
            self.manager.playwright.chromium.browser.context.page.checkpoint('assert_capture')
            if self.scenario.get('prechanged'):
                raise ValueError('do not expose this detail')

        self.model_api = (plan_capture, capture_fingerprint, assert_capture_matches)

    def call_solver(self, *, timeout_seconds=None, cancelled=None,
                    challenge_overrides=None):
        if cancelled is not None:
            self.solver._cancelled = cancelled
        if timeout_seconds is not None:
            self.solver._timeout_seconds = timeout_seconds
        challenge = {
            'attemptId': 'attempt-fixture-1',
            'appid': '190330050',
            'timeoutSeconds': timeout_seconds or 180,
        }
        if challenge_overrides:
            challenge.update(challenge_overrides)
        with (mock.patch.object(browser_module.StandaloneBrowserSolver,
                                '_load_playwright',
                                return_value=lambda: self.manager),
              mock.patch.object(browser_module.StandaloneBrowserSolver,
                                '_load_model', return_value=self.model_api)):
            return self.solver(challenge)

    def test_success_is_one_child_frame_gesture_and_returns_bound_proof(self):
        result = self.call_solver()
        chromium = self.manager.playwright.chromium
        browser = chromium.browser
        context = browser.context
        page = context.page
        self.assertEqual(result, {
            'attemptId': 'attempt-fixture-1', 'appid': '190330050', 'ret': 0,
            'ticket': 'ticket-fixture', 'randstr': 'rand-fixture',
        })
        self.assertEqual(set(browser.launch_options), {'headless','timeout'})
        self.assertTrue(browser.launch_options['headless'])
        self.assertGreater(browser.launch_options['timeout'],0)
        self.assertLessEqual(browser.launch_options['timeout'],180000)
        self.assertIs(context.cdp_target, page)
        self.assertEqual([call[1]['type'] for call in page.cdp.calls], [
            'mouseMoved', 'mousePressed', 'mouseMoved', 'mouseReleased'])
        self.assertTrue(all(call[0] == 'Input.dispatchMouseEvent' for call in page.cdp.calls))
        self.assertEqual(page.cdp.calls[0][1]['x'], 120)
        self.assertEqual(page.cdp.calls[2][1]['x'], 200)
        self.assertEqual(sum(call[1]['type'] == 'mousePressed' for call in page.cdp.calls), 1)
        self.assertEqual(sum(call[1]['type'] == 'mouseReleased' for call in page.cdp.calls), 1)
        self.assertTrue(page.cdp.detached)
        self.assertEqual(self.model_calls, {'plan': 1, 'fingerprint': 3, 'assert': 1})
        self.assertEqual(self.stages, ['opened', 'planned', 'sdk_passed'])
        self.assertTrue(page.closed and context.closed and browser.closed)
        self.assertTrue(self.manager.exited)

    def test_plan_points_adds_zero_iframe_origin_offset(self):
        plan = SimpleNamespace(start_child_css_xy=(20, 310), end_child_css_xy=(100, 310))
        start, end = browser_module.StandaloneBrowserSolver._plan_points(
            plan, geometry(frame_x=0))
        self.assertEqual(start, (20.0, 410.0))
        self.assertEqual(end, (100.0, 410.0))

    def test_plan_points_adds_nonzero_iframe_origin_offset(self):
        plan = SimpleNamespace(start_child_css_xy=(20, 310), end_child_css_xy=(100, 310))
        start, end = browser_module.StandaloneBrowserSolver._plan_points(
            plan, geometry(frame_x=100))
        self.assertEqual(start, (120.0, 410.0))
        self.assertEqual(end, (200.0, 410.0))

    def test_plan_points_rejects_root_viewport_overflow(self):
        plan = SimpleNamespace(start_child_css_xy=(20, 310), end_child_css_xy=(100, 310))
        with self.assertRaises(CaptchaFailure) as raised:
            browser_module.StandaloneBrowserSolver._plan_points(
                plan, geometry(frame_x=1000))
        self.assertEqual(raised.exception.reason, 'model_invalid')

    def test_drag_error_still_releases_pointer(self):
        self.scenario['fail_cdp_at'] = 3
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'browser_error')
        page = self.manager.playwright.chromium.browser.context.page
        self.assertEqual([call[1]['type'] for call in page.cdp.calls], [
            'mouseMoved', 'mousePressed', 'mouseMoved', 'mouseReleased'])
        self.assertTrue(page.cdp.detached)

    def test_repeated_callback_is_rejected(self):
        self.scenario['duplicate_callback'] = True
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'sdk_rejected')

    def test_callback_from_child_frame_is_rejected(self):
        self.scenario['child_callback'] = True
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'sdk_rejected')

    def test_page_and_frame_frequency_words_do_not_override_valid_proof(self):
        for field in ('page_text', 'frame_text'):
            for text in ('验证码操作频繁，请稍后再试', '当前没有频繁操作限制',
                         'not too frequent; no rate limit'):
                with self.subTest(field=field, text=text):
                    self.setUp()
                    self.scenario[field] = text
                    result = self.call_solver()
                    self.assertEqual(result, {
                        'attemptId': 'attempt-fixture-1', 'appid': '190330050',
                        **VALID_PROOF,
                    })
                    page = self.manager.playwright.chromium.browser.context.page
                    self.assertEqual([call[1]['type'] for call in page.cdp.calls], [
                        'mouseMoved', 'mousePressed', 'mouseMoved', 'mouseReleased'])
                    self.assertEqual(self.model_calls, {
                        'plan': 1, 'fingerprint': 3, 'assert': 1})
                    self.assertEqual(self.stages, ['opened', 'planned', 'sdk_passed'])

    def test_callback_description_does_not_override_structural_success(self):
        for field in ('errMsg', 'errmsg', 'errorMessage', 'message'):
            for early in (False, True):
                with self.subTest(field=field, early=early):
                    self.setUp()
                    self.scenario.update(
                        callback_on_goto=early,
                        proof={**VALID_PROOF, 'errorCode': 0,
                               field: '没有频繁限制; too frequent raw-description'})
                    result = self.call_solver()
                    self.assertEqual(result, {
                        'attemptId': 'attempt-fixture-1', 'appid': '190330050',
                        **VALID_PROOF,
                    })
                    self.assertNotIn(field, result)
                    self.assertNotIn('errorCode', result)
                    page = self.manager.playwright.chromium.browser.context.page
                    if early:
                        self.assertIsNone(page.cdp)
                        self.assertEqual(self.model_calls['plan'], 0)
                    else:
                        self.assertEqual(len(page.cdp.calls), 4)

    def test_structural_rejections_with_frequency_words_survive_cleanup(self):
        invalid_proofs = (
            {**VALID_PROOF, 'ret': 1},
            {**VALID_PROOF, 'ret': True},
            {**VALID_PROOF, 'errorCode': 7},
            {**VALID_PROOF, 'errorCode': True},
            {**VALID_PROOF, 'trerror': 'too frequent'},
            {**VALID_PROOF, 'TrError': 0},
            {**VALID_PROOF, 'trerror_code': 0},
            {'ret': 0, 'randstr': 'rand-fixture'},
            {'ret': 0, 'ticket': 'ticket-fixture'},
            {**VALID_PROOF, 'ticket': ''},
            {**VALID_PROOF, 'randstr': ''},
            {**VALID_PROOF, 'ticket': 'ticket\n'},
            {**VALID_PROOF, 'randstr': 'é'},
            {**VALID_PROOF, 'ticket': 'trerror_fixture'},
        )
        for proof in invalid_proofs:
            with self.subTest(proof=proof):
                self.setUp()
                self.scenario.update(
                    callback_on_goto=True, page_close_error=True,
                    page_text='操作频繁', frame_text='too frequent',
                    proof={**proof, 'message': 'too frequent raw-callback'})
                with self.assertRaises(CaptchaFailure) as raised:
                    self.call_solver()
                self.assertEqual(raised.exception.reason, 'sdk_rejected')
                self.assertIsNone(raised.exception.signal_source)
                self.assertEqual(str(raised.exception), 'auto_captcha:sdk_rejected')
                self.assertEqual(self.model_calls, {'plan': 0, 'fingerprint': 0, 'assert': 0})
                browser = self.manager.playwright.chromium.browser
                page = browser.context.page
                self.assertIsNone(page.cdp)
                self.assertEqual(page.screenshot_count, 0)
                self.assertEqual(page.waits, [])
                self.assertEqual(self.stages, [])
                self.assertTrue(page.closed and browser.context.closed and browser.closed)
                self.assertTrue(self.manager.exited)

    def test_callback_failure_during_gesture_only_releases_pointer(self):
        for cdp_index, expected_events in (
                (1, ['mouseMoved']),
                (2, ['mouseMoved', 'mousePressed', 'mouseReleased']),
                (3, ['mouseMoved', 'mousePressed', 'mouseMoved', 'mouseReleased'])):
            with self.subTest(cdp_index=cdp_index):
                self.setUp()
                self.scenario.update(callback_at_cdp=cdp_index, callback_on_release=False,
                                     proof={'ret': 1, 'message': 'too frequent raw-callback',
                                            'ticket': 'ticket-secret', 'randstr': 'rand-secret'})
                with self.assertRaises(CaptchaFailure) as raised:
                    self.call_solver()
                self.assertEqual(raised.exception.reason, 'sdk_rejected')
                self.assertIsNone(raised.exception.signal_source)
                self.assertEqual(str(raised.exception), 'auto_captcha:sdk_rejected')
                browser = self.manager.playwright.chromium.browser
                page = browser.context.page
                self.assertEqual([call[1]['type'] for call in page.cdp.calls], expected_events)
                self.assertTrue(page.cdp.detached)
                self.assertEqual(self.stages, ['opened', 'planned'])
                self.assertTrue(page.closed and browser.context.closed and browser.closed)

    def test_callback_at_async_checkpoints_prevents_later_work(self):
        checkpoints = (
            ('iframe_count', 1, 0, {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('iframe_src', 1, 0, {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('outer_geometry', 1, 0, {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('inner_geometry', 1, 0, {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('screenshot', 1, 1, {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('outer_geometry', 2, 1, {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('inner_geometry', 2, 1, {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('wait', 1, 1, {'plan': 0, 'fingerprint': 1, 'assert': 0}),
            ('plan', 1, 2, {'plan': 1, 'fingerprint': 2, 'assert': 0}),
            ('screenshot', 3, 3, {'plan': 1, 'fingerprint': 2, 'assert': 0}),
            ('assert_capture', 1, 3, {'plan': 1, 'fingerprint': 3, 'assert': 1}),
            ('cdp_session', 1, 3, {'plan': 1, 'fingerprint': 3, 'assert': 1}),
        )
        for operation, occurrence, screenshots, model_calls in checkpoints:
            for ret in (0, 1):
                with self.subTest(operation=operation, occurrence=occurrence, ret=ret):
                    self.setUp()
                    self.scenario.update(
                        callback_at_operation=(operation, occurrence),
                        proof={**VALID_PROOF, 'ret': ret, 'message': 'too frequent'})
                    if ret == 0:
                        result = self.call_solver()
                        self.assertEqual(result, {
                            'attemptId': 'attempt-fixture-1', 'appid': '190330050',
                            **VALID_PROOF,
                        })
                        self.assertEqual(self.stages[-1], 'sdk_passed')
                    else:
                        with self.assertRaises(CaptchaFailure) as raised:
                            self.call_solver()
                        self.assertEqual(raised.exception.reason, 'sdk_rejected')
                        self.assertIsNone(raised.exception.signal_source)
                        self.assertNotIn('sdk_passed', self.stages)
                    browser = self.manager.playwright.chromium.browser
                    page = browser.context.page
                    self.assertEqual(page.screenshot_count, screenshots)
                    self.assertEqual(self.model_calls, model_calls)
                    if operation == 'cdp_session':
                        self.assertEqual(page.cdp.calls, [])
                        self.assertTrue(page.cdp.detached)
                    else:
                        self.assertIsNone(page.cdp)
                    self.assertNotIn('dragged', self.stages)
                    self.assertTrue(page.closed and browser.context.closed and browser.closed)
                    self.assertTrue(self.manager.exited)

    def test_callback_terminal_state_wins_over_frame_disappearance_or_api_error(self):
        # The fifth count/src read is the existing frame check after the model's
        # final capture assertion, immediately before gesture dispatch.
        cases = (
            ('iframe_count', 5, True, 'challenge_changed', 3,
             {'plan': 1, 'fingerprint': 3, 'assert': 1}),
            ('iframe_count', 5, False, 'challenge_changed', 3,
             {'plan': 1, 'fingerprint': 3, 'assert': 1}),
            ('iframe_src', 5, False, 'challenge_changed', 3,
             {'plan': 1, 'fingerprint': 3, 'assert': 1}),
            ('inner_geometry', 1, False, 'unsupported_layout', 0,
             {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('iframe_count', 1, False, 'browser_error', 0,
             {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('iframe_src', 1, False, 'browser_error', 0,
             {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('outer_geometry', 1, False, 'browser_error', 0,
             {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('screenshot', 1, False, 'unsupported_layout', 1,
             {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('outer_geometry', 2, False, 'unsupported_layout', 1,
             {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('inner_geometry', 2, False, 'unsupported_layout', 1,
             {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('wait', 1, False, 'browser_error', 1,
             {'plan': 0, 'fingerprint': 1, 'assert': 0}),
            ('cdp_session', 1, False, 'unsupported_layout', 3,
             {'plan': 1, 'fingerprint': 3, 'assert': 1}),
        )
        for operation, occurrence, missing, fallback, screenshots, model_calls in cases:
            for ret in (None, 0, 1):
                with self.subTest(operation=operation, occurrence=occurrence,
                                  missing=missing, ret=ret):
                    self.setUp()
                    if missing:
                        self.scenario['missing_iframe_at_count'] = occurrence
                    else:
                        self.scenario['raise_at_operation'] = (operation, occurrence)
                    if ret is not None:
                        self.scenario.update(
                            callback_at_operation=(operation, occurrence),
                            proof={**VALID_PROOF, 'ret': ret})
                    if ret == 0:
                        try:
                            result = self.call_solver()
                        except CaptchaFailure as exc:
                            self.fail('SDK success was replaced by ' + exc.reason)
                        self.assertEqual(result, {
                            'attemptId': 'attempt-fixture-1', 'appid': '190330050',
                            **VALID_PROOF,
                        })
                        self.assertEqual(self.stages[-1], 'sdk_passed')
                    else:
                        with self.assertRaises(CaptchaFailure) as raised:
                            self.call_solver()
                        self.assertEqual(raised.exception.reason,
                                         fallback if ret is None else 'sdk_rejected')
                        self.assertNotIn('sdk_passed', self.stages)
                    browser = self.manager.playwright.chromium.browser
                    page = browser.context.page
                    self.assertEqual(page.screenshot_count, screenshots)
                    self.assertEqual(self.model_calls, model_calls)
                    if operation == 'cdp_session':
                        self.assertEqual(page.cdp.calls, [])
                    else:
                        self.assertIsNone(page.cdp)
                    self.assertNotIn('dragged', self.stages)
                    self.assertTrue(page.closed and browser.context.closed and browser.closed)
                    self.assertTrue(self.manager.exited)

    def test_callback_wait_exception_preserves_terminal_state_in_each_loop(self):
        cases = (
            ('resolve', {'missing_iframe_at_count': 1}, 1, 0,
             {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('ready', {'not_ready_at_inner_count': 1}, 1, 0,
             {'plan': 0, 'fingerprint': 0, 'assert': 0}),
            ('proof', {'callback_on_release': False}, 2, 3,
             {'plan': 1, 'fingerprint': 3, 'assert': 1}),
        )
        for loop, scenario, occurrence, screenshots, model_calls in cases:
            for ret in (None, 0, 1):
                with self.subTest(loop=loop, ret=ret):
                    self.setUp()
                    self.scenario.update(scenario, raise_at_operation=('wait', occurrence))
                    if ret is not None:
                        self.scenario.update(
                            callback_at_operation=('wait', occurrence),
                            proof={**VALID_PROOF, 'ret': ret})
                    if ret == 0:
                        try:
                            result = self.call_solver()
                        except CaptchaFailure as exc:
                            self.fail('SDK success was replaced by ' + exc.reason)
                        self.assertEqual(result, {
                            'attemptId': 'attempt-fixture-1', 'appid': '190330050',
                            **VALID_PROOF,
                        })
                        self.assertEqual(self.stages[-1], 'sdk_passed')
                    else:
                        with self.assertRaises(CaptchaFailure) as raised:
                            self.call_solver()
                        self.assertEqual(raised.exception.reason,
                                         'browser_error' if ret is None else 'sdk_rejected')
                        self.assertNotIn('sdk_passed', self.stages)
                    browser = self.manager.playwright.chromium.browser
                    page = browser.context.page
                    self.assertEqual(page.screenshot_count, screenshots)
                    self.assertEqual(self.model_calls, model_calls)
                    if loop == 'proof':
                        self.assertEqual([call[1]['type'] for call in page.cdp.calls], [
                            'mouseMoved', 'mousePressed', 'mouseMoved', 'mouseReleased'])
                        self.assertTrue(page.cdp.detached)
                    else:
                        self.assertIsNone(page.cdp)
                    self.assertTrue(page.closed and browser.context.closed and browser.closed)
                    self.assertTrue(self.manager.exited)

    def test_duplicate_callback_rejects_descriptive_success_without_stale_metadata(self):
        self.scenario.update(duplicate_callback=True,
                             proof={**VALID_PROOF, 'message': 'too frequent raw-callback'})
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'sdk_rejected')
        self.assertIsNone(getattr(raised.exception, 'signal_source', None))
        self.assertEqual(str(raised.exception), 'auto_captcha:sdk_rejected')

    def test_timeout_without_callback_produces_no_proof(self):
        self.scenario['callback_on_release'] = False
        self.scenario['timeout_wait'] = True
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver(timeout_seconds=1.1)
        self.assertEqual(raised.exception.reason, 'timeout')
        page = self.manager.playwright.chromium.browser.context.page
        self.assertEqual([call[1]['type'] for call in page.cdp.calls], [
            'mouseMoved', 'mousePressed', 'mouseMoved', 'mouseReleased'])

    def call_post_drag_solver(self):
        self.scenario['callback_on_release'] = False
        self.scenario['clock'] = SimpleNamespace(now=0.0)
        with mock.patch.object(browser_module.time, 'monotonic',
                               side_effect=lambda: self.scenario['clock'].now):
            return self.call_solver()

    def assert_post_drag_one_shot_cleanup(self):
        browser = self.manager.playwright.chromium.browser
        page = browser.context.page
        self.assertEqual([call[1]['type'] for call in page.cdp.calls], [
            'mouseMoved', 'mousePressed', 'mouseMoved', 'mouseReleased'])
        self.assertTrue(page.cdp.detached)
        self.assertEqual(self.model_calls, {'plan': 1, 'fingerprint': 3, 'assert': 1})
        self.assertTrue(page.closed and browser.context.closed and browser.closed)
        self.assertTrue(self.manager.exited)
        return page

    def set_post_drag_frame_layout(self, layout):
        def stage(value):
            self.stages.append(value)
            if value != 'dragged':
                return
            page = self.manager.playwright.chromium.browser.context.page
            replacement = FakeFrame(
                page, browser_module._EXPECTED_FRAME_URL,
                parent_frame=page.main_frame, is_child=True)
            if layout == 'ambiguous':
                page._frames.append(replacement)
                return
            old_frame = page.challenge_frame
            old_frame.parent_frame = None
            page.challenge_frame = replacement
            page._frames = [page.main_frame, replacement]
            if layout == 'untrusted':
                replacement.url = 'https://example.invalid/1/template/drag_ele.html'
            elif layout == 'nested':
                wrapper = FakeFrame(page, 'https://example.invalid/', page.main_frame)
                replacement.parent_frame = wrapper
                page._frames.insert(1, wrapper)
            elif layout == 'missing':
                page._frames = [page.main_frame]

        self.solver._on_stage = stage

    def test_post_drag_stable_new_challenge_ends_without_callback_or_second_gesture(self):
        self.scenario['post_drag_fingerprints'] = ['new-challenge', 'new-challenge']
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_post_drag_solver()
        self.assertEqual(raised.exception.reason, 'challenge_changed')
        self.assertEqual(str(raised.exception), 'auto_captcha:challenge_changed')
        self.assertIsNone(raised.exception.signal_source)
        page = self.assert_post_drag_one_shot_cleanup()
        self.assertEqual(page.operation_counts['post_drag_geometry'], 2)
        self.assertLess(self.scenario['clock'].now, 0.4)
        self.assertEqual(self.stages, ['opened', 'planned', 'dragged'])

    def test_post_drag_replaced_trusted_frame_ends_new_challenge_without_second_gesture(self):
        self.set_post_drag_frame_layout('replaced')
        self.scenario['post_drag_fingerprints'] = ['new-challenge', 'new-challenge']
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_post_drag_solver()
        self.assertEqual(raised.exception.reason, 'challenge_changed')
        page = self.assert_post_drag_one_shot_cleanup()
        self.assertEqual(page.operation_counts['post_drag_geometry'], 2)
        self.assertLess(self.scenario['clock'].now, 0.4)

    def test_post_drag_untrusted_missing_or_ambiguous_frames_cannot_confirm_change(self):
        for layout in ('untrusted', 'nested', 'missing', 'ambiguous'):
            with self.subTest(layout=layout):
                self.setUp()
                self.set_post_drag_frame_layout(layout)
                self.scenario['post_drag_fingerprints'] = ['new-challenge', 'new-challenge']
                with self.assertRaises(CaptchaFailure) as raised:
                    self.call_post_drag_solver()
                self.assertEqual(raised.exception.reason, 'timeout')
                self.assertGreaterEqual(self.scenario['clock'].now, 180)
                self.assertLess(self.scenario['clock'].now, 180.1)
                page = self.assert_post_drag_one_shot_cleanup()
                self.assertEqual(page.operation_counts.get('post_drag_geometry', 0), 0)

    def test_post_drag_frame_inventory_callback_wins_over_rebind_or_read_error(self):
        for layout in ('replaced', 'ambiguous'):
            for raises in (False, True):
                for ret, duplicate in ((0, False), (1, False), (0, True)):
                    with self.subTest(layout=layout, raises=raises,
                                      ret=ret, duplicate=duplicate):
                        self.setUp()
                        self.set_post_drag_frame_layout(layout)
                        self.scenario.update(
                            callback_at_operation=('post_drag_frames', 1),
                            proof={**VALID_PROOF, 'ret': ret}, duplicate_callback=duplicate)
                        if raises:
                            self.scenario['raise_at_operation'] = ('post_drag_frames', 1)
                        if ret == 0 and not duplicate:
                            result = self.call_post_drag_solver()
                            self.assertEqual(result, {
                                'attemptId': 'attempt-fixture-1', 'appid': '190330050',
                                **VALID_PROOF})
                        else:
                            with self.assertRaises(CaptchaFailure) as raised:
                                self.call_post_drag_solver()
                            self.assertEqual(raised.exception.reason, 'sdk_rejected')
                        self.assert_post_drag_one_shot_cleanup()
                        self.assertLess(self.scenario['clock'].now, 0.3)

    def test_post_drag_changed_fingerprint_must_repeat_consecutively(self):
        self.scenario['post_drag_fingerprints'] = ['new-a', 'new-b', 'new-b']
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_post_drag_solver()
        self.assertEqual(raised.exception.reason, 'challenge_changed')
        page = self.assert_post_drag_one_shot_cleanup()
        self.assertEqual(page.operation_counts['post_drag_geometry'], 3)
        self.assertLess(self.scenario['clock'].now, 0.5)

    def test_post_drag_read_cannot_confirm_change_after_deadline_but_callback_still_wins(self):
        for ret in (None, 0, 1):
            with self.subTest(ret=ret):
                self.setUp()
                self.scenario.update(
                    post_drag_fingerprints=['new-challenge', 'new-challenge'],
                    advance_clock_at_operation=('post_drag_geometry', 2))
                if ret is not None:
                    self.scenario.update(
                        callback_at_operation=('post_drag_geometry', 2),
                        proof={**VALID_PROOF, 'ret': ret})
                if ret == 0:
                    result = self.call_post_drag_solver()
                    self.assertEqual(result, {
                        'attemptId': 'attempt-fixture-1', 'appid': '190330050', **VALID_PROOF})
                else:
                    with self.assertRaises(CaptchaFailure) as raised:
                        self.call_post_drag_solver()
                    self.assertEqual(raised.exception.reason,
                                     'timeout' if ret is None else 'sdk_rejected')
                self.assert_post_drag_one_shot_cleanup()

    def test_post_drag_transient_change_recovery_preserves_later_success(self):
        self.scenario.update(
            post_drag_fingerprints=['transient', 'a81f12', 'transient', 'a81f12'],
            callback_at_operation=('post_drag_geometry', 4))
        result = self.call_post_drag_solver()
        self.assertEqual(result, {
            'attemptId': 'attempt-fixture-1', 'appid': '190330050', **VALID_PROOF})
        page = self.assert_post_drag_one_shot_cleanup()
        self.assertEqual(page.operation_counts['post_drag_geometry'], 4)
        self.assertEqual(self.stages, ['opened', 'planned', 'dragged', 'sdk_passed'])

    def test_post_drag_missing_or_failed_read_breaks_change_confirmation(self):
        cases = (
            {'post_drag_fingerprints': ['new-challenge', None, 'new-challenge'],
             'callback_at_operation': ('post_drag_geometry', 4)},
            {'post_drag_fingerprints': [
                'new-challenge', RuntimeError('synthetic detached frame'), 'new-challenge'],
             'callback_at_operation': ('post_drag_geometry', 4)},
            {'post_drag_fingerprints': ['new-challenge'],
             'missing_iframe_at_count': 7,
             'callback_at_operation': ('iframe_count', 9)},
            {'post_drag_fingerprints': ['new-challenge'],
             'raise_at_operation': ('iframe_src', 7),
             'callback_at_operation': ('iframe_count', 9)},
        )
        for scenario in cases:
            with self.subTest(scenario=scenario):
                self.setUp()
                self.scenario.update(scenario)
                result = self.call_post_drag_solver()
                self.assertEqual(result, {
                    'attemptId': 'attempt-fixture-1', 'appid': '190330050', **VALID_PROOF})
                self.assert_post_drag_one_shot_cleanup()
                self.assertLess(self.scenario['clock'].now, 0.6)

    def test_post_drag_callback_wins_when_new_challenge_is_confirmed(self):
        for ret, duplicate in ((0, False), (1, False), (0, True)):
            with self.subTest(ret=ret, duplicate=duplicate):
                self.setUp()
                self.scenario.update(
                    post_drag_fingerprints=['new-challenge', 'new-challenge'],
                    callback_at_operation=('post_drag_geometry', 2),
                    proof={**VALID_PROOF, 'ret': ret}, duplicate_callback=duplicate)
                if ret == 0 and not duplicate:
                    result = self.call_post_drag_solver()
                    self.assertEqual(result, {
                        'attemptId': 'attempt-fixture-1', 'appid': '190330050', **VALID_PROOF})
                    self.assertEqual(self.stages[-1], 'sdk_passed')
                else:
                    with self.assertRaises(CaptchaFailure) as raised:
                        self.call_post_drag_solver()
                    self.assertEqual(raised.exception.reason, 'sdk_rejected')
                    self.assertNotIn('sdk_passed', self.stages)
                page = self.assert_post_drag_one_shot_cleanup()
                self.assertEqual(page.operation_counts['post_drag_geometry'], 2)

    def test_post_drag_callback_wins_over_missing_frame_or_read_error(self):
        cases = (
            ('iframe_count', 6, {'missing_iframe_at_count': 6}),
            ('iframe_count', 6, {'raise_at_operation': ('iframe_count', 6)}),
            ('iframe_src', 6, {'raise_at_operation': ('iframe_src', 6)}),
            ('post_drag_geometry', 1, {'post_drag_fingerprints': [None]}),
            ('post_drag_geometry', 1, {
                'post_drag_fingerprints': [RuntimeError('synthetic detached frame')]}),
        )
        for operation, occurrence, scenario in cases:
            for ret in (0, 1):
                with self.subTest(operation=operation, scenario=scenario, ret=ret):
                    self.setUp()
                    self.scenario.update(
                        scenario, callback_at_operation=(operation, occurrence),
                        proof={**VALID_PROOF, 'ret': ret})
                    if ret == 0:
                        result = self.call_post_drag_solver()
                        self.assertEqual(result, {
                            'attemptId': 'attempt-fixture-1', 'appid': '190330050', **VALID_PROOF})
                    else:
                        with self.assertRaises(CaptchaFailure) as raised:
                            self.call_post_drag_solver()
                        self.assertEqual(raised.exception.reason, 'sdk_rejected')
                    self.assert_post_drag_one_shot_cleanup()
                    self.assertLess(self.scenario['clock'].now, 0.3)

    def test_post_drag_unchanged_or_unavailable_challenge_keeps_original_deadline(self):
        for fingerprint in ('a81f12', None, RuntimeError('synthetic detached frame')):
            with self.subTest(fingerprint=fingerprint):
                self.setUp()
                self.scenario['post_drag_fingerprints'] = [fingerprint]
                with self.assertRaises(CaptchaFailure) as raised:
                    self.call_post_drag_solver()
                self.assertEqual(raised.exception.reason, 'timeout')
                self.assertGreaterEqual(self.scenario['clock'].now, 180)
                self.assertLess(self.scenario['clock'].now, 180.1)
                self.assert_post_drag_one_shot_cleanup()
                self.assertNotIn('sdk_passed', self.stages)

    def test_pre_drag_capture_change_rejects_without_any_gesture(self):
        self.scenario['prechanged'] = True
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'challenge_changed')
        page = self.manager.playwright.chromium.browser.context.page
        self.assertIsNone(page.cdp)
        self.assertEqual(self.model_calls['plan'], 1)
        self.assertEqual(self.model_calls['assert'], 0)

    def test_invalid_callback_material_never_returns_partial_proof(self):
        self.scenario['proof'] = {'ret': 0, 'ticket': 'ticket-fixture'}
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'sdk_rejected')

    def test_cancelled_signal_prevents_browser_start(self):
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver(cancelled=lambda: True)
        self.assertEqual(raised.exception.reason, 'cancelled')
        self.assertFalse(self.manager.entered)

    def test_early_sdk_rejection_stops_before_model_and_gesture(self):
        self.scenario.update(callback_on_goto=True,
                             proof={'ret': 1, 'ticket': '', 'randstr': ''})
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'sdk_rejected')
        page = self.manager.playwright.chromium.browser.context.page
        self.assertEqual(self.model_calls['plan'], 0)
        self.assertIsNone(page.cdp)

    def test_early_sdk_success_returns_without_model_or_gesture(self):
        self.scenario['callback_on_goto'] = True
        result = self.call_solver()
        page = self.manager.playwright.chromium.browser.context.page
        self.assertEqual(result['ticket'], 'ticket-fixture')
        self.assertEqual(result['randstr'], 'rand-fixture')
        self.assertEqual(self.model_calls['plan'], 0)
        self.assertIsNone(page.cdp)
        self.assertEqual(self.stages, ['sdk_passed'])

    def test_callback_from_non_main_frame_only_is_rejected(self):
        self.scenario['child_callback_only'] = True
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'sdk_rejected')

    def test_channel_proof_rejects_non_integer_ret(self):
        self.assertEqual(browser_module._proof_reason({
            'ret': True, 'ticket': 'abc', 'randstr': 'xyz'}), 'sdk_rejected')

    def test_channel_proof_rejects_nonzero_or_non_integer_error_code(self):
        self.assertEqual(browser_module._proof_reason({
            'ret': 0, 'errorCode': True, 'ticket': 'abc', 'randstr': 'xyz'}),
            'sdk_rejected')
        self.assertEqual(browser_module._proof_reason({
            'ret': 0, 'errorCode': 7, 'ticket': 'abc', 'randstr': 'xyz'}),
            'sdk_rejected')

    def test_channel_proof_rejects_trerror_and_prefixed_fields(self):
        self.assertEqual(browser_module._proof_reason({
            'ret': 0, 'ticket': 'abc', 'randstr': 'xyz', 'trerror': 0}),
            'sdk_rejected')
        self.assertEqual(browser_module._proof_reason({
            'ret': 0, 'ticket': 'abc', 'randstr': 'xyz', 'trerror_code': 0}),
            'sdk_rejected')
        self.assertEqual(browser_module._proof_reason({
            'ret':0, 'ticket':'trerror_fixture', 'randstr':'xyz'}), 'sdk_rejected')

    def test_channel_proof_rejects_non_visible_ascii_material(self):
        self.assertEqual(browser_module._proof_reason({
            'ret': 0, 'ticket': 'abc\n', 'randstr': 'xyz'}), 'sdk_rejected')
        self.assertEqual(browser_module._proof_reason({
            'ret': 0, 'ticket': 'abc', 'randstr': 'é'}), 'sdk_rejected')

    def test_channel_proof_rejects_material_over_contract_lengths(self):
        self.assertEqual(browser_module._proof_reason({
            'ret': 0, 'ticket': 'x' * 4097, 'randstr': 'xyz'}), 'sdk_rejected')
        self.assertEqual(browser_module._proof_reason({
            'ret': 0, 'ticket': 'abc', 'randstr': 'x' * 513}), 'sdk_rejected')

    def test_invalid_frame_source_rejected_before_capture(self):
        self.scenario['bad_src'] = True
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'unsupported_layout')
        self.assertEqual(self.model_calls['plan'], 0)

    def test_frame_navigation_before_dispatch_rejected(self):
        self.scenario['frame_changes_before_dispatch'] = True
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'challenge_changed')
        page = self.manager.playwright.chromium.browser.context.page
        self.assertIsNone(page.cdp)

    def test_child_viewport_must_match_iframe_css_size(self):
        self.scenario['bad_child_size'] = True
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'unsupported_layout')
        self.assertEqual(self.model_calls['plan'], 0)

    def test_fingerprint_dependency_failure_is_preserved(self):
        self.scenario['fingerprint_error'] = CaptchaFailure('dependency_missing')
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'dependency_missing')
        self.assertIsNone(self.manager.playwright.chromium.browser.context.page.cdp)

    def test_model_failure_does_not_start_gesture_or_echo_exception(self):
        self.scenario['plan_error'] = CaptchaFailure('model_low_confidence')
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'model_low_confidence')
        self.assertNotIn('untrusted fake', str(raised.exception))
        self.assertIsNone(self.manager.playwright.chromium.browser.context.page.cdp)

    def test_extra_challenge_fields_are_rejected_before_browser_start(self):
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver(challenge_overrides={'password': 'must-not-be-used'})
        self.assertEqual(raised.exception.reason, 'invalid_configuration')
        self.assertFalse(self.manager.entered)

    def test_wrong_appid_is_rejected_before_browser_start(self):
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver(challenge_overrides={'appid': 'other-app'})
        self.assertEqual(raised.exception.reason, 'invalid_configuration')
        self.assertFalse(self.manager.entered)

    def test_proxy_is_forwarded_only_to_fresh_browser_launch(self):
        proxy = {'server': 'http://127.0.0.1:12345'}
        self.solver._proxy = proxy
        self.call_solver()
        chromium = self.manager.playwright.chromium
        self.assertTrue(chromium.browser.launch_options['headless'])
        self.assertEqual(chromium.browser.launch_options['proxy'],proxy)
        self.assertGreater(chromium.browser.launch_options['timeout'],0)
        self.assertLessEqual(chromium.browser.launch_options['timeout'],180000)
        self.assertEqual(chromium.browser.context_options, {
            'viewport': {'width': 1280, 'height': 900}, 'device_scale_factor': 1})

    def test_missing_playwright_dependency_is_fixed_failure(self):
        challenge = {'attemptId': 'attempt-fixture-1', 'appid': '190330050',
                     'timeoutSeconds': 180}
        with mock.patch.object(browser_module.StandaloneBrowserSolver,
                                '_load_playwright', side_effect=ImportError('private detail')):
            with self.assertRaises(CaptchaFailure) as raised:
                self.solver(challenge)
        self.assertEqual(raised.exception.reason, 'dependency_missing')
        self.assertNotIn('private detail', str(raised.exception))

    def test_cancel_after_open_stops_before_inference(self):
        state = {'cancelled': False}

        def stage(value):
            self.stages.append(value)
            if value == 'opened':
                state['cancelled'] = True

        self.solver._on_stage = stage
        self.solver._cancelled = lambda: state['cancelled']
        with self.assertRaises(CaptchaFailure) as raised:
            self.call_solver()
        self.assertEqual(raised.exception.reason, 'cancelled')
        self.assertEqual(self.model_calls['plan'], 0)

    def test_extra_sdk_fields_are_discarded_from_returned_proof(self):
        self.scenario['proof'] = {**VALID_PROOF, 'ignoredField': 'do-not-return'}
        result = self.call_solver()
        self.assertEqual(set(result), {'attemptId', 'appid', 'ret', 'ticket', 'randstr'})
        self.assertNotIn('ignoredField', result)

    def test_layout_validation_rejects_non_png_sized_or_transformed_frames(self):
        bad = geometry()
        bad['outer']['frame_transform'] = 'unsupported'
        with self.assertRaises(ValueError):
            browser_module._validate_geometry(bad, png_header())
        bad = geometry()
        with self.assertRaises(ValueError):
            browser_module._validate_geometry(bad, png_header(1265, 900))


if __name__ == '__main__':
    unittest.main()
