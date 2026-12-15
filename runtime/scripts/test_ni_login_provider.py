"""Offline contract tests for the NI login provider inside the login gateway.

Every HTTP exchange is answered by an in-memory opener; no real channel, game
server, private runtime or credential is touched.
"""
import csv
import json
import pathlib
import tempfile
import types
import unittest
import urllib.error
from unittest.mock import patch

import ni_login_authorization_store as auth_store
from refresh_login_material_from_credentials import (
    PRIVATE_ACCOUNT_HEADER,
    refresh_account_login_material,
)

BIND_URL = 'https://mysdk.37.com/index.php?c=api-login&a=act_login'
LOGIN_URL = 'https://apimyh5.37.com/index.php?c=sdk-login&a=act_login'
SERVER_LIST_URL = 'https://login-xddq.hdnd01.com/server/list'
PLAYER_LOGIN_URL = 'https://game-311185.invalid/player/login'


class FakeResponse:
    status = 200
    headers: dict[str, str] = {}

    def __init__(self, payload):
        self._body = json.dumps(payload, ensure_ascii=False).encode('utf-8')

    def read(self, _limit=-1):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False

    def geturl(self):
        return ''


class FakeOpener:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.requests = []

    def open(self, request, timeout=None):
        self.requests.append(request)
        if not self.responses:
            raise AssertionError(f'unexpected extra HTTP request: {request.full_url}')
        item = self.responses.pop(0)
        if isinstance(item, BaseException):
            raise item
        return FakeResponse(item)


BIND_OK = {'code': 1, 'data': {'app_pst': 'PRIVATE-BIND-TOKEN', 'userinfo': {'login_account': 'fixture-login'}}}
SDK_OK = {'code': 1, 'data': {'app_pst': 'PRIVATE-CHANNEL-TOKEN', 'userinfo': {'uid': 'PRIVATE-OPEN-ID'}}}
DIRECTORY_OK = {'ret': 0, 'server': {
    'serverList': [{'serverId': '311185', 'serverName': '一服', 'address': 'https://game-311185.invalid'}],
    'playerServerList': ['311185'],
}}
PLAYER_OK = {
    'ret': 0, 'playerId': '31118512345', 'openId': 'PRIVATE-OPEN-ID', 'nickName': '昵称',
    'token': 'PRIVATE-GAME-TOKEN', 'wsAddress': 'wss://game.invalid/ws', 'createPlayer': False,
}


