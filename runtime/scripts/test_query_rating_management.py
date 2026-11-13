#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Fixture tests for the read-only monthly rating aggregate."""

from __future__ import annotations

import pathlib
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import contextmanager
from typing import Iterator

from query_rating_management import _valid_rate, query_rating_management
from rating_quota_collection import quota_observation, save_quota_observations


MONTHLY_SCHEMA = """
create table member_union_status (
  region_id integer not null,
  union_id text not null,
  player_id text not null,
  rate text,
  last_seen_at text not null,
  departed_at text,
  primary key(region_id, union_id, player_id)
);
create table member_union_collection_runs (
  region_id integer not null,
  union_id text not null,
  recorded_at text not null,
  member_count integer not null,
  primary key(region_id, union_id, recorded_at)
);
create table member_monthly_ratings (
  rating_month text not null,
  region_id integer not null,
  union_id text not null,
  player_id text not null,
  rate integer not null,
  first_success_at text not null,
  source text,
  primary key(rating_month, region_id, union_id, player_id)
);
create table member_rating_observations (
  job_id text not null,
  attempt_sequence integer not null,
  region_id integer not null,
  union_id text not null,
  player_id text not null,
  rate integer not null,
  recorded_at text not null,
  primary key(job_id, attempt_sequence, player_id)
);
"""


