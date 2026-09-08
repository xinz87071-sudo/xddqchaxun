# -*- coding: utf-8 -*-
from __future__ import annotations

import csv
import importlib.util
import pathlib
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
import asyncio


SCRIPT = pathlib.Path(__file__).with_name("collect_zone1_jiuyou_power.py")


def load_module():
    spec = importlib.util.spec_from_file_location("zone1_power_test_target", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


class Zone1PowerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.module = load_module()

    def write_targets(self, rows):
        temporary = tempfile.NamedTemporaryFile(suffix=".csv", delete=False)
        temporary.close()
        path = pathlib.Path(temporary.name)
        with path.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=["妖盟编号", "妖盟名称"])
            writer.writeheader()
            writer.writerows(rows)
        self.addCleanup(path.unlink, missing_ok=True)
        return path

    def test_load_targets_deduplicates_and_sorts_by_union_id(self):
        path = self.write_targets([
            {"妖盟编号": "3110000002", "妖盟名称": "乙盟"},
            {"妖盟编号": "3110000001", "妖盟名称": "甲盟"},
            {"妖盟编号": "3110000002", "妖盟名称": "乙盟"},
        ])

        self.assertEqual(self.module.load_targets(path), [
            {"unionId": 3110000001, "unionName": "甲盟"},
            {"unionId": 3110000002, "unionName": "乙盟"},
        ])

    def test_load_targets_rejects_conflicting_names_for_one_id(self):
        path = self.write_targets([
            {"妖盟编号": "3110000001", "妖盟名称": "甲盟"},
            {"妖盟编号": "3110000001", "妖盟名称": "乙盟"},
        ])

        with self.assertRaisesRegex(RuntimeError, "名称冲突"):
            self.module.load_targets(path)

    def test_regular_member_power_sum_keeps_large_values_as_python_integers(self):
        members = [
            {"playerData": {"fightValue": "99999999999999999999"}},
            {"playerData": {"fightValue": "1"}},
            {"playerData": {"fightValue": "无效"}},
        ]

        self.assertEqual(self.module.sum_regular_member_power(members), 100000000000000000000)

    def test_power_export_is_formatted_as_trillions_with_three_decimal_places(self):
        self.assertEqual(self.module.format_power_as_trillion("1234567890123"), "1.235万亿")
        self.assertEqual(self.module.format_power_as_trillion("0"), "0.000万亿")
        self.assertEqual(self.module.format_power_as_trillion("invalid"), "")

    def test_official_rank_power_wins_for_an_exact_union_match(self):
        power = self.module.official_power_from_union_rows(3110000001, [
            {"baseData": {"unionId": 3110000002}, "fightValue": "999"},
            {"baseData": {"unionId": 3110000001}, "fightValue": "100000000000000000001"},
        ])

        self.assertEqual(power, "100000000000000000001")

    def test_missing_or_invalid_official_rank_power_uses_detail_fallback(self):
        self.assertIsNone(self.module.official_power_from_union_rows(3110000001, []))
        self.assertIsNone(self.module.official_power_from_union_rows(3110000001, [
            {"baseData": {"unionId": 3110000001}, "fightValue": "invalid"},
        ]))
        self.assertEqual(self.module.server_id_from_union_id(3110000001), 311000)
        self.assertEqual(self.module.server_id_from_union_id(31186752806), 3118675)

    def test_output_contains_only_requested_columns(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = pathlib.Path(temporary) / "result.csv"
            self.module.write_output(output, [{
                "unionId": 3110000001,
                "unionName": "甲盟",
                "power": "100000000000000000000",
                "collectedAt": "2026-08-07T12:00:00+08:00",
            }])
            with output.open("r", encoding="utf-8-sig", newline="") as handle:
                reader = csv.DictReader(handle)
                rows = list(reader)

        self.assertEqual(reader.fieldnames, ["采集时间", "妖盟编号", "妖盟名称", "妖盟战力"])
        self.assertEqual(rows, [{
            "采集时间": "2026-08-07T12:00:00+08:00",
            "妖盟编号": "3110000001",
            "妖盟名称": "甲盟",
            "妖盟战力": "100000000.000万亿",
        }])

    def test_output_path_always_adds_the_timestamp_before_csv_extension(self):
        path = self.module.timestamped_output_path(
            "results/一战区九幽妖盟战力.csv",
            "20260807_123456",
        )

        self.assertEqual(str(path), "results\\一战区九幽妖盟战力_20260807_123456.csv")

    def test_rating_pool_only_returns_eligible_rating_accounts(self):
        with tempfile.TemporaryDirectory() as temporary:
            accounts_file = pathlib.Path(temporary) / "accounts.json"
            accounts_file.write_text(
                """[
                  {"id": "rating-ready", "regionId": 2, "ratingAccount": true, "tokenStatus": "valid"},
                  {"id": "rating-error", "regionId": 1, "ratingAccount": true, "tokenStatus": "error"},
                  {"id": "ordinary", "regionId": 1, "ratingAccount": false, "tokenStatus": "valid"}
                ]""",
                encoding="utf-8",
            )
            accounts = self.module.load_rating_account_pool(accounts_file)

        self.assertEqual(accounts, [{
            "id": "rating-ready",
            "regionId": 2,
            "tokenStatus": "valid",
            "hasLoginMaterial": False,
        }])

    def test_auto_selection_prefers_currently_valid_rating_account(self):
        selected = self.module.select_rating_account_ids([
            {"id": "pending", "regionId": 1, "tokenStatus": "pending", "hasLoginMaterial": True},
            {"id": "valid", "regionId": 2, "tokenStatus": "valid", "hasLoginMaterial": False},
            {"id": "ready", "regionId": 1, "tokenStatus": "ready", "hasLoginMaterial": True},
        ], "auto", 2)

        self.assertEqual(selected, ["ready", "valid"])

    def test_pool_offset_selects_the_next_rating_account_batch(self):
        selected = self.module.select_rating_account_ids([
            {"id": "first", "regionId": 1, "tokenStatus": "valid", "hasLoginMaterial": True},
            {"id": "second", "regionId": 2, "tokenStatus": "valid", "hasLoginMaterial": True},
            {"id": "third", "regionId": 3, "tokenStatus": "valid", "hasLoginMaterial": True},
        ], "auto", 2, offset=1)

        self.assertEqual(selected, ["second", "third"])

    def test_region_selection_only_uses_accounts_from_that_region(self):
        selected = self.module.select_rating_account_ids([
            {"id": "other-region", "regionId": 406, "tokenStatus": "valid", "hasLoginMaterial": True},
            {"id": "target-pending", "regionId": 407, "tokenStatus": "pending", "hasLoginMaterial": True},
            {"id": "target-valid", "regionId": 407, "tokenStatus": "valid", "hasLoginMaterial": False},
        ], "auto", 2, region_id=407)

        self.assertEqual(selected, ["target-valid", "target-pending"])

    def test_region_selection_rejects_when_no_eligible_account_exists(self):
        with self.assertRaisesRegex(RuntimeError, "指定跨服区域"):
            self.module.select_rating_account_ids([
                {"id": "other-region", "regionId": 406, "tokenStatus": "valid", "hasLoginMaterial": True},
            ], "auto", 1, region_id=407)

    def test_regular_union_unavailable_reconnects_once_before_final_failure(self):
        args = SimpleNamespace(ret_retries=1, timeout=1, reconnect_sleep=0)
        target = {"unionId": 3110000001, "unionName": "甲盟"}
        initial_connection = (object(), 1, [])
        refreshed_connection = (object(), 2, [])

        with (
            patch.object(
                self.module,
                "request_official_rank_power",
                new=AsyncMock(side_effect=[None, "1000000000000"]),
            ),
            patch.object(
                self.module,
                "request_regular_detail_power",
                new=AsyncMock(return_value=None),
            ) as detail_request,
            patch.object(self.module, "close_socket", new=AsyncMock()) as close_socket,
            patch.object(
                self.module,
                "connect_worker",
                new=AsyncMock(return_value=refreshed_connection),
            ) as reconnect,
        ):
            result, connection = asyncio.run(self.module.request_target(
                args,
                target,
                initial_connection,
                pathlib.Path("login.json"),
                asyncio.Event(),
            ))

        self.assertTrue(result["ok"])
        self.assertEqual(result["method"], "official_rank")
        self.assertEqual(connection, refreshed_connection)
        self.assertEqual(detail_request.await_count, 1)
        self.assertEqual(close_socket.await_count, 1)
        self.assertEqual(reconnect.await_count, 1)

    def test_explicit_selection_rejects_a_non_rating_account(self):
        with self.assertRaisesRegex(RuntimeError, "评级账号"):
            self.module.select_rating_account_id([
                {"id": "rating-only", "regionId": 2, "tokenStatus": "valid", "hasLoginMaterial": True},
            ], "ordinary")

    def test_anti_abuse_markers_cover_captcha_and_risk_control(self):
        self.assertTrue(self.module.looks_like_anti_abuse("验证码"))
        self.assertTrue(self.module.looks_like_anti_abuse("risk control"))
        self.assertFalse(self.module.looks_like_anti_abuse("ret=30"))

    def test_safe_failure_message_hides_sdk_error_details(self):
        message = self.module.safe_failure_message(RuntimeError("验证码：private detail"))
        self.assertEqual(message, "[停止] 账号 SDK 登录触发验证码或风控，请完成验证或稍后再试")

    def test_safe_failure_message_explains_no_refresh_login_material_stop(self):
        message = self.module.safe_failure_message(RuntimeError(self.module.NO_LOGIN_MATERIAL_ERROR))
        self.assertEqual(message, "[停止] 所选账号没有可用的现有 WSS 登录材料；已跳过 SDK 登录")

    def test_parser_uses_rating_account_pool_without_plaintext_credentials(self):
        parser = self.module.build_arg_parser()
        args = parser.parse_args([])

        self.assertEqual(args.rating_account_id, "auto")
        self.assertEqual(args.concurrency, 8)
        self.assertEqual(args.pool_size, 8)
        self.assertEqual(args.pool_offset, 0)
        self.assertEqual(args.rating_region_id, 0)
        self.assertEqual(args.sleep, 0.1)
        self.assertFalse(args.no_sdk_refresh)
        destinations = {action.dest for action in parser._actions}
        self.assertNotIn("account_id", destinations)
        self.assertNotIn("account", destinations)
        self.assertNotIn("password", destinations)
        self.assertNotIn("token", destinations)


if __name__ == "__main__":
    unittest.main()
