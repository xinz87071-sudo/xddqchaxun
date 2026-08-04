# -*- coding: utf-8 -*-
from __future__ import annotations

import asyncio
import importlib.util
import json
import pathlib
import tempfile
import unittest
from unittest import mock


SCRIPT = pathlib.Path(__file__).with_name("collect_jiuyou_union_power.py")


def load_module():
    spec = importlib.util.spec_from_file_location("collect_jiuyou_union_power_test_target", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    import sys

    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


class CollectJiuyouUnionPowerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.module = load_module()

    def test_login_source_contract_has_no_plaintext_credentials(self):
        parser = self.module.build_arg_parser()
        args = parser.parse_args(
            [
                "--account-id",
                "cross-410",
                "--server-id",
                "311176",
                "--upper-json",
                "upper.json",
                "--lower-json",
                "lower.json",
            ]
        )
        self.assertEqual(args.account_id, "cross-410")
        self.assertEqual(args.server_id, 311176)
        self.assertEqual(args.login_json, "")

        destinations = {action.dest for action in parser._actions}
        self.assertNotIn("account", destinations)
        self.assertNotIn("password", destinations)
        self.assertNotIn("token", destinations)

        with self.assertRaises(SystemExit):
            parser.parse_args(
                [
                    "--account-id",
                    "cross-410",
                    "--login-json",
                    "existing.json",
                    "--upper-json",
                    "upper.json",
                    "--lower-json",
                    "lower.json",
                ]
            )

    def test_union_targets_are_deduplicated_and_sorted(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            (root / "upper.json").write_text(
                json.dumps(
                    {
                        "groupUnionRows": [
                            {"unionId": 30, "union_name": "下组", "serverId": 330, "gameType": 2, "groupId": 7, "group_rank": 2},
                            {"unionId": 10, "union_name": "首组", "serverId": 110, "gameType": 1, "groupId": 3, "group_rank": 9},
                            {"unionId": 20, "union_name": "中组", "serverId": 220, "gameType": 1, "groupId": 4, "group_rank": 1},
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            (root / "lower.json").write_text(
                json.dumps(
                    {
                        "groupUnionRows": [
                            {"unionId": 30, "union_name": "重复名称", "serverId": 330, "gameType": 2, "groupId": 7, "group_rank": 2},
                            {"unionId": 10, "union_name": "重复首组", "serverId": 110, "gameType": 1, "groupId": 3, "group_rank": 9},
                            {"unionId": 40, "union_name": "末组", "serverId": 440, "gameType": 2, "groupId": 1, "group_rank": 1},
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            rows = self.module.load_union_targets(
                [("上半区", root / "upper.json"), ("下半区", root / "lower.json")]
            )

        self.assertEqual([row["unionId"] for row in rows], [10, 20, 30, 40])
        self.assertEqual(rows[0]["union_name"], "首组")
        self.assertEqual(rows[0]["halves"], ["上半区", "下半区"])
        self.assertEqual(rows[0]["groups"], ["1/3"])
        self.assertEqual(rows[2]["groups"], ["2/7"])

    def test_ret30_reconnect_reuses_one_sdk_refresh(self):
        module = self.module
        direct = module.holy
        direct.clear_login_material_cache()
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            upper = root / "upper.json"
            lower = root / "lower.json"
            payload = {"groupUnionRows": [{"unionId": 101, "union_name": "测试盟", "serverId": 311176, "gameType": 1, "groupId": 1, "group_rank": 1}]}
            upper.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            lower.write_text(json.dumps({"groupUnionRows": []}), encoding="utf-8")

            refresh_calls = []
            connect_calls = []
            request_calls = []

            login_json = root / "login.json"
            login_json.write_text(
                json.dumps(
                    {
                        "results": [
                            {
                                "parsed": {
                                    "ret": 0,
                                    "token": "unit-test-token",
                                    "playerId": 42,
                                    "wsAddress": "wss://unit.test",
                                }
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )

            def fake_refresh(account_id, **kwargs):
                refresh_calls.append(account_id)
                return {"ok": True, "loginMaterialPath": str(login_json)}

            class FakeWebSocket:
                async def send(self, _data):
                    return None

                async def close(self):
                    return None

            async def fake_ws_connect(*_args, **_kwargs):
                connect_calls.append(True)
                return FakeWebSocket()

            async def fake_recv_until(_ws, expected, _timeout, _raw):
                if direct.base.R_PLAYER_LOGIN in expected:
                    return direct.base.R_PLAYER_LOGIN, direct.base.enc_int(1, 0), []
                return direct.base.R_PLAYER_PING, b"", []

            async def fake_member_list(_ws, _player_id, _union_id, _timeout, _raw):
                request_calls.append(True)
                if len(request_calls) == 1:
                    return {"ret": 30, "joinMemberList": []}
                return {"ret": 0, "joinMemberList": [{"fightValue": "10"}]}

            args = module.build_arg_parser().parse_args(
                [
                    "--account-id",
                    "unit-account",
                    "--server-id",
                    "311176",
                    "--upper-json",
                    str(upper),
                    "--lower-json",
                    str(lower),
                    "--accounts-file",
                    str(root / "accounts.json"),
                    "--private-csv",
                    str(root / "accounts.csv"),
                    "--context-json",
                    str(root / "context.json"),
                    "--device-profiles-json",
                    str(root / "devices.json"),
                    "--output-dir",
                    str(root / "materials"),
                    "--jobs-dir",
                    str(root / "jobs"),
                    "--retry-sleep",
                    "0",
                    "--sleep",
                    "0",
                    "--ret-retries",
                    "1",
                ]
            )

            with mock.patch.object(direct.refresh_login_material_from_credentials, "refresh_account_login_material", side_effect=fake_refresh), mock.patch.object(direct.base.websockets, "connect", side_effect=fake_ws_connect), mock.patch.object(direct.base, "recv_until", side_effect=fake_recv_until), mock.patch.object(module.holy, "request_member_list", side_effect=fake_member_list):
                artifact = asyncio.run(module.collect(args))

        self.assertEqual(refresh_calls, ["unit-account"])
        self.assertEqual(len(connect_calls), 2)
        self.assertEqual(len(request_calls), 2)
        self.assertEqual(artifact["okCount"], 1)
        self.assertEqual(artifact["unions"][0]["power"], 10)


if __name__ == "__main__":
    unittest.main()
