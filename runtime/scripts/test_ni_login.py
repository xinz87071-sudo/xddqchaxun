import base64
import json
import pathlib
import tempfile
import unittest
import urllib.error
import urllib.parse

import ni_login
import ni_login_authorization_store as auth_store
import login_providers
from game_server_discovery import ServerSelectionError
from login_diagnostics import LoginStageError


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
    """Records each Request and replays one canned response or raises it."""

    def __init__(self, *responses):
        self.responses = list(responses)
        self.requests = []

    def open(self, request, timeout=None):
        self.requests.append(request)
        if not self.responses:
            raise AssertionError('unexpected extra HTTP request')
        item = self.responses.pop(0)
        if isinstance(item, BaseException):
            raise item
        return FakeResponse(item)


def request_form(request):
    return dict(urllib.parse.parse_qsl(request.data.decode('utf-8')))


def request_json(request):
    return json.loads(request.data.decode('utf-8'))


class DeterministicRng:
    def __init__(self, digits):
        self._digits = [int(ch) for ch in digits]

    def randint(self, _a, _b):
        return self._digits.pop(0)


class NiLoginProtocolTests(unittest.TestCase):
    def test_encrypt_password_matches_ni_auth_service_layout(self):
        rng = DeterministicRng('12345678' + '90123' + '45')
        value = ni_login.encrypt_password('abcdefgh', rng=rng)
        decoded = base64.b64decode(value).decode('utf-8')
        self.assertEqual(decoded, '12345678abc90123defgh45')

    def test_full_channel_login_runs_ni_bind_then_sdk_login_without_device_form(self):
        opener = FakeOpener(
            {'code': 1, 'data': {'app_pst': 'bind-token', 'userinfo': {'login_account': 'acc-1'}}},
            {'code': 1, 'data': {'app_pst': 'login-token', 'userinfo': {'uid': 'open-1'}}},
        )
        result = ni_login.full_channel_login(
            account='acc-1', password='secret-pass', opener=opener, timeout=5)
        self.assertEqual(result['app_pst'], 'login-token')
        self.assertEqual(result['uid'], 'open-1')
        self.assertEqual(result['uname'], 'acc-1')
        self.assertEqual(result['login_account'], 'acc-1')
        self.assertEqual(len(opener.requests), 2)
        bind, login = opener.requests
        self.assertTrue(bind.full_url.startswith('https://mysdk.37.com/index.php?c=api-login&a=act_login'))
        self.assertTrue(login.full_url.startswith('https://apimyh5.37.com/index.php?c=sdk-login&a=act_login'))
        bind_form = request_form(bind)
        self.assertEqual(set(bind_form), {'login_account', 'password'})
        self.assertEqual(bind_form['login_account'], 'acc-1')
        self.assertNotIn('secret-pass', bind_form['password'])
        # NI encryptPwd: 8 random digits + first 3 chars + 5 digits + remaining + 2 digits.
        self.assertRegex(base64.b64decode(bind_form['password']).decode('utf-8'), r'^\d{8}sec\d{5}ret-pass\d{2}$')
        login_form = request_form(login)
        self.assertEqual(login_form, {'is_self': '1', 'pid': '37h5', 'ptoken': 'bind-token', 'puid': 'acc-1'})

    def test_bind_and_login_failures_are_classified_with_allowlisted_stages(self):
        cases = [
            ({'code': 110403, 'msg': 'need verify'}, 'captcha_required'),
            ({'code': 801, 'msg': 'too frequent'}, 'rejected'),
            ({'code': 301, 'msg': 'rejected'}, 'rejected'),
            ({'code': 500, 'msg': '触发防刷'}, 'risk_control'),
            ({'code': 1, 'data': {'app_pst': '', 'userinfo': {}}}, 'invalid_response'),
        ]
        for payload, expected in cases:
            with self.subTest(payload=payload):
                opener = FakeOpener(payload)
                with self.assertRaises(LoginStageError) as caught:
                    ni_login.full_channel_login(account='acc-1', password='pw', opener=opener)
                self.assertEqual(caught.exception.phase, 'channel')
                self.assertEqual(caught.exception.status, expected)
                self.assertEqual(len(opener.requests), 1)
        with self.assertRaises(LoginStageError) as caught:
            ni_login.full_channel_login(
                account='acc-1', password='pw',
                opener=FakeOpener(urllib.error.HTTPError('https://mysdk.37.com', 429, 'slow down', {}, None)))
        self.assertEqual((caught.exception.phase, caught.exception.status), ('channel', 'risk_control'))
        with self.assertRaises(LoginStageError) as caught:
            ni_login.full_channel_login(
                account='acc-1', password='pw', opener=FakeOpener(urllib.error.URLError('offline')))
        self.assertEqual((caught.exception.phase, caught.exception.status), ('channel', 'network_error'))

    def test_channel_exchange_rejection_after_bind_does_not_leak_identity(self):
        opener = FakeOpener(
            {'code': 1, 'data': {'app_pst': 'bind-token', 'userinfo': {'login_account': 'acc-1'}}},
            {'code': 9, 'msg': 'sdk-login rejected'},
        )
        with self.assertRaises(LoginStageError) as caught:
            ni_login.full_channel_login(account='acc-1', password='pw', opener=opener)
        self.assertEqual((caught.exception.phase, caught.exception.status), ('channel', 'rejected'))
        self.assertEqual(caught.exception.numeric_code, 9)
        self.assertNotIn('bind-token', str(caught.exception))

    def test_server_directory_uses_ni_endpoint_and_shape_then_selects_address(self):
        opener = FakeOpener({'ret': 0, 'server': {
            'serverList': [
                {'serverId': '311185', 'serverName': '一服', 'address': 'https://game-a.invalid/311185'},
                {'serverId': 311186, 'serverName': '二服', 'address': 'https://game-b.invalid/311186/'},
            ],
            'playerServerList': ['311185', '311186'],
        }})
        directory = ni_login.fetch_server_directory('open-1', opener=opener, timeout=5)
        self.assertEqual(directory['playerServerIds'], [311185, 311186])
        self.assertEqual(sorted(directory['servers']), [311185, 311186])
        request = opener.requests[0]
        self.assertEqual(request.full_url, 'https://login-xddq.hdnd01.com/server/list')
        self.assertEqual(request_json(request), {'openId': 'open-1', 'channelId': 31})
        self.assertEqual(ni_login.select_server(directory, preferred=311186), (311186, 'https://game-b.invalid/311186/'))
        self.assertEqual(ni_login.select_server(directory, server_range=(311185, 311185))[0], 311185)
        with self.assertRaises(ServerSelectionError) as caught:
            ni_login.select_server(directory, preferred=311999)
        self.assertEqual(caught.exception.error_code, 'server_selection_required')
        self.assertEqual(caught.exception.candidates, (311185, 311186))

    def test_server_directory_rejections_and_missing_address_fail_closed(self):
        with self.assertRaises(LoginStageError) as caught:
            ni_login.fetch_server_directory('open-1', opener=FakeOpener({'ret': 1001, 'msg': 'token expired'}))
        self.assertEqual((caught.exception.phase, caught.exception.status), ('server_list', 'rejected'))
        with self.assertRaises(LoginStageError) as caught:
            ni_login.fetch_server_directory('open-1', opener=FakeOpener({'ret': 0, 'server': {'serverList': []}}))
        self.assertEqual((caught.exception.phase, caught.exception.status), ('server_list', 'invalid_response'))
        opener = FakeOpener({'ret': 0, 'server': {
            'serverList': [{'serverId': 311185, 'address': ''}], 'playerServerList': [311185]}})
        directory = ni_login.fetch_server_directory('open-1', opener=opener)
        with self.assertRaises(LoginStageError) as caught:
            ni_login.select_server(directory, preferred=311185)
        self.assertEqual((caught.exception.phase, caught.exception.status), ('server_list', 'invalid_response'))
        with self.assertRaises(LoginStageError):
            ni_login.fetch_server_directory('', opener=opener)

    def test_player_login_posts_ni_websocket_payload_and_writes_existing_material_format(self):
        with tempfile.TemporaryDirectory() as tmp:
            opener = FakeOpener({
                'ret': 0, 'playerId': '31118512345', 'openId': 'open-1', 'nickName': '昵称',
                'token': 'game-token', 'wsAddress': 'wss://game.invalid/ws', 'createPlayer': False,
            })
            result = ni_login.player_login(
                address='https://game-a.invalid/311185', token='login-token', uid='open-1', uname='acc-1',
                region_id=408, server_id=311185, output_dir=pathlib.Path(tmp), opener=opener, timeout=5,
                client_id='fixture-client-id', now_sec=1700000000,
            )
            self.assertEqual(result['playerId'], 31118512345)
            self.assertEqual(result['serverId'], 311185)
            self.assertEqual(opener.requests[0].full_url, 'https://game-a.invalid/311185/player/login')
            body = request_json(opener.requests[0])
            self.assertEqual(body['appid'], '37h5')
            self.assertEqual(body['gameId'], 223)
            self.assertEqual(body['channelId'], 31)
            self.assertEqual(body['packageId'], '31003001')
            self.assertEqual(body['deviceplate'], 'Android')
            inner = json.loads(urllib.parse.unquote_plus(body['data']))
            self.assertEqual(inner['token'], 'login-token')
            self.assertEqual(inner['uid'], 'open-1')
            self.assertEqual(inner['uname'], 'acc-1')
            self.assertEqual(inner['clientId'], 'fixture-client-id')
            self.assertEqual(inner['time'], '1700000000')
            self.assertEqual(inner['sqGameId'], '913')
            self.assertEqual(inner['c_gameId'] if 'c_gameId' in inner else inner['c_game_id'], '23440')
            artifact = json.loads(pathlib.Path(result['loginMaterialPath']).read_text(encoding='utf-8'))
            self.assertEqual(artifact['source'], 'ni-player-login')
            self.assertEqual(artifact['results'][0]['parsed']['playerId'], '31118512345')
            self.assertEqual(artifact['results'][0]['parsed']['token'], 'game-token')
            self.assertEqual(result['loginDiagnostics']['stages']['material']['status'], 'ready')

    def test_player_login_rejects_new_role_prefix_mismatch_and_missing_openid_without_writing(self):
        cases = [
            ({'ret': 0, 'playerId': '31118512345', 'openId': 'open-1', 'token': 't', 'wsAddress': 'wss://x',
              'createPlayer': True}, 'invalid_response'),
            ({'ret': 0, 'playerId': '31118612345', 'openId': 'open-1', 'token': 't', 'wsAddress': 'wss://x',
              'createPlayer': False}, 'invalid_response'),
            ({'ret': 0, 'playerId': '31118512345', 'token': 't', 'wsAddress': 'wss://x',
              'createPlayer': False}, 'invalid_response'),
            ({'ret': 30, 'msg': 'expired'}, 'rejected'),
            ({'ret': 429, 'msg': '防刷'}, 'risk_control'),
            ({'ret': 110403, 'msg': '验证码'}, 'captcha_required'),
        ]
        for payload, expected in cases:
            with self.subTest(payload=payload), tempfile.TemporaryDirectory() as tmp:
                opener = FakeOpener(payload)
                with self.assertRaises(LoginStageError) as caught:
                    ni_login.player_login(
                        address='https://game-a.invalid', token='t', uid='u', uname='acc-1', region_id=408,
                        server_id=311185, output_dir=pathlib.Path(tmp), opener=opener, timeout=5)
                self.assertEqual(caught.exception.phase, 'player_login')
                self.assertEqual(caught.exception.status, expected)
                self.assertEqual(list(pathlib.Path(tmp).iterdir()), [])

    def test_address_must_be_http_and_transport_errors_are_network_errors(self):
        with self.assertRaises(LoginStageError) as caught:
            ni_login.player_login(
                address='file:///etc/passwd', token='t', uid='u', uname='a', region_id=1, server_id=311185,
                output_dir=pathlib.Path('.'), opener=FakeOpener())
        self.assertEqual((caught.exception.phase, caught.exception.status), ('player_login', 'invalid_response'))
        with self.assertRaises(LoginStageError) as caught:
            ni_login._request_player_login('https://game.invalid', {'data': 'x'}, opener=FakeOpener(TimeoutError('t')))
        self.assertEqual((caught.exception.phase, caught.exception.status), ('player_login', 'network_error'))


