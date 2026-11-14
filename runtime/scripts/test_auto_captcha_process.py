from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

import auto_captcha_process as process_module
from auto_captcha.common import CaptchaFailure


class FakeProcess:
    def __init__(self, stdout=b'', returncode=0, timeout_once=False):
        self.pid = 987654
        self.stdout = stdout
        self.returncode = None
        self.final_returncode = returncode
        self.timeout_once = timeout_once
        self.wait_timeout_once = False
        self.communicate_calls = []
        self.input_payload = None
        self.terminated = False

    def communicate(self, input=None, timeout=None):
        self.communicate_calls.append((input, timeout))
        if input is not None:
            self.input_payload = input
        if self.timeout_once:
            self.timeout_once = False
            raise subprocess.TimeoutExpired(['fake-worker'], timeout)
        self.returncode = self.final_returncode
        return self.stdout, b''

    def poll(self):
        return self.returncode

    def wait(self, timeout=None):
        if self.wait_timeout_once:
            self.wait_timeout_once = False
            raise subprocess.TimeoutExpired(['fake-worker'], timeout)
        if self.returncode is None:
            self.returncode = self.final_returncode
        return self.returncode

    def terminate(self):
        self.terminated = True
        self.returncode = -15

    def kill(self):
        self.terminated = True
        self.returncode = -9


def envelope(proof=None):
    if proof is None:
        proof = {'attemptId': 'attempt-1', 'appid': '190330050', 'ret': 0,
                 'ticket': 'TICKET_SECRET', 'randstr': 'RAND_SECRET'}
    return json.dumps({'version': 1, 'ok': True, 'proof': proof}, separators=(',', ':')).encode()


