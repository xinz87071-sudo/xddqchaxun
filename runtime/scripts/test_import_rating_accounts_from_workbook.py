import csv
import io
import json
import pathlib
import tempfile
import unittest
from contextlib import redirect_stdout

from openpyxl import load_workbook

from private_accounts_workbook import (
    PRIVATE_ACCOUNT_HEADER,
    read_workbook_rows,
    read_sync_state,
    sync_csv_from_workbook,
    write_workbook_rows,
    workbook_fingerprint,
)
from import_rating_accounts_from_workbook import ImportValidationError, import_workbook, main, _update_runtime_account


class ImportRatingAccountsFromWorkbookTests(unittest.TestCase):
    def test_new_account_metadata_keeps_the_seven_digit_server_in_its_configured_range(self):
        row = self.row('new-source', 999, 'fixture-user', player_id='31209231234567')
        row['server_range'] = '3120921-3120940'
        self.assertEqual(_update_runtime_account(None, row, 'new-source')['serverId'], 3120923)

    def test_new_legacy_account_metadata_does_not_misread_a_long_player_id_as_seven_digits(self):
        row = self.row('legacy-source', 407, 'fixture-user', player_id='31116927267')
        row['server_range'] = '311153-311184'
        self.assertEqual(_update_runtime_account(None, row, 'legacy-source')['serverId'], 311169)

    def write_csv(self, path: pathlib.Path, rows: list[dict[str, str]]) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open('w', encoding='utf-8-sig', newline='') as handle:
            writer = csv.DictWriter(handle, fieldnames=PRIVATE_ACCOUNT_HEADER)
            writer.writeheader()
            for row in rows:
                writer.writerow({key: row.get(key, '') for key in PRIVATE_ACCOUNT_HEADER})

    def read_csv(self, path: pathlib.Path) -> list[dict[str, str]]:
        with path.open('r', encoding='utf-8-sig', newline='') as handle:
            return list(csv.DictReader(handle))

    def write_runtime(self, path: pathlib.Path, rows: list[dict]) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding='utf-8')

    def write_workbook(self, path: pathlib.Path, rows: list[dict[str, str]]) -> None:
        write_workbook_rows(path, rows, regions_file=None)

    def row(
        self,
        account_id: str,
        region_id: int,
        account: str,
        *,
        password: str = 'fixture-password',
        token_status: str = '',
        login_material_path: str = '',
        player_id: str = '',
    ) -> dict[str, str]:
        return {
            'account_id': account_id,
            'region_id': str(region_id),
            'cross_server_name': f'cross-{region_id}',
            'server_range': f'{311000 + region_id}-{311000 + region_id}',
            'account': account,
            'password': password,
            'top_n': '3',
            'login_material_path': login_material_path,
            'player_id': player_id,
            'token_status': token_status,
        }

    def test_merges_workbook_rows_and_preserves_existing_state_and_unrelated_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            workbook = root / 'external.xlsx'
            private_csv = root / 'runtime' / 'cross_accounts.private.csv'
            runtime_json = root / 'runtime' / 'cross_accounts.local.json'
            target_workbook = root / 'runtime' / 'local-accounts.xlsx'
            existing_csv = [
                self.row('existing-408', 408, 'updated-user', password='old-password', token_status='valid', login_material_path='old-login.json', player_id='408001'),
                self.row('old-rating-409', 409, 'old-rating', password='old-password', token_status='valid', login_material_path='old-409.json', player_id='409001'),
                self.row('unrelated-410', 410, 'unrelated', password='other-password', token_status='pending'),
            ]
            self.write_csv(private_csv, existing_csv)
            self.write_runtime(runtime_json, [
                {
                    'id': 'existing-408',
                    'label': 'existing',
                    'regionId': 408,
                    'crossServerName': 'old-name',
                    'loginMaterialPath': 'old-login.json',
                    'playerId': 408001,
                    'tokenStatus': 'valid',
                    'lastVerifiedAt': '2026-08-01T00:00:00Z',
                    'lastCollectedAt': '2026-08-01T01:00:00Z',
                    'ratingAccount': False,
                },
                {
                    'id': 'old-rating-409',
                    'label': 'old rating',
                    'regionId': 409,
                    'loginMaterialPath': 'old-409.json',
                    'playerId': 409001,
                    'tokenStatus': 'valid',
                    'lastVerifiedAt': '2026-08-01T00:00:00Z',
                    'ratingAccount': True,
                },
                {
                    'id': 'unrelated-410',
                    'label': 'unrelated',
                    'regionId': 410,
                    'tokenStatus': 'pending',
                    'ratingAccount': False,
                },
            ])
            self.write_workbook(workbook, [
                self.row('existing-408', 408, 'updated-user', password='new-password'),
                self.row('new-rating-409', 409, 'new-rating', password='new-rating-password'),
            ])
            workbook_before = workbook.read_bytes()

            result = import_workbook(
                workbook,
                private_csv,
                runtime_json,
                private_workbook=target_workbook,
            )

            self.assertEqual(result['workbookRows'], 2)
            self.assertEqual(result['matchedRows'], 1)
            self.assertEqual(result['newRows'], 1)
            self.assertEqual(result['runtimeUpdated'], 1)
            self.assertEqual(result['runtimeCreated'], 1)
            self.assertEqual(result['ratingCleared'], 1)
            self.assertEqual(result['regionsAffected'], 2)
            self.assertEqual(result['ratingAccountsAfter'], 2)

            csv_rows = self.read_csv(private_csv)
            self.assertEqual(len(csv_rows), 4)
            merged = next(row for row in csv_rows if row['account_id'] == 'existing-408')
            self.assertEqual(merged['password'], 'new-password')
            self.assertEqual(merged['login_material_path'], 'old-login.json')
            self.assertEqual(merged['token_status'], 'valid')
            self.assertIn('unrelated-410', {row['account_id'] for row in csv_rows})
            self.assertEqual(workbook.read_bytes(), workbook_before)
            target_rows = read_workbook_rows(target_workbook)
            self.assertEqual(len(target_rows), 4)
            self.assertEqual(
                read_sync_state(private_csv).get('workbookSha256'),
                workbook_fingerprint(target_workbook),
            )
            csv_after_import = self.read_csv(private_csv)
            sync_csv_from_workbook(private_csv, workbook_path=target_workbook, regions_file=None)
            self.assertEqual(self.read_csv(private_csv), csv_after_import)

            runtime_rows = json.loads(runtime_json.read_text(encoding='utf-8'))
            by_id = {row['id']: row for row in runtime_rows}
            self.assertEqual(by_id['existing-408']['loginMaterialPath'], 'old-login.json')
            self.assertEqual(by_id['existing-408']['tokenStatus'], 'valid')
            self.assertTrue(by_id['existing-408']['ratingAccount'])
            self.assertFalse(by_id['old-rating-409']['ratingAccount'])
            self.assertTrue(by_id['new-rating-409']['ratingAccount'])
            self.assertIn('unrelated-410', by_id)
            self.assertNotIn('password', json.dumps(runtime_rows, ensure_ascii=False).lower())
            self.assertTrue(private_csv.with_suffix('.sync-state.json').exists())

    def test_region_and_account_fallback_keeps_existing_account_id(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            workbook = root / 'external.xlsx'
            private_csv = root / 'cross_accounts.private.csv'
            runtime_json = root / 'cross_accounts.local.json'
            self.write_csv(private_csv, [self.row('legacy-id', 408, 'same-user', password='old-password')])
            self.write_runtime(runtime_json, [{
                'id': 'legacy-id',
                'label': 'legacy',
                'regionId': 408,
                'loginMaterialPath': 'legacy-login.json',
                'tokenStatus': 'expired',
                'ratingAccount': False,
            }])
            self.write_workbook(workbook, [self.row('', 408, 'same-user', password='new-password')])

            result = import_workbook(workbook, private_csv, runtime_json)

            self.assertEqual(result['matchedRows'], 1)
            self.assertEqual(result['newRows'], 0)
            rows = self.read_csv(private_csv)
            self.assertEqual(rows[0]['account_id'], 'legacy-id')
            self.assertEqual(rows[0]['password'], 'new-password')
            saved = json.loads(runtime_json.read_text(encoding='utf-8'))[0]
            self.assertEqual(saved['id'], 'legacy-id')
            self.assertEqual(saved['loginMaterialPath'], 'legacy-login.json')
            self.assertEqual(saved['tokenStatus'], 'expired')
            self.assertTrue(saved['ratingAccount'])

    def test_duplicate_workbook_regions_fail_before_any_write(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            workbook = root / 'external.xlsx'
            private_csv = root / 'cross_accounts.private.csv'
            runtime_json = root / 'cross_accounts.local.json'
            self.write_csv(private_csv, [self.row('existing', 408, 'existing')])
            self.write_runtime(runtime_json, [{'id': 'existing', 'regionId': 408, 'ratingAccount': False}])
            self.write_workbook(workbook, [
                self.row('one', 411, 'one'),
                self.row('two', 411, 'two'),
            ])
            target_workbook = private_csv.with_suffix('.xlsx')
            self.write_workbook(target_workbook, [self.row('existing', 408, 'existing')])
            csv_before = private_csv.read_bytes()
            runtime_before = runtime_json.read_bytes()
            target_before = target_workbook.read_bytes()

            with self.assertRaises(ImportValidationError):
                import_workbook(workbook, private_csv, runtime_json)

            self.assertEqual(private_csv.read_bytes(), csv_before)
            self.assertEqual(runtime_json.read_bytes(), runtime_before)
            self.assertEqual(target_workbook.read_bytes(), target_before)
            self.assertFalse(private_csv.with_suffix('.sync-state.json').exists())

    def test_incomplete_rows_are_counted_and_skipped(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            workbook = root / 'external.xlsx'
            private_csv = root / 'cross_accounts.private.csv'
            runtime_json = root / 'cross_accounts.local.json'
            self.write_csv(private_csv, [])
            self.write_runtime(runtime_json, [])
            self.write_workbook(workbook, [
                self.row('valid', 409, 'valid-user'),
                self.row('missing-region', 0, 'incomplete-user'),
                self.row('missing-account', 410, ''),
            ])

            result = import_workbook(workbook, private_csv, runtime_json)

            self.assertEqual(result['workbookRows'], 3)
            self.assertEqual(result['validWorkbookRows'], 1)
            self.assertEqual(result['invalidRows'], 2)
            self.assertEqual(result['regionsAffected'], 1)
            self.assertEqual(len(self.read_csv(private_csv)), 1)
            saved = json.loads(runtime_json.read_text(encoding='utf-8'))
            self.assertEqual(len(saved), 1)
            self.assertTrue(saved[0]['ratingAccount'])

    def test_dry_run_reports_only_counts_and_does_not_write(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            workbook = root / 'external.xlsx'
            private_csv = root / 'cross_accounts.private.csv'
            runtime_json = root / 'cross_accounts.local.json'
            self.write_csv(private_csv, [self.row('existing', 408, 'existing')])
            self.write_runtime(runtime_json, [{'id': 'existing', 'regionId': 408, 'ratingAccount': False}])
            self.write_workbook(workbook, [self.row('new', 409, 'new-user')])
            target_workbook = private_csv.with_suffix('.xlsx')
            self.write_workbook(target_workbook, [self.row('existing', 408, 'existing')])
            csv_before = private_csv.read_bytes()
            runtime_before = runtime_json.read_bytes()
            target_before = target_workbook.read_bytes()

            result = import_workbook(workbook, private_csv, runtime_json, dry_run=True)

            self.assertTrue(result['dryRun'])
            self.assertEqual(result['newRows'], 1)
            self.assertEqual(result['regionsAffected'], 1)
            self.assertEqual(result['ratingAccountsAfter'], 1)
            self.assertEqual(private_csv.read_bytes(), csv_before)
            self.assertEqual(runtime_json.read_bytes(), runtime_before)
            self.assertEqual(target_workbook.read_bytes(), target_before)
            self.assertFalse(private_csv.with_suffix('.sync-state.json').exists())

    def test_cli_default_output_contains_counts_without_identifiers_or_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            workbook = root / 'external.xlsx'
            private_csv = root / 'cross_accounts.private.csv'
            runtime_json = root / 'cross_accounts.local.json'
            target_workbook = root / 'local-accounts.xlsx'
            self.write_csv(private_csv, [])
            self.write_runtime(runtime_json, [])
            self.write_workbook(workbook, [self.row('secret-id', 408, 'secret-account')])
            self.write_workbook(target_workbook, [])
            target_before = target_workbook.read_bytes()

            output = io.StringIO()
            with redirect_stdout(output):
                exit_code = main([
                    '--workbook', str(workbook),
                    '--private-csv', str(private_csv),
                    '--private-workbook', str(target_workbook),
                    '--accounts-json', str(runtime_json),
                    '--dry-run',
                ])

            self.assertEqual(exit_code, 0)
            text = output.getvalue()
            self.assertNotIn('secret-id', text)
            self.assertNotIn('secret-account', text)
            self.assertNotIn(str(workbook), text)
            payload = json.loads(text)
            self.assertTrue(payload['ok'])
            self.assertTrue(payload['dryRun'])
            self.assertEqual(payload['workbookRows'], 1)
            self.assertEqual(target_workbook.read_bytes(), target_before)


if __name__ == '__main__':
    unittest.main()
