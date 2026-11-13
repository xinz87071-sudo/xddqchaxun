from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parent))
import query_supreme_lines as estimator  # noqa: E402


@contextmanager
def db_connection(path: Path):
    conn = sqlite3.connect(path)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


class SupremeLineEstimatorTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp_dir.name) / "history.sqlite3"
        with db_connection(self.db_path) as conn:
            conn.executescript(
                """
                create table member_monthly_ratings (
                  rating_month text not null,
                  region_id integer not null,
                  union_id text not null,
                  player_id text not null,
                  rate integer not null,
                  first_success_at text not null,
                  source text,
                  primary key (rating_month, region_id, union_id, player_id)
                );
                create index idx_member_monthly_ratings_union
                  on member_monthly_ratings(rating_month, region_id, union_id, player_id);
                create table member_daily_history (
                  player_id text not null,
                  recorded_day text not null,
                  recorded_at text not null,
                  region_id integer not null,
                  union_id text not null,
                  server_id integer,
                  fight_power text not null,
                  primary key (player_id, recorded_day)
                );
                create index idx_member_daily_player on member_daily_history(player_id, recorded_day);
                create index idx_member_daily_union
                  on member_daily_history(region_id, union_id, recorded_day, recorded_at);
                create table rating_merge_invalidations (
                  region_id integer not null, invalidated_at text not null, event_key text not null
                );
                create index idx_rating_merge_invalidation_region_time
                  on rating_merge_invalidations(region_id, invalidated_at);
                create table rating_merge_server_invalidations (
                  server_id integer not null, invalidated_at text not null, event_key text not null
                );
                create index idx_rating_merge_invalidation_server_time
                  on rating_merge_server_invalidations(server_id, invalidated_at);
                create table rating_merge_events (
                  event_key text primary key,
                  region_id integer not null,
                  recorded_at text not null,
                  old_server_ids_json text not null,
                  new_server_ids_json text not null,
                  merge_size integer not null,
                  source_path text not null default ''
                );
                """
            )

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    @staticmethod
    def scope(*, merge_size: int = 16, bid: int = 310001) -> dict[str, object]:
        return {
            "id": 7,
            "name": "测试跨服组",
            "mergeSize": merge_size,
            "bid": bid,
            "eid": bid + merge_size - 1,
            "sourceRegionIds": [101],
        }

    def add_member(
        self,
        *,
        player_id: str,
        rate: int,
        base_power: int,
        server_id: int,
        rating_at: str,
        rating_month: str = "2026-11",
        daily_rows: list[tuple[str, str, int]] | None = None,
        region_id: int = 101,
        union_id: str = "u-1",
        source: str = "full-member",
    ) -> None:
        with db_connection(self.db_path) as conn:
            conn.execute(
                """insert into member_monthly_ratings
                   (rating_month,region_id,union_id,player_id,rate,first_success_at,source)
                   values (?,?,?,?,?,?,?)""",
                (rating_month, region_id, union_id, player_id, rate, rating_at, source),
            )
            for recorded_at, recorded_day, power in daily_rows or []:
                conn.execute(
                    """insert or replace into member_daily_history
                       (player_id,recorded_day,recorded_at,region_id,union_id,server_id,fight_power)
                       values (?,?,?,?,?,?,?)""",
                    (player_id, recorded_day, recorded_at, region_id, union_id, server_id, str(power)),
                )

    def add_population(
        self,
        *,
        month: str = "2026-11",
        boundary_at: str = "2026-10-31 20:00:00",
        current_days: tuple[str, ...] = ("2026-11-02", "2026-11-03", "2026-11-04"),
        label_at: str = "2026-11-02 10:00:00",
        power_shift_per_day: int = 4,
    ) -> list[str]:
        """Create separated 10/10 classes with exact daily powers."""
        month_start = f"{month}-01"
        boundary_day = boundary_at[:10]
        ids: list[str] = []
        with db_connection(self.db_path) as conn:
            for i in range(10):
                for rate, initial in ((3, 1000 + 2 * i), (4, 1022 + 2 * i)):
                    player_id = f"{month}-{rate}-{i}"
                    ids.append(player_id)
                    server_id = 310001 + ((i + (0 if rate == 2 else 10)) % 16)
                    conn.execute(
                        """insert into member_monthly_ratings
                           (rating_month,region_id,union_id,player_id,rate,first_success_at,source)
                           values (?,?,?,?,?,?,?)""",
                        (month, 101, "u-1", player_id, rate, label_at, "full-member"),
                    )
                    rows = [(boundary_at, boundary_day, initial)]
                    boundary_date = __import__("datetime").date.fromisoformat(boundary_day)
                    for day_text in current_days:
                        day = __import__("datetime").date.fromisoformat(day_text)
                        elapsed = max(0, (day - boundary_date).days)
                        rows.append((f"{day_text} 12:00:00", day_text, initial + power_shift_per_day * elapsed))
                    for recorded_at, recorded_day, power in rows:
                        conn.execute(
                            """insert or replace into member_daily_history
                               (player_id,recorded_day,recorded_at,region_id,union_id,server_id,fight_power)
                               values (?,?,?,?,?,?,?)""",
                            (player_id, recorded_day, recorded_at, 101, "u-1", server_id, str(power)),
                        )
        return ids

    def add_merge(self, *, key: str = "ev-1", at: str, merge_size: int = 16, bid: int = 310001,
                  invalidate_regions: bool = True, invalidate_servers: bool = True) -> None:
        new_ids = list(range(bid, bid + merge_size))
        with db_connection(self.db_path) as conn:
            conn.execute(
                """insert into rating_merge_events
                   (event_key,region_id,recorded_at,old_server_ids_json,new_server_ids_json,merge_size,source_path)
                   values (?,?,?,?,?,?,?)""",
                (key, 101, at, "[]", json.dumps(new_ids), merge_size, "fixture"),
            )
            if invalidate_regions:
                conn.execute(
                    "insert into rating_merge_invalidations(region_id,invalidated_at,event_key) values (?,?,?)",
                    (101, at, key),
                )
            if invalidate_servers:
                conn.executemany(
                    "insert into rating_merge_server_invalidations(server_id,invalidated_at,event_key) values (?,?,?)",
                    ((server_id, at, key) for server_id in new_ids),
                )

    def run_model(self, *, as_of: str, scope: dict[str, object] | None = None) -> dict[str, object]:
        return estimator.estimate_supreme_lines(
            db_path=self.db_path,
            as_of=as_of,
            scope=self.scope() if scope is None else scope,
        )

    def test_fresh_scope_returns_exact_integer_scenario_lines(self) -> None:
        self.add_population()
        # Lower ranks are not a substitute for the adjacent rate=3/4 boundary.
        self.add_member(
            player_id="lower-rank-decoy",
            rate=2,
            base_power=999999999,
            server_id=310001,
            rating_at="2026-11-02 10:00:00",
            daily_rows=[
                ("2026-10-31 20:00:00", "2026-10-31", 999999999),
                ("2026-11-04 12:00:00", "2026-11-04", 1000000000),
            ],
        )

        result = self.run_model(as_of="2026-11-04T20:00:00+08:00")

        self.assertEqual(result["today"]["status"], "estimated")
        self.assertEqual(result["today"]["targetDate"], "2026-11-04")
        self.assertIsInstance(result["today"]["power"], str)
        self.assertRegex(result["today"]["power"], r"^[0-9]+$")
        self.assertLessEqual(int(result["today"]["range"]["lower"]), int(result["today"]["power"]))
        self.assertLessEqual(int(result["today"]["power"]), int(result["today"]["range"]["upper"]))
        self.assertEqual(result["sampleCount"], 20)
        self.assertEqual(result["supremeCount"], 10)
        self.assertGreaterEqual(result["growthSampleCount"], 8)
        self.assertEqual(result["scope"], {"id": 7, "name": "测试跨服组", "mergeSize": 16})
        self.assertEqual(result["nextMonth"]["targetDate"], "2026-12-01")
        self.assertEqual(result["nextMonth"]["status"], "estimated")
        self.assertIn("情景", result["assumptions"])

    def test_stale_data_reports_through_day_but_never_reuses_old_power_as_today(self) -> None:
        self.add_population()

        result = self.run_model(as_of="2026-11-10T12:00:00+08:00")

        self.assertEqual(result["latestPowerAt"], "2026-11-04 12:00:00")
        self.assertEqual(result["today"]["status"], "stale")
        self.assertIsNone(result["today"]["power"])
        self.assertIsNone(result["today"]["range"])
        self.assertEqual(result["nextMonth"]["status"], "stale")
        self.assertIsNone(result["nextMonth"]["power"])

    def test_midmonth_game_merge_does_not_reanchor_monthly_labels(self) -> None:
        pre_ids = self.add_population()
        self.add_merge(at="2026-11-03 15:00:00")
        # These new ratings and observations are after the monthly boundary.
        # The event ledger must not move the month-start sample anchor.
        with db_connection(self.db_path) as conn:
            for i in range(3):
                for rate, initial in ((3, 1000 + 2 * i), (4, 1022 + 2 * i)):
                    player_id = f"post-{rate}-{i}"
                    server_id = 310001 + ((i + (0 if rate == 3 else 10)) % 16)
                    conn.execute(
                        """insert into member_monthly_ratings
                           (rating_month,region_id,union_id,player_id,rate,first_success_at,source)
                           values ('2026-11',101,'u-1',?,?,?,'game')""",
                        (player_id, rate, f"2026-11-03 16:00:0{i}"),
                    )
                    conn.execute(
                        """insert into member_daily_history
                           (player_id,recorded_day,recorded_at,region_id,union_id,server_id,fight_power)
                           values (?, '2026-11-03', ?,101,'u-1',?,?)""",
                        (player_id, f"2026-11-03 16:30:0{i}", server_id, str(initial)),
                    )

        result = self.run_model(as_of="2026-11-04T20:00:00+08:00")

        self.assertEqual(len(pre_ids), 20)
        self.assertEqual(result["today"]["status"], "estimated")
        self.assertEqual(result["sampleCount"], 20)
        self.assertEqual(result["supremeCount"], 10)
        self.assertEqual(result["anchorAt"], "2026-11-01 00:00:00")
        self.assertEqual(result["anchorKind"], "monthly")

    def test_post_window_game_regrade_labels_do_not_become_monthly_labels(self) -> None:
        self.add_merge(at="2026-11-15 15:00:00")
        with db_connection(self.db_path) as conn:
            for i in range(10):
                for rate, initial in ((3, 1000 + 2 * i), (4, 1022 + 2 * i)):
                    player_id = f"mid-{rate}-{i}"
                    server_id = 310001 + ((i + (0 if rate == 3 else 10)) % 16)
                    conn.execute(
                        """insert into member_monthly_ratings
                           (rating_month,region_id,union_id,player_id,rate,first_success_at,source)
                           values ('2026-11',101,'u-1',?,?, '2026-11-15 15:00:00','game')""",
                        (player_id, rate),
                    )
                    rows = [("2026-10-31", "2026-10-31 20:00:00", 0)]
                    rows.extend(
                        (day_text, f"{day_text} 12:00:00", extra)
                        for day_text, extra in (("2026-11-16", 4), ("2026-11-17", 8), ("2026-11-18", 12))
                    )
                    for day_text, recorded_at, extra in rows:
                        conn.execute(
                            """insert into member_daily_history
                               (player_id,recorded_day,recorded_at,region_id,union_id,server_id,fight_power)
                               values (?,?,?,101,'u-1',?,?)""",
                            (player_id, day_text, recorded_at, server_id, str(initial + extra)),
                        )

        result = self.run_model(as_of="2026-11-18T20:00:00+08:00")

        self.assertEqual(result["anchorKind"], "monthly")
        self.assertEqual(result["anchorAt"], "2026-11-01 00:00:00")
        self.assertEqual(result["sampleCount"], 0)
        self.assertEqual(result["supremeCount"], 0)
        self.assertEqual(result["today"]["status"], "insufficient")

    def test_catalog_scope_is_not_rejected_by_wider_game_merge_ledger(self) -> None:
        self.add_population()
        self.add_merge(at="2026-11-03 15:00:00", merge_size=32)

        result = self.run_model(
            as_of="2026-11-04T20:00:00+08:00",
            scope=self.scope(merge_size=16, bid=310001),
        )

        self.assertEqual(result["today"]["status"], "estimated")
        self.assertEqual(result["sampleCount"], 20)
        self.assertEqual(result["anchorKind"], "monthly")

    def test_monthly_estimate_is_invariant_to_added_changed_or_missing_game_ledger(self) -> None:
        # The event is exactly four seconds after the nearest month-boundary
        # observation. It must not become a sample floor or move the anchor.
        self.add_population(boundary_at="2026-10-31 23:59:56")
        as_of = "2026-11-04T20:00:00+08:00"
        baseline = self.run_model(as_of=as_of)

        self.add_merge(at="2026-11-01 00:00:00")
        added = self.run_model(as_of=as_of)
        self.assertEqual(added, baseline)

        with db_connection(self.db_path) as conn:
            changed_at = "2026-11-03 15:00:00"
            conn.execute(
                """update rating_merge_events
                   set recorded_at=?,new_server_ids_json=?,merge_size=32
                   where event_key='ev-1'""",
                (changed_at, json.dumps(list(range(310001, 310033)))),
            )
            conn.execute(
                "update rating_merge_invalidations set invalidated_at=? where event_key='ev-1'",
                (changed_at,),
            )
            conn.execute(
                "update rating_merge_server_invalidations set invalidated_at=? where event_key='ev-1'",
                (changed_at,),
            )

        changed = self.run_model(as_of=as_of)
        self.assertEqual(changed, baseline)

        with db_connection(self.db_path) as conn:
            conn.execute("drop table rating_merge_server_invalidations")
            conn.execute("drop table rating_merge_invalidations")
            conn.execute("drop table rating_merge_events")
        without_ledger_tables = self.run_model(as_of=as_of)
        self.assertEqual(without_ledger_tables, baseline)
        self.assertEqual(baseline["sampleCount"], 20)
        self.assertEqual(baseline["anchorAt"], "2026-11-01 00:00:00")

    def test_pre_month_game_observation_does_not_floor_month_boundary_power(self) -> None:
        self.add_merge(at="2026-10-31 18:00:00")
        with db_connection(self.db_path) as conn:
            for i in range(10):
                for rate, power in ((3, 1000 + 2 * i), (4, 1022 + 2 * i)):
                    player_id = f"prior-{rate}-{i}"
                    server_id = 310001 + ((i + (0 if rate == 3 else 10)) % 16)
                    conn.execute(
                        """insert into member_monthly_ratings
                           (rating_month,region_id,union_id,player_id,rate,first_success_at,source)
                           values ('2026-11',101,'u-1',?,?, '2026-11-02 10:00:00','full-member')""",
                        (player_id, rate),
                    )
                    # This is a valid power observation within the existing
                    # 72-hour month-boundary quality window. A game ledger
                    # timestamp must not impose an earlier floor.
                    conn.execute(
                        """insert into member_daily_history
                           (player_id,recorded_day,recorded_at,region_id,union_id,server_id,fight_power)
                           values (?, '2026-10-31','2026-10-31 17:00:00',101,'u-1',?,?)""",
                        (player_id, server_id, str(power)),
                    )
                    conn.execute(
                        """insert into member_daily_history
                           (player_id,recorded_day,recorded_at,region_id,union_id,server_id,fight_power)
                           values (?, '2026-11-04','2026-11-04 12:00:00',101,'u-1',?,?)""",
                        (player_id, server_id, str(power + 10)),
                    )

        result = self.run_model(as_of="2026-11-04T20:00:00+08:00")

        self.assertEqual(result["anchorKind"], "monthly")
        self.assertEqual(result["anchorAt"], "2026-11-01 00:00:00")
        self.assertEqual(result["sampleCount"], 20)
        self.assertEqual(result["today"]["status"], "estimated")

    def test_event_without_matching_invalidation_does_not_reset_month_anchor(self) -> None:
        self.add_population()
        with db_connection(self.db_path) as conn:
            conn.execute(
                """insert into rating_merge_events
                   (event_key,region_id,recorded_at,old_server_ids_json,new_server_ids_json,merge_size,source_path)
                   values ('topology-only',101,'2026-11-03 15:00:00','[]',?,16,'fixture')""",
                (json.dumps(list(range(310001, 310017))),),
            )

        result = self.run_model(as_of="2026-11-04T20:00:00+08:00")

        self.assertEqual(result["anchorKind"], "monthly")
        self.assertEqual(result["today"]["status"], "estimated")

    def test_same_day_without_post_anchor_growth_is_not_extrapolated(self) -> None:
        with db_connection(self.db_path) as conn:
            for i in range(10):
                for rate, power in ((3, 1000 + 2 * i), (4, 1022 + 2 * i)):
                    player_id = f"same-{rate}-{i}"
                    server_id = 310001 + i + (0 if rate == 2 else 10)
                    conn.execute(
                        """insert into member_monthly_ratings
                           (rating_month,region_id,union_id,player_id,rate,first_success_at,source)
                           values ('2026-11',101,'u-1',?,?, '2026-11-01 00:30:00','full-member')""",
                        (player_id, rate),
                    )
                    conn.execute(
                        """insert into member_daily_history
                           (player_id,recorded_day,recorded_at,region_id,union_id,server_id,fight_power)
                           values (?, '2026-11-01','2026-11-01 00:00:00',101,'u-1',?,?)""",
                        (player_id, server_id, str(power)),
                    )

        result = self.run_model(as_of="2026-11-01T02:00:00+08:00")

        self.assertEqual(result["today"]["status"], "insufficient")
        self.assertIsNone(result["today"]["power"])
        self.assertEqual(result["nextMonth"]["status"], "insufficient")

    def test_one_unrelated_fresh_power_row_cannot_unlock_stale_growth_pairs(self) -> None:
        self.add_population(current_days=("2026-11-02", "2026-11-03"))
        self.add_member(
            player_id="unrelated-fresh-row",
            rate=2,
            base_power=500,
            server_id=310001,
            rating_at="2026-11-02 10:00:00",
            daily_rows=[("2026-11-04 12:00:00", "2026-11-04", 510)],
        )

        result = self.run_model(as_of="2026-11-04T20:00:00+08:00")

        self.assertEqual(result["latestPowerAt"], "2026-11-04 12:00:00")
        self.assertEqual(result["growthSampleCount"], 0)
        self.assertEqual(result["today"]["status"], "insufficient")
        self.assertIsNone(result["today"]["power"])

    def test_monthly_rate_3_and_rate_4_are_the_only_tier_labels(self) -> None:
        self.add_population()
        baseline = self.run_model(as_of="2026-11-04T20:00:00+08:00")

        # A conflicting per-day rate column is not part of the label source.
        with db_connection(self.db_path) as conn:
            conn.execute("alter table member_daily_history add column rate integer")
            conn.execute("update member_daily_history set rate=0")

        result = self.run_model(as_of="2026-11-04T20:00:00+08:00")

        self.assertEqual(result, baseline)
        self.assertEqual(result["sampleCount"], 20)
        self.assertEqual(result["supremeCount"], 10)

    def test_future_ratings_and_power_are_not_used_at_as_of(self) -> None:
        self.add_population()
        as_of = "2026-11-04T20:00:00+08:00"
        baseline = self.run_model(as_of=as_of)

        with db_connection(self.db_path) as conn:
            conn.execute(
                """insert into member_monthly_ratings
                   (rating_month,region_id,union_id,player_id,rate,first_success_at,source)
                   values ('2026-11',101,'u-1','future-label',4,'2026-11-05 10:00:00','game')"""
            )
            conn.executemany(
                """insert into member_daily_history
                   (player_id,recorded_day,recorded_at,region_id,union_id,server_id,fight_power)
                   values (?,?,?,?,?,?,?)""",
                [
                    ("future-label", "2026-10-31", "2026-10-31 20:00:00", 101, "u-1", 310001, "999999999"),
                    ("future-label", "2026-11-05", "2026-11-05 12:00:00", 101, "u-1", 310001, "999999999"),
                    ("2026-11-4-0", "2026-11-05", "2026-11-05 12:00:00", 101, "u-1", 310001, "999999999"),
                ],
            )

        result = self.run_model(as_of=as_of)

        self.assertEqual(result, baseline)

    def test_boundary_power_must_match_the_monthly_rating_identity(self) -> None:
        self.add_population()
        with db_connection(self.db_path) as conn:
            conn.execute(
                """update member_daily_history set union_id='other-union'
                   where player_id='2026-11-4-0' and recorded_day='2026-10-31'"""
            )

        result = self.run_model(as_of="2026-11-04T20:00:00+08:00")

        self.assertEqual(result["sampleCount"], 19)
        self.assertEqual(result["supremeCount"], 9)
        self.assertEqual(result["today"]["status"], "estimated")

    def test_insufficient_class_support_fails_closed(self) -> None:
        self.add_population()
        with db_connection(self.db_path) as conn:
            # Seven observations per tier are below the minimum class support.
            conn.execute(
                """delete from member_daily_history
                   where player_id in ('2026-11-3-7','2026-11-3-8','2026-11-3-9',
                                       '2026-11-4-7','2026-11-4-8','2026-11-4-9')"""
            )
            conn.execute(
                """delete from member_monthly_ratings
                   where player_id in ('2026-11-3-7','2026-11-3-8','2026-11-3-9',
                                       '2026-11-4-7','2026-11-4-8','2026-11-4-9')"""
            )

        sparse = self.run_model(as_of="2026-11-04T20:00:00+08:00")
        self.assertEqual(sparse["sampleCount"], 14)
        self.assertEqual(sparse["today"]["status"], "insufficient")
        self.assertIsNone(sparse["today"]["power"])

    def test_overlapping_class_ranges_fail_closed(self) -> None:
        self.add_population()
        with db_connection(self.db_path) as conn:
            conn.execute(
                """update member_daily_history set fight_power='900'
                   where player_id like '2026-11-4-%' and recorded_day='2026-10-31'"""
            )

        overlapping = self.run_model(as_of="2026-11-04T20:00:00+08:00")
        self.assertEqual(overlapping["sampleCount"], 20)
        self.assertEqual(overlapping["today"]["status"], "insufficient")
        self.assertIsNone(overlapping["today"]["power"])

    def test_next_month_rollover_at_year_end(self) -> None:
        self.add_population(
            month="2026-12",
            boundary_at="2026-11-30 20:00:00",
            current_days=("2026-12-29", "2026-12-30", "2026-12-31"),
            label_at="2026-12-02 10:00:00",
        )

        result = self.run_model(as_of="2026-12-31T20:00:00+08:00")

        self.assertEqual(result["today"]["targetDate"], "2026-12-31")
        self.assertEqual(result["nextMonth"]["targetDate"], "2027-01-01")
        self.assertEqual(result["today"]["status"], "estimated")


if __name__ == "__main__":
    unittest.main()