class AutoCaptchaProcessTests(unittest.TestCase):
    def setUp(self):
        self.proof = {'attemptId': 'attempt-1', 'appid': '190330050', 'ret': 0,
                      'ticket': 'TICKET_SECRET', 'randstr': 'RAND_SECRET'}
        self.challenge = {'attemptId': 'attempt-1', 'appid': '190330050', 'timeoutSeconds': 30}
        self.proxy = {'server': 'http://proxy.example:1234', 'username': 'proxy-user',
                      'password': 'proxy-password-secret'}
        self.proc = FakeProcess(envelope(self.proof))
        self.popen = mock.patch.object(process_module.subprocess, 'Popen', return_value=self.proc)
        self.mock_popen = self.popen.start()
        self.addCleanup(self.popen.stop)
        self.tree_cleanup = mock.patch.object(
            process_module, '_terminate_process_tree', wraps=process_module._terminate_process_tree)
        self.mock_tree_cleanup = self.tree_cleanup.start()
        self.addCleanup(self.tree_cleanup.stop)
        if os.name == 'nt':
            self.tree_action = mock.patch.object(process_module.subprocess, 'run')
            self.mock_tree_action = self.tree_action.start()
            self.addCleanup(self.tree_action.stop)
        else:
            self.tree_action = mock.patch.object(process_module.os, 'killpg')
            self.mock_tree_action = self.tree_action.start()
            self.addCleanup(self.tree_action.stop)

    def test_async_loop_uses_one_worker_process_and_never_sync_playwright_in_parent(self):
        async def invoke():
            return process_module.solve_challenge_in_worker(
                self.challenge, proxy=self.proxy, timeout_seconds=5, headless=True)

        already_loaded_browser = sys.modules.pop("auto_captcha.browser", None)
        try:
            result = asyncio.run(invoke())
            self.assertEqual(result, self.proof)
            self.assertNotIn("auto_captcha.browser", sys.modules)
            self.assertNotIn("playwright.sync_api", sys.modules)
        finally:
            if already_loaded_browser is not None:
                sys.modules["auto_captcha.browser"] = already_loaded_browser
        self.mock_popen.assert_called_once()
        args, kwargs = self.mock_popen.call_args
        command = args[0]
        self.assertFalse(kwargs.get('shell', False))
        self.assertTrue(Path(command[-1]).is_absolute())
        self.assertEqual(Path(command[-1]).name, 'auto_captcha_worker.py')
        self.assertNotIn('proxy-password-secret', repr(command))
        self.assertNotIn('TICKET_SECRET', repr(command))
        payload = json.loads(self.proc.input_payload)
        self.assertEqual(payload['proxy']['password'], 'proxy-password-secret')
        self.assertNotIn('account', payload)
        self.assertNotIn('broker', payload)
        self.mock_tree_cleanup.assert_called_once_with(self.proc)

    def test_child_environment_is_minimal_allowlist_and_forces_internal_values(self):
        values = {
            "MANUAL_CAPTCHA_BROKER": "do-not-inherit",
            "HTTP_PROXY": "http://proxy-env.example:80",
            "XDDQ_AUTO_CAPTCHA_PYTHON": "parent-only-python",
            "XDDQ_UNRELATED_SECRET": "do-not-inherit",
            "ACCOUNT_TOKEN": "account-token-secret",
            "LOGIN_PASSWORD": "login-password-secret",
            "GENERIC_TOKEN": "generic-token-secret",
            "THIRD_PARTY_API_KEY": "api-key-secret",
            "OPENAI_API_KEY": "openai-key-secret",
            "SYSTEMROOT": r"C:\Windows",
            "WINDIR": r"C:\Windows",
            "COMSPEC": r"C:\Windows\System32\cmd.exe",
            "PATH": r"C:\Windows\System32;C:\runtime",
            "PATHEXT": ".COM;.EXE;.BAT;.CMD",
            "TEMP": r"C:\Temp",
            "TMP": r"C:\Temp",
            "HOME": r"C:\Users\captcha-worker",
            "USERPROFILE": r"C:\Users\captcha-worker",
            "LOCALAPPDATA": r"C:\Users\captcha-worker\AppData\Local",
            "APPDATA": r"C:\Users\captcha-worker\AppData\Roaming",
            "PROGRAMDATA": r"C:\ProgramData",
            "PROGRAMFILES": r"C:\Program Files",
            "LANG": "en_US.UTF-8",
            "LC_CTYPE": "en_US.UTF-8",
            "TZ": "UTC",
            "DISPLAY": ":7",
            "WAYLAND_DISPLAY": "wayland-3",
            "XAUTHORITY": "/tmp/worker.xauth",
            "XDG_RUNTIME_DIR": "/run/user/1000",
            "XDG_CACHE_HOME": "/tmp/worker-cache",
            "PLAYWRIGHT_BROWSERS_PATH": "/opt/playwright-browsers",
            "SSL_CERT_FILE": "/etc/ssl/certs/ca-certificates.crt",
            "FONTCONFIG_FILE": "/etc/fonts/fonts.conf",
            "XDDQ_AUTO_CAPTCHA_PARENT_PID": "forged-parent-pid",
            "PYTHONDONTWRITEBYTECODE": "0",
            "PYTHONNOUSERSITE": "0",
        }
        original = dict(os.environ)
        with mock.patch.dict(os.environ, values, clear=False):
            patched_environment = dict(os.environ)
            child_environment = process_module._worker_environment()
            self.assertEqual(dict(os.environ), patched_environment)
            for name in ("SYSTEMROOT", "WINDIR", "COMSPEC", "PATH", "PATHEXT", "TEMP", "TMP",
                         "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "PROGRAMDATA", "PROGRAMFILES",
                         "LANG", "LC_CTYPE", "TZ", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY",
                         "XDG_RUNTIME_DIR", "XDG_CACHE_HOME", "PLAYWRIGHT_BROWSERS_PATH"):
                self.assertEqual(child_environment.get(name), values[name], name)
            for name in ("MANUAL_CAPTCHA_BROKER", "HTTP_PROXY", "XDDQ_AUTO_CAPTCHA_PYTHON",
                         "XDDQ_UNRELATED_SECRET", "ACCOUNT_TOKEN", "LOGIN_PASSWORD", "GENERIC_TOKEN",
                         "THIRD_PARTY_API_KEY", "OPENAI_API_KEY", "SSL_CERT_FILE", "FONTCONFIG_FILE"):
                self.assertNotIn(name, child_environment)
            process_module.solve_challenge_in_worker(
                self.challenge, worker_python=sys.executable, timeout_seconds=5)
        child_env = self.mock_popen.call_args.kwargs["env"]
        self.assertNotIn("MANUAL_CAPTCHA_BROKER", child_env)
        self.assertNotIn("HTTP_PROXY", child_env)
        self.assertNotIn("XDDQ_AUTO_CAPTCHA_PYTHON", child_env)
        self.assertNotIn("ACCOUNT_TOKEN", child_env)
        self.assertNotIn("LOGIN_PASSWORD", child_env)
        self.assertNotIn("GENERIC_TOKEN", child_env)
        self.assertNotIn("THIRD_PARTY_API_KEY", child_env)
        self.assertNotIn("OPENAI_API_KEY", child_env)
        self.assertNotIn("SSL_CERT_FILE", child_env)
        self.assertNotIn("FONTCONFIG_FILE", child_env)
        self.assertEqual(child_env.get("XDDQ_AUTO_CAPTCHA_PARENT_PID"), str(os.getpid()))
        self.assertEqual(child_env.get("PYTHONDONTWRITEBYTECODE"), "1")
        self.assertEqual(child_env.get("PYTHONNOUSERSITE"), "1")
        self.assertEqual(dict(os.environ), original)
    def test_only_fixed_observation_permission_is_forwarded_to_worker(self):
        key = 'XDDQ_AUTO_CAPTCHA_OBSERVE_ALLOWED'
        for value, expected in [('1', '1'), ('0', None), ('private-value', None), ('', None)]:
            with self.subTest(value=value), mock.patch.dict(os.environ, {key: value}):
                child = process_module._worker_environment()
                self.assertEqual(child.get(key), expected)
                self.assertNotIn('XDDQ_AUTO_CAPTCHA_OBSERVE_PATH', child)

    def test_worker_python_override_is_one_argv_token_not_shell_text(self):
        process_module.solve_challenge_in_worker(
            self.challenge, worker_python=r'C:\isolated python\python.exe', timeout_seconds=5)
        command = self.mock_popen.call_args.args[0]
        self.assertIn(r'C:\isolated python\python.exe', command)
        self.assertFalse(self.mock_popen.call_args.kwargs.get('shell', False))

    def test_rejects_oversized_stdout_and_trailing_or_duplicate_json(self):
        for stdout in (b'x' * 9000,
                       envelope(self.proof) + b'{}',
                       b'{"ok":true,"ok":false,"reason":"browser_error"}'):
            with self.subTest(stdout_len=len(stdout)):
                self.proc.stdout = stdout
                with self.assertRaises(CaptchaFailure) as caught:
                    process_module.solve_challenge_in_worker(self.challenge, timeout_seconds=5)
                self.assertEqual(caught.exception.reason, 'browser_error')

    def test_rejects_bad_proof_and_nonzero_return_code(self):
        bad = dict(self.proof, attemptId='other-attempt')
        self.proc.stdout = envelope(bad)
        with self.assertRaises(CaptchaFailure) as caught:
            process_module.solve_challenge_in_worker(self.challenge, timeout_seconds=5)
        self.assertEqual(caught.exception.reason, 'invalid_proof')

        self.proc.stdout = envelope(self.proof)
        self.proc.final_returncode = 7
        self.proc.returncode = None
        with self.assertRaises(CaptchaFailure) as caught:
            process_module.solve_challenge_in_worker(self.challenge, timeout_seconds=5)
        self.assertEqual(caught.exception.reason, 'browser_error')


    def test_parent_requires_version_one_and_fixed_envelope_keys(self):
        invalid = [
            json.dumps({'ok': True, 'proof': self.proof}).encode(),
            json.dumps({'version': True, 'ok': True, 'proof': self.proof}).encode(),
            json.dumps({'version': 2, 'ok': True, 'proof': self.proof}).encode(),
            json.dumps({'version': 1, 'ok': True, 'proof': self.proof, 'extra': 1}).encode(),
            json.dumps({'version': 1, 'ok': False, 'reason': 'sdk_frequency', 'extra': 1}).encode(),
        ]
        for stdout in invalid:
            with self.subTest(stdout=stdout):
                self.proc.stdout = stdout
                with self.assertRaises(CaptchaFailure) as caught:
                    process_module.solve_challenge_in_worker(self.challenge, timeout_seconds=5)
                self.assertEqual(caught.exception.reason, 'browser_error')

    def test_completed_worker_pid_is_not_killed_or_taskkilled(self):
        process_module.solve_challenge_in_worker(self.challenge, timeout_seconds=5)
        self.assertEqual(self.proc.returncode, 0)
        self.mock_tree_cleanup.assert_called_once_with(self.proc)
        self.mock_tree_action.assert_not_called()

    def test_worker_failure_reason_is_fixed_and_unknown_reason_is_sanitized(self):
        self.proc.stdout = b'{"version":1,"ok":false,"reason":"sdk_frequency"}'
        with self.assertRaises(CaptchaFailure) as caught:
            process_module.solve_challenge_in_worker(self.challenge, timeout_seconds=5)
        self.assertEqual(caught.exception.reason, 'sdk_frequency')
        self.assertIsNone(getattr(caught.exception, 'signal_source', None))

        self.proc.stdout = b'{"version":1,"ok":false,"reason":"TICKET_SECRET from SDK"}'
        with self.assertRaises(CaptchaFailure) as caught:
            process_module.solve_challenge_in_worker(self.challenge, timeout_seconds=5)
        self.assertEqual(caught.exception.reason, 'browser_error')
        self.assertNotIn('TICKET_SECRET', str(caught.exception))

    def test_worker_frequency_source_survives_parent_cleanup_without_retry(self):
        for source in ('page_text', 'frame_text', 'sdk_callback'):
            with self.subTest(source=source):
                self.mock_popen.reset_mock()
                self.mock_tree_cleanup.reset_mock()
                self.proc.stdout = json.dumps({
                    'version': 1, 'ok': False, 'reason': 'sdk_frequency',
                    'signalSource': source}).encode()
                stages = []
                with self.assertRaises(CaptchaFailure) as caught:
                    process_module.solve_challenge_in_worker(
                        self.challenge, timeout_seconds=5, on_stage=stages.append)
                self.assertEqual(caught.exception.reason, 'sdk_frequency')
                self.assertEqual(getattr(caught.exception, 'signal_source', None), source)
                self.assertEqual(str(caught.exception), 'auto_captcha:sdk_frequency')
                self.assertEqual(stages, ['starting'])
                self.mock_popen.assert_called_once()
                self.mock_tree_cleanup.assert_called_once_with(self.proc)

    def test_worker_verify_code_survives_parent_cleanup_without_retry(self):
        for code in (1, 12, 999999):
            with self.subTest(code=code):
                self.mock_popen.reset_mock()
                self.mock_tree_cleanup.reset_mock()
                self.proc.stdout = json.dumps({
                    'version': 1, 'ok': False, 'reason': 'sdk_rejected',
                    'verifyCode': code}).encode()
                with self.assertRaises(CaptchaFailure) as caught:
                    process_module.solve_challenge_in_worker(self.challenge, timeout_seconds=5)
                self.assertEqual(caught.exception.reason, 'sdk_rejected')
                self.assertEqual(getattr(caught.exception, 'verify_code', None), code)
                self.assertIsNone(caught.exception.signal_source)
                self.assertEqual(caught.exception.response_class, 'captcha_challenge')
                self.mock_popen.assert_called_once()
                self.mock_tree_cleanup.assert_called_once_with(self.proc)

    def test_parent_preserves_legacy_rejection_without_verify_code(self):
        self.proc.stdout = b'{"version":1,"ok":false,"reason":"sdk_rejected"}'
        with self.assertRaises(CaptchaFailure) as caught:
            process_module.solve_challenge_in_worker(self.challenge, timeout_seconds=5)
        self.assertEqual(caught.exception.reason, 'sdk_rejected')
        self.assertIsNone(getattr(caught.exception, 'verify_code', None))

    def test_parent_rejects_invalid_verify_codes_and_metadata_combinations(self):
        invalid = [dict(version=1, ok=False, reason='sdk_rejected', verifyCode=code)
                   for code in (None, True, False, 0, -1, 1000000, '12', 12.0, [], {})]
        invalid.extend([
            {'version': 1, 'ok': False, 'reason': 'timeout', 'verifyCode': 12},
            {'version': 1, 'ok': False, 'reason': 'sdk_frequency', 'verifyCode': 12},
            {'version': 1, 'ok': False, 'reason': 'sdk_rejected', 'verifyCode': 12,
             'signalSource': 'sdk_callback'},
            {'version': 1, 'ok': False, 'reason': 'sdk_frequency', 'verifyCode': 12,
             'signalSource': 'sdk_callback'},
            {'version': 1, 'ok': False, 'reason': 'sdk_rejected', 'verifyCode': 12,
             'rawResponse': 'TICKET_SECRET'},
            {'version': 1, 'ok': True, 'proof': self.proof, 'verifyCode': 12},
        ])
        for value in invalid:
            with self.subTest(value=value):
                self.proc.stdout = json.dumps(value).encode()
                with self.assertRaises(CaptchaFailure) as caught:
                    process_module.solve_challenge_in_worker(self.challenge, timeout_seconds=5)
                self.assertEqual(caught.exception.reason, 'browser_error')
                self.assertIsNone(getattr(caught.exception, 'verify_code', None))
                self.assertEqual(str(caught.exception), 'auto_captcha:browser_error')

    def test_parent_rejects_invalid_or_inapplicable_signal_metadata(self):
        for reason, source in (
            ('sdk_frequency', None), ('sdk_frequency', True),
            ('sdk_frequency', ['page_text']), ('sdk_frequency', {'raw': 'callback'}),
            ('sdk_frequency', 'https://secret.example/?ticket=TICKET_SECRET'),
            ('sdk_rejected', 'sdk_callback'), ('timeout', 'frame_text'),
        ):
            with self.subTest(reason=reason, source=source):
                self.proc.stdout = json.dumps({
                    'version': 1, 'ok': False, 'reason': reason,
                    'signalSource': source}).encode()
                with self.assertRaises(CaptchaFailure) as caught:
                    process_module.solve_challenge_in_worker(self.challenge, timeout_seconds=5)
                self.assertEqual(caught.exception.reason, 'browser_error')
                self.assertIsNone(getattr(caught.exception, 'signal_source', None))
                self.assertEqual(str(caught.exception), 'auto_captcha:browser_error')

    def test_parent_rejects_source_on_success_and_extra_failure_material(self):
        for value in (
            {'version': 1, 'ok': True, 'proof': self.proof, 'signalSource': 'sdk_callback'},
            {'version': 1, 'ok': False, 'reason': 'sdk_frequency',
             'signalSource': 'page_text', 'pageText': 'raw-page TICKET_SECRET'},
        ):
            with self.subTest(value=value):
                self.proc.stdout = json.dumps(value).encode()
                with self.assertRaises(CaptchaFailure) as caught:
                    process_module.solve_challenge_in_worker(self.challenge, timeout_seconds=5)
                self.assertEqual(caught.exception.reason, 'browser_error')
                self.assertEqual(str(caught.exception), 'auto_captcha:browser_error')

    def test_timeout_terminates_only_this_worker_once(self):
        self.proc.timeout_once = True
        self.proc.wait_timeout_once = True
        self.proc.final_returncode = 0
        # A short overall timeout exercises the timeout path without sleeping.
        with mock.patch.object(process_module.time, 'monotonic', side_effect=[0.0, 2.0]):
            with self.assertRaises(CaptchaFailure) as caught:
                process_module.solve_challenge_in_worker(self.challenge, timeout_seconds=1)
        self.assertEqual(caught.exception.reason, 'timeout')
        self.mock_popen.assert_called_once()
        self.mock_tree_cleanup.assert_called_once_with(self.proc)
        if os.name == 'nt':
            self.assertEqual(self.mock_tree_action.call_args.args[0],
                             ['taskkill', '/PID', str(self.proc.pid), '/T', '/F'])
        else:
            self.assertEqual(self.mock_tree_action.call_count, 2)
            self.assertEqual(self.mock_tree_action.call_args_list[0].args,
                             (self.proc.pid, process_module.signal.SIGTERM))
            self.assertEqual(self.mock_tree_action.call_args_list[1].args,
                             (self.proc.pid, process_module.signal.SIGKILL))

    def test_cancel_terminates_worker_and_does_not_retry(self):
        self.proc.timeout_once = True
        self.proc.wait_timeout_once = True
        signal = iter([False, False, True])
        with mock.patch.object(process_module.time, 'monotonic', side_effect=[0.0, 0.05, 0.1]):
            with self.assertRaises(CaptchaFailure) as caught:
                process_module.solve_challenge_in_worker(
                    self.challenge, cancelled=lambda: next(signal), timeout_seconds=2)
        self.assertEqual(caught.exception.reason, 'cancelled')
        self.mock_popen.assert_called_once()
        self.mock_tree_cleanup.assert_called_once_with(self.proc)
        if os.name == 'nt':
            self.assertEqual(self.mock_tree_action.call_args.args[0],
                             ['taskkill', '/PID', str(self.proc.pid), '/T', '/F'])
        else:
            self.assertEqual(self.mock_tree_action.call_count, 2)

    def test_rejects_extra_fields_before_process_creation(self):
        challenge = dict(self.challenge, account='not-accepted')
        with self.assertRaises(CaptchaFailure) as caught:
            process_module.solve_challenge_in_worker(challenge, timeout_seconds=5)
        self.assertEqual(caught.exception.reason, 'invalid_configuration')
        self.mock_popen.assert_not_called()

    def test_callbacks_receive_only_safe_static_stages(self):
        stages = []
        process_module.solve_challenge_in_worker(
            self.challenge, timeout_seconds=5, on_stage=stages.append)
        self.assertEqual(stages, ['starting', 'complete'])


if __name__ == '__main__':
    unittest.main()
