"""Regression tests for registration-discovered union collection targets.

These tests deliberately exercise the production ``load_union_rows`` function
with only temporary JSON and SQLite fixtures.  They never construct a game
session or call a network endpoint.
"""

from __future__ import annotations

import json
import pathlib
import sqlite3
import tempfile
import unittest

import collect_full_member_pool as member_pool
import collect_full_union_pool as union_pool


class RegistrationDiscoveryCollectionTests(unittest.TestCase):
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
