import argparse
import asyncio
import json
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import AsyncMock, patch


SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import direct_holyland_union_list_ws as holy  # noqa: E402


class FakeWebSocket:
    def __init__(self):
        self.sent = []
        self.closed = False

    async def send(self, payload):
        self.sent.append(payload)

    async def recv(self):
        return holy.base.build_packet(holy.base.R_PLAYER_LOGIN, 1, holy.base.enc_int(1, 0))

    async def close(self):
        self.closed = True


class DirectHolylandLoginSourceTests(unittest.TestCase):
    def setUp(self):
        holy.clear_login_material_cache()

    def tearDown(self):
        holy.clear_login_material_cache()

    def test_business_reconnect_pins_authenticated_material_and_never_resolves_or_refreshes(self):
        args = holy.build_arg_parser().parse_args(['--account-id', 'acct-1', '--no-send-ping'])
        args.async_login_refresh = True
        args.force_account_login_refresh = True
        args._authenticated_login_material = {
            'playerId': 123456, 'token': 'original-fixture-token',
            'wsAddress': 'wss://original.fixture.invalid/ws',
        }
        args._existing_login_material_payload = {
            'playerId': 999999, 'token': 'newer-fixture-token',
            'wsAddress': 'wss://newer.fixture.invalid/ws',
        }
        socket = FakeWebSocket()
        with patch.object(holy, 'websocket_proxy', return_value=None), patch.object(
            holy, 'resolve_login_json', side_effect=AssertionError('must not resolve/refresh'),
        ) as resolve, patch.object(holy.base, 'load_login_material') as load, patch.object(
            holy.refresh_login_material_from_credentials, 'refresh_account_login_material',
        ) as refresh, patch.object(
            holy.base.websockets, 'connect', new=AsyncMock(return_value=socket),
        ) as connect:
            result = asyncio.run(holy.ws_connect_and_login(args, reuse_authenticated_material=True))
        self.assertEqual(result[1], 123456)
        self.assertEqual(result[2], 'wss://original.fixture.invalid/ws')
        self.assertIn(b'original-fixture-token', socket.sent[0])
        self.assertNotIn(b'newer-fixture-token', socket.sent[0])
        self.assertEqual(connect.call_args.args[0], result[2])
        self.assertEqual(args._login_diagnostics['stages']['wss_login']['code'], 0)
        resolve.assert_not_called()
        load.assert_not_called()
        refresh.assert_not_called()

    def test_business_reconnect_without_authenticated_material_fails_before_connect(self):
        args = holy.build_arg_parser().parse_args(['--account-id', 'acct-1'])
        with patch.object(holy, 'websocket_proxy', return_value=None), patch.object(
            holy, 'resolve_login_json', side_effect=AssertionError('must not resolve'),
        ), patch.object(holy.base.websockets, 'connect') as connect:
            with self.assertRaises(holy.LoginStageError) as caught:
                asyncio.run(holy.ws_connect_and_login(args, reuse_authenticated_material=True))
        self.assertEqual(caught.exception.phase, 'material')
        connect.assert_not_called()

    def test_login_source_is_required_and_mutually_exclusive(self):
        parser = holy.build_arg_parser()
        with self.assertRaises(SystemExit):
            parser.parse_args([])
        with tempfile.NamedTemporaryFile(suffix='.json') as handle:
            with self.assertRaises(SystemExit):
                parser.parse_args(['--account-id', 'acct', '--login-json', handle.name])

    def test_compat_login_json_source_does_not_refresh(self):
        with tempfile.NamedTemporaryFile(suffix='.json') as handle:
            args = holy.build_arg_parser().parse_args(['--login-json', handle.name])
            with patch.object(
                holy.refresh_login_material_from_credentials,
                'refresh_account_login_material',
            ) as refresh:
                path = holy.resolve_login_json(args)
            self.assertEqual(path, pathlib.Path(handle.name))
            refresh.assert_not_called()

    def test_batch_existing_runtime_json_source_never_calls_refresher(self):
        with tempfile.TemporaryDirectory() as tmp:
            accounts_file = pathlib.Path(tmp) / 'cross_accounts.local.json'
            login_path = pathlib.Path(tmp) / 'login_materials' / 'existing.secrets.json'
            args = holy.build_arg_parser().parse_args([
                '--account-id', 'acct-1',
                '--accounts-file', str(accounts_file),
            ])
            args.existing_login_json_only = True
            args.strict_batch_runtime = True

            with patch.object(
                holy.jiuyou_existing_login_json,
                'resolve_existing_login_material_data',
                return_value=(login_path, {
                    'playerId': 123456,
                    'token': 'fixture-token',
                    'wsAddress': 'wss://fixture.invalid/ws',
                }),
            ) as resolve, patch.object(
                holy.refresh_login_material_from_credentials,
                'refresh_account_login_material',
            ) as refresh:
                resolved = holy.resolve_login_json(args)

            self.assertEqual(resolved, login_path)
            resolve.assert_called_once_with(
                'acct-1', accounts_file=accounts_file,
            )
            self.assertEqual(args._existing_login_material_payload['playerId'], 123456)
            refresh.assert_not_called()

    def test_batch_existing_runtime_json_validation_failure_never_falls_back(self):
        args = holy.build_arg_parser().parse_args(['--account-id', 'acct-1'])
        args.existing_login_json_only = True
        with patch.object(
            holy.jiuyou_existing_login_json,
            'resolve_existing_login_material_data',
            side_effect=RuntimeError('local validation failed'),
        ), patch.object(
            holy.refresh_login_material_from_credentials,
            'refresh_account_login_material',
        ) as refresh:
            with self.assertRaisesRegex(RuntimeError, 'local validation failed'):
                holy.resolve_login_json(args)
        refresh.assert_not_called()

    def test_batch_wss_uses_bound_payload_not_legacy_material_loader(self):
        args = holy.build_arg_parser().parse_args([
            '--account-id', 'acct-1', '--no-send-ping',
        ])
        args.existing_login_json_only = True
        login_path = pathlib.Path('fixture-login.secrets.json')
        sockets = []

        def fake_connect(*_args, **_kwargs):
            socket = FakeWebSocket()
            sockets.append(socket)

            async def ready():
                return socket

            return ready()

        payload = {
            'playerId': 123456,
            'token': 'fixture-bound-token',
            'wsAddress': 'wss://fixture.invalid/ws',
            'openId': '',
            'nickName': '',
            'roleId': None,
            'realmsId': None,
        }
        with patch.object(
            holy.jiuyou_existing_login_json,
            'resolve_existing_login_material_data',
            return_value=(login_path, payload),
        ), patch.object(holy.base, 'load_login_material') as legacy_loader, patch.object(
            holy, 'websocket_proxy', return_value=None,
        ), patch.object(
            holy.base.websockets, 'connect', side_effect=fake_connect,
        ):
            result = asyncio.run(holy.ws_connect_and_login(args))
        asyncio.run(result[0].close())

        self.assertEqual(result[1], 123456)
        self.assertEqual(result[2], 'wss://fixture.invalid/ws')
        self.assertEqual(len(sockets), 1)
        legacy_loader.assert_not_called()

    def test_wss_login_no_response_raises_credential_free_typed_failure(self):
        args = holy.build_arg_parser().parse_args(['--account-id', 'acct-1', '--no-send-ping'])
        socket = FakeWebSocket()
        material = {
            'playerId': 123456,
            'token': 'SECRET-FIXTURE-token-marker',
            'wsAddress': 'wss://fixture.invalid/SECRET-FIXTURE-url-marker',
        }

        async def no_login_response(*_args):
            return None, None, [(999999, 123456, 12)]

        with patch.object(holy, 'websocket_proxy', return_value=None), patch.object(
            holy, 'resolve_login_json', return_value=pathlib.Path('fixture-login.json'),
        ), patch.object(
            holy.base, 'load_login_material', return_value=material,
        ), patch.object(
            holy.base.websockets, 'connect', new=AsyncMock(return_value=socket),
        ), patch.object(
            holy.base, 'recv_until', side_effect=no_login_response,
        ):
            with self.assertRaises(holy.WebSocketLoginError) as caught:
                asyncio.run(holy.ws_connect_and_login(args))

        self.assertEqual(caught.exception.reason, 'login_no_response')
        self.assertIsNone(caught.exception.numeric_ret)
        self.assertNotIn('seen', str(caught.exception).lower())
        self.assertNotIn('SECRET-FIXTURE', str(caught.exception))
        self.assertTrue(socket.closed)

    def test_wss_login_ret30_is_typed_session_expiry_but_other_ret_is_not(self):
        for ret, expected_reason in ((30, 'session_expired'), (7, 'login_rejected')):
            with self.subTest(ret=ret):
                args = holy.build_arg_parser().parse_args(['--account-id', 'acct-1', '--no-send-ping'])
                socket = FakeWebSocket()
                material = {
                    'playerId': 123456,
                    'token': 'fixture-token',
                    'wsAddress': 'wss://fixture.invalid/ws',
                }

                async def rejected_response(*_args):
                    return holy.base.R_PLAYER_LOGIN, holy.base.enc_int(1, ret), []

                with patch.object(holy, 'websocket_proxy', return_value=None), patch.object(
                    holy, 'resolve_login_json', return_value=pathlib.Path('fixture-login.json'),
                ), patch.object(
                    holy.base, 'load_login_material', return_value=material,
                ), patch.object(
                    holy.base.websockets, 'connect', new=AsyncMock(return_value=socket),
                ), patch.object(
                    holy.base, 'recv_until', side_effect=rejected_response,
                ):
                    with self.assertRaises(holy.WebSocketLoginError) as caught:
                        asyncio.run(holy.ws_connect_and_login(args))

                self.assertEqual(caught.exception.reason, expected_reason)
                self.assertEqual(caught.exception.numeric_ret, ret)
                self.assertEqual(('ret=30' in str(caught.exception)), ret == 30)
                self.assertTrue(socket.closed)

    def test_account_source_forces_no_mumu_and_passes_overrides(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            login_path = root / 'fresh.secrets.json'
            login_path.write_text(json.dumps({'results': []}), encoding='utf-8')
            args = holy.build_arg_parser().parse_args([
                '--account-id', 'acct-1',
                '--accounts-file', str(root / 'accounts.json'),
                '--private-csv', str(root / 'private.csv'),
                '--context-json', str(root / 'context.json'),
                '--device-profiles-json', str(root / 'profiles.json'),
                '--output-dir', str(root / 'login-materials'),
                '--jobs-dir', str(root / 'jobs'),
                '--server-id', '311234',
                '--max-probe', '7',
                '--no-probe',
                '--sdk-timeout', '4.5',
            ])
            with patch.object(
                holy.refresh_login_material_from_credentials,
                'refresh_account_login_material',
                return_value={'ok': True, 'loginMaterialPath': str(login_path)},
            ) as refresh:
                resolved = holy.resolve_login_json(args)
            self.assertEqual(resolved, login_path)
            kwargs = refresh.call_args.kwargs
            self.assertFalse(kwargs['allow_mumu_context'])
            self.assertEqual(kwargs['explicit_server_id'], 311234)
            self.assertFalse(kwargs['probe_range'])
            self.assertEqual(kwargs['max_probe'], 7)
            self.assertEqual(kwargs['timeout'], 4.5)
            self.assertFalse(kwargs['strict_batch_runtime'])
            self.assertEqual(kwargs['accounts_file'], root / 'accounts.json')

    def test_strict_batch_runtime_reaches_refresher_and_has_a_separate_cache_key(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            login_path = root / 'fresh.secrets.json'
            login_path.write_text(json.dumps({'results': []}), encoding='utf-8')
            args = holy.build_arg_parser().parse_args(['--account-id', 'acct-1'])

            with patch.object(
                holy.refresh_login_material_from_credentials,
                'refresh_account_login_material',
                return_value={'ok': True, 'loginMaterialPath': str(login_path)},
            ) as refresh:
                holy.resolve_login_json(args)
                args.strict_batch_runtime = True
                holy.resolve_login_json(args)

            self.assertEqual(refresh.call_count, 2)
            self.assertFalse(refresh.call_args_list[0].kwargs['strict_batch_runtime'])
            self.assertTrue(refresh.call_args_list[1].kwargs['strict_batch_runtime'])

    def test_one_shot_recovery_forces_fresh_account_login_instead_of_cached_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            stale_path = root / 'stale.secrets.json'
            fresh_path = root / 'fresh.secrets.json'
            stale_path.write_text('{}', encoding='utf-8')
            fresh_path.write_text('{}', encoding='utf-8')
            args = holy.build_arg_parser().parse_args(['--account-id', 'acct-1'])
            args.strict_batch_runtime = True
            args.force_account_login_refresh = True
            key = holy._login_source_key(args, 'acct-1', '')
            holy._LOGIN_PATH_CACHE[key] = stale_path

            with patch.object(
                holy.refresh_login_material_from_credentials,
                'refresh_account_login_material',
                return_value={'ok': True, 'loginMaterialPath': str(fresh_path)},
            ) as refresh:
                resolved = holy.resolve_login_json(args)
                self.assertFalse(args.force_account_login_refresh)
                reconnected = holy.resolve_login_json(args)

            self.assertEqual(resolved, fresh_path)
            self.assertEqual(reconnected, fresh_path)
            refresh.assert_called_once()
            self.assertTrue(refresh.call_args.kwargs['strict_batch_runtime'])

    def test_account_source_is_cached_for_wss_reconnects(self):
        with tempfile.TemporaryDirectory() as tmp:
            login_path = pathlib.Path(tmp) / 'fresh.secrets.json'
            login_path.write_text(json.dumps({'results': []}), encoding='utf-8')
            args = holy.build_arg_parser().parse_args([
                '--account-id', 'acct-1',
                '--no-send-ping',
            ])
            sockets = []

            def fake_connect(*_args, **_kwargs):
                socket = FakeWebSocket()
                sockets.append(socket)

                async def ready():
                    return socket

                return ready()

            with patch.object(
                holy.refresh_login_material_from_credentials,
                'refresh_account_login_material',
                return_value={'ok': True, 'loginMaterialPath': str(login_path)},
            ) as refresh, patch.object(
                holy.base,
                'load_login_material',
                return_value={
                    'playerId': 1,
                    'token': 'in-memory-test-token',
                    'wsAddress': 'wss://example.invalid/ws',
                },
            ), patch.object(
                holy, 'websocket_proxy', return_value=None,
            ), patch.object(holy.base.websockets, 'connect', side_effect=fake_connect):
                first = asyncio.run(holy.ws_connect_and_login(args))
                second = asyncio.run(holy.ws_connect_and_login(args))
                asyncio.run(first[0].close())
                asyncio.run(second[0].close())

            self.assertEqual(refresh.call_count, 1)
            self.assertEqual(len(sockets), 2)

    def test_refresh_error_is_redacted(self):
        args = holy.build_arg_parser().parse_args(['--account-id', 'acct-1'])
        with patch.object(
            holy.refresh_login_material_from_credentials,
            'refresh_account_login_material',
            return_value={
                'ok': False,
                'error': 'token=private-token app_pst=private-sdk-value',
            },
        ):
            with self.assertRaises(RuntimeError) as ctx:
                holy.resolve_login_json(args)
        message = str(ctx.exception)
        self.assertNotIn('private-token', message)
        self.assertNotIn('private-sdk-value', message)
        self.assertIn('***', message)

    def test_shared_argument_helper_accepts_existing_login_json_option(self):
        parser = argparse.ArgumentParser()
        parser.add_argument('--login-json', required=True)
        holy.add_login_source_arguments(parser)
        args = parser.parse_args(['--account-id', 'acct-1'])
        self.assertEqual(args.account_id, 'acct-1')
        self.assertEqual(args.login_json, '')


if __name__ == '__main__':
    unittest.main()
