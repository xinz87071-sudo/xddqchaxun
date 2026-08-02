import pathlib
import tempfile
import unittest

from openpyxl import load_workbook

from collect_cross_union_power import (
    EXPORT_COLUMNS,
    build_result_rows,
    collect_accounts,
    is_login_material_error,
    write_export,
)


class CrossUnionPowerExportTests(unittest.TestCase):
    def account(self, account_id: str = 'cross-371') -> dict[str, object]:
        return {
            'id': account_id,
            'regionId': 371,
            'crossServerName': '蓬莱1-方丈12',
            'serverRange': '310001-310032',
            'loginMaterialPath': 'login.secrets.json',
        }

    def ranked_unions(self) -> list[dict[str, object]]:
        return [
            {'union_name': '乙', 'unionId': 2, 'serverId': 310002, 'server_text': '蓬莱2', 'union_fight_value': 20, 'union_fight_text': '20', 'amount': 12, 'leaderName': '乙盟主'},
            {'union_name': '甲', 'unionId': 1, 'serverId': 310001, 'server_text': '蓬莱1', 'union_fight_value': 30, 'union_fight_text': '30', 'amount': 13, 'leaderName': '甲盟主'},
            {'union_name': '丙', 'unionId': 3, 'serverId': 310003, 'server_text': '蓬莱3', 'union_fight_value': 10, 'union_fight_text': '10', 'amount': 11, 'leaderName': '丙盟主'},
            {'union_name': '丁', 'unionId': 4, 'serverId': 310004, 'server_text': '蓬莱4', 'union_fight_value': 5, 'union_fight_text': '5', 'amount': 10, 'leaderName': '丁盟主'},
        ]

    def test_build_result_rows_sorts_total_power_and_keeps_top_three_only(self):
        rows = build_result_rows(self.account(), self.ranked_unions(), collected_at='2026-07-31 23:30:00')

        self.assertEqual([row['妖盟排名'] for row in rows], [1, 2, 3])
        self.assertEqual([row['妖盟名称'] for row in rows], ['甲', '乙', '丙'])
        self.assertEqual([row['妖盟总战力'] for row in rows], ['30', '20', '10'])
        self.assertEqual({row['采集时间'] for row in rows}, {'2026-07-31 23:30:00'})
        self.assertNotIn('成员战力', rows[0])
        self.assertNotIn('token', rows[0])

    def test_write_export_writes_xlsx_and_csv_without_sensitive_columns(self):
        rows = build_result_rows(self.account(), self.ranked_unions())
        with tempfile.TemporaryDirectory() as tmp:
            paths = write_export(rows, output_dir=pathlib.Path(tmp), stamp='20260731_120000')

            self.assertTrue(paths['xlsx'].exists())
            self.assertTrue(paths['csv'].exists())
            self.assertTrue(paths['latest_xlsx'].exists())
            self.assertTrue(paths['latest_csv'].exists())
            sheet = load_workbook(paths['xlsx'], data_only=False).active
            self.assertEqual([cell.value for cell in sheet[1]], EXPORT_COLUMNS)
            self.assertEqual(sheet['A2'].value, 371)
            self.assertEqual(sheet['I2'].value, '30')
            self.assertEqual(sheet['I2'].data_type, 's')
            self.assertEqual(sheet['I2'].number_format, '@')
            content = paths['csv'].read_text(encoding='utf-8-sig')
            self.assertNotIn('token', content.lower())
            self.assertNotIn('password', content.lower())


class CrossUnionPowerCollectionTests(unittest.IsolatedAsyncioTestCase):
    def account(self, account_id: str = 'cross-371') -> dict[str, object]:
        return CrossUnionPowerExportTests().account(account_id)

    def ranked_unions(self) -> list[dict[str, object]]:
        return CrossUnionPowerExportTests().ranked_unions()

    async def test_collect_accounts_keeps_success_rows_when_one_cross_server_fails(self):
        good = self.account('cross-371')
        bad = self.account('cross-372')
        bad['regionId'] = 372

        async def fake_fetcher(account: dict[str, object], timeout: float) -> list[dict[str, object]]:
            if account['id'] == 'cross-372':
                raise RuntimeError('妖盟榜超时')
            return self.ranked_unions()

        rows = await collect_accounts([good, bad], timeout=1, fetcher=fake_fetcher)

        self.assertEqual(len(rows), 4)
        self.assertEqual([row['采集状态'] for row in rows], ['成功', '成功', '成功', '失败'])
        self.assertEqual(rows[-1]['跨服编号'], 372)
        self.assertIn('妖盟榜超时', rows[-1]['错误信息'])
        self.assertTrue(rows[-1]['采集时间'])

    async def test_expired_login_material_is_refreshed_then_retried(self):
        account = self.account('cross-371')
        attempts = 0
        refresh_calls = 0

        async def fake_fetcher(current: dict[str, object], timeout: float) -> list[dict[str, object]]:
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise RuntimeError('WS 登录 ret=401')
            self.assertEqual(current['loginMaterialPath'], 'new-login.secrets.json')
            return self.ranked_unions()

        def fake_refresher(current: dict[str, object], timeout: float) -> dict[str, object]:
            nonlocal refresh_calls
            refresh_calls += 1
            return {'loginMaterialPath': 'new-login.secrets.json'}

        rows = await collect_accounts(
            [account],
            timeout=1,
            fetcher=fake_fetcher,
            refresher=fake_refresher,
        )

        self.assertEqual(refresh_calls, 1)
        self.assertEqual(attempts, 2)
        self.assertEqual(len(rows), 3)
        self.assertTrue(all(row['采集状态'] == '成功' for row in rows))

    async def test_union_timeout_does_not_refresh_login_material(self):
        account = self.account('cross-371')
        refresh_calls = 0

        async def fake_fetcher(current: dict[str, object], timeout: float) -> list[dict[str, object]]:
            raise RuntimeError('妖盟榜超时')

        def fake_refresher(current: dict[str, object], timeout: float) -> dict[str, object]:
            nonlocal refresh_calls
            refresh_calls += 1
            return {'loginMaterialPath': 'new-login.secrets.json'}

        rows = await collect_accounts(
            [account],
            timeout=1,
            fetcher=fake_fetcher,
            refresher=fake_refresher,
        )

        self.assertEqual(refresh_calls, 0)
        self.assertEqual(rows[0]['采集状态'], '失败')

    def test_missing_or_invalid_login_material_is_refreshable(self):
        self.assertTrue(is_login_material_error(RuntimeError('登录 JSON 文件不存在')))
        self.assertTrue(is_login_material_error(RuntimeError('未找到 ret=0 的 player login 结果')))
        self.assertFalse(is_login_material_error(RuntimeError('妖盟榜超时')))


if __name__ == '__main__':
    unittest.main()