class NiLoginProviderFlowTests(unittest.TestCase):
    def write_csv(self, path: pathlib.Path, rows):
        with path.open('w', encoding='utf-8', newline='') as handle:
            writer = csv.DictWriter(handle, fieldnames=PRIVATE_ACCOUNT_HEADER)
            writer.writeheader()
            for row in rows:
                writer.writerow({key: row.get(key, '') for key in PRIVATE_ACCOUNT_HEADER})

    def fixture(self, root: pathlib.Path, *, login_method='ni', password='fixture-password', server_id=311185,
                server_start=311185, server_end=311185):
        paths = {
            'accounts_file': root / 'cross_accounts.local.json',
            'private_csv': root / 'cross_accounts.private.csv',
            'context_file': root / 'channel_sdk_context.local.json',
            'network_profiles_file': root / 'network-profiles.json',
            'output_dir': root / 'login_materials',
            'jobs_dir': root / 'jobs',
            'device_profiles_path': root / 'device-profiles.json',
        }
        account = {
            'id': 'cross-408-a', 'label': '408 fixture account', 'regionId': 408,
            'serverId': server_id, 'serverStart': server_start, 'serverEnd': server_end,
            'tokenStatus': 'pending', 'loginMaterialPath': 'old.json',
        }
        if login_method is not None:
            account['loginMethod'] = login_method
        paths['accounts_file'].write_text(json.dumps([account]), encoding='utf-8')
        self.write_csv(paths['private_csv'], [{
            'account_id': 'cross-408-a', 'region_id': '408',
            'server_range': f'{server_start}-{server_end}',
            'account': 'fixture-login', 'password': password,
        }])
        paths['context_file'].write_text(json.dumps({'client_id': 'fixture-client', 'android_id': 'fixture-android'}), encoding='utf-8')
        paths['network_profiles_file'].write_text(json.dumps({'profiles': {}, 'accountBindings': {}}), encoding='utf-8')
        paths['inventory'] = root / auth_store.FILE_NAME
        return paths

    def run_refresh(self, paths, job_id, opener, **kwargs):
        transport = types.SimpleNamespace(opener=opener, redacted_meta=lambda: {})
        with patch('refresh_login_material_from_credentials.network_transport.build_transport', return_value=transport):
            return refresh_account_login_material(
                'cross-408-a',
                accounts_file=paths['accounts_file'],
                private_csv=paths['private_csv'],
                context_path=paths['context_file'],
                device_profiles_path=paths['device_profiles_path'],
                network_profiles_path=paths['network_profiles_file'],
                output_dir=paths['output_dir'],
                jobs_dir=paths['jobs_dir'],
                allow_mumu_context=False,
                timeout=5,
                job_id=job_id,
                **kwargs,
            )

    @staticmethod
    def stored_job(paths, job_id):
        return json.loads((paths['jobs_dir'] / f'{job_id}.json').read_text(encoding='utf-8'))

    def test_account_configured_ni_runs_bind_sdk_login_directory_and_player_login(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = self.fixture(pathlib.Path(tmp))
            opener = FakeOpener(BIND_OK, SDK_OK, DIRECTORY_OK, PLAYER_OK)
            result = self.run_refresh(paths, 'ni-full-1', opener)

            self.assertTrue(result['ok'], result.get('error'))
            self.assertEqual(result['loginProvider'], 'ni')
            self.assertIs(result['sessionResumed'], False)
            self.assertEqual(result['serverId'], 311185)
            self.assertEqual(result['playerId'], 31118512345)
            self.assertEqual([request.full_url for request in opener.requests],
                             [BIND_URL, LOGIN_URL, SERVER_LIST_URL, PLAYER_LOGIN_URL])

            artifact = json.loads(pathlib.Path(result['loginMaterialPath']).read_text(encoding='utf-8'))
            self.assertEqual(artifact['source'], 'ni-player-login')
            self.assertEqual(artifact['serverId'], 311185)
            self.assertEqual(artifact['results'][0]['parsed']['playerId'], '31118512345')
            self.assertEqual(artifact['results'][0]['parsed']['token'], 'PRIVATE-GAME-TOKEN')

            saved = json.loads(paths['accounts_file'].read_text(encoding='utf-8'))[0]
            self.assertEqual(saved['loginMethod'], 'ni')
            self.assertEqual(saved['tokenStatus'], 'valid')
            self.assertEqual(saved['loginMaterialPath'], result['loginMaterialPath'])
            self.assertEqual(saved['loginDiagnostics']['stages']['channel']['status'], 'passed')
            self.assertEqual(saved['loginDiagnostics']['stages']['server_list']['status'], 'passed')
            self.assertEqual(saved['loginDiagnostics']['stages']['material']['status'], 'ready')

            # The private authorization is cached for the next NI task only.
            cached = json.loads(paths['inventory'].read_text(encoding='utf-8'))
            entry = cached['accounts']['cross-408-a']
            self.assertEqual(entry['token'], 'PRIVATE-CHANNEL-TOKEN')
            self.assertEqual(entry['uid'], 'PRIVATE-OPEN-ID')
            self.assertEqual(entry['uname'], 'fixture-login')

            job = self.stored_job(paths, 'ni-full-1')
            self.assertEqual(job['loginProvider'], 'ni')
            self.assertEqual(job['state'], 'succeeded')
            self.assertIs(job['sessionResumed'], False)
            serialized_job = json.dumps({key: job.get(key) for key in ('login', 'server', 'material', 'loginDiagnostics', 'message')})
            for secret in ('PRIVATE-BIND-TOKEN', 'PRIVATE-CHANNEL-TOKEN', 'PRIVATE-GAME-TOKEN', 'PRIVATE-OPEN-ID', 'fixture-password'):
                self.assertNotIn(secret, serialized_job)
                self.assertNotIn(secret, json.dumps(result))

    def test_second_ni_task_resumes_with_saved_authorization_without_password_login(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = self.fixture(pathlib.Path(tmp))
            first = self.run_refresh(paths, 'ni-full-1', FakeOpener(BIND_OK, SDK_OK, DIRECTORY_OK, PLAYER_OK))
            self.assertTrue(first['ok'])
            opener = FakeOpener(DIRECTORY_OK, PLAYER_OK)
            second = self.run_refresh(paths, 'ni-resume-2', opener)

            self.assertTrue(second['ok'], second.get('error'))
            self.assertEqual(second['loginProvider'], 'ni')
            self.assertIs(second['sessionResumed'], True)
            self.assertEqual([request.full_url for request in opener.requests], [SERVER_LIST_URL, PLAYER_LOGIN_URL])
            player_request = json.loads(opener.requests[1].data.decode('utf-8'))
            self.assertEqual(player_request['data'].count('PRIVATE-CHANNEL-TOKEN'), 1)
            diagnostics = second['loginDiagnostics']
            self.assertEqual(diagnostics['stages']['channel']['status'], 'not_checked')
            self.assertEqual(diagnostics['stages']['server_list']['status'], 'passed')
            self.assertEqual(diagnostics['stages']['player_login']['status'], 'passed')
            self.assertNotIn('lastFailure', diagnostics)
            job = self.stored_job(paths, 'ni-resume-2')
            self.assertEqual(job['loginProvider'], 'ni')
            self.assertIs(job['sessionResumed'], True)

    def test_rejected_saved_authorization_falls_back_to_one_full_ni_login_in_same_task(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = self.fixture(pathlib.Path(tmp))
            auth_store.save_authorization(
                paths['inventory'], 'cross-408-a', 'fixture-login', 'fixture-password',
                token='PRIVATE-STALE-TOKEN', uid='PRIVATE-OPEN-ID', uname='fixture-login')
            opener = FakeOpener(
                DIRECTORY_OK, {'ret': 30, 'msg': 'expired'},
                BIND_OK, SDK_OK, DIRECTORY_OK, PLAYER_OK,
            )
            result = self.run_refresh(paths, 'ni-fallback-1', opener)
            self.assertTrue(result['ok'], result.get('error'))
            self.assertEqual(result['loginProvider'], 'ni')
            self.assertIs(result['sessionResumed'], False)
            self.assertEqual([request.full_url for request in opener.requests],
                             [SERVER_LIST_URL, PLAYER_LOGIN_URL, BIND_URL, LOGIN_URL, SERVER_LIST_URL, PLAYER_LOGIN_URL])
            diagnostics = result['loginDiagnostics']
            self.assertNotIn('lastFailure', diagnostics)
            self.assertEqual(diagnostics['stages']['server_list']['status'], 'passed')
            self.assertEqual(diagnostics['stages']['player_login']['status'], 'passed')
            cached = json.loads(paths['inventory'].read_text(encoding='utf-8'))
            self.assertEqual(cached['accounts']['cross-408-a']['token'], 'PRIVATE-CHANNEL-TOKEN')

    def test_resume_network_error_reports_failure_and_never_falls_back_to_password_login(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = self.fixture(pathlib.Path(tmp))
            auth_store.save_authorization(
                paths['inventory'], 'cross-408-a', 'fixture-login', 'fixture-password',
                token='PRIVATE-STALE-TOKEN', uid='PRIVATE-OPEN-ID', uname='fixture-login')
            opener = FakeOpener(urllib.error.URLError('offline'))
            result = self.run_refresh(paths, 'ni-network-1', opener)
            self.assertFalse(result['ok'])
            self.assertEqual(result['errorCode'], 'server_list_network_error')
            self.assertEqual(result['loginProvider'], 'ni')
            self.assertEqual(len(opener.requests), 1)
            self.assertEqual(opener.requests[0].full_url, SERVER_LIST_URL)
            self.assertIsNone(result.get('sessionResumed'))
            job = self.stored_job(paths, 'ni-network-1')
            self.assertEqual(job['loginProvider'], 'ni')
            self.assertEqual(job['state'], 'failed')

    def test_resume_role_binding_mismatch_is_reported_without_password_login(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = self.fixture(pathlib.Path(tmp), server_start=311185, server_end=311187)
            auth_store.save_authorization(
                paths['inventory'], 'cross-408-a', 'fixture-login', 'fixture-password',
                token='PRIVATE-STALE-TOKEN', uid='PRIVATE-OPEN-ID', uname='fixture-login')
            multi_realm = {'ret': 0, 'server': {
                'serverList': [
                    {'serverId': 311186, 'address': 'https://game-311186.invalid'},
                    {'serverId': 311187, 'address': 'https://game-311187.invalid'},
                ],
                'playerServerList': ['311186', '311187'],
            }}
            opener = FakeOpener(multi_realm)
            result = self.run_refresh(paths, 'ni-binding-1', opener)
            self.assertFalse(result['ok'])
            self.assertEqual(result['errorCode'], 'server_selection_required')
            self.assertEqual(result['serverCandidates'], [311186, 311187])
            self.assertEqual(len(opener.requests), 1)

    def test_credential_change_ignores_saved_authorization_and_runs_full_ni_login(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = self.fixture(pathlib.Path(tmp))
            auth_store.save_authorization(
                paths['inventory'], 'cross-408-a', 'fixture-login', 'old-password',
                token='PRIVATE-STALE-TOKEN', uid='PRIVATE-OPEN-ID', uname='fixture-login')
            opener = FakeOpener(BIND_OK, SDK_OK, DIRECTORY_OK, PLAYER_OK)
            result = self.run_refresh(paths, 'ni-credential-1', opener)
            self.assertTrue(result['ok'], result.get('error'))
            self.assertIs(result['sessionResumed'], False)
            self.assertEqual([request.full_url for request in opener.requests],
                             [BIND_URL, LOGIN_URL, SERVER_LIST_URL, PLAYER_LOGIN_URL])

    def test_explicit_override_legacy_wins_over_account_ni_configuration(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = self.fixture(pathlib.Path(tmp))
            legacy_calls = []

            def fake_channel_login(**kwargs):
                legacy_calls.append(kwargs['opener'])
                return {'ok': True, 'app_pst': 'legacy', 'uid': 'fixture-uid', 'uname': 'fixture-login', 'client_id': 'fixture-client'}

            opener = FakeOpener()
            with patch('channel_login.channel_login', side_effect=fake_channel_login) as channel, \
                 patch('game_session.post_player_login', return_value={
                     'ret': 0, 'playerId': 31118512345, 'token': 'legacy-game', 'wsAddress': 'wss://legacy.invalid/ws'}) as game:
                result = self.run_refresh(paths, 'legacy-override-1', opener, login_provider='legacy')
            self.assertTrue(result['ok'], result.get('error'))
            self.assertEqual(result['loginProvider'], 'legacy')
            channel.assert_called_once()
            game.assert_called_once()
            self.assertEqual(opener.requests, [])
            self.assertIs(legacy_calls[0], opener)
            self.assertEqual(len(opener.requests), 0)
            self.assertFalse(paths['inventory'].exists())
            job = self.stored_job(paths, 'legacy-override-1')
            self.assertEqual(job['loginProvider'], 'legacy')
            self.assertNotIn('sessionResumed', job)

    def test_unknown_account_login_method_fails_closed_before_any_request(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = self.fixture(pathlib.Path(tmp), login_method='authorized_resume')
            opener = FakeOpener()
            result = self.run_refresh(paths, 'ni-invalid-1', opener)
            self.assertFalse(result['ok'])
            self.assertEqual(result['errorCode'], 'login_provider_invalid')
            self.assertEqual(opener.requests, [])
            saved = json.loads(paths['accounts_file'].read_text(encoding='utf-8'))[0]
            self.assertEqual(saved['loginMaterialPath'], 'old.json')
            job = self.stored_job(paths, 'ni-invalid-1')
            self.assertEqual(job['status'], 'failed')
            self.assertEqual(job['errorCode'], 'login_provider_invalid')

    def test_unknown_explicit_login_provider_fails_closed_without_request(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = self.fixture(pathlib.Path(tmp))
            opener = FakeOpener()
            result = self.run_refresh(paths, 'ni-invalid-explicit', opener, login_provider='bogus')
            self.assertFalse(result['ok'])
            self.assertEqual(result['errorCode'], 'login_provider_invalid')
            self.assertEqual(opener.requests, [])
            self.assertFalse(paths['output_dir'].exists())
            job = self.stored_job(paths, 'ni-invalid-explicit')
            self.assertEqual(job['state'], 'failed')
            self.assertEqual(job['errorCode'], 'login_provider_invalid')
            self.assertNotIn('loginProvider', job)

    def test_missing_account_method_defaults_to_ni(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = self.fixture(pathlib.Path(tmp), login_method=None)
            opener = FakeOpener(BIND_OK, SDK_OK, DIRECTORY_OK, PLAYER_OK)
            result = self.run_refresh(paths, 'ni-default-1', opener)
            self.assertTrue(result['ok'], result.get('error'))
            self.assertEqual(result['loginProvider'], 'ni')

    def test_saved_legacy_method_still_uses_legacy_provider(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = self.fixture(pathlib.Path(tmp), login_method='legacy')
            with patch('channel_login.channel_login', return_value={
                    'ok': True, 'app_pst': 'legacy', 'uid': 'fixture-uid', 'uname': 'fixture-login', 'client_id': 'fixture-client'}) as channel, \
                 patch('game_session.post_player_login', return_value={
                     'ret': 0, 'playerId': 31118512345, 'token': 'legacy-game', 'wsAddress': 'wss://legacy.invalid/ws'}) as game:
                result = self.run_refresh(paths, 'legacy-saved-1', FakeOpener())
            self.assertTrue(result['ok'], result.get('error'))
            self.assertEqual(result['loginProvider'], 'legacy')
            channel.assert_called_once()
            game.assert_called_once()


if __name__ == '__main__':
    unittest.main()
