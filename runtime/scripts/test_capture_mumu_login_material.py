import json
import unittest
from login_diagnostics import LoginStageError

from capture_mumu_login_material import (
    CAPTURE_STEPS,
    build_adb_shell_args,
    build_login_request,
    extract_server_id,
    format_progress_line,
    normalize_login_response,
    redact,
)


class CaptureLoginMaterialTests(unittest.TestCase):
    def test_build_login_request_keeps_required_sdk_fields(self):
        request = build_login_request(
            app_pst='sdk-token',
            uid='1',
            uname='user',
            client_id='cid',
            android_id='aid',
            model='MuMu',
            package_id='35003001',
        )

        self.assertEqual(request['channelId'], 31)
        self.assertEqual(request['packageId'], '35003001')
        self.assertIn('%7B', request['data'])

    def test_normalized_login_material_is_redacted_for_diagnostics(self):
        parsed = normalize_login_response({
            'ret': 0,
            'playerId': 3111851,
            'token': 'private-token',
            'wsAddress': 'wss://example/ws',
            'nickName': '角色',
        })

        self.assertEqual(parsed['token'], 'private-token')
        self.assertNotIn('private-token', redact(parsed))

    def test_incomplete_login_response_is_rejected(self):
        with self.assertRaisesRegex(LoginStageError, '完整登录材料'):
            normalize_login_response({'ret': 0, 'playerId': 3111851, 'token': 'private-token'})

    def test_redact_handles_nested_lists(self):
        diagnostic = redact({'results': [{'token': 'private-token'}]})

        self.assertNotIn('private-token', diagnostic)
        self.assertEqual(json.loads(diagnostic), {'results': [{'token': '***'}]})

    def test_adb_shell_keeps_a_spaced_command_as_one_argument(self):
        args = build_adb_shell_args('127.0.0.1:16384', 'logcat -d -v time -t 500')

        self.assertEqual(args[-2:], ['shell', 'logcat -d -v time -t 500'])

    def test_progress_line_is_machine_readable_and_secret_safe(self):
        line = format_progress_line(3, len(CAPTURE_STEPS), '读取 SDK 缓存 token=private-token')

        self.assertTrue(line.startswith('__XDDQ_PROGRESS__ '))
        payload = json.loads(line.split(' ', 1)[1])
        self.assertEqual(payload['current'], 3)
        self.assertEqual(payload['total'], len(CAPTURE_STEPS))
        self.assertEqual(payload['percent'], round(3 * 100 / len(CAPTURE_STEPS)))
        self.assertIn('token=***', payload['message'])
        self.assertNotIn('private-token', line)

    def test_extract_server_id_keeps_seven_digit_game_server(self):
        self.assertEqual(
            extract_server_id('', {'lastServerId': '{"lastServerId":3105596}'}),
            3105596,
        )
        self.assertEqual(
            extract_server_id('{"serverId":3105596}', {}),
            3105596,
        )


if __name__ == '__main__':
    unittest.main()