class QueryRatingManagementTests(unittest.TestCase):
    def test_combined_coverage_uses_persisted_exact_caps_and_keeps_five_reasons_distinct(self):
        self.add_run(10, '12345', '2026-10-05T10:00:00+08:00', ['p1', 'p2'])
        self.add_monthly(10, 'p1', 4, '2026-10-05T10:00:00+08:00', union_id='12345', source='game')
        outputs = pathlib.Path(self.temp_dir.name) / 'outputs'
        targets = [{'unionId': '12345', 'sourceRegionIds': [10], 'homeServerId': 310001}]

        def read():
            before = self.db_path.read_bytes()
            result = query_rating_management(self.db_path, '2026-10', targets, evidence_root=outputs)
            self.assertTrue(result['dataAvailable'])
            self.assertEqual(self.db_path.read_bytes(), before)
            return result['rows'][0]

        self.assertEqual(read()['backfillReason'], 'both_missing')
        grades = [{'rate': rate, 'current': int(rate == 4), 'limit': limit}
                  for rate, limit in zip((4, 3, 2, 1), (0, 3, 5, 5))]
        row = quota_observation(10, '12345', 310001, 2, grades, '2026-10-05T10:00:00+08:00', 'union_list_exact')
        save_quota_observations(outputs, [row])
        self.assertEqual(read()['backfillReason'], 'rating_missing')
        self.add_monthly(10, 'p2', 0, '2026-10-05T10:00:00+08:00', union_id='12345', source='game')
        complete = read()
        self.assertEqual(complete['backfillReason'], 'complete')
        self.assertEqual(complete['quotaLimits'], [0, 3, 5, 5])
        save_quota_observations(outputs, [quota_observation(10, '12345', 310001, 2, [],
            '2026-10-06T10:00:00+08:00', 'union_list_exact', retain_invalid=True)])
        self.assertEqual(read()['backfillReason'], 'quota_missing')
        targets[0]['homeServerId'] = None
        self.assertEqual(read()['backfillReason'], 'unknown')

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = pathlib.Path(self.temp_dir.name) / "fixture.sqlite3"
        with self.connect() as db:
            db.executescript(MONTHLY_SCHEMA)

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self.db_path)
        try:
            yield db
            db.commit()
        finally:
            db.close()

    def add_run(
        self,
        region_id: int,
        union_id: str,
        recorded_at: str,
        players: list[str],
    ) -> None:
        with self.connect() as db:
            db.execute(
                "insert into member_union_collection_runs values (?, ?, ?, ?)",
                (region_id, union_id, recorded_at, len(players)),
            )
            for player_id in players:
                db.execute(
                    "insert into member_union_status(region_id, union_id, player_id, last_seen_at, departed_at) values (?, ?, ?, ?, null)",
                    (region_id, union_id, player_id, recorded_at),
                )

    def add_monthly(
        self,
        region_id: int,
        player_id: str,
        rate: int,
        first_success_at: str,
        month: str = "2026-10",
        union_id: str = "u-1",
        source: str = "fixture",
    ) -> None:
        with self.connect() as db:
            db.execute(
                "insert into member_monthly_ratings values (?, ?, ?, ?, ?, ?, ?)",
                (month, region_id, union_id, player_id, rate, first_success_at, source),
            )

    def add_observation(
        self,
        region_id: int,
        player_id: str,
        rate: int,
        recorded_at: str,
        job_id: str = "job",
        union_id: str = "u-1",
    ) -> None:
        with self.connect() as db:
            db.execute(
                "insert into member_rating_observations values (?, 1, ?, ?, ?, ?, ?)",
                (job_id, region_id, union_id, player_id, rate, recorded_at),
            )

    def add_merge_tables(self) -> None:
        with self.connect() as db:
            db.executescript("""
                create table rating_merge_invalidations (
                  region_id integer not null,
                  invalidated_at text not null,
                  event_key text not null
                );
                create table rating_merge_server_invalidations (
                  server_id integer not null,
                  invalidated_at text not null,
                  event_key text not null
                );
            """)

    def invalidate_region(self, region_id: int, at: str) -> None:
        with self.connect() as db:
            db.execute(
                "insert into rating_merge_invalidations values (?, ?, ?)",
                (region_id, at, f"region-{region_id}-{at}"),
            )

    def invalidate_server(self, server_id: int, at: str) -> None:
        with self.connect() as db:
            db.execute(
                "insert into rating_merge_server_invalidations values (?, ?, ?)",
                (server_id, at, f"server-{server_id}-{at}"),
            )

    def query(self, month: str = "2026-10", sources: list[int] | None = None):
        return query_rating_management(
            self.db_path,
            month,
            [{"unionId": "u-1", "sourceRegionIds": sources or [1]}],
        )

    def test_monthly_only_success_is_evidence_but_stale_status_rate_is_not(self) -> None:
        recorded_at = "2026-10-02T00:00:00+08:00"
        self.add_run(1, "u-1", recorded_at, ["p1", "p2"])
        self.add_monthly(1, "p1", 0, "2026-10-03T08:00:00+08:00")
        with self.connect() as db:
            db.execute("update member_union_status set rate = '4' where player_id = 'p2'")

        result = self.query()
        self.assertTrue(result["dataAvailable"])
        self.assertEqual(
            result["rows"][0],
            {
                "unionId": "u-1",
                "rosterKnown": True,
                "totalMembers": 2,
                "ratedMembers": 1,
                "missingMembers": 1,
                "lastRatedAt": "2026-10-03T08:00:00+08:00",
            },
        )

    def test_observation_rescues_blank_monthly_and_monthly_wins_for_same_player(self) -> None:
        run_at = "2026-10-02T00:00:00+08:00"
        self.add_run(1, "u-1", run_at, ["p1", "p2", "p3"])
        self.add_monthly(1, "p1", 0, "2026-10-04T08:00:00+08:00")
        # Later observation for p1 must not replace the monthly snapshot.
        self.add_observation(1, "p1", 4, "2026-10-05T08:00:00+08:00", "retry")
        # An observation fills the member absent from the monthly table; zero is valid.
        self.add_observation(1, "p2", 0, "2026-10-03T08:00:00+08:00", "success")

        row = self.query()["rows"][0]
        self.assertEqual(row["ratedMembers"], 2)
        self.assertEqual(row["missingMembers"], 1)
        self.assertEqual(row["lastRatedAt"], "2026-10-04T08:00:00+08:00")

    def test_monthly_and_observations_are_both_read_even_if_monthly_table_exists(self) -> None:
        self.add_run(1, "u-1", "2026-10-02T00:00:00+08:00", ["p1", "p2"])
        self.add_monthly(1, "p1", 1, "2026-10-03T08:00:00+08:00")
        self.add_observation(1, "p2", 2, "2026-10-04T08:00:00+08:00")
        row = self.query()["rows"][0]
        self.assertEqual((row["totalMembers"], row["ratedMembers"], row["missingMembers"]), (2, 2, 0))

    def test_new_month_does_not_inherit_previous_month_ratings(self) -> None:
        self.add_run(1, "u-1", "2026-11-02T00:00:00+08:00", ["p1"])
        self.add_monthly(1, "p1", 4, "2026-10-03T08:00:00+08:00", month="2026-10")
        row = self.query(month="2026-11")["rows"][0]
        self.assertEqual((row["ratedMembers"], row["missingMembers"]), (0, 1))

    def test_alias_rows_are_deduplicated_and_latest_source_roster_excludes_departed_members(self) -> None:
        old_at = "2026-10-03T00:00:00+08:00"
        latest_at = "2026-10-04T00:00:00+08:00"
        self.add_run(1, "u-1", old_at, ["stale", "p1", "p2"])
        self.add_run(2, "u-1", latest_at, ["p1", "p2"])
        self.add_monthly(1, "p1", 2, "2026-10-05T00:00:00+08:00")
        self.add_monthly(2, "p1", 1, "2026-10-06T00:00:00+08:00")
        self.add_observation(2, "p2", 0, "2026-10-06T00:00:00+08:00")

        row = self.query(sources=[1, 2])["rows"][0]
        self.assertEqual((row["totalMembers"], row["ratedMembers"], row["missingMembers"]), (2, 2, 0))

    def test_merge_cutoffs_filter_each_alias_and_only_fresh_evidence_restores_rating(self) -> None:
        self.add_merge_tables()
        run_at = "2026-10-02 00:00:00"
        self.add_run(1, "u-1", run_at, ["p1", "p2", "p3"])
        self.add_run(2, "u-1", run_at, ["p1", "p2", "p3"])
        for region_id in (1, 2):
            self.add_monthly(region_id, "p1", 4, "2026-10-05 00:00:00")
            self.add_monthly(region_id, "p2", 3, "2026-10-06 00:00:00")
        self.invalidate_region(1, "2026-10-10 00:00:00")
        self.invalidate_region(2, "2026-10-10 00:00:00")
        # A post-cutoff observation on one source alias is real fresh evidence;
        # explicit zero remains a valid success. p2 has no fresh evidence on
        # either alias, so its old monthly rows must not be borrowed.
        self.add_observation(2, "p1", 0, "2026-10-11 00:00:00", "fresh-p1")
        self.add_monthly(1, "p3", 0, "2026-10-12 00:00:00")

        row = self.query(sources=[1, 2])["rows"][0]
        self.assertEqual((row["totalMembers"], row["ratedMembers"], row["missingMembers"]), (3, 2, 1))
        self.assertEqual(row["lastRatedAt"], "2026-10-12 00:00:00")

    def test_server_cutoff_uses_active_status_server_and_keeps_unaffected_server(self) -> None:
        self.add_merge_tables()
        with self.connect() as db:
            db.execute("alter table member_union_status add column server_id integer")
        run_at = "2026-10-02 00:00:00"
        self.add_run(1, "u-1", run_at, ["p1", "p2"])
        with self.connect() as db:
            db.execute("update member_union_status set server_id=7 where player_id='p1'")
            db.execute("update member_union_status set server_id=8 where player_id='p2'")
        self.add_monthly(1, "p1", 4, "2026-10-05 00:00:00")
        self.add_monthly(1, "p2", 0, "2026-10-05 00:00:00")
        self.invalidate_server(7, "2026-10-10 00:00:00")

        row = self.query()["rows"][0]
        self.assertEqual((row["totalMembers"], row["ratedMembers"], row["missingMembers"]), (2, 1, 1))

    def test_future_month_merge_event_does_not_hide_historical_month_rating(self) -> None:
        self.add_merge_tables()
        self.add_run(1, "u-1", "2026-10-02 00:00:00", ["p1"])
        self.add_monthly(1, "p1", 0, "2026-10-05 00:00:00")
        self.invalidate_region(1, "2026-11-01 00:00:00")

        row = self.query(month="2026-10")["rows"][0]
        self.assertEqual((row["ratedMembers"], row["missingMembers"]), (1, 0))

    def test_latest_same_month_upgrade_cutoff_requires_evidence_after_last_event(self) -> None:
        self.add_merge_tables()
        self.add_run(1, "u-1", "2026-10-02 00:00:00", ["p1", "p2"])
        self.add_monthly(1, "p1", 4, "2026-10-12 00:00:00")
        self.add_monthly(1, "p2", 4, "2026-10-12 00:00:00")
        self.invalidate_region(1, "2026-10-10 00:00:00")
        self.invalidate_region(1, "2026-10-15 00:00:00")
        # The first post-upgrade result for p1 is fresh for 4->8, but still
        # predates the subsequent 8->16 invalidation.
        self.add_observation(1, "p1", 0, "2026-10-16 00:00:00", "latest-fresh")

        row = self.query()["rows"][0]
        self.assertEqual((row["totalMembers"], row["ratedMembers"], row["missingMembers"]), (2, 1, 1))
        self.assertEqual(row["lastRatedAt"], "2026-10-16 00:00:00")

    def test_equal_time_alias_rosters_that_disagree_are_unknown(self) -> None:
        same_at = "2026-10-04T00:00:00+08:00"
        self.add_run(1, "u-1", same_at, ["p1", "p2"])
        self.add_run(2, "u-1", same_at, ["p1", "p3"])
        row = self.query(sources=[1, 2])["rows"][0]
        self.assertFalse(row["rosterKnown"])
        self.assertEqual((row["totalMembers"], row["ratedMembers"], row["missingMembers"]), (0, 0, 0))

    def test_no_roster_is_unknown_not_zero_member_complete(self) -> None:
        result = self.query()
        row = result["rows"][0]
        self.assertTrue(result["dataAvailable"])
        self.assertFalse(row["rosterKnown"])
        self.assertIsNone(row["lastRatedAt"])

    def test_missing_tables_and_missing_database_do_not_report_zero_missing(self) -> None:
        with self.connect() as db:
            db.execute("drop table member_union_collection_runs")
        result = self.query()
        self.assertFalse(result["dataAvailable"])
        self.assertEqual(result["rows"], [])
        absent = query_rating_management(
            pathlib.Path(self.temp_dir.name) / "absent.sqlite3",
            "2026-10",
            [{"unionId": "u-1", "sourceRegionIds": [1]}],
        )
        self.assertFalse(absent["dataAvailable"])
        self.assertEqual(absent["rows"], [])

    def test_readonly_query_does_not_add_tables(self) -> None:
        with self.connect() as db:
            before = set(db.execute(
                "select name from sqlite_master where type='table'",
            ).fetchall())
        self.query()
        with self.connect() as db:
            after = set(db.execute(
                "select name from sqlite_master where type='table'",
            ).fetchall())
        self.assertEqual(after, before)

    def test_rate_accepts_only_sqlite_integer_values(self) -> None:
        self.assertTrue(_valid_rate(0))
        self.assertTrue(_valid_rate(4))
        self.assertFalse(_valid_rate(True))
        self.assertFalse(_valid_rate(4.0))
        self.assertFalse(_valid_rate("4"))
        self.assertFalse(_valid_rate("4.0"))

    def test_cli_contract_reads_stdin_and_emits_only_aggregate_counts(self) -> None:
        self.add_run(1, "u-1", "2026-10-02T00:00:00+08:00", ["private-player-id"])
        self.add_monthly(1, "private-player-id", 0, "2026-10-03T08:00:00+08:00")
        script = pathlib.Path(__file__).with_name("query_rating_management.py")
        completed = subprocess.run(
            [sys.executable, str(script), "--db-path", str(self.db_path), "--rating-month", "2026-10"],
            input='{"targets":[{"unionId":"u-1","sourceRegionIds":[1]}]}',
            text=True,
            capture_output=True,
            check=True,
            timeout=10,
        )
        self.assertNotIn("private-player-id", completed.stdout)
        self.assertNotIn("private-player-id", completed.stderr)
        self.assertEqual(
            json.loads(completed.stdout)["rows"][0],
            {
                "unionId": "u-1",
                "rosterKnown": True,
                "totalMembers": 1,
                "ratedMembers": 1,
                "missingMembers": 0,
                "lastRatedAt": "2026-10-03T08:00:00+08:00",
            },
        )

    def test_conflicting_duplicate_target_aliases_are_unknown_not_first_match(self) -> None:
        self.add_run(1, "u-1", "2026-10-02T00:00:00+08:00", ["p1"])
        result = query_rating_management(
            self.db_path,
            "2026-10",
            [
                {"unionId": "u-1", "sourceRegionIds": [1]},
                {"unionId": "u-1", "sourceRegionIds": [2]},
            ],
        )
        self.assertEqual(len(result["rows"]), 1)
        self.assertFalse(result["rows"][0]["rosterKnown"])

    def test_departed_source_alias_cannot_lend_a_server_expired_rating_to_current_roster(self) -> None:
        self.add_run(2, "u-1", "2026-10-01 00:00:00", ["p1"])
        self.add_run(1, "u-1", "2026-10-11 00:00:00", ["p1"])
        self.add_merge_tables()
        with self.connect() as db:
            db.execute('alter table member_union_status add column server_id integer')
            db.execute('update member_union_status set server_id=310001')
            db.execute("update member_union_status set departed_at='2026-10-11 00:00:00' where region_id=2")
            db.execute('insert into member_monthly_ratings values (?,?,?,?,?,?,?)',
                       ('2026-10', 2, 'u-1', 'p1', 4, '2026-10-01 00:00:00', 'fixture'))
        self.invalidate_server(310001, '2026-10-10 00:00:00')
        result = self.query(sources=[1, 2])
        self.assertEqual(result['rows'][0]['totalMembers'], 1)
        self.assertEqual(result['rows'][0]['ratedMembers'], 0)

    def test_same_server_transfer_counts_trusted_current_month_zero_but_not_true_missing(self) -> None:
        self.add_run(1, "old", "2026-10-03 08:00:00", ["moved", "unrated", "legacy", "old-month"])
        self.add_run(1, "u-1", "2026-10-07 08:00:00", ["moved", "unrated", "legacy", "old-month", "direct"])
        with self.connect() as db:
            db.execute("alter table member_union_status add column server_id integer")
            db.execute("update member_union_status set server_id=310001")
        self.add_monthly(1, "moved", 0, "2026-10-02 08:00:00", union_id="old", source="game")
        self.add_monthly(1, "legacy", 4, "2026-10-02 08:00:00", union_id="old", source="legacy-daily")
        self.add_monthly(1, "old-month", 4, "2026-09-30 08:00:00", month="2026-09", union_id="old", source="game")
        self.add_monthly(1, "direct", 3, "2026-10-07 08:00:00")

        row = self.query()["rows"][0]
        self.assertEqual((row["totalMembers"], row["ratedMembers"], row["missingMembers"]), (5, 2, 3))
        self.assertEqual(row["lastRatedAt"], "2026-10-07 08:00:00")

    def test_transfer_requires_exact_server_older_roster_and_explicit_source(self) -> None:
        self.add_run(1, "u-1", "2026-10-07 08:00:00", ["moved", "server-changed", "simultaneous", "later", "foreign"])
        self.add_run(2, "old", "2026-10-03 08:00:00", ["moved", "server-changed", "later"])
        self.add_run(2, "tie", "2026-10-07 08:00:00", ["simultaneous"])
        self.add_run(3, "foreign", "2026-10-03 08:00:00", ["foreign"])
        with self.connect() as db:
            db.execute("alter table member_union_status add column server_id integer")
            db.execute("update member_union_status set server_id=310001")
            db.execute("update member_union_status set server_id=310002 where union_id='old' and player_id='server-changed'")
        for player in ("moved", "server-changed"):
            self.add_monthly(2, player, 3, "2026-10-02 08:00:00", union_id="old", source="full-member")
        self.add_monthly(2, "simultaneous", 3, "2026-10-02 08:00:00", union_id="tie", source="game")
        self.add_monthly(2, "later", 3, "2026-10-08 08:00:00", union_id="old", source="game")
        self.add_monthly(3, "foreign", 3, "2026-10-02 08:00:00", union_id="foreign", source="game")

        row = self.query(sources=[1, 2])["rows"][0]
        self.assertEqual((row["ratedMembers"], row["missingMembers"]), (1, 4))

    def test_transfer_does_not_restore_a_pre_merge_rating(self) -> None:
        self.add_run(1, "u-1", "2026-10-11 08:00:00", ["server", "destination", "source", "fresh"])
        self.add_run(2, "old", "2026-10-10 08:00:00", ["server", "destination", "source", "fresh"])
        self.add_merge_tables()
        with self.connect() as db:
            db.execute("alter table member_union_status add column server_id integer")
            db.execute("update member_union_status set server_id=310001")
            db.execute("update member_union_status set server_id=310002 where player_id!='server'")
        self.invalidate_server(310001, "2026-10-04 08:00:00")
        self.invalidate_region(1, "2026-10-06 08:00:00")
        self.invalidate_region(2, "2026-10-04 08:00:00")
        for player, rated_at in [
            ("server", "2026-10-03 08:00:00"),
            ("destination", "2026-10-05 08:00:00"),
            ("source", "2026-10-03 08:00:00"),
            ("fresh", "2026-10-09 08:00:00"),
        ]:
            self.add_monthly(2, player, 4, rated_at, union_id="old", source="game")
        row = self.query(sources=[1, 2])["rows"][0]
        self.assertEqual((row["ratedMembers"], row["missingMembers"]), (1, 3))
        self.assertEqual(row["lastRatedAt"], "2026-10-09 08:00:00")

    def test_transfer_remains_missing_if_tied_current_aliases_disagree_on_home_server(self) -> None:
        for region in (1, 2):
            self.add_run(region, "u-1", "2026-10-07 08:00:00", ["p1"])
        self.add_run(1, "old", "2026-10-03 08:00:00", ["p1"])
        with self.connect() as db:
            db.execute("alter table member_union_status add column server_id integer")
            db.execute("update member_union_status set server_id=310000+region_id")
        self.add_monthly(1, "p1", 0, "2026-10-02 08:00:00", union_id="old", source="game")
        row = self.query(sources=[1, 2])["rows"][0]
        self.assertTrue(row["rosterKnown"])
        self.assertEqual((row["totalMembers"], row["ratedMembers"], row["missingMembers"]), (1, 0, 1))


if __name__ == "__main__":
    unittest.main()
