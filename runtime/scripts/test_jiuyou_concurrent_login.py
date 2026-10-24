import argparse
import asyncio
import csv
import json
import os
import pathlib
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch


SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import direct_holyland_union_list_ws as holy  # noqa: E402
import refresh_login_material_from_credentials as refresh  # noqa: E402


def holy_args(
    account_id: str = 'fixture-account',
    *,
    async_refresh: bool = True,
    cancel_event: threading.Event | None = None,
    account_library_lock: object | None = None,
) -> argparse.Namespace:
    return argparse.Namespace(
        account_id=account_id,
        login_json='',
        token='',
        accounts_file='unused-fixture-accounts.json',
        private_csv='unused-fixture-accounts.csv',
        context_json='unused-fixture-context.json',
        device_profiles_json='unused-fixture-device-profiles.json',
        output_dir='unused-fixture-output',
        jobs_dir='unused-fixture-jobs',
        network_profiles_json='unused-fixture-network-profiles.json',
        network_profile_id='',
        server_id=0,
        max_probe=1,
        no_probe=True,
        sdk_timeout=1,
        async_login_refresh=async_refresh,
        login_cancel_event=cancel_event or threading.Event(),
        account_library_lock=account_library_lock,
        login_player_id=1,
        ws_url='',
        language=0,
        login_timeout=1,
        send_ping=False,
        ping_wait=0,
    )


class LoginSuccessWebSocket:
    def __init__(self):
        self.close_calls = 0

    async def send(self, _payload):
        return None

    async def recv(self):
        return holy.base.build_packet(
            holy.base.R_PLAYER_LOGIN,
            1,
            holy.base.enc_int(1, 0),
        )

    async def close(self):
        self.close_calls += 1


class BlockingRecvWebSocket:
    def __init__(self):
        self.recv_started = asyncio.Event()
        self.close_calls = 0

    async def send(self, _payload):
        return None

    async def recv(self):
        self.recv_started.set()
        await asyncio.Event().wait()

    async def close(self):
        self.close_calls += 1


class FixtureTransport:
    uses_proxy = False
    opener = None

    @staticmethod
    def redacted_meta():
        return {'type': 'fixture-direct'}


