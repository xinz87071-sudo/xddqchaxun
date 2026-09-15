import csv
import pathlib
import tempfile
import unittest

from openpyxl import load_workbook

from private_accounts_workbook import (
    PRIVATE_ACCOUNT_HEADER,
    sort_rows,
    sync_csv_from_workbook,
    sync_workbook_from_csv,
    write_workbook_rows,
    workbook_path_for_csv,
)


class PrivateAccountsWorkbookTests(unittest.TestCase):
    def write_csv(self, path: pathlib.Path, rows: list[dict[str, str]]) -> None:
        with path.open('w', encoding='utf-8-sig', newline='') as handle:
            writer = csv.DictWriter(handle, fieldnames=PRIVATE_ACCOUNT_HEADER)
            writer.writeheader()
            writer.writerows({key: row.get(key, '') for key in PRIVATE_ACCOUNT_HEADER} for row in rows)

    def read_csv(self, path: pathlib.Path) -> list[dict[str, str]]:
        with path.open('r', encoding='utf-8-sig', newline='') as handle:
            return list(csv.DictReader(handle))

    def sample_row(self, password: str = '0123456789.') -> dict[str, str]:
        return {
            'account_id': 'cross-371-fixture-account',
            'region_id': '371',
            'cross_server_name': '蓬莱1-方丈12',
            'server_range': '310481-310512',
            'account': 'fixture-account',
            'password': password,
            'top_n': '3',
            'token_status': 'pending',
        }

    def test_sync_creates_text_formatted_workbook_from_csv(self):
        with tempfile.TemporaryDirectory() as tmp:
            private_csv = pathlib.Path(tmp) / 'cross_accounts.private.csv'
            self.write_csv(private_csv, [self.sample_row()])

            rows = sync_csv_from_workbook(private_csv)

            workbook_path = workbook_path_for_csv(private_csv)
            self.assertTrue(workbook_path.exists())
            self.assertEqual(rows[0]['password'], '0123456789.')
            sheet = load_workbook(workbook_path, data_only=False).active
            password_cell = sheet.cell(row=2, column=PRIVATE_ACCOUNT_HEADER.index('password') + 1)
            self.assertEqual(password_cell.value, '0123456789.')
            self.assertEqual(password_cell.data_type, 's')
            self.assertEqual(password_cell.number_format, '@')

    def test_sync_filters_xml_10_control_characters_only_in_workbook_copy(self):
        with tempfile.TemporaryDirectory() as tmp:
            private_csv = pathlib.Path(tmp) / 'cross_accounts.private.csv'
            raw_password = 'before\x01middle\x0bafter\tline\nnext\rrow'
            row = self.sample_row(password=raw_password)
            self.write_csv(private_csv, [row])
            original_csv = private_csv.read_bytes()

            rows = sync_workbook_from_csv(private_csv)

            self.assertEqual(rows[0]['password'], raw_password)
            self.assertEqual(private_csv.read_bytes(), original_csv)
            workbook_path = workbook_path_for_csv(private_csv)
            sheet = load_workbook(workbook_path, data_only=False).active
            password_cell = sheet.cell(row=2, column=PRIVATE_ACCOUNT_HEADER.index('password') + 1)
            self.assertEqual(password_cell.value, 'beforemiddleafter\tline\nnext\rrow')

    def test_sync_keeps_normal_unicode_in_workbook_copy(self):
        with tempfile.TemporaryDirectory() as tmp:
            private_csv = pathlib.Path(tmp) / 'cross_accounts.private.csv'
            row = self.sample_row(password='中文🙂\t保留')
            self.write_csv(private_csv, [row])

            rows = sync_workbook_from_csv(private_csv)

            self.assertEqual(rows[0]['password'], '中文🙂\t保留')
            workbook_path = workbook_path_for_csv(private_csv)
            sheet = load_workbook(workbook_path, data_only=False).active
            password_cell = sheet.cell(row=2, column=PRIVATE_ACCOUNT_HEADER.index('password') + 1)
            self.assertEqual(password_cell.value, '中文🙂\t保留')

    def test_external_workbook_edit_is_imported_to_runtime_csv(self):
        with tempfile.TemporaryDirectory() as tmp:
            private_csv = pathlib.Path(tmp) / 'cross_accounts.private.csv'
            self.write_csv(private_csv, [self.sample_row(password='old-password')])
            sync_csv_from_workbook(private_csv)
            workbook_path = workbook_path_for_csv(private_csv)
            workbook = load_workbook(workbook_path)
            sheet = workbook.active
            password_cell = sheet.cell(row=2, column=PRIVATE_ACCOUNT_HEADER.index('password') + 1)
            password_cell.value = '0123456789.'
            password_cell.number_format = '@'
            workbook.save(workbook_path)

            rows = sync_csv_from_workbook(private_csv)

            self.assertEqual(rows[0]['password'], '0123456789.')
            self.assertEqual(self.read_csv(private_csv)[0]['password'], '0123456789.')

    def test_explicit_external_workbook_is_imported_to_runtime_csv(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            private_csv = root / 'runtime' / 'cross_accounts.private.csv'
            external_workbook = root / 'vault' / 'cross_accounts.private.xlsx'
            private_csv.parent.mkdir()
            self.write_csv(private_csv, [self.sample_row(password='old-password')])
            write_workbook_rows(external_workbook, [self.sample_row(password='new-password')])

            rows = sync_csv_from_workbook(private_csv, workbook_path=external_workbook)

            self.assertEqual(rows[0]['password'], 'new-password')
            self.assertEqual(self.read_csv(private_csv)[0]['password'], 'new-password')

    def test_export_keeps_user_password_column_width(self):
        with tempfile.TemporaryDirectory() as tmp:
            private_csv = pathlib.Path(tmp) / 'cross_accounts.private.csv'
            self.write_csv(private_csv, [self.sample_row()])
            sync_csv_from_workbook(private_csv)
            workbook_path = workbook_path_for_csv(private_csv)
            password_column = chr(ord('A') + PRIVATE_ACCOUNT_HEADER.index('password'))
            workbook = load_workbook(workbook_path)
            workbook.active.column_dimensions[password_column].width = 31
            workbook.save(workbook_path)

            rows = self.read_csv(private_csv)
            rows[0]['token_status'] = 'valid'
            self.write_csv(private_csv, rows)
            sync_workbook_from_csv(private_csv)

            sheet = load_workbook(workbook_path, data_only=False).active
            self.assertEqual(sheet.column_dimensions[password_column].width, 31)
            password_cell = sheet.cell(row=2, column=PRIVATE_ACCOUNT_HEADER.index('password') + 1)
            self.assertEqual(password_cell.value, '0123456789.')
            self.assertEqual(password_cell.number_format, '@')

    def test_sort_rows_uses_server_range_start_before_region_metadata(self):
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

        sorted_rows = sort_rows(rows, regions_file=None)

        self.assertEqual([row['server_range'] for row in sorted_rows], [
            '310001-310032',
            '313649-313680',
        ])

    def test_sync_csv_returns_sorted_rows_when_workbook_fingerprint_is_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            private_csv = pathlib.Path(tmp) / 'cross_accounts.private.csv'
            rows = [
                self.sample_row(password='first'),
                {
                    **self.sample_row(password='second'),
                    'account_id': 'cross-371',
                    'region_id': '371',
                    'server_range': '310001-310032',
                },
            ]
            self.write_csv(private_csv, rows)
            sync_csv_from_workbook(private_csv)

            self.write_csv(private_csv, rows)
            synced_rows = sync_csv_from_workbook(private_csv)

            self.assertEqual([row['server_range'] for row in synced_rows], [
                '310001-310032',
                '310481-310512',
            ])


if __name__ == '__main__':
    unittest.main()
