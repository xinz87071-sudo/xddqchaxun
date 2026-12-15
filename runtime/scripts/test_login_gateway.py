import io
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import login_gateway as gateway
from account_pool_lock import pool_lock
from login_diagnostics import LoginStageError, mark_stage


class GatewayTests(unittest.TestCase):
    def test_contract_preserves_private_result_but_public_parts_are_whitelisted(self):
        diagnostic = mark_stage(None, 'captcha', 'failed', substage='tdc_execute')
        value = gateway.decorate_job({'id': 'fixture', 'accountId': 'cross-fixture', 'status': 'failed',
                                     'errorCode': 'server_selection_required', 'serverCandidates': [311183, 3105596],
                                     'loginDiagnostics': diagnostic, 'token': 'PRIVATE'})
        self.assertEqual(value['schemaVersion'], 2)
        self.assertEqual(value['state'], 'needs_selection')
        self.assertEqual(value['login']['substage'], 'tdc_execute')
        self.assertEqual(value['server']['candidates'], [311183, 3105596])
        self.assertNotIn('PRIVATE', json.dumps({k: value[k] for k in ('login', 'server', 'material')}))
        self.assertNotIn('wss_login', value['loginDiagnostics']['stages'])

    def test_pool_bridge_executes_once_and_writes_versioned_job(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict('os.environ', {'XDDQ_RUNTIME_ROOT': tmp}):
            calls = []
            def implementation(account_id, **kwargs):
                calls.append(account_id)
                return {'ok': True, 'jobId': kwargs['job_id'], 'accountId': account_id,
                        'serverId': 311183, 'playerId': 31118312345, 'loginMaterialPath': 'PRIVATE'}
            result = gateway.run_pool_refresh(implementation, 'fixture', job_id='fixture', jobs_dir=Path(tmp)/'jobs')
            self.assertEqual(calls, ['fixture'])
            self.assertEqual(result['state'], 'succeeded')
            self.assertTrue(result['material']['materialPathPresent'])
            stored = json.loads((Path(tmp)/'jobs'/'fixture.json').read_text(encoding='utf-8'))
            self.assertEqual(stored['schemaVersion'], 2)

    def test_different_account_refresh_is_not_blocked_by_legacy_pool_lock(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict('os.environ', {'XDDQ_RUNTIME_ROOT': tmp}):
            with pool_lock(Path(tmp)/'locks'/'login-gateway'/'sentinel'):
                calls = []
                def implementation(account_id, **kwargs):
                    calls.append(account_id)
                    return {'ok': True, 'jobId': kwargs['job_id'], 'accountId': account_id}
                result = gateway.run_pool_refresh(implementation, 'fixture', job_id='free', jobs_dir=Path(tmp)/'jobs')
            self.assertEqual(calls, ['fixture'])
            self.assertTrue(result['ok'])

    def test_threads_are_serialized_and_release_after_error(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict('os.environ', {'XDDQ_RUNTIME_ROOT': tmp}):
            entered = []
            def work():
                with gateway.login_lock():
                    entered.append(threading.current_thread().name)
                    time.sleep(.01)
                    entered.append(threading.current_thread().name)
            threads = [threading.Thread(target=work, name=str(i)) for i in range(2)]
            for thread in threads: thread.start()
            for thread in threads: thread.join()
            self.assertEqual(entered[0], entered[1])
            self.assertEqual(entered[2], entered[3])
            with self.assertRaises(ValueError), gateway.login_lock(): raise ValueError('fixture')
            with gateway.login_lock(): pass

    def test_memory_credentials_keep_context_transport_and_diagnostics_without_files(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict('os.environ', {'XDDQ_RUNTIME_ROOT': tmp}):
            seen = []
            def channel(**kwargs):
                seen.append(kwargs['opener'])
                kwargs['on_stage']('captcha', 'passed', 0)
                return {'ok': True, 'uid': 'fixture', 'uname': 'fixture', 'app_pst': 'PRIVATE'}
            def player(sid, payload, **kwargs):
                self.assertIs(kwargs['opener'], seen[0])
                return {'ret': 0, 'playerId': 31118312345, 'token': 'PRIVATE', 'wsAddress': 'wss://fixture.invalid'}
            with patch('channel_login.load_sdk_context', return_value={}), \
                 patch('channel_login.channel_login', side_effect=channel), \
                 patch('game_session.post_player_login', side_effect=player):
                material, context, diagnostic = gateway.credentials_material('fixture', 'fixture', server_id=311183)
            self.assertEqual(material['playerId'], 31118312345)
            self.assertEqual(diagnostic['stages']['captcha']['status'], 'passed')
            self.assertNotIn('wss_login', diagnostic['stages'])
            self.assertFalse((Path(tmp)/'secrets').exists())

    def test_job_id_cannot_escape_output_directory(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict('os.environ', {'XDDQ_RUNTIME_ROOT': tmp}):
            with self.assertRaises(ValueError):
                gateway.run_pool_refresh(lambda *_a, **_kw: None, 'fixture', job_id='../PRIVATE')

    def test_capture_facade_and_nested_entry_use_one_lock_without_losing_arguments(self):
        import capture_mumu_login_material as capture
        with tempfile.TemporaryDirectory() as tmp, patch.dict('os.environ', {'XDDQ_RUNTIME_ROOT': tmp}):
            with patch.object(capture, '_capture_impl', return_value='fixture') as implementation:
                with gateway.login_lock():
                    self.assertEqual(capture.capture('args', progress=None), 'fixture')
            implementation.assert_called_once_with('args', progress=None)

    def test_typed_captcha_failure_keeps_substage_and_does_not_start_http_login(self):
        error = LoginStageError('captcha', 'failed', substage='tdc_execute')
        with tempfile.TemporaryDirectory() as tmp, patch.dict('os.environ', {'XDDQ_RUNTIME_ROOT': tmp}):
            with patch('channel_login.load_sdk_context', return_value={}), \
                 patch('channel_login.channel_login', side_effect=error) as channel, \
                 patch('game_session.post_player_login') as player:
                with self.assertRaises(LoginStageError) as caught:
                    gateway.credentials_material('fixture', 'fixture', server_id=311183)
            channel.assert_called_once()
            player.assert_not_called()
            self.assertEqual(caught.exception.login_diagnostics['lastFailure']['substage'], 'tdc_execute')

    def test_gateway_failure_report_distinguishes_unclassified_errors_from_stage_errors(self):
        for exc, expected in [(TypeError('NEVER_ECHO'), 'gateway_contract_error'),
                              (PermissionError('NEVER_ECHO'), 'gateway_permission_error'),
                              (RuntimeError('NEVER_ECHO'), 'gateway_internal_error')]:
            with self.subTest(expected=expected), tempfile.TemporaryDirectory() as tmp:
                out = io.StringIO()
                with patch.dict('os.environ', {'XDDQ_RUNTIME_ROOT': tmp, 'XDDQ_OUTPUTS_ROOT': tmp + '/outputs'}), \
                     patch('sys.argv', ['login_gateway.py', '--account-id', 'fixture', '--job-id', 'fixture']), \
                     patch.object(gateway, 'refresh_pool', side_effect=exc) as work, patch('sys.stdout', out):
                    self.assertEqual(gateway.main(), 3)
                work.assert_called_once()
                stored = json.loads((Path(tmp) / 'outputs' / 'collection_jobs' / 'fixture.json').read_text(encoding='utf-8'))
                self.assertEqual(stored.get('errorCode'), expected)
                self.assertEqual(stored['loginDiagnostics']['stages'], {})
                self.assertIsNone(stored['login']['phase'])
                self.assertNotIn('loginProvider', stored)
                self.assertNotIn('NEVER_ECHO', out.getvalue() + json.dumps(stored))

    def test_gateway_failure_report_preserves_verified_stage_evidence(self):
        error = LoginStageError('material', 'failed')
        error.login_diagnostics = mark_stage(None, 'channel', 'passed')
        receipt = gateway.failure_receipt(error, source='pool', account_id='a', job_id='j',
                                          created_at='2026-12-01T00:00:00+00:00')
        self.assertEqual(receipt['createdAt'], '2026-12-01T00:00:00+00:00')
        self.assertEqual(receipt['login']['phase'], 'material')
        self.assertEqual(receipt['loginDiagnostics']['stages']['channel']['status'], 'passed')
        self.assertEqual(receipt['errorCode'], 'material_failed')

    def test_cli_unexpected_failure_is_public_and_persisted_without_traceback(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict('os.environ', {'XDDQ_RUNTIME_ROOT': tmp, 'XDDQ_OUTPUTS_ROOT': tmp + '/outputs'}):
            stdout = io.StringIO()
            with patch('sys.argv', ['login_gateway.py', '--account-id', 'fixture', '--job-id', 'fixture']), \
                 patch.object(gateway, 'refresh_pool', side_effect=ValueError('PRIVATE token path')), \
                 patch('sys.stdout', stdout):
                self.assertEqual(gateway.main(), 3)
            self.assertNotIn('PRIVATE', stdout.getvalue())
            stored = json.loads((Path(tmp)/'outputs'/'collection_jobs'/'fixture.json').read_text(encoding='utf-8'))
            self.assertEqual(stored['state'], 'failed')
            self.assertNotIn('PRIVATE', json.dumps(stored))

    def test_memory_transport_failure_retains_http_stage_without_secret_text(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict('os.environ', {'XDDQ_RUNTIME_ROOT': tmp}):
            with patch('channel_login.load_sdk_context', return_value={}), \
                 patch('channel_login.channel_login', return_value={'ok': True}), \
                 patch('game_session.post_player_login', side_effect=TimeoutError('PRIVATE URL')):
                with self.assertRaises(LoginStageError) as caught:
                    gateway.credentials_material('fixture', 'fixture', server_id=311183)
            self.assertEqual(caught.exception.phase, 'player_login')
            self.assertEqual(caught.exception.status, 'network_error')
            self.assertEqual(caught.exception.login_diagnostics['stages']['channel']['status'], 'passed')
            self.assertNotIn('PRIVATE', str(caught.exception))


if __name__ == '__main__': unittest.main()