class JiuyouConcurrentLoginTests(unittest.TestCase):
    def test_blocking_refresh_runs_off_loop_and_two_refresh_threads_overlap(self):
        active_lock = threading.Lock()
        active_threads = 0
        peak_active_threads = 0
        both_started = threading.Event()
        release_refresh = threading.Event()
        rendezvous = threading.Barrier(2)
        sockets: list[LoginSuccessWebSocket] = []

        def blocking_resolve(args):
            nonlocal active_threads, peak_active_threads
            with active_lock:
                active_threads += 1
                peak_active_threads = max(peak_active_threads, active_threads)
            try:
                rendezvous.wait(timeout=4)
                both_started.set()
                if not release_refresh.wait(timeout=4):
                    raise TimeoutError('fixture refresh gate timed out')
                return pathlib.Path(f'{args.account_id}.fixture.json')
            finally:
                with active_lock:
                    active_threads -= 1

        async def exercise():
            heartbeat_ticks = 0

            async def connect(_url, **_kwargs):
                socket = LoginSuccessWebSocket()
                sockets.append(socket)
                return socket

            with patch.object(holy, 'websocket_proxy', return_value=None), \
                 patch.object(holy, 'resolve_login_json', side_effect=blocking_resolve), \
                 patch.object(holy.base, 'load_login_material', return_value={
                     'playerId': 1,
                     'token': 'fixture-ws-token',
                     'wsAddress': 'wss://fixture.invalid/ws',
                 }), \
                 patch.object(holy.base.websockets, 'connect', side_effect=connect):
                tasks = [
                    asyncio.create_task(holy.ws_connect_and_login(holy_args(f'fixture-{index}')))
                    for index in range(2)
                ]
                try:
                    self.assertTrue(await asyncio.wait_for(asyncio.to_thread(both_started.wait, 4), timeout=5))
                    for _ in range(10):
                        heartbeat_ticks += 1
                        await asyncio.sleep(0.01)
                finally:
                    release_refresh.set()

                results = await asyncio.gather(*tasks, return_exceptions=True)
                self.assertTrue(all(not isinstance(result, BaseException) for result in results), results)
                for result in results:
                    await result[0].close()
            return heartbeat_ticks

        heartbeat_ticks = asyncio.run(exercise())
        self.assertGreaterEqual(heartbeat_ticks, 5)
        self.assertGreaterEqual(peak_active_threads, 2)
        self.assertEqual(len(sockets), 2)
        self.assertTrue(all(socket.close_calls == 1 for socket in sockets))

    def test_cancel_waits_for_refresh_thread_and_never_opens_websocket(self):
        refresh_started = threading.Event()
        release_refresh = threading.Event()
        refresh_exited = threading.Event()
        cancel_event = threading.Event()
        account_library_lock = threading.RLock()
        sockets = []

        def blocking_resolve(_args):
            refresh_started.set()
            try:
                if not release_refresh.wait(timeout=4):
                    raise TimeoutError('fixture refresh gate timed out')
                return pathlib.Path('cancelled-fixture.json')
            finally:
                refresh_exited.set()

        async def exercise():
            async def connect(_url, **_kwargs):
                socket = LoginSuccessWebSocket()
                sockets.append(socket)
                return socket

            with patch.object(holy, 'websocket_proxy', return_value=None), \
                 patch.object(holy, 'resolve_login_json', side_effect=blocking_resolve), \
                 patch.object(holy.base, 'load_login_material', return_value={
                     'playerId': 1,
                     'token': 'fixture-ws-token',
                     'wsAddress': 'wss://fixture.invalid/ws',
                 }), \
                 patch.object(holy.base.websockets, 'connect', side_effect=connect):
                task = asyncio.create_task(holy.ws_connect_and_login(
                    holy_args(
                        async_refresh=True,
                        cancel_event=cancel_event,
                        account_library_lock=account_library_lock,
                    )
                ))
                self.assertTrue(await asyncio.wait_for(asyncio.to_thread(refresh_started.wait, 4), timeout=5))
                task.cancel()
                await asyncio.sleep(0.05)
                was_waiting_for_thread = not task.done()
                connect_calls_before_release = len(sockets)
                release_refresh.set()
                with self.assertRaises(asyncio.CancelledError):
                    await asyncio.wait_for(task, timeout=4)
            return was_waiting_for_thread, connect_calls_before_release

        waiting, connect_calls = asyncio.run(exercise())
        self.assertTrue(cancel_event.is_set())
        self.assertTrue(waiting, 'async cancellation must drain the in-flight refresh thread')
        self.assertTrue(refresh_exited.is_set())
        self.assertEqual(connect_calls, 0)
        self.assertEqual(sockets, [])

    def test_cancelled_login_receive_closes_new_socket_once(self):
        args = holy_args(async_refresh=False)

        async def exercise():
            socket = BlockingRecvWebSocket()

            async def connect(_url, **_kwargs):
                return socket

            with patch.object(holy, 'websocket_proxy', return_value=None), \
                 patch.object(holy, 'resolve_login_json', return_value=pathlib.Path('fixture.json')), \
                 patch.object(holy.base, 'load_login_material', return_value={
                     'playerId': 1,
                     'token': 'fixture-ws-token',
                     'wsAddress': 'wss://fixture.invalid/ws',
                 }), \
                 patch.object(holy.base.websockets, 'connect', side_effect=connect):
                task = asyncio.create_task(holy.ws_connect_and_login(args))
                await asyncio.wait_for(socket.recv_started.wait(), timeout=2)
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await asyncio.wait_for(task, timeout=2)
            return socket

        socket = asyncio.run(exercise())
        self.assertEqual(socket.close_calls, 1)

    def test_cancel_during_sdk_success_or_failure_preserves_library_bytes_and_skips_probe(self):
        for sdk_outcome in ('success', 'failure'):
            with self.subTest(sdk_outcome=sdk_outcome), tempfile.TemporaryDirectory() as temp_dir:
                root = pathlib.Path(temp_dir)
                accounts_file = root / 'accounts.json'
                private_csv = root / 'private.csv'
                context_file = root / 'context.json'
                device_profiles_file = root / 'device-profiles.json'
                network_profiles_file = root / 'network-profiles.json'
                jobs_dir = root / 'jobs'
                regions_file = root / 'regions.json'

                account_id = 'fixture-cancel-account'
                profile_id = 'fixture-cancel-device'
                accounts_file.write_text(json.dumps([{
                    'id': account_id,
                    'label': 'fixture cancel account',
                    'regionId': 408,
                    'serverId': 311181,
                    'serverStart': 311181,
                    'serverEnd': 311181,
                    'serverRange': '311181-311181',
                    'tokenStatus': 'expired',
                    'lastError': 'fixture-old-error',
                    'loginMaterialPath': 'old-fixture-material.json',
                    'fixtureMetadata': 'must-remain-byte-for-byte',
                }], ensure_ascii=False, indent=2), encoding='utf-8')
                context_file.write_text('{}', encoding='utf-8')
                network_profiles_file.write_text('{}', encoding='utf-8')
                regions_file.write_text('[]', encoding='utf-8')
                device_profiles_file.write_text(json.dumps({
                    'version': 1,
                    'profiles': {profile_id: {
                        'client_id': 'fixture-cancel-client',
                        'android_id': 'fixture-cancel-android',
                        'ue_androidid': 'fixture-cancel-android',
                    }},
                }), encoding='utf-8')
                self._write_private_csv(private_csv, [{
                    'account_id': account_id,
                    'region_id': '408',
                    'cross_server_name': 'fixture-cancel-cross-server',
                    'server_range': '311181-311181',
                    'account': 'fixture-cancel-login',
                    'password': 'fixture-cancel-password',
                    'device_profile_id': profile_id,
                    'top_n': '3',
                    'login_material_path': 'old-fixture-material.json',
                    'player_id': '31118112345',
                    'token_status': 'expired',
                    'last_verified_at': 'fixture-old-verified-at',
                    'note': 'fixture-old-note',
                }])

                original_accounts = accounts_file.read_bytes()
                original_private_csv = private_csv.read_bytes()
                sdk_started = threading.Event()
                release_sdk = threading.Event()
                cancel_event = threading.Event()

                def blocked_sdk(**_kwargs):
                    sdk_started.set()
                    if not release_sdk.wait(timeout=4):
                        raise TimeoutError('fixture SDK gate timed out')
                    if sdk_outcome == 'failure':
                        raise RuntimeError('fixture SDK failure')
                    return {
                        'ok': True,
                        'app_pst': 'fixture-sdk-session',
                        'uid': 'fixture-cancel-user',
                        'uname': 'fixture-cancel-login',
                        'client_id': 'fixture-cancel-client',
                    }

                real_write_private_rows = refresh.write_private_rows

                def write_private_rows_fixture_only(rows, csv_path):
                    return real_write_private_rows(rows, csv_path, regions_file=regions_file)

                with patch.dict(os.environ, {'XDDQ_PRIVATE_CSV_AUTHORITATIVE': '1'}), \
                     patch.object(refresh.channel_login, 'channel_login', side_effect=blocked_sdk), \
                     patch.object(refresh.game_session, 'post_player_login') as player_login, \
                     patch.object(refresh, 'player_login_probe') as player_probe, \
                     patch.object(refresh, 'write_private_rows', side_effect=write_private_rows_fixture_only), \
                     patch.object(refresh.network_transport, 'build_transport', return_value=FixtureTransport()):
                    with ThreadPoolExecutor(max_workers=1) as executor:
                        future = executor.submit(
                            refresh.refresh_account_login_material,
                            account_id,
                            accounts_file=accounts_file,
                            private_csv=private_csv,
                            context_path=context_file,
                            device_profiles_path=device_profiles_file,
                            network_profiles_path=network_profiles_file,
                            output_dir=root / 'output',
                            jobs_dir=jobs_dir,
                            allow_mumu_context=False,
                            explicit_server_id=311181,
                            probe_range=False,
                            timeout=1,
                            job_id=f'fixture-cancel-{sdk_outcome}',
                            account_library_lock=threading.RLock(),
                            cancel_event=cancel_event,
                        )
                        self.assertTrue(sdk_started.wait(timeout=3))
                        # Cancellation is already visible before either a successful
                        # SDK result or its failure is allowed back into the refresher.
                        cancel_event.set()
                        release_sdk.set()
                        result = future.result(timeout=6)

                    player_probe.assert_not_called()
                    player_login.assert_not_called()

                self.assertFalse(result['ok'])
                self.assertEqual(accounts_file.read_bytes(), original_accounts)
                self.assertEqual(private_csv.read_bytes(), original_private_csv)

    @staticmethod
    def _write_private_csv(path: pathlib.Path, rows: list[dict[str, str]]) -> None:
        with path.open('w', encoding='utf-8', newline='') as handle:
            writer = csv.DictWriter(handle, fieldnames=refresh.PRIVATE_ACCOUNT_HEADER)
            writer.writeheader()
            for row in rows:
                writer.writerow({key: row.get(key, '') for key in refresh.PRIVATE_ACCOUNT_HEADER})

    def test_parallel_refreshes_merge_runtime_metadata_and_private_csv_rows(self):
        account_ids = [f'fixture-account-{index}' for index in range(3)]
        shared_server_id = 311181

        with tempfile.TemporaryDirectory() as temp_dir:
            root = pathlib.Path(temp_dir)
            accounts_file = root / 'accounts.json'
            private_csv = root / 'private.csv'
            context_file = root / 'context.json'
            device_profiles_file = root / 'device-profiles.json'
            network_profiles_file = root / 'network-profiles.json'
            output_dir = root / 'login-materials'
            jobs_dir = root / 'jobs'
            regions_file = root / 'regions.json'
            regions_file.write_text('[]', encoding='utf-8')
            context_file.write_text('{}', encoding='utf-8')
            network_profiles_file.write_text('{}', encoding='utf-8')

            accounts = []
            private_rows = []
            # Start empty so every worker exercises shared virtual-profile
            # creation and must preserve the other workers' additions.
            device_profiles = {'version': 1, 'profiles': {}}
            for index, account_id in enumerate(account_ids):
                profile_id = f'fixture-device-{index}'
                accounts.append({
                    'id': account_id,
                    'label': f'fixture public account {index}',
                    'regionId': 408,
                    'crossServerName': f'fixture-cross-server-{index}',
                    'serverId': shared_server_id,
                    'serverStart': shared_server_id,
                    'serverEnd': shared_server_id,
                    'serverRange': f'{shared_server_id}-{shared_server_id}',
                    'tokenStatus': 'expired',
                    'fixtureMetadata': {'keep': index},
                })
                private_rows.append({
                    'account_id': account_id,
                    'region_id': '408',
                    'cross_server_name': f'fixture-cross-server-{index}',
                    'server_range': f'{shared_server_id}-{shared_server_id}',
                    'account': f'fixture-login-{index}',
                    'password': f'fixture-password-{index}',
                    'device_profile_id': '',
                    'top_n': '3',
                    'login_material_path': 'old-fixture-login.json',
                    'player_id': str(shared_server_id * 100000 + index),
                    'token_status': 'expired',
                    'last_verified_at': '',
                    'note': f'preserve-private-note-{index}',
                })
            accounts_file.write_text(json.dumps(accounts), encoding='utf-8')
            self._write_private_csv(private_csv, private_rows)
            device_profiles_file.write_text(json.dumps(device_profiles), encoding='utf-8')

            active_lock = threading.Lock()
            sdk_active = 0
            peak_sdk_active = 0
            sdk_accounts: list[str] = []

            def fake_channel_login(*, account, password, sdk_context, timeout, opener=None, on_stage=None, cancelled=None,
                                   network_profile=None):
                nonlocal sdk_active, peak_sdk_active
                self.assertIsNotNone(network_profile)
                with active_lock:
                    sdk_active += 1
                    peak_sdk_active = max(peak_sdk_active, sdk_active)
                    sdk_accounts.append(account)
                try:
                    time.sleep(.01)  # concurrent callers now cross one serial login gateway
                    return {
                        'ok': True,
                        'app_pst': 'fixture-sdk-session',
                        'uid': account,
                        'uname': account,
                        'client_id': sdk_context['client_id'],
                    }
                finally:
                    with active_lock:
                        sdk_active -= 1

            def fake_player_login(server_id, _payload, timeout=15, opener=None):
                self.assertEqual(server_id, shared_server_id)
                return {
                    'ret': 0,
                    'playerId': 31118112345,
                    'token': 'fixture-game-session',
                    'wsAddress': 'wss://fixture.invalid/ws',
                    'createPlayer': False,
                }

            real_write_private_rows = refresh.write_private_rows

            def write_private_rows_fixture_only(rows, csv_path):
                return real_write_private_rows(rows, csv_path, regions_file=regions_file)

            lock = threading.RLock()
            with patch.dict(os.environ, {'XDDQ_PRIVATE_CSV_AUTHORITATIVE': '1'}), \
                 patch.object(refresh.channel_login, 'channel_login', side_effect=fake_channel_login), \
                 patch.object(refresh.game_session, 'post_player_login', side_effect=fake_player_login), \
                 patch.object(refresh, 'write_private_rows', side_effect=write_private_rows_fixture_only), \
                 patch.object(refresh.network_transport, 'build_transport', return_value=FixtureTransport()):
                with ThreadPoolExecutor(max_workers=len(account_ids)) as executor:
                    futures = [
                        executor.submit(
                            refresh.refresh_account_login_material,
                            account_id,
                            accounts_file=accounts_file,
                            private_csv=private_csv,
                            context_path=context_file,
                            device_profiles_path=device_profiles_file,
                            network_profiles_path=network_profiles_file,
                            output_dir=output_dir,
                            jobs_dir=jobs_dir,
                            allow_mumu_context=False,
                            explicit_server_id=shared_server_id,
                            probe_range=False,
                            timeout=1,
                            job_id=f'fixture-job-{index}',
                            account_library_lock=lock,
                        )
                        for index, account_id in enumerate(account_ids)
                    ]
                    results = [future.result(timeout=10) for future in futures]

            self.assertTrue(all(result.get('ok') for result in results), results)
            self.assertEqual(peak_sdk_active, 1)
            self.assertCountEqual(sdk_accounts, [f'fixture-login-{index}' for index in range(3)])

            saved_accounts = json.loads(accounts_file.read_text(encoding='utf-8'))
            saved_by_id = {row['id']: row for row in saved_accounts}
            self.assertEqual(set(saved_by_id), set(account_ids))
            material_paths = []
            for index, account_id in enumerate(account_ids):
                saved = saved_by_id[account_id]
                self.assertEqual(saved['fixtureMetadata'], {'keep': index})
                self.assertEqual(saved['tokenStatus'], 'valid')
                self.assertEqual(saved['serverId'], shared_server_id)
                self.assertEqual(saved['playerId'], 31118112345)
                material_path = pathlib.Path(saved['loginMaterialPath'])
                self.assertTrue(material_path.is_file())
                material_paths.append(material_path)
            self.assertEqual(len(set(material_paths)), len(account_ids))

            with private_csv.open(encoding='utf-8-sig', newline='') as handle:
                saved_private_rows = list(csv.DictReader(handle))
            private_by_id = {row['account_id']: row for row in saved_private_rows}
            self.assertEqual(set(private_by_id), set(account_ids))
            expected_profile_ids = {
                refresh.device_profiles.default_profile_id(account_id)
                for account_id in account_ids
            }
            saved_profiles = json.loads(device_profiles_file.read_text(encoding='utf-8'))['profiles']
            self.assertEqual(set(saved_profiles), expected_profile_ids)
            for index, account_id in enumerate(account_ids):
                row = private_by_id[account_id]
                self.assertEqual(row['token_status'], 'valid')
                self.assertEqual(row['player_id'], '31118112345')
                self.assertEqual(row['note'], f'preserve-private-note-{index}')
                self.assertEqual(row['device_profile_id'], refresh.device_profiles.default_profile_id(account_id))
                self.assertEqual(pathlib.Path(row['login_material_path']), pathlib.Path(saved_by_id[account_id]['loginMaterialPath']))
                self.assertEqual(row['last_verified_at'], '')
                self.assertIsNone(saved_by_id[account_id]['lastVerifiedAt'])
                self.assertNotIn('wss_login', saved_by_id[account_id]['loginDiagnostics']['stages'])


if __name__ == '__main__':
    unittest.main()
