import csv
import json
import os
import pathlib
import tempfile
import threading
import unittest
from unittest.mock import patch

from openpyxl import load_workbook

from private_accounts_workbook import sync_csv_from_workbook, workbook_path_for_csv

from refresh_login_material_from_credentials import (
    PRIVATE_ACCOUNT_HEADER,
    candidate_server_ids,
    read_private_rows,
    refresh_account_login_material,
    sort_private_rows,
    write_private_rows,
)


class RefreshLoginMaterialFromCredentialsTests(unittest.TestCase):
    def _discovery_fixture(self, root, *, known=False):
        return self._write_strict_batch_fixture(root, accounts=[{
            'id': 'cross-408-a', 'regionId': 408, 'serverId': 311185 if known else None,
            'serverStart': 311180, 'serverEnd': 311189, 'loginMaterialPath': 'old.json',
        }], credentials=[{
            'account_id': 'cross-408-a', 'region_id': '408', 'server_range': '311180-311189',
            'account': 'fixture-login', 'password': 'fixture-password',
        }])

    @staticmethod
    def _discovery_refresh(paths, **kwargs):
        kwargs.setdefault('login_provider', 'legacy')
        return refresh_account_login_material(
            'cross-408-a', accounts_file=paths['accounts_file'], private_csv=paths['private_csv'],
            context_path=paths['context_file'], device_profiles_path=paths['device_profiles_path'],
            network_profiles_path=paths['network_profiles_file'], output_dir=paths['output_dir'],
            jobs_dir=paths['jobs_dir'], allow_mumu_context=False, job_id='discovery-fixture', **kwargs)

    def test_unknown_server_discovers_once_on_same_channel_transport_and_selects_unique(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = self._discovery_fixture(pathlib.Path(tmp))
            with patch('refresh_login_material_from_credentials.channel_login.channel_login', side_effect=self._fake_sdk_login) as channel, \
                 patch('refresh_login_material_from_credentials.game_server_discovery.fetch_role_servers', return_value=[311186]) as discover, \
                 patch('refresh_login_material_from_credentials.game_session.post_player_login', return_value={
                     'ret': 0, 'playerId': 31118612345, 'token': 'fixture-game-material',
                     'wsAddress': 'wss://example.invalid/ws', 'createPlayer': False,
                 }) as game:
                result = self._discovery_refresh(paths)
            self.assertTrue(result['ok'], result)
            self.assertEqual(result['serverId'], 311186)
            channel.assert_called_once()
            discover.assert_called_once()
            game.assert_called_once()
            self.assertEqual(discover.call_args.args[0], 'fixture-uid')
            self.assertIs(discover.call_args.kwargs['opener'], channel.call_args.kwargs['opener'])
            self.assertIs(game.call_args.kwargs['opener'], channel.call_args.kwargs['opener'])
            self.assertEqual(result['loginDiagnostics']['stages']['server_list']['status'], 'passed')
            self.assertNotIn('wss_login', result['loginDiagnostics']['stages'])
            self.assertNotIn('fixture-uid', json.dumps(result))

    def test_empty_multiple_and_out_of_scope_candidates_never_attempt_player_login(self):
        for servers, code, expected in (
            ([], 'server_no_roles', []),
            ([311186, 311187], 'server_selection_required', [311186, 311187]),
            ([3105596], 'server_scope_mismatch', []),
        ):
            with self.subTest(code=code), tempfile.TemporaryDirectory() as tmp:
                paths = self._discovery_fixture(pathlib.Path(tmp))
                with patch('refresh_login_material_from_credentials.channel_login.channel_login', side_effect=self._fake_sdk_login) as channel, \
                     patch('refresh_login_material_from_credentials.game_server_discovery.fetch_role_servers', return_value=servers) as discover, \
                     patch('refresh_login_material_from_credentials.game_session.post_player_login') as game:
                    result = self._discovery_refresh(paths)
                self.assertFalse(result['ok'])
                self.assertEqual(result['errorCode'], code)
                self.assertEqual(result['serverCandidates'], expected)
                self.assertEqual(result['loginDiagnostics']['lastFailure']['phase'], 'server_list')
                channel.assert_called_once(); discover.assert_called_once(); game.assert_not_called()
                saved = json.loads(paths['accounts_file'].read_text(encoding='utf-8'))[0]
                self.assertEqual(saved['loginMaterialPath'], 'old.json')

    def test_known_server_rejection_does_not_try_list_or_next_server(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = self._discovery_fixture(pathlib.Path(tmp), known=True)
            with patch('refresh_login_material_from_credentials.channel_login.channel_login', side_effect=self._fake_sdk_login) as channel, \
                 patch('refresh_login_material_from_credentials.game_server_discovery.fetch_role_servers') as discover, \
                 patch('refresh_login_material_from_credentials.game_session.post_player_login', return_value={'ret': 1001}) as game:
                result = self._discovery_refresh(paths)
            self.assertFalse(result['ok'])
            channel.assert_called_once(); discover.assert_not_called(); game.assert_called_once()
            self.assertEqual(game.call_args.args[0], 311185)

    def test_disabled_discovery_and_invalid_explicit_server_stop_before_channel_login(self):
        for options in ({'auto_discover_server': False}, {'explicit_server_id': 3105596}):
            with self.subTest(options=options), tempfile.TemporaryDirectory() as tmp:
                paths = self._discovery_fixture(pathlib.Path(tmp))
                with patch('refresh_login_material_from_credentials.channel_login.channel_login') as channel, \
                     patch('refresh_login_material_from_credentials.game_server_discovery.fetch_role_servers') as discover:
                    result = self._discovery_refresh(paths, **options)
                self.assertFalse(result['ok'])
                self.assertEqual(result['phase'], 'server_list')
                channel.assert_not_called(); discover.assert_not_called()

    def test_local_target_resolution_never_expands_range_or_guesses_prefix_width(self):
        self.assertEqual(candidate_server_ids({'serverRange': '3100000-3199999'}, {}, max_probe=1), [])
        self.assertEqual(candidate_server_ids({'playerId': 3105596033319}, {}), [])
        self.assertEqual(candidate_server_ids({'serverId': 311185}, {}, explicit_server_id=311186), [311186])

    def test_csv_authoritative_mode_never_imports_workbook(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'pool.csv'
            self.write_csv(path, [{'account_id': 'test-account'}])
            with patch.dict(os.environ, {'XDDQ_PRIVATE_CSV_AUTHORITATIVE': '1'}), patch(
                'refresh_login_material_from_credentials.sync_csv_from_workbook'
            ) as sync:
                rows = read_private_rows(path)
            sync.assert_not_called()
            self.assertEqual(rows[0]['account_id'], 'test-account')

    def write_csv(self, path: pathlib.Path, rows):
        with path.open('w', encoding='utf-8', newline='') as f:
            writer = csv.DictWriter(f, fieldnames=PRIVATE_ACCOUNT_HEADER)
            writer.writeheader()
            for row in rows:
                writer.writerow({key: row.get(key, '') for key in PRIVATE_ACCOUNT_HEADER})

    def _write_strict_batch_fixture(self, root, *, accounts=None, credentials=None):
        accounts_file = root / 'cross_accounts.local.json'
        private_csv = root / 'cross_accounts.private.csv'
        context_file = root / 'channel_sdk_context.local.json'
        network_profiles_file = root / 'network-profiles.json'
        account_rows = accounts if accounts is not None else [{
            'id': 'cross-408-a',
            'label': '408 fixture account',
            'regionId': 408,
            'serverId': 311185,
            'serverStart': 311185,
            'serverEnd': 311185,
            'tokenStatus': 'pending',
        }]
        credential_rows = credentials if credentials is not None else [{
            'account_id': 'cross-408-a',
            # Deliberately different from the runtime region: runtime routing
            # is authoritative after consolidation, not this CSV field.
            'region_id': '409',
            'server_range': '311185-311185',
            'account': 'fixture-login',
            'password': 'fixture-password',
            'token_status': 'pending',
        }]
        accounts_file.write_text(json.dumps(account_rows), encoding='utf-8')
        self.write_csv(private_csv, credential_rows)
        context_file.write_text(
            json.dumps({'client_id': 'fixture-client', 'android_id': 'fixture-android'}),
            encoding='utf-8',
        )
        network_profiles_file.write_text(json.dumps({'profiles': {}, 'accountBindings': {}}), encoding='utf-8')
        return {
            'accounts_file': accounts_file,
            'private_csv': private_csv,
            'context_file': context_file,
            'network_profiles_file': network_profiles_file,
            'output_dir': root / 'login_materials',
            'jobs_dir': root / 'jobs',
            'device_profiles_path': root / 'device-profiles.json',
        }

    @staticmethod
    def _strict_batch_refresh(account_id, paths, job_id):
        return refresh_account_login_material(
            account_id,
            accounts_file=paths['accounts_file'],
            private_csv=paths['private_csv'],
            context_path=paths['context_file'],
            device_profiles_path=paths['device_profiles_path'],
            network_profiles_path=paths['network_profiles_file'],
            output_dir=paths['output_dir'],
            jobs_dir=paths['jobs_dir'],
            allow_mumu_context=False,
            login_provider='legacy',
            explicit_server_id=311185,
            probe_range=False,
            job_id=job_id,
            account_library_lock=threading.RLock(),
            strict_batch_runtime=True,
        )

    @staticmethod
    def _fake_sdk_login(**_kwargs):
        return {
            'ok': True,
            'app_pst': 'fixture-sdk-material',
            'uid': 'fixture-uid',
            'uname': 'fixture-login',
            'client_id': 'fixture-client',
        }

    @staticmethod
    def _fake_player_login(*_args, **_kwargs):
        return {
            'ret': 0,
            'playerId': 31118512345,
            'token': 'fixture-game-material',
            'wsAddress': 'wss://example.invalid/ws',
        }

    def test_strict_batch_rejects_deleted_runtime_account_without_private_csv_recreation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            paths = self._write_strict_batch_fixture(root, accounts=[])
            original_private = paths['private_csv'].read_text(encoding='utf-8')

            with patch('refresh_login_material_from_credentials.channel_login.channel_login') as login:
                result = self._strict_batch_refresh('cross-408-a', paths, 'strict-deleted-runtime')

            self.assertFalse(result['ok'])
            self.assertEqual(json.loads(paths['accounts_file'].read_text(encoding='utf-8')), [])
            self.assertEqual(paths['private_csv'].read_text(encoding='utf-8'), original_private)
            login.assert_not_called()

    def test_strict_batch_rejects_duplicate_runtime_ids(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            duplicate = {
                'id': 'cross-408-a', 'label': 'duplicate fixture account',
                'regionId': 408, 'serverId': 311185, 'tokenStatus': 'pending',
            }
            paths = self._write_strict_batch_fixture(root, accounts=[duplicate, dict(duplicate)])
            original_accounts = paths['accounts_file'].read_text(encoding='utf-8')
            with patch('refresh_login_material_from_credentials.channel_login.channel_login') as login:
                result = self._strict_batch_refresh('cross-408-a', paths, 'strict-duplicate-runtime')
            self.assertFalse(result['ok'])
            self.assertEqual(paths['accounts_file'].read_text(encoding='utf-8'), original_accounts)
            login.assert_not_called()

    def test_strict_batch_requires_one_exact_credential_and_never_uses_blank_id_region_fallback(self):
        cases = {
            'legacy-region-row': [{
                'account_id': '', 'region_id': '408', 'account': 'fixture-login',
                'password': 'fixture-password', 'token_status': 'pending',
            }],
            'duplicate-exact-rows': [
                {'account_id': 'cross-408-a', 'region_id': '409', 'account': 'fixture-login',
                 'password': 'fixture-password', 'token_status': 'pending'},
                {'account_id': 'cross-408-a', 'region_id': '409', 'account': 'fixture-login',
                 'password': 'fixture-password', 'token_status': 'pending'},
            ],
        }
        for case, credentials in cases.items():
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                root = pathlib.Path(tmp)
                paths = self._write_strict_batch_fixture(root, credentials=credentials)
                original_accounts = paths['accounts_file'].read_text(encoding='utf-8')
                original_private = paths['private_csv'].read_text(encoding='utf-8')

                with patch('refresh_login_material_from_credentials.channel_login.channel_login') as login:
                    result = self._strict_batch_refresh('cross-408-a', paths, f'strict-no-exact-{case}')

                self.assertFalse(result['ok'])
                self.assertEqual(paths['accounts_file'].read_text(encoding='utf-8'), original_accounts)
                self.assertEqual(paths['private_csv'].read_text(encoding='utf-8'), original_private)
                login.assert_not_called()

    def test_strict_batch_rejects_disabled_runtime_or_exact_private_credentials(self):
        disabled_runtime = [{
            'id': 'cross-408-a', 'regionId': 408, 'serverId': 311185, 'tokenStatus': 'disabled',
        }]
        disabled_credential = [{
            'account_id': 'cross-408-a', 'region_id': '409', 'account': 'fixture-login',
            'password': 'fixture-password', 'token_status': 'disabled',
        }]
        for case, kwargs in (
            ('runtime-disabled', {'accounts': disabled_runtime}),
            ('credential-disabled', {'credentials': disabled_credential}),
        ):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as tmp:
                root = pathlib.Path(tmp)
                paths = self._write_strict_batch_fixture(root, **kwargs)
                original_accounts = paths['accounts_file'].read_text(encoding='utf-8')
                original_private = paths['private_csv'].read_text(encoding='utf-8')
                with patch('refresh_login_material_from_credentials.channel_login.channel_login') as login:
                    result = self._strict_batch_refresh('cross-408-a', paths, f'strict-disabled-{case}')
                self.assertFalse(result['ok'])
                self.assertEqual(paths['accounts_file'].read_text(encoding='utf-8'), original_accounts)
                self.assertEqual(paths['private_csv'].read_text(encoding='utf-8'), original_private)
                login.assert_not_called()

    def test_strict_batch_uses_runtime_region_without_requiring_private_region_equality(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            paths = self._write_strict_batch_fixture(root)
            with patch(
                'refresh_login_material_from_credentials.channel_login.channel_login',
                side_effect=self._fake_sdk_login,
            ), patch(
                'refresh_login_material_from_credentials.game_session.post_player_login',
                side_effect=self._fake_player_login,
            ) as player_login:
                result = self._strict_batch_refresh('cross-408-a', paths, 'strict-runtime-region')

            self.assertTrue(result['ok'])
            self.assertEqual(result['regionId'], 408)
            self.assertEqual(result['serverId'], 311185)
            self.assertEqual(player_login.call_args.args[0], 311185)

    def test_strict_batch_does_not_write_success_or_error_state_after_midflight_identity_change(self):
        for change in ('delete-runtime', 'change-credentials'):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as tmp:
                root = pathlib.Path(tmp)
                paths = self._write_strict_batch_fixture(root)

                def mutate_during_login(**_kwargs):
                    if change == 'delete-runtime':
                        paths['accounts_file'].write_text('[]', encoding='utf-8')
                    else:
                        with paths['private_csv'].open(encoding='utf-8-sig', newline='') as handle:
                            rows = list(csv.DictReader(handle))
                        rows[0]['account'] = 'replacement-fixture-login'
                        rows[0]['password'] = 'replacement-fixture-password'
                        self.write_csv(paths['private_csv'], rows)
                    return self._fake_sdk_login()

                with patch(
                    'refresh_login_material_from_credentials.channel_login.channel_login',
                    side_effect=mutate_during_login,
                ), patch(
                    'refresh_login_material_from_credentials.game_session.post_player_login',
                    side_effect=self._fake_player_login,
                ):
                    result = self._strict_batch_refresh('cross-408-a', paths, f'strict-midflight-{change}')

                self.assertFalse(result['ok'])
                if change == 'delete-runtime':
                    self.assertEqual(json.loads(paths['accounts_file'].read_text(encoding='utf-8')), [])
                    with paths['private_csv'].open(encoding='utf-8-sig', newline='') as handle:
                        row = next(csv.DictReader(handle))
                    self.assertEqual(row['token_status'], 'pending')
                    self.assertEqual(row['login_material_path'], '')
                else:
                    account = json.loads(paths['accounts_file'].read_text(encoding='utf-8'))[0]
                    self.assertEqual(account['tokenStatus'], 'pending')
                    self.assertNotIn('loginMaterialPath', account)
                    with paths['private_csv'].open(encoding='utf-8-sig', newline='') as handle:
                        row = next(csv.DictReader(handle))
                    self.assertEqual(row['account'], 'replacement-fixture-login')
                    self.assertEqual(row['token_status'], 'pending')
                    self.assertEqual(row['login_material_path'], '')

    def test_candidate_servers_accept_verified_seven_digit_server(self):
        candidates = candidate_server_ids(
            {
                'serverId': 3105596,
                'playerId': 3105596033319,
                'serverStart': 3105569,
                'serverEnd': 3105600,
            },
            {
                'server_range': '3105569-3105600',
                'player_id': '3105596033319',
            },
        )

        self.assertEqual(candidates, [3105596])

    def test_refresh_uses_explicit_server_without_probing_range_or_stale_player(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            accounts_file = root / 'cross_accounts.local.json'
            private_csv = root / 'cross_accounts.private.csv'
            context_file = root / 'channel_sdk_context.local.json'
            output_dir = root / 'login_materials'
            job_dir = root / 'jobs'
            accounts_file.write_text(json.dumps([
                {
                    'id': 'cross-408-a',
                    'label': '408 金星5-泰威16 acct',
                    'regionId': 408,
                    'crossServerName': '金星5-泰威16',
                    'serverRange': '311185-311186',
                    'serverStart': 311185,
                    'serverEnd': 311186,
                    'topN': 2,
                    'loginMaterialPath': 'old.json',
                    'playerId': 31118511111,
                    'tokenStatus': 'expired',
                    'lastError': 'old expired',
                    'createdAt': '2026-07-26T00:00:00Z',
                }
            ], ensure_ascii=False), encoding='utf-8')
            self.write_csv(private_csv, [
                {
                    'account_id': 'cross-408-a',
                    'region_id': '408',
                    'cross_server_name': '金星5-泰威16',
                    'server_range': '311185-311186',
                    'account': 'acct',
                    'password': 'pwd',
                    'top_n': '2',
                    'login_material_path': 'old.json',
                    'player_id': '31118511111',
                    'token_status': 'expired',
                    'last_verified_at': '',
                    'note': '',
                }
            ])
            context_file.write_text(json.dumps({'client_id': 'client-1', 'android_id': 'android-1'}), encoding='utf-8')

            shared_openers = []
            def fake_channel_login(**kwargs):
                self.assertEqual(kwargs['account'], 'acct')
                self.assertEqual(kwargs['password'], 'pwd')
                shared_openers.append(kwargs['opener'])
                return {
                    'ok': True,
                    'app_pst': 'sdk-token',
                    'uid': 'uid-1',
                    'uname': 'acct',
                    'client_id': 'client-1',
                }

            calls = []
            def fake_post_player_login(server_id, payload, timeout=15, opener=None):
                self.assertIs(opener, shared_openers[0])
                calls.append(server_id)
                if server_id == 311185:
                    return {'ret': 1001, 'msg': 'no role'}
                return {
                    'ret': 0,
                    'playerId': 31118612345,
                    'token': 'game-token',
                    'wsAddress': 'wss://example/ws',
                    'createPlayer': False,
                }

            with patch('refresh_login_material_from_credentials.channel_login.channel_login', side_effect=fake_channel_login), \
                 patch('refresh_login_material_from_credentials.game_session.post_player_login', side_effect=fake_post_player_login):
                result = refresh_account_login_material(
                    'cross-408-a',
                    accounts_file=accounts_file,
                    private_csv=private_csv,
                    context_path=context_file,
                    output_dir=output_dir,
                    jobs_dir=job_dir,
                    allow_mumu_context=False,
                    login_provider='legacy',
                    job_id='job-1',
                    timeout=1,
                    explicit_server_id=311186,
                )

            self.assertTrue(result['ok'])
            self.assertEqual(calls, [311186])
            self.assertEqual(result['serverId'], 311186)
            self.assertTrue(pathlib.Path(result['loginMaterialPath']).exists())
            saved_account = json.loads(accounts_file.read_text(encoding='utf-8'))[0]
            self.assertEqual(saved_account['serverId'], 311186)
            self.assertEqual(saved_account['playerId'], 31118612345)
            self.assertEqual(saved_account['tokenStatus'], 'valid')
            self.assertEqual(saved_account['lastError'], None)
            with private_csv.open(encoding='utf-8-sig') as f:
                rows = list(csv.DictReader(f))
            self.assertEqual(rows[0]['login_material_path'], result['loginMaterialPath'])
            self.assertEqual(rows[0]['player_id'], '31118612345')
            self.assertEqual(rows[0]['token_status'], 'valid')

    def test_refresh_login_material_uses_bound_virtual_device_profile(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            accounts_file = root / 'cross_accounts.local.json'
            private_csv = root / 'cross_accounts.private.csv'
            context_file = root / 'channel_sdk_context.local.json'
            profiles_file = root / 'device_profiles.private.json'
            output_dir = root / 'login_materials'
            accounts_file.write_text(json.dumps([
                {
                    'id': 'cross-408-a',
                    'label': '408 acct',
                    'regionId': 408,
                    'crossServerName': '金星5-泰威16',
                    'serverStart': 311185,
                    'serverEnd': 311185,
                    'createdAt': '2026-07-26T00:00:00Z',
                }
            ], ensure_ascii=False), encoding='utf-8')
            self.write_csv(private_csv, [
                {
                    'account_id': 'cross-408-a',
                    'region_id': '408',
                    'cross_server_name': '金星5-泰威16',
                    'server_range': '311185-311185',
                    'account': 'acct',
                    'password': 'pwd',
                    'top_n': '2',
                    'device_profile_id': 'sdk-cross-408-a',
                }
            ])
            context_file.write_text(json.dumps({
                'client_id': 'old-context-client',
                'device_code': 'old-context-device',
                'android_id': 'oldcontextandroid',
            }), encoding='utf-8')
            profiles_file.write_text(json.dumps({
                'version': 1,
                'profiles': {
                    'sdk-cross-408-a': {
                        'client_id': 'profile-client',
                        'activation_code': 'profile-client',
                        'device_code': 'GUIDprofiledevice001',
                        'android_id': '1234567890abcdef',
                        'ue_androidid': '1234567890abcdef',
                        'phone_model': 'SM-A156E',
                    }
                }
            }, ensure_ascii=False), encoding='utf-8')

            seen_context = {}

            def fake_channel_login(**kwargs):
                seen_context.update(kwargs['sdk_context'])
                return {
                    'ok': True,
                    'app_pst': 'sdk-token',
                    'uid': 'uid-1',
                    'uname': 'acct',
                    'client_id': kwargs['sdk_context']['client_id'],
                }

            with patch('refresh_login_material_from_credentials.channel_login.channel_login', side_effect=fake_channel_login), \
                 patch('refresh_login_material_from_credentials.game_session.post_player_login', return_value={
                     'ret': 0,
                     'playerId': 31118512345,
                     'token': 'game-token',
                     'wsAddress': 'wss://example/ws',
                 }):
                result = refresh_account_login_material(
                    'cross-408-a',
                    accounts_file=accounts_file,
                    private_csv=private_csv,
                    context_path=context_file,
                    device_profiles_path=profiles_file,
                    output_dir=output_dir,
                    jobs_dir=root / 'jobs',
                    allow_mumu_context=False,
                    login_provider='legacy',
                    job_id='job-device-profile',
                )

            self.assertTrue(result['ok'])
            self.assertEqual(seen_context['client_id'], 'profile-client')
            self.assertEqual(seen_context['device_code'], 'GUIDprofiledevice001')
            self.assertEqual(seen_context['android_id'], '1234567890abcdef')
            with private_csv.open(encoding='utf-8-sig') as f:
                rows = list(csv.DictReader(f))
            self.assertEqual(rows[0]['device_profile_id'], 'sdk-cross-408-a')

    def test_refresh_backfills_missing_private_account_id_by_unique_region(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            accounts_file = root / 'cross_accounts.local.json'
            private_csv = root / 'cross_accounts.private.csv'
            context_file = root / 'channel_sdk_context.local.json'
            output_dir = root / 'login_materials'
            accounts_file.write_text(json.dumps([
                {
                    'id': 'cross-408-a',
                    'label': '408 acct',
                    'regionId': 408,
                    'crossServerName': '金星5-泰威16',
                    'serverStart': 311185,
                    'serverEnd': 311185,
                    'loginMaterialPath': 'old.json',
                    'playerId': 31118511111,
                    'tokenStatus': 'expired',
                    'createdAt': '2026-07-26T00:00:00Z',
                }
            ], ensure_ascii=False), encoding='utf-8')
            self.write_csv(private_csv, [
                {
                    'account_id': '',
                    'region_id': '408',
                    'cross_server_name': '金星5-泰威16',
                    'server_range': '311185-311185',
                    'account': 'acct',
                    'password': 'pwd',
                    'top_n': '2',
                    'login_material_path': '',
                    'player_id': '',
                    'token_status': 'pending',
                    'last_verified_at': '',
                    'note': '',
                }
            ])
            context_file.write_text(json.dumps({'client_id': 'client-1', 'android_id': 'android-1'}), encoding='utf-8')

            with patch('refresh_login_material_from_credentials.channel_login.channel_login', return_value={
                'ok': True,
                'app_pst': 'sdk-token',
                'uid': 'uid-1',
                'uname': 'acct',
                'client_id': 'client-1',
            }), patch('refresh_login_material_from_credentials.game_session.post_player_login', return_value={
                'ret': 0,
                'playerId': 31118512345,
                'token': 'game-token',
                'wsAddress': 'wss://example/ws',
            }):
                result = refresh_account_login_material(
                    'cross-408-a',
                    accounts_file=accounts_file,
                    private_csv=private_csv,
                    context_path=context_file,
                    output_dir=output_dir,
                    jobs_dir=root / 'jobs',
                    allow_mumu_context=False,
                    login_provider='legacy',
                    job_id='job-backfill',
                )

            self.assertTrue(result['ok'])
            with private_csv.open(encoding='utf-8-sig') as f:
                rows = list(csv.DictReader(f))
            self.assertEqual(rows[0]['account_id'], 'cross-408-a')
            self.assertEqual(rows[0]['login_material_path'], result['loginMaterialPath'])
            self.assertEqual(rows[0]['player_id'], '31118512345')
            self.assertEqual(rows[0]['token_status'], 'valid')

    def test_refresh_creates_runtime_account_from_private_csv_when_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            accounts_file = root / 'cross_accounts.local.json'
            private_csv = root / 'cross_accounts.private.csv'
            context_file = root / 'channel_sdk_context.local.json'
            output_dir = root / 'login_materials'
            accounts_file.write_text('[]', encoding='utf-8')
            self.write_csv(private_csv, [
                {
                    'account_id': 'cross-410',
                    'region_id': '410',
                    'cross_server_name': '昆吾9-阳华-X4',
                    'server_range': '311249-311249',
                    'account': 'acct410',
                    'password': 'pwd410',
                    'top_n': '2',
                    'login_material_path': '',
                    'player_id': '',
                    'token_status': '',
                    'last_verified_at': '',
                    'note': '',
                }
            ])
            context_file.write_text(json.dumps({'client_id': 'client-1', 'android_id': 'android-1'}), encoding='utf-8')

            with patch('refresh_login_material_from_credentials.channel_login.channel_login', return_value={
                'ok': True,
                'app_pst': 'sdk-token',
                'uid': 'uid-1',
                'uname': 'acct410',
                'client_id': 'client-1',
            }), patch('refresh_login_material_from_credentials.game_session.post_player_login', return_value={
                'ret': 0,
                'playerId': 31124912345,
                'token': 'game-token',
                'wsAddress': 'wss://example/ws',
            }):
                result = refresh_account_login_material(
                    'cross-410',
                    accounts_file=accounts_file,
                    private_csv=private_csv,
                    context_path=context_file,
                    output_dir=output_dir,
                    jobs_dir=root / 'jobs',
                    allow_mumu_context=False,
                    login_provider='legacy',
                    job_id='job-create-runtime',
                )

            self.assertTrue(result['ok'])
            saved_accounts = json.loads(accounts_file.read_text(encoding='utf-8'))
            self.assertEqual(len(saved_accounts), 1)
            self.assertEqual(saved_accounts[0]['id'], 'cross-410')
            self.assertEqual(saved_accounts[0]['regionId'], 410)
            self.assertEqual(saved_accounts[0]['crossServerName'], '昆吾9-阳华-X4')
            self.assertEqual(saved_accounts[0]['serverStart'], 311249)
            self.assertEqual(saved_accounts[0]['serverEnd'], 311249)
            self.assertEqual(saved_accounts[0]['topN'], 2)
            self.assertEqual(saved_accounts[0]['tokenStatus'], 'valid')
            with private_csv.open(encoding='utf-8-sig') as f:
                rows = list(csv.DictReader(f))
            self.assertEqual(rows[0]['login_material_path'], result['loginMaterialPath'])
            self.assertEqual(rows[0]['token_status'], 'valid')

    def test_private_csv_reader_accepts_gbk_and_writer_uses_utf8_bom(self):
        with tempfile.TemporaryDirectory() as tmp:
            private_csv = pathlib.Path(tmp) / 'cross_accounts.private.csv'
            private_csv.write_bytes(
                (
                    'account_id,region_id,cross_server_name,server_range,account,password,top_n,'
                    'login_material_path,player_id,token_status,last_verified_at,note\r\n'
                    'cross-408,408,金星5-泰威16,311185-311216,acct,pwd,2,,,,,\r\n'
                ).encode('gbk')
            )

            rows = read_private_rows(private_csv)

            self.assertEqual(rows[0]['cross_server_name'], '金星5-泰威16')
            write_private_rows(rows, private_csv)
            self.assertEqual(private_csv.read_bytes()[:3], b'\xef\xbb\xbf')
            reread = read_private_rows(private_csv)
            self.assertEqual(reread[0]['cross_server_name'], '金星5-泰威16')

    def test_private_csv_reader_imports_manual_workbook_credential_change(self):
        with tempfile.TemporaryDirectory() as tmp:
            private_csv = pathlib.Path(tmp) / 'cross_accounts.private.csv'
            self.write_csv(private_csv, [{
                'account_id': 'cross-371-fixture-account',
                'region_id': '371',
                'cross_server_name': '蓬莱1-方丈12',
                'server_range': '310481-310512',
                'account': 'fixture-account',
                'password': 'old-password',
                'top_n': '3',
            }])
            sync_csv_from_workbook(private_csv)
            workbook_path = workbook_path_for_csv(private_csv)
            workbook = load_workbook(workbook_path)
            password_column = PRIVATE_ACCOUNT_HEADER.index('password') + 1
            workbook.active.cell(row=2, column=password_column).value = 'new-password.'
            workbook.active.cell(row=2, column=password_column).number_format = '@'
            workbook.save(workbook_path)

            rows = read_private_rows(private_csv)

            self.assertEqual(rows[0]['password'], 'new-password.')

    def test_private_csv_writer_orders_rows_by_server_range_start(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            private_csv = root / 'cross_accounts.private.csv'
            regions_file = root / 'regions.json'
            regions_file.write_text(json.dumps([
                {'id': 371, 'sort_order': 1},
                {'id': 365, 'sort_order': 49},
                {'id': 6, 'sort_order': 115},
            ]), encoding='utf-8')

            write_private_rows([
                {
                    'account_id': 'cross-6',
                    'region_id': '6',
                    'cross_server_name': '古月9-寒冰20',
                    'server_range': '313649-313680',
                    'top_n': '3',
                },
                {
                    'account_id': 'cross-365',
                    'region_id': '365',
                    'cross_server_name': '江浮17-真陵-阳帝8',
                    'server_range': '311537-311568',
                    'top_n': '3',
                },
                {
                    'account_id': 'cross-371',
                    'region_id': '371',
                    'cross_server_name': '蓬莱1-方丈12',
                    'server_range': '310001-310032',
                    'top_n': '3',
                },
            ], private_csv, regions_file=regions_file)

            self.assertEqual(private_csv.read_bytes()[:3], b'\xef\xbb\xbf')
            rows = read_private_rows(private_csv)
            self.assertEqual([row['account_id'] for row in rows], ['cross-371', 'cross-365', 'cross-6'])

    def test_refresh_sort_ignores_region_sort_order_when_ranges_are_reversed(self):
        rows = [
            {
                'account_id': 'cross-6',
                'region_id': '6',
                'server_range': '313649-313680',
            },
            {
                'account_id': 'cross-371',
                'region_id': '371',
                'server_range': '310001-310032',
            },
        ]

        sorted_rows = sort_private_rows(rows, regions_file=pathlib.Path('missing-regions.json'))

        self.assertEqual([row['server_range'] for row in sorted_rows], [
            '310001-310032',
            '313649-313680',
        ])

    def test_refresh_failure_marks_error_but_keeps_old_login_material_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            accounts_file = root / 'cross_accounts.local.json'
            private_csv = root / 'cross_accounts.private.csv'
            context_file = root / 'channel_sdk_context.local.json'
            accounts_file.write_text(json.dumps([
                {
                    'id': 'cross-409-a',
                    'label': '409 acct',
                    'regionId': 409,
                    'serverStart': 311217,
                    'serverEnd': 311217,
                    'loginMaterialPath': 'old-good.json',
                    'playerId': 31121711111,
                    'tokenStatus': 'valid',
                    'createdAt': '2026-07-26T00:00:00Z',
                }
            ], ensure_ascii=False), encoding='utf-8')
            self.write_csv(private_csv, [
                {
                    'account_id': 'cross-409-a', 'region_id': '409', 'cross_server_name': '409',
                    'server_range': '311217-311217', 'account': 'acct', 'password': 'pwd', 'top_n': '3',
                    'login_material_path': 'old-good.json', 'player_id': '31121711111',
                    'token_status': 'valid', 'last_verified_at': '', 'note': '',
                }
            ])
            context_file.write_text('{}', encoding='utf-8')

            with patch('refresh_login_material_from_credentials.channel_login.channel_login', side_effect=RuntimeError('bad login')):
                result = refresh_account_login_material(
                    'cross-409-a',
                    accounts_file=accounts_file,
                    private_csv=private_csv,
                    context_path=context_file,
                    jobs_dir=root / 'jobs',
                    allow_mumu_context=False,
                    login_provider='legacy',
                    job_id='job-2',
                )

            self.assertFalse(result['ok'])
            saved_account = json.loads(accounts_file.read_text(encoding='utf-8'))[0]
            self.assertEqual(saved_account['loginMaterialPath'], 'old-good.json')
            self.assertEqual(saved_account['tokenStatus'], 'error')
            with private_csv.open(encoding='utf-8-sig') as f:
                rows = list(csv.DictReader(f))
            self.assertEqual(rows[0]['login_material_path'], 'old-good.json')
            self.assertEqual(rows[0]['token_status'], 'error')

    def test_private_workbook_sync_failure_finishes_job_without_retrying_sync(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            accounts_file = root / 'cross_accounts.local.json'
            private_csv = root / 'cross_accounts.private.csv'
            context_file = root / 'channel_sdk_context.local.json'
            jobs_dir = root / 'jobs'
            accounts_file.write_text(json.dumps([
                {
                    'id': 'cross-409-sync',
                    'label': '409 sync',
                    'regionId': 409,
                    'serverStart': 311217,
                    'serverEnd': 311217,
                    'loginMaterialPath': 'old-good.json',
                    'playerId': 31121711111,
                    'tokenStatus': 'valid',
                }
            ], ensure_ascii=False), encoding='utf-8')
            self.write_csv(private_csv, [{
                'account_id': 'cross-409-sync',
                'region_id': '409',
                'cross_server_name': '409',
                'server_range': '311217-311217',
                'account': 'acct',
                'password': 'pwd',
                'top_n': '3',
                'login_material_path': 'old-good.json',
                'player_id': '31121711111',
                'token_status': 'valid',
            }])
            context_file.write_text('{}', encoding='utf-8')

            with patch(
                'refresh_login_material_from_credentials.channel_login.channel_login',
                return_value={
                    'ok': True,
                    'app_pst': 'sdk-token',
                    'uid': 'uid-1',
                    'uname': 'acct',
                    'client_id': 'client-1',
                },
            ), patch(
                'refresh_login_material_from_credentials.game_session.post_player_login',
                return_value={
                    'ret': 0,
                    'playerId': 31121712345,
                    'token': 'game-token',
                    'wsAddress': 'wss://example/ws',
                },
            ), patch(
                'refresh_login_material_from_credentials.sync_workbook_from_csv',
                side_effect=PermissionError('private workbook is locked'),
            ) as sync:
                result = refresh_account_login_material(
                    'cross-409-sync',
                    accounts_file=accounts_file,
                    private_csv=private_csv,
                    context_path=context_file,
                    jobs_dir=jobs_dir,
                    allow_mumu_context=False,
                    login_provider='legacy',
                    job_id='job-sync-failure',
                )

            self.assertFalse(result['ok'])
            self.assertEqual(result['errorCode'], 'account_library_sync_error')
            self.assertEqual(result['phase'], 'account_library_write')
            self.assertNotIn('private workbook is locked', result['error'])
            job = json.loads((jobs_dir / 'job-sync-failure.json').read_text(encoding='utf-8'))
            self.assertEqual(job['status'], 'failed')
            self.assertEqual(job['errorCode'], 'account_library_sync_error')
            self.assertEqual(job['phase'], 'account_library_write')
            self.assertIsNotNone(job['finishedAt'])
            self.assertEqual(sync.call_count, 1)
            saved_account = json.loads(accounts_file.read_text(encoding='utf-8'))[0]
            self.assertEqual(saved_account['playerId'], 31121712345)
            self.assertEqual(saved_account['tokenStatus'], 'valid')
            self.assertIsNone(saved_account['lastError'])
            self.assertNotEqual(saved_account['loginMaterialPath'], 'old-good.json')
            self.assertTrue(pathlib.Path(saved_account['loginMaterialPath']).exists())

    def test_success_sanitizes_unrelated_csv_control_character_only_in_workbook(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            accounts_file = root / 'cross_accounts.local.json'
            private_csv = root / 'cross_accounts.private.csv'
            context_file = root / 'channel_sdk_context.local.json'
            network_profiles_file = root / 'network_profiles.json'
            output_dir = root / 'login_materials'
            jobs_dir = root / 'jobs'
            accounts_file.write_text(json.dumps([
                {
                    'id': 'cross-409-sanitize',
                    'label': '409 sanitize',
                    'regionId': 409,
                    'serverStart': 311217,
                    'serverEnd': 311217,
                    'loginMaterialPath': 'old-good.json',
                    'playerId': 31121711111,
                    'tokenStatus': 'valid',
                }
            ], ensure_ascii=False), encoding='utf-8')
            control_character = '\x01'
            self.write_csv(private_csv, [{
                'account_id': 'cross-409-sanitize',
                'region_id': '409',
                'cross_server_name': '409',
                'server_range': '311217-311217',
                'account': 'acct',
                'password': 'pwd',
                'top_n': '3',
                'login_material_path': 'old-good.json',
                'player_id': '31121711111',
                'token_status': 'valid',
                'note': 'selected',
            }, {
                'account_id': 'cross-410-unrelated',
                'region_id': '410',
                'cross_server_name': '410',
                'server_range': '311249-311249',
                'account': 'other-acct',
                'password': 'other-pwd',
                'top_n': '3',
                'login_material_path': 'other.json',
                'player_id': '31124911111',
                'token_status': 'valid',
                'note': f'unrelated{control_character}value',
            }])
            context_file.write_text(json.dumps({
                'client_id': 'client-1',
                'android_id': 'android-1',
            }), encoding='utf-8')
            network_profiles_file.write_text('{}', encoding='utf-8')

            with patch(
                'refresh_login_material_from_credentials.channel_login.channel_login',
                return_value={
                    'ok': True,
                    'app_pst': 'sdk-token',
                    'uid': 'uid-1',
                    'uname': 'acct',
                    'client_id': 'client-1',
                },
            ), patch(
                'refresh_login_material_from_credentials.game_session.post_player_login',
                return_value={
                    'ret': 0,
                    'playerId': 31121712345,
                    'token': 'game-token',
                    'wsAddress': 'wss://example/ws',
                },
            ):
                result = refresh_account_login_material(
                    'cross-409-sanitize',
                    accounts_file=accounts_file,
                    private_csv=private_csv,
                    context_path=context_file,
                    network_profiles_path=network_profiles_file,
                    output_dir=output_dir,
                    jobs_dir=jobs_dir,
                    allow_mumu_context=False,
                    login_provider='legacy',
                    job_id='job-sanitize-control-character',
                )

            self.assertTrue(result['ok'])
            job = json.loads((jobs_dir / 'job-sanitize-control-character.json').read_text(encoding='utf-8'))
            self.assertEqual(job['status'], 'success')
            workbook = load_workbook(private_csv.with_suffix('.xlsx'), read_only=True, data_only=False)
            try:
                rows = list(workbook.active.iter_rows(values_only=True))
            finally:
                workbook.close()
            note_column = PRIVATE_ACCOUNT_HEADER.index('note')
            unrelated_row = next(row for row in rows[1:] if row[0] == 'cross-410-unrelated')
            self.assertEqual(unrelated_row[note_column], 'unrelatedvalue')
            with private_csv.open(encoding='utf-8-sig', newline='') as handle:
                csv_rows = list(csv.DictReader(handle))
            csv_unrelated = next(row for row in csv_rows if row['account_id'] == 'cross-410-unrelated')
            self.assertEqual(csv_unrelated['note'], f'unrelated{control_character}value')


if __name__ == '__main__':
    unittest.main()



