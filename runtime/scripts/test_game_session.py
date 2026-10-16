import json
import pathlib
import tempfile
import unittest
from login_diagnostics import LoginStageError
from unittest.mock import patch

from game_session import (
    build_login_artifact,
    build_player_login_payload,
    normalize_player_login_response,
    refresh_game_session,
    write_login_material,
)


class GameSessionTests(unittest.TestCase):
    def test_build_player_login_payload_contains_sdk_and_device_fields(self):
        payload = build_player_login_payload(
            app_pst='sdk-token',
            uid='uid-1',
            uname='acct',
            client_id='client-1',
            android_id='android-1',
            model='MuMu',
            package_id='35003001',
        )

        self.assertEqual(payload['channelId'], 31)
        self.assertEqual(payload['packageId'], '35003001')
        self.assertEqual(payload['deviceId'], 'MuMu-android-1')
        decoded = json.loads(__import__('urllib.parse').parse.unquote(payload['data']))
        self.assertEqual(decoded['token'], 'sdk-token')
        self.assertEqual(decoded['uid'], 'uid-1')
        self.assertEqual(decoded['clientId'], 'client-1')

    def test_normalize_player_login_response_requires_game_session_fields(self):
        parsed = normalize_player_login_response({
            'ret': 0,
            'playerId': 3111907704,
            'token': 'game-token',
            'wsAddress': 'wss://example/ws',
            'openId': 'open-id',
        })

        self.assertEqual(parsed['playerId'], 3111907704)
        self.assertEqual(parsed['token'], 'game-token')
        self.assertEqual(parsed['wsAddress'], 'wss://example/ws')
        with self.assertRaisesRegex(LoginStageError, '完整登录材料'):
            normalize_player_login_response({'ret': 0, 'playerId': 1, 'token': 'x'})

    def test_refresh_game_session_posts_player_login_and_writes_reusable_material(self):
        with tempfile.TemporaryDirectory() as tmp:
            output_dir = pathlib.Path(tmp)

            def fake_post(server_id, payload, timeout=15):
                self.assertEqual(server_id, 311190)
                self.assertIn('data', payload)
                return {
                    'ret': 0,
                    'playerId': 3111907704,
                    'token': 'game-token',
                    'wsAddress': 'wss://example/ws',
                }

            with patch('game_session.post_player_login', side_effect=fake_post):
                result = refresh_game_session(
                    region_id=408,
                    server_id=311190,
                    app_pst='sdk-token',
                    uid='uid-1',
                    uname='acct',
                    client_id='client-1',
                    android_id='android-1',
                    model='MuMu',
                    output_dir=output_dir,
                )

            data = json.loads(pathlib.Path(result['loginMaterialPath']).read_text(encoding='utf-8'))
            self.assertEqual(data['source'], 'sdk-player-login')
            self.assertEqual(data['regionId'], 408)
            self.assertEqual(data['serverId'], 311190)
            self.assertEqual(data['results'][0]['parsed']['token'], 'game-token')

    def test_write_login_material_uses_player_id_in_filename(self):
        with tempfile.TemporaryDirectory() as tmp:
            artifact = build_login_artifact(
                region_id=408,
                server_id=311190,
                parsed={'ret': 0, 'playerId': 3111907704, 'token': 'x', 'wsAddress': 'wss://x'},
                source='test',
            )

            path = write_login_material(artifact, pathlib.Path(tmp), stamp='20260726_140000')

            self.assertTrue(path.name.startswith('408-3111907704-20260726_140000'))
            self.assertEqual(json.loads(path.read_text(encoding='utf-8'))['source'], 'test')


if __name__ == '__main__':
    unittest.main()
