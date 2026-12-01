"""Regression tests for registration-discovered union collection targets.

These tests deliberately exercise the production ``load_union_rows`` function
with only temporary JSON and SQLite fixtures.  They never construct a game
session or call a network endpoint.
"""

from __future__ import annotations

from contextlib import closing
import asyncio
import json
import pathlib
import sqlite3
import tempfile
import unittest
from unittest import mock
from types import SimpleNamespace

import collect_full_member_pool as member_pool
import collect_full_union_pool as union_pool


class RegistrationDiscoveryCollectionTests(unittest.TestCase):
    def test_exact_power_rejects_unconfirmed_detail_identity_or_partial_power(self):
        target = {"union_id": "3100010009", "server_id": 310001, "region_id": 7, "_exact_refresh": True}
        session = SimpleNamespace(candidate=SimpleNamespace(player_id=1, account_id="fixture"),
                                  websocket=SimpleNamespace(send=mock.AsyncMock()))
        for home, powers in ((310002, ["123", "345"]), (310001, ["123", "0"])):
            decoded = {"ret": 0, "otherUnionData": {"baseData": {
                "memberNum": 2, "serverId": home, "unionId": 3100010009,
            }}, "memberList": [{"playerData": {"playerId": i, "fightValue": power}}
                                for i, power in enumerate(powers, 10)]}
            with mock.patch.object(union_pool.base, "recv_until", new=mock.AsyncMock(
                    return_value=(union_pool.base.R_UNION_DETAIL, b"fixture", []))), \
                    mock.patch.object(union_pool.base, "decode_rsp_union_detail", return_value=decoded):
                result = asyncio.run(union_pool.query_union_detail_summary(session, target, 1.0))
            self.assertEqual(result["status"], "unavailable")

    def test_exact_target_reads_only_the_requested_one_entry_index(self):
        union_id = "3100010009"
        target = {"union_id": union_id, "server_id": 310001, "region_id": 7}
        with tempfile.TemporaryDirectory() as temp_dir:
            index = pathlib.Path(temp_dir) / "target_index.json"
            index.write_text(json.dumps({"unions": [target]}), encoding="utf-8")
            with mock.patch.object(
                union_pool, "load_discovered_registration_unions",
                side_effect=AssertionError("unrelated guild catalog was read"),
            ):
                self.assertEqual(
                    union_pool.load_union_rows(index, exact_union_id=union_id),
                    [target],
                )
                for rows in ([], [target, target], [{**target, "union_id": "3100010001"}],
                             [{**target, "region_id": 0}]):
                    with self.subTest(rows=rows), self.assertRaises(RuntimeError):
                        index.write_text(json.dumps({"unions": rows}), encoding="utf-8")
                        union_pool.load_union_rows(index, exact_union_id=union_id)

    def test_exact_target_still_respects_management_exclusions(self):
        union_id = "3100010009"
        with tempfile.TemporaryDirectory() as temp_dir:
            root = pathlib.Path(temp_dir)
            index = root / "target_index.json"
            db = root / "management.sqlite3"
            index.write_text(json.dumps({"unions": [
                {"union_id": union_id, "server_id": 310001, "region_id": 7},
            ]}), encoding="utf-8")
            with closing(sqlite3.connect(db)) as connection, connection:
                connection.execute("CREATE TABLE site_managed_alliances (union_id TEXT, status TEXT)")
                connection.execute("INSERT INTO site_managed_alliances VALUES (?, 'excluded')", (union_id,))
            with self.assertRaisesRegex(RuntimeError, "excluded"):
                union_pool.load_union_rows(index, management_db=db, exact_union_id=union_id)

    def test_both_collectors_parse_exact_target_with_isolated_paths(self):
        union_id = "3100010009"
        with tempfile.TemporaryDirectory() as temp_dir:
            root = pathlib.Path(temp_dir)
            index = root / "target_index.json"
            output = root / "job"
            for collector in (union_pool, member_pool):
                with self.subTest(collector=collector.__name__), mock.patch(
                    "sys.argv", [
                        "collector", "--exact-union-id", union_id, "--index-json", str(index),
                        "--output-dir", str(output),
                    ],
                ):
                    self.assertEqual(collector.parse_args().exact_union_id, union_id)
                for args in (
                    ["--index-json", str(index)],
                    ["--output-dir", str(output)],
                    ["--index-json", str(index), "--output-dir", str(collector.DEFAULT_OUTPUT_DIR)],
                    ["--index-json", str(index), "--output-dir", str(output), "--only-pending-today"],
                ):
                    with self.subTest(collector=collector.__name__, args=args), mock.patch(
                        "sys.argv", ["collector", "--exact-union-id", union_id, *args]
                    ), mock.patch("sys.stderr"), self.assertRaises(SystemExit) as failure:
                        collector.parse_args()
                    self.assertEqual(failure.exception.code, 2)

    def test_discovered_union_is_shared_by_power_and_member_loaders_with_dedupe_and_exclusion(self):
        """A discovered union becomes one target for both daily collectors.

        The fixture intentionally includes:

        * a union already present in the reference index and again in
          ``discovered_unions.json``;
        * a newly discovered, non-excluded union;
        * a discovered union marked ``excluded`` in a temporary management DB;
        * known reference-index unions which remain non-excluded targets.

        Calling the member collector's imported ``pool`` alias is important:
        ``collect_full_member_pool.run`` uses that same shared loader instead
        of maintaining a separate source list.
        """

        with tempfile.TemporaryDirectory(prefix="registration-discovery-") as temp_dir:
            runtime_root = pathlib.Path(temp_dir) / "runtime"
            index_path = (
                runtime_root
                / "outputs"
                / "reference_union_index"
                / "reference_union_index_latest.json"
            )
            discovered_path = (
                runtime_root
                / "outputs"
                / "registration_discovery"
                / "discovered_unions.json"
            )
            management_db = runtime_root / "data" / "site_auth.sqlite3"
            index_path.parent.mkdir(parents=True)
            discovered_path.parent.mkdir(parents=True)
            management_db.parent.mkdir(parents=True)

            index_path.write_text(
                json.dumps(
                    {
                        "unions": [
                            {
                                "union_id": "3100010001",
                                "alliance_name": "已知未排除妖盟",
                                "region_id": 1,
                            },
                            {
                                "union_id": "3100010002",
                                "alliance_name": "引用中的重复妖盟",
                                "region_id": 2,
                            },
                            {
                                "union_id": "3100010003",
                                "alliance_name": "已知正常妖盟",
                                "region_id": 3,
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )
            discovered_path.write_text(
                json.dumps(
                    {
                        "unions": [
                            {
                                "union_id": "3100010002",
                                "alliance_name": "注册发现的重复妖盟",
                                "region_id": 22,
                            },
                            {
                                "union_id": "3100010099",
                                "alliance_name": "首页新添加妖盟",
                                "region_id": 9,
                                "region_label": "合成测试区9",
                            },
                            {
                                "union_id": "3100010088",
                                "alliance_name": "已排除发现妖盟",
                                "region_id": 8,
                            },
                        ]
                    }
                ),
                encoding="utf-8",
            )

            connection = sqlite3.connect(management_db)
            try:
                connection.execute(
                    """
                    create table site_managed_alliances (
                        union_id text not null,
                        status text not null
                    )
                    """
                )
                connection.execute(
                    "insert into site_managed_alliances (union_id, status) values (?, ?)",
                    ("3100010088", "excluded"),
                )
                connection.commit()
            finally:
                connection.close()

            # This identity check is the evidence that the member collector
            # delegates target loading to collect_full_union_pool, rather than
            # maintaining an independent target/discovery implementation.
            self.assertIs(member_pool.pool, union_pool)
            self.assertIs(member_pool.pool.load_union_rows, union_pool.load_union_rows)

            power_targets = union_pool.load_union_rows(
                index_path,
                management_db=management_db,
            )
            member_targets = member_pool.pool.load_union_rows(
                index_path,
                management_db=management_db,
            )

            expected_ids = [
                "3100010001",
                "3100010002",
                "3100010003",
                "3100010099",
            ]
            self.assertEqual(
                [target["union_id"] for target in power_targets], expected_ids
            )
            self.assertEqual(member_targets, power_targets)

            # The registration-only union is therefore present in both daily
            # power and member target lists, while the duplicate has one target
            # and the explicitly excluded union has none.
            self.assertEqual(
                sum(target["union_id"] == "3100010099" for target in power_targets),
                1,
            )
            self.assertEqual(
                sum(target["union_id"] == "3100010002" for target in power_targets),
                1,
            )
            self.assertNotIn("3100010088", expected_ids)
            self.assertEqual(
                next(
                    target["alliance_name"]
                    for target in power_targets
                    if target["union_id"] == "3100010002"
                ),
                "注册发现的重复妖盟",
            )
            self.assertEqual(
                next(
                    target["alliance_name"]
                    for target in power_targets
                    if target["union_id"] == "3100010099"
                ),
                "首页新添加妖盟",
            )


if __name__ == "__main__":
    unittest.main()