class NiAuthorizationStoreTests(unittest.TestCase):
    def test_save_load_credential_binding_and_clear(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / auth_store.FILE_NAME
            self.assertIsNone(auth_store.load_authorization(path, 'acc-1', 'login-a', 'pw-a'))
            self.assertTrue(auth_store.save_authorization(
                path, 'acc-1', 'login-a', 'pw-a', token='auth-token', uid='open-1', uname='login-a'))
            self.assertEqual(auth_store.load_authorization(path, 'acc-1', 'login-a', 'pw-a'),
                             {'token': 'auth-token', 'uid': 'open-1', 'uname': 'login-a'})
            # Credential change invalidates the entry without claiming an auth failure.
            self.assertIsNone(auth_store.load_authorization(path, 'acc-1', 'login-a', 'pw-b'))
            self.assertIsNone(auth_store.load_authorization(path, 'acc-1', 'login-b', 'pw-a'))
            self.assertFalse(auth_store.save_authorization(
                path, 'acc-1', 'login-a', 'pw-a', token='', uid='open-1', uname='login-a'))
            saved_text = path.read_text(encoding='utf-8')
            self.assertIn('auth-token', saved_text)
            self.assertTrue(auth_store.clear_authorization(path, 'acc-1'))
            self.assertIsNone(auth_store.load_authorization(path, 'acc-1', 'login-a', 'pw-a'))

    def test_invalid_store_is_reported_not_silently_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / auth_store.FILE_NAME
            path.write_text('{broken', encoding='utf-8')
            with self.assertRaises(auth_store.NiAuthorizationStoreError):
                auth_store.load_authorization(path, 'acc-1', 'login-a', 'pw-a')
            with self.assertRaises(auth_store.NiAuthorizationStoreError):
                auth_store.save_authorization(path, 'acc-1', 'login-a', 'pw-a', token='t', uid='u', uname='n')
            self.assertEqual(path.read_text(encoding='utf-8'), '{broken')


class LoginProviderSelectionTests(unittest.TestCase):
    def test_resolution_order_and_fail_closed_unknown_values(self):
        self.assertEqual(login_providers.resolve_login_provider(), 'ni')
        self.assertEqual(login_providers.resolve_login_provider(None, ''), 'ni')
        self.assertEqual(login_providers.resolve_login_provider(None, 'ni'), 'ni')
        self.assertEqual(login_providers.resolve_login_provider('legacy', 'ni'), 'legacy')
        self.assertEqual(login_providers.resolve_login_provider(' NI ', None), 'ni')
        for bad in ('authorized_resume', 'ni2', 'legacy PRIVATE', ['ni']):
            with self.subTest(bad=bad), self.assertRaises(login_providers.LoginProviderConfigError):
                login_providers.resolve_login_provider(None, bad)


if __name__ == '__main__':
    unittest.main()
