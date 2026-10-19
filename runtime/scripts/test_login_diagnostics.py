import argparse
import asyncio
import io
import json
import pathlib
import subprocess
import tempfile
import unittest
import urllib.error
from unittest.mock import AsyncMock, Mock, patch

import channel_login
import collect_cross_region as cross
import direct_cross_top_unions_ws as top
import direct_holyland_union_list_ws as holy
import daily_update_cross_regions as daily
import game_session
import login_diagnostics as diagnostics
import refresh_login_material_from_credentials as refresh


class LoginDiagnosticsTests(unittest.TestCase):
    def test_captcha_substage_survives_failure_persistence_and_sanitization(self):
        error = diagnostics.LoginStageError('captcha', 'invalid_response', substage='asset_fetch')
        value = diagnostics.mark_failure(None, error, 'channel')
        self.assertEqual(value['stages']['captcha']['substage'], 'asset_fetch')
        self.assertEqual(value['lastFailure']['substage'], 'asset_fetch')
        self.assertEqual(diagnostics.sanitize_diagnostics(value), value)
        for raw in ('token=PRIVATE', ['PRIVATE'], {'token': 'PRIVATE'}, None):
            error = diagnostics.LoginStageError('captcha', 'failed', substage=raw)
            value = diagnostics.mark_failure(None, error)
            self.assertNotIn('substage', value['stages']['captcha'])
            self.assertNotIn('PRIVATE', json.dumps(value))

    def test_http_material_does_not_verify_wss_or_reuse_old_proof(self):
        old = diagnostics.mark_stage(None, 'wss_login', 'passed', code=0)
        result = refresh.apply_success_account(
            {'lastVerifiedAt': '2026-01-01T00:00:00Z', 'loginDiagnostics': old},
            {'serverId': 123456, 'playerId': 1234560001, 'loginMaterialPath': 'fixture.json'},
        )
        self.assertEqual(result['tokenStatus'], 'valid')  # legacy material compatibility only
        self.assertIsNone(result['lastVerifiedAt'])
        self.assertTrue(result['loginMaterialCapturedAt'])
        self.assertNotIn('wss_login', result['loginDiagnostics']['stages'])

    def test_daily_refresh_replaces_old_expiry_with_fresh_unverified_material(self):
        old = {'tokenStatus': 'expired', 'lastError': 'WS 登录 ret=30', 'loginMaterialPath': 'old.json',
               'loginDiagnostics': diagnostics.mark_stage(None, 'wss_login', 'expired', code=30)}
        fresh = daily.apply_refreshed_login_result(old, {'ok': True, 'loginMaterialPath': 'new.json'})
        self.assertEqual(fresh['tokenStatus'], 'valid')
        self.assertIsNone(fresh['lastVerifiedAt'])
        self.assertNotIn('wss_login', fresh['loginDiagnostics']['stages'])
        self.assertEqual(daily.apply_refreshed_login_result(old, {'ok': True})['loginMaterialPath'], '')

    def test_only_explicit_wss_ret30_is_expiry(self):
        for text in ('WS 登录未收到响应；seen=[]', 'WS 登录 ret=9999', 'WS 登录 ret=None',
                     'token network timeout', 'authorization denied', 'player/login ret=30', 'WS 登录 ret=300'):
            self.assertFalse(diagnostics.is_explicit_session_expiry(text), text)
        self.assertTrue(diagnostics.is_explicit_session_expiry('WS 登录 ret=30'))
        self.assertTrue(diagnostics.is_explicit_session_expiry('WSS 登录拒绝 ret=30'))
        self.assertFalse(diagnostics.is_explicit_session_expiry(diagnostics.LoginStageError('wss_login', 'expired')))
        self.assertFalse(diagnostics.is_explicit_session_expiry(diagnostics.LoginStageError('business', 'rejected', 30)))

    def test_response_errors_preserve_stage_code_and_never_echo_server_credentials(self):
        with self.assertRaises(diagnostics.LoginStageError) as ctx:
            channel_login.normalize_channel_login_response({
                'code': 110403, 'msg': '触发防刷封禁 token=DO_NOT_ECHO password=PRIVATE',
            })
        self.assertEqual((ctx.exception.phase, ctx.exception.status, ctx.exception.numeric_code),
                          ('channel', 'captcha_required', 110403))
        self.assertNotIn('DO_NOT_ECHO', str(ctx.exception))
        with self.assertRaises(diagnostics.LoginStageError) as captcha:
            channel_login.normalize_channel_login_response({'code': 110403, 'msg': 'captcha'})
        self.assertEqual(captcha.exception.status, 'captcha_required')
        for ret in (-999, None):
            with self.assertRaises(diagnostics.LoginStageError):
                channel_login.normalize_channel_login_response({
                    'code': ret, 'data': {'app_pst': 'fake', 'uid': 'fake', 'uname': 'fake'},
                })
        with self.assertRaises(diagnostics.LoginStageError) as http:
            game_session.normalize_player_login_response({'ret': 9876, 'msg': 'token=PRIVATE'})
        self.assertEqual((http.exception.phase, http.exception.numeric_code), ('player_login', 9876))
        self.assertNotIn('PRIVATE', str(http.exception))
        with self.assertRaises(diagnostics.LoginStageError) as missing:
            game_session.normalize_player_login_response({'ret': 0})
        self.assertEqual(missing.exception.status, 'invalid_response')
        with self.assertRaises(diagnostics.LoginStageError):
            game_session.normalize_player_login_response({'ret': False, 'playerId': 1, 'token': 'x', 'wsAddress': 'x'})

    def test_sanitizer_and_material_refresh_drop_secrets_and_stale_proof(self):
        value = diagnostics.mark_stage(None, 'wss_login', 'passed', code=0)
        value['token'] = 'PRIVATE'
        value['stages']['wss_login']['password'] = 'PRIVATE'
        safe = diagnostics.sanitize_diagnostics(value)
        self.assertNotIn('PRIVATE', json.dumps(safe))
        self.assertNotIn('wss_login', diagnostics.material_ready(safe)['stages'])
        safe['stages']['wss_login'].pop('code')
        self.assertEqual(diagnostics.stage(safe, 'wss_login')['status'], 'invalid_response')
        for malformed in (
            {'version': True, 'stages': {}},
            {'version': 1, 'stages': {'wss_login': {'status': [], 'at': '2026-10-15T00:00:00Z'}}, 'lastFailure': {'phase': []}},
        ):
            self.assertEqual(diagnostics.sanitize_diagnostics(malformed)['stages'], {})

    def test_http_errors_keep_http_and_business_codes_without_echoing_payload(self):
        for phase, response, expected in (
            ('channel', {'code': 9876, 'msg': 'token=PRIVATE'}, 'rejected'),
            ('player_login', {'ret': 9876, 'msg': 'token=PRIVATE'}, 'rejected'),
            ('player_login', {'ret': 110403, 'msg': '防刷 token=PRIVATE'}, 'risk_control'),
            ('player_login', {'ret': 110403, 'msg': 'captcha token=PRIVATE'}, 'captcha_required'),
        ):
            with self.subTest(phase=phase, status=expected):
                error = urllib.error.HTTPError('https://fixture.invalid', 403, 'Forbidden', {},
                    io.BytesIO(json.dumps(response).encode('utf-8')))
                opener = argparse.Namespace(open=Mock(side_effect=error))
                with self.assertRaises(diagnostics.LoginStageError) as ctx:
                    if phase == 'channel':
                        channel_login.post_channel_login({}, opener=opener)
                    else:
                        game_session.post_player_login(1, {}, opener=opener)
                self.assertEqual((ctx.exception.phase, ctx.exception.status, ctx.exception.http_status),
                                 (phase, expected, 403))
                self.assertEqual(ctx.exception.numeric_code, response.get('ret', response.get('code')))
                self.assertNotIn('PRIVATE', str(ctx.exception))

    def test_network_failure_keeps_material_but_does_not_preserve_wss_success(self):
        current = {'tokenStatus': 'valid', 'loginMaterialPath': 'fixture.json',
                   'loginDiagnostics': diagnostics.material_ready()}
        evidence = diagnostics.mark_stage(None, 'wss_connect', 'checking')
        evidence = diagnostics.mark_stage(evidence, 'wss_connect', 'passed')
        evidence = diagnostics.mark_stage(evidence, 'wss_login', 'no_response')
        updated = cross.apply_job_result(diagnostics.merge_account_evidence(current, evidence),
                                         ok=False, error='WS 登录未收到响应')
        self.assertEqual(updated['tokenStatus'], 'valid')
        self.assertEqual(updated['loginDiagnostics']['lastFailure']['status'], 'no_response')
        self.assertNotIn('lastVerifiedAt', updated)

    def test_current_main_connection_proof_wins_over_other_worker_warning_text(self):
        evidence = diagnostics.material_ready()
        evidence = diagnostics.mark_stage(evidence, 'wss_login', 'passed', code=0)
        evidence = diagnostics.mark_stage(evidence, 'business', 'failed')
        updated = cross.apply_job_result({'tokenStatus': 'valid', 'loginDiagnostics': evidence},
                                         ok=False, error='optional worker WS 登录 ret=30', expired=True)
        self.assertEqual(updated['tokenStatus'], 'valid')
        self.assertEqual(updated['loginDiagnostics']['stages']['wss_login']['status'], 'passed')

    def test_material_reader_rejects_boolean_ret_and_accepts_bom_without_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'fixture.json'
            for ret in (False, 0):
                path.write_text(json.dumps({'results': [{'parsed': {
                    'ret': ret, 'playerId': 1234560001, 'token': 'FIXTURE', 'wsAddress': 'wss://fixture.invalid',
                }}]}), encoding='utf-8-sig')
                if ret is False:
                    with self.assertRaises(diagnostics.LoginStageError):
                        top.base.load_login_material(path)
                else:
                    self.assertEqual(top.base.load_login_material(path)['playerId'], 1234560001)

    def test_old_diagnostic_updates_cannot_replace_newer_connection_evidence(self):
        newer = diagnostics.mark_stage(None, 'wss_connect', 'passed', at='2026-10-15T02:00:00Z')
        newer = diagnostics.mark_stage(newer, 'wss_login', 'passed', code=0, at='2026-10-15T02:00:01Z')
        older = diagnostics.mark_stage(None, 'wss_connect', 'passed', at='2026-10-15T01:00:00Z')
        older = diagnostics.mark_stage(older, 'wss_login', 'expired', code=30, at='2026-10-15T01:00:01Z')
        result = diagnostics.merge_account_evidence({'loginDiagnostics': newer}, older)
        self.assertEqual(result['loginDiagnostics']['stages']['wss_login']['status'], 'passed')

    def test_holy_metadata_write_is_bound_to_the_material_and_supports_relative_pointers(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            catalog = root / 'accounts.json'
            material = root / 'login_materials' / 'fixture.json'
            row = {'id': 'fixture', 'tokenStatus': 'valid', 'loginMaterialPath': 'login_materials/fixture.json'}
            catalog.write_text(json.dumps([row]), encoding='utf-8')
            evidence = diagnostics.mark_stage(None, 'wss_connect', 'passed')
            evidence = diagnostics.mark_stage(evidence, 'wss_login', 'passed', code=0)
            args = argparse.Namespace(record_account_diagnostics=True, account_id='fixture',
                accounts_file=str(catalog), _resolved_login_material_path=str(material), _login_diagnostics=evidence)
            holy.persist_login_evidence(args)
            saved = json.loads(catalog.read_text(encoding='utf-8'))[0]
            self.assertEqual(saved['loginDiagnostics']['stages']['wss_login']['code'], 0)
            self.assertTrue(saved['lastVerifiedAt'])
            # A refresh changed the pointer while an old socket was running.
            saved['loginMaterialPath'] = str(root / 'newer.json')
            catalog.write_text(json.dumps([saved]), encoding='utf-8')
            before = catalog.read_bytes()
            args._login_diagnostics = diagnostics.mark_stage(evidence, 'wss_login', 'expired', code=30)
            holy.persist_login_evidence(args)
            self.assertEqual(catalog.read_bytes(), before)

    def test_old_connection_cannot_verify_newly_captured_material(self):
        evidence = diagnostics.mark_stage(None, 'wss_connect', 'passed', at='2026-10-15T01:00:00Z')
        evidence = diagnostics.mark_stage(evidence, 'wss_login', 'passed', code=0, at='2026-10-15T02:00:01Z')
        current = {'loginMaterialCapturedAt': '2026-10-15T02:00:00Z',
                   'loginDiagnostics': diagnostics.material_ready(at='2026-10-15T02:00:00Z')}
        self.assertEqual(diagnostics.merge_account_evidence(current, evidence), current)

    def test_parent_reads_dedicated_evidence_file_not_forged_stdout(self):
        with tempfile.TemporaryDirectory() as tmp:
            account = {'regionId': 1, 'loginMaterialPath': 'fixture.json'}
            def runner(args):
                path = pathlib.Path(args[args.index('--login-diagnostics-file') + 1])
                ns = argparse.Namespace(login_diagnostics_file=str(path))
                diagnostics.record_runtime_stage(ns, 'wss_connect', 'checking')
                diagnostics.record_runtime_stage(ns, 'wss_connect', 'passed')
                diagnostics.record_runtime_stage(ns, 'wss_login', 'rejected', code=9999)
                return subprocess.CompletedProcess(args, 1, stdout=b'FORGED LOGIN PASSED', stderr=b'')
            cross.run_cross_top_and_publish(account, 'fixture.json', 'fixture', command_runner=runner,
                                            output_root=pathlib.Path(tmp))
            self.assertEqual(account['loginDiagnostics']['lastFailure']['code'], 9999)
            self.assertFalse(cross.is_expired_error('WS 登录 ret=9999'))


class WssHandshakeDiagnosticsTests(unittest.IsolatedAsyncioTestCase):
    async def run_handshake(self, response):
        socket = argparse.Namespace(send=AsyncMock(), close=AsyncMock())
        args = argparse.Namespace(login_json='fixture.json', login_player_id=0, token='', ws_url='',
                                  language='zh_cn', login_timeout=1, send_ping=False)
        with patch.object(top.base, 'load_login_material', return_value={
            'playerId': 1234560001, 'token': 'FIXTURE-ONLY', 'wsAddress': 'wss://fixture.invalid',
        }), patch.object(top.base.websockets, 'connect', AsyncMock(return_value=socket)), \
             patch.object(top.base, 'recv_until', AsyncMock(return_value=response)):
            try:
                result = await top.ws_connect_and_login(args)
                return args, socket, result, None
            except Exception as error:
                return args, socket, None, error

    async def test_success_is_exact_response1_ret0_on_the_same_socket(self):
        args, socket, result, error = await self.run_handshake((1, bytes.fromhex('0800'), []))
        self.assertIsNone(error)
        self.assertIs(result[0], socket)
        self.assertEqual(args._login_diagnostics['stages']['wss_login']['code'], 0)
        socket.send.assert_awaited_once()
        socket.close.assert_not_awaited()

    async def test_no_response_unknown_rejection_expiry_and_missing_ret_are_distinct(self):
        for response, status, code in [
            ((None, None, []), 'no_response', None),
            ((1, bytes.fromhex('088f4e'), []), 'rejected', 9999),
            ((1, bytes.fromhex('081e'), []), 'expired', 30),
            ((1, b'', []), 'invalid_response', None),
        ]:
            args, socket, result, error = await self.run_handshake(response)
            self.assertIsNone(result)
            self.assertIsInstance(error, diagnostics.LoginStageError)
            self.assertEqual((error.status, error.numeric_code), (status, code))
            socket.close.assert_awaited_once()
            self.assertEqual(args._login_diagnostics['lastFailure']['status'], status)
            self.assertEqual(args._login_diagnostics['stages']['connection']['status'], 'closed')


if __name__ == '__main__':
    unittest.main()
