import datetime as dt
import json
import sqlite3
import unittest

from rating_merge_epochs import (
    get_rating_cutoff,
    init_rating_merge_schema,
    rating_validity_sql,
    record_cross_region_observation,
    seed_rating_merge_baseline,
    seed_rating_merge_baselines_from_collection_runs,
    store_monthly_rating,
)


def servers(start: int, count: int) -> list[int]:
    return list(range(start, start + count))


def new_connection() -> sqlite3.Connection:
    return sqlite3.connect(":memory:")


def current_shanghai_month() -> str:
    shanghai = dt.timezone(dt.timedelta(hours=8), "Asia/Shanghai")
    return dt.datetime.now(shanghai).strftime("%Y-%m")


def previous_month(month: str) -> str:
    year, number = (int(part) for part in month.split("-"))
    if number == 1:
        return f"{year - 1:04d}-12"
    return f"{year:04d}-{number - 1:02d}"


def create_monthly_ratings_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        create table member_monthly_ratings(
          rating_month text not null, region_id integer not null, union_id text not null,
          player_id text not null, rate integer not null, first_success_at text not null,
          source text, primary key(rating_month, region_id, union_id, player_id)
        )
        """
    )


class RatingMergeEpochTests(unittest.TestCase):
    def setUp(self) -> None:
        self.conn = new_connection()
        init_rating_merge_schema(self.conn)

    def tearDown(self) -> None:
        self.conn.close()

    def test_confirmed_16_to_32_and_32_to_64_invalidate_parents_children_and_servers_once(self):
        old16 = servers(311001, 16)
        new32 = servers(311001, 32)
        new64 = servers(311001, 64)

        self.assertEqual(
            record_cross_region_observation(
                self.conn, region_id=10, server_ids=old16,
                recorded_at="2026-03-01 01:00:00", source_path="r10.json",
            )["status"],
            "baseline",
        )
        first = record_cross_region_observation(
            self.conn, region_id=20, server_ids=new32,
            recorded_at="2026-03-02 01:00:00", source_path="r20.json",
        )
        self.assertEqual(first["status"], "upgrade")
        self.assertEqual(first["affectedRegionIds"], [10, 20])
        self.assertEqual(get_rating_cutoff(self.conn, 10, "2026-03"), "2026-03-02 01:00:00")
        self.assertEqual(get_rating_cutoff(self.conn, 20, "2026-03"), "2026-03-02 01:00:00")
        self.assertEqual(get_rating_cutoff(self.conn, 0, "2026-03", server_id=311032), "2026-03-02 01:00:00")
        self.assertIsNone(get_rating_cutoff(self.conn, 10, "2026-02", server_id=311032))

        second = record_cross_region_observation(
            self.conn, region_id=30, server_ids=new64,
            recorded_at="2026-03-03 01:00:00", source_path="r30.json",
        )
        self.assertEqual(second["status"], "upgrade")
        self.assertEqual(second["affectedRegionIds"], [10, 20, 30])
        self.assertEqual(get_rating_cutoff(self.conn, 10, "2026-03"), "2026-03-03 01:00:00")
        self.assertEqual(get_rating_cutoff(self.conn, 0, "2026-03", server_id=311064), "2026-03-03 01:00:00")
        self.assertEqual(self.conn.execute("select count(*) from rating_merge_events").fetchone()[0], 2)

        # Another source region reporting an already-known exact 64-server set
        # adopts the topology but must not clear newly collected ratings.
        alias = record_cross_region_observation(
            self.conn, region_id=40, server_ids=list(reversed(new64)) + [new64[0]],
            recorded_at="2026-03-04 01:00:00", source_path="alias.json",
        )
        self.assertEqual(alias["status"], "same_topology")
        self.assertEqual(self.conn.execute("select count(*) from rating_merge_events").fetchone()[0], 2)
        self.assertEqual(get_rating_cutoff(self.conn, 10, "2026-03"), "2026-03-03 01:00:00")

    def test_failures_stale_shrinks_partial_overlap_and_future_observations_do_not_reset_baseline(self):
        baseline = servers(312001, 16)
        expanded = servers(312001, 32)
        record_cross_region_observation(
            self.conn, region_id=51, server_ids=baseline,
            recorded_at="2026-04-01 00:00:00",
        )
        upgrade = record_cross_region_observation(
            self.conn, region_id=52, server_ids=expanded,
            recorded_at="2026-04-02 00:00:00",
        )
        self.assertEqual(upgrade["status"], "upgrade")

        self.assertEqual(record_cross_region_observation(
            self.conn, region_id=52, server_ids=expanded,
            recorded_at="2026-04-03 00:00:00", response_ret=100,
        )["reason"], "unsuccessful_response")
        self.assertEqual(record_cross_region_observation(
            self.conn, region_id=52, server_ids=[], recorded_at="2026-04-03 00:00:00",
        )["reason"], "invalid_or_empty_server_ids")
        self.assertEqual(record_cross_region_observation(
            self.conn, region_id=52, server_ids=expanded,
            recorded_at="2026-04-01 12:00:00",
        )["reason"], "stale_observation")
        self.assertEqual(record_cross_region_observation(
            self.conn, region_id=52, server_ids=baseline,
            recorded_at="2026-04-03 00:00:00",
        )["reason"], "shrink_or_disjoint_change")
        partial = servers(312009, 32)
        self.assertEqual(record_cross_region_observation(
            self.conn, region_id=53, server_ids=partial,
            recorded_at="2026-04-04 00:00:00",
        )["reason"], "partial_overlap")
        self.assertEqual(self.conn.execute("select count(*) from rating_merge_events").fetchone()[0], 1)
        self.assertEqual(get_rating_cutoff(self.conn, 51, "2026-04"), "2026-04-02 00:00:00")
        baseline_row = self.conn.execute(
            "select server_ids_json from rating_merge_region_baselines where region_id=52"
        ).fetchone()
        self.assertEqual(json.loads(baseline_row[0]), expanded)

    def test_first_observation_only_seeds_baseline_and_invalid_response_does_not_seed(self):
        failed = record_cross_region_observation(
            self.conn, region_id=60, server_ids=servers(313001, 16),
            recorded_at="2026-05-01 00:00:00", response_ret=9,
        )
        self.assertEqual(failed["status"], "ignored")
        self.assertEqual(self.conn.execute("select count(*) from rating_merge_region_baselines").fetchone()[0], 0)
        first = record_cross_region_observation(
            self.conn, region_id=60, server_ids=servers(313001, 16),
            recorded_at="2026-05-02 00:00:00",
        )
        self.assertEqual(first["status"], "baseline")
        self.assertEqual(self.conn.execute("select count(*) from rating_merge_events").fetchone()[0], 0)
        self.assertIsNone(get_rating_cutoff(self.conn, 60, "2026-05"))

    def test_short_and_jump_merges_use_actual_id_set_cardinality_including_seven_digit_ids(self):
        for offset, old_count, new_count in ((0, 4, 8), (100, 8, 16), (200, 4, 32)):
            old_ids = servers(3170001 + offset, old_count)
            new_ids = servers(3170001 + offset, new_count)
            old_region, new_region = 100 + offset, 101 + offset
            self.assertEqual(record_cross_region_observation(
                self.conn, region_id=old_region, server_ids=old_ids,
                recorded_at="2026-05-01 00:00:00",
            )["status"], "baseline")
            result = record_cross_region_observation(
                self.conn, region_id=new_region, server_ids=new_ids,
                recorded_at="2026-05-02 00:00:00",
            )
            self.assertEqual(result["status"], "upgrade")
            self.assertEqual(result["mergeSize"], new_count)
            self.assertEqual(get_rating_cutoff(self.conn, 0, "2026-05", server_id=new_ids[-1]), "2026-05-02 00:00:00")

    def test_inferred_projection_is_never_used_as_a_merge_baseline_or_trigger(self):
        self.conn.execute("create table current_region_projection(region_id integer, server_id integer)")
        self.conn.executemany(
            "insert into current_region_projection values (200, ?)",
            [(value,) for value in servers(318001, 32)],
        )
        result = record_cross_region_observation(
            self.conn, region_id=200, server_ids=servers(318001, 16),
            recorded_at="2026-05-01 00:00:00",
        )
        self.assertEqual(result["status"], "baseline")
        self.assertEqual(self.conn.execute("select count(*) from rating_merge_events").fetchone()[0], 0)
        self.assertEqual(record_cross_region_observation(
            self.conn, region_id=200, server_ids=servers(318001, 32),
            recorded_at="2026-05-02 00:00:00",
        )["status"], "upgrade")

    def test_collection_run_exact_snapshot_can_seed_baseline_but_never_invalidate_by_itself(self):
        self.conn.execute(
            "create table collection_runs(region_id integer, recorded_at text, source_path text, snapshot_json text)"
        )
        self.conn.execute(
            "insert into collection_runs values (?, ?, ?, ?)",
            (70, "2026-05-01 00:00:00", "history.json", json.dumps({"crossServers": servers(314001, 16)})),
        )
        self.assertEqual(seed_rating_merge_baselines_from_collection_runs(self.conn), 1)
        self.assertEqual(self.conn.execute("select count(*) from rating_merge_events").fetchone()[0], 0)
        result = record_cross_region_observation(
            self.conn, region_id=71, server_ids=servers(314001, 32),
            recorded_at="2026-05-02 00:00:00",
        )
        self.assertEqual(result["status"], "upgrade")
        self.assertEqual(result["affectedRegionIds"], [70, 71])

    def test_collection_run_seed_skips_snapshot_json_for_already_seeded_regions(self):
        self.conn.execute(
            """
            create table collection_runs(
              region_id integer, recorded_at text, source_path text, snapshot_json text
            )
            """
        )
        self.conn.execute(
            "create index idx_collection_run_region_recorded "
            "on collection_runs(region_id, recorded_at desc, source_path desc)"
        )
        self.conn.executemany(
            "insert into collection_runs values (?, ?, ?, ?)",
            [
                (79, f"2026-05-{day:02d} 00:00:00", f"known-{day}.json", "{bad-json")
                for day in range(1, 26)
            ],
        )
        seed_rating_merge_baseline(
            self.conn, region_id=79, server_ids=servers(314501, 16),
            recorded_at="2026-05-25 00:00:00", source_path="already-seeded.json",
        )

        plan = self.conn.execute(
            """
            explain query plan
            select distinct runs.region_id
            from collection_runs as runs
            where not exists (
              select 1 from rating_merge_region_baselines as baselines
              where baselines.region_id = runs.region_id
            )
            order by runs.region_id
            """
        ).fetchall()
        plan_text = " ".join(str(row[3]).lower() for row in plan)
        self.assertIn("idx_collection_run_region_recorded", plan_text)
        self.assertIn("covering index", plan_text)

        reads: list[str] = []

        def observe_reads(action, table, column, _database, _trigger):
            if action == sqlite3.SQLITE_READ and table == "collection_runs":
                reads.append(str(column))
            return sqlite3.SQLITE_OK

        self.conn.set_authorizer(observe_reads)
        self.assertEqual(seed_rating_merge_baselines_from_collection_runs(self.conn), 0)
        self.assertNotIn("snapshot_json", reads)

        # A genuinely unseen region is fetched individually, newest-first;
        # the older JSON snapshots for known region 79 remain untouched.
        self.conn.set_authorizer(None)
        self.conn.execute(
            "insert into collection_runs values (?, ?, ?, ?)",
            (80, "2026-05-30 00:00:00", "new-region.json", json.dumps({"crossServers": servers(314601, 16)})),
        )
        reads.clear()
        self.conn.set_authorizer(observe_reads)
        self.assertEqual(seed_rating_merge_baselines_from_collection_runs(self.conn), 1)
        self.assertEqual(reads.count("snapshot_json"), 1)
        self.assertIsNotNone(
            self.conn.execute(
                "select 1 from rating_merge_region_baselines where region_id=80"
            ).fetchone()
        )
        self.conn.set_authorizer(None)

    def test_known_large_alias_does_not_mask_first_confirmed_small_to_large_transition(self):
        large = servers(314101, 32)
        small = servers(314101, 16)
        # Historical successful collection snapshots seed per-region baselines
        # without replaying a guessed event. This can preserve an already-known
        # 32-server scope alongside an older 16-server source baseline.
        self.conn.execute(
            "create table collection_runs(region_id integer, recorded_at text, source_path text, snapshot_json text)"
        )
        self.conn.executemany(
            "insert into collection_runs values (?, ?, ?, ?)",
            [
                (72, "2026-05-01 00:00:00", "large-history.json", json.dumps({"crossServers": large})),
                (73, "2026-05-02 00:00:00", "small-history.json", json.dumps({"crossServers": small})),
            ],
        )
        transition = record_cross_region_observation(
            self.conn, region_id=74, server_ids=large,
            recorded_at="2026-05-03 00:00:00",
        )
        self.assertEqual(transition["status"], "upgrade")
        self.assertEqual(transition["affectedRegionIds"], [73, 74])
        self.assertIsNone(get_rating_cutoff(self.conn, 72, "2026-05"))
        self.assertEqual(get_rating_cutoff(self.conn, 73, "2026-05"), "2026-05-03 00:00:00")
        self.assertEqual(record_cross_region_observation(
            self.conn, region_id=75, server_ids=large,
            recorded_at="2026-05-04 00:00:00",
        )["status"], "same_topology")
        self.assertEqual(self.conn.execute("select count(*) from rating_merge_events").fetchone()[0], 1)

    def test_new_larger_first_baseline_does_not_allow_later_smaller_response_to_regress_scope(self):
        large = servers(314201, 32)
        small = servers(314201, 16)
        self.assertEqual(record_cross_region_observation(
            self.conn, region_id=76, server_ids=large,
            recorded_at="2026-05-01 00:00:00",
        )["status"], "baseline")
        shrunk = record_cross_region_observation(
            self.conn, region_id=77, server_ids=small,
            recorded_at="2026-05-02 00:00:00",
        )
        self.assertEqual(shrunk["status"], "ignored")
        self.assertEqual(shrunk["reason"], "shrink_or_disjoint_change")
        self.assertIsNone(get_rating_cutoff(self.conn, 76, "2026-05"))
        self.assertEqual(self.conn.execute("select count(*) from rating_merge_events").fetchone()[0], 0)

    def test_schema_init_does_not_commit_callers_transaction(self):
        conn = new_connection()
        conn.execute("begin")
        init_rating_merge_schema(conn)
        conn.rollback()
        tables = {
            row[0]
            for row in conn.execute("select name from sqlite_master where type='table'")
        }
        self.assertNotIn("rating_merge_events", tables)
        self.assertNotIn("member_monthly_rating_checks", tables)
        conn.close()

    def test_monthly_rating_check_schema_is_idempotent_and_primary_key_lookups_are_indexed(self):
        init_rating_merge_schema(self.conn)
        init_rating_merge_schema(self.conn)
        self.assertEqual(
            self.conn.execute(
                "select count(*) from sqlite_master where type='table' and name='member_monthly_rating_checks'"
            ).fetchone()[0],
            1,
        )
        columns = self.conn.execute("pragma table_info(member_monthly_rating_checks)").fetchall()
        primary_key = [row[1] for row in sorted(columns, key=lambda row: row[5]) if row[5]]
        self.assertEqual(
            primary_key,
            ["rating_month", "region_id", "union_id", "player_id"],
        )
        plan = self.conn.execute(
            """
            explain query plan
            select last_success_at, last_rate
            from member_monthly_rating_checks
            where rating_month='2026-10' and region_id=1 and union_id='u' and player_id='p'
            """
        ).fetchall()
        plan_text = " ".join(str(row[3]).lower() for row in plan)
        self.assertIn("search member_monthly_rating_checks", plan_text)
        self.assertNotIn("scan member_monthly_rating_checks", plan_text)

    def test_validity_sql_bounds_future_epochs_and_accepts_static_server_subqueries(self):
        record_cross_region_observation(
            self.conn, region_id=80, server_ids=servers(315001, 16),
            recorded_at="2026-06-01 00:00:00",
        )
        record_cross_region_observation(
            self.conn, region_id=81, server_ids=servers(315001, 32),
            recorded_at="2026-06-15 12:00:00",
        )
        expression = rating_validity_sql(
            self.conn,
            "region_id",
            "first_success_at",
            "2026-06",
            "(select server_id from member_union_status where player_id = ratings.player_id limit 1)",
        )
        self.conn.execute("create table ratings(region_id integer, first_success_at text, player_id text)")
        self.conn.execute("create table member_union_status(player_id text, server_id integer)")
        self.conn.execute("insert into member_union_status values ('p1', 315001)")
        self.conn.execute("insert into ratings values (80, '2026-06-15 11:59:59', 'p1')")
        self.conn.execute("insert into ratings values (80, '2026-06-15 12:00:00', 'p1')")
        self.assertEqual(
            self.conn.execute(f"select count(*) from ratings where {expression}").fetchone()[0],
            1,
        )
        # The same future event cannot hide a previous month's evidence.
        previous_month = rating_validity_sql(self.conn, "region_id", "first_success_at", "2026-05")
        self.assertEqual(
            self.conn.execute(f"select count(*) from ratings where {previous_month}").fetchone()[0],
            2,
        )
        self.assertNotIn("?", expression)

    def test_validity_sql_uses_each_marker_table_independently_for_partial_schema_compatibility(self):
        conn = sqlite3.connect(":memory:")
        conn.execute("create table rating_merge_invalidations(region_id integer, invalidated_at text, event_key text)")
        conn.execute("insert into rating_merge_invalidations values (1, '2026-06-10 00:00:00', 'r')")
        region_sql = rating_validity_sql(conn, "1", "stamp", "2026-06")
        conn.execute("create table samples(stamp text)")
        conn.execute("insert into samples values ('2026-06-09 23:59:59')")
        conn.execute("insert into samples values ('2026-06-10 00:00:00')")
        self.assertEqual(conn.execute(f"select count(*) from samples where {region_sql}").fetchone()[0], 1)
        conn.close()

        conn = sqlite3.connect(":memory:")
        conn.execute("create table rating_merge_server_invalidations(server_id integer, invalidated_at text, event_key text)")
        conn.execute("insert into rating_merge_server_invalidations values (318001, '2026-06-10 00:00:00', 's')")
        server_sql = rating_validity_sql(conn, "0", "stamp", "2026-06", "318001")
        conn.execute("create table samples(stamp text)")
        conn.execute("insert into samples values ('2026-06-09 23:59:59')")
        conn.execute("insert into samples values ('2026-06-10 00:00:00')")
        self.assertEqual(conn.execute(f"select count(*) from samples where {server_sql}").fetchone()[0], 1)
        conn.close()

    def test_expired_monthly_value_is_archived_once_then_replaced_including_zero_rate(self):
        self.conn.execute(
            """
            create table member_monthly_ratings(
              rating_month text not null, region_id integer not null, union_id text not null,
              player_id text not null, rate integer not null, first_success_at text not null,
              source text, primary key(rating_month, region_id, union_id, player_id)
            )
            """
        )
        old16 = servers(316001, 16)
        new32 = servers(316001, 32)
        record_cross_region_observation(
            self.conn, region_id=90, server_ids=old16,
            recorded_at="2026-07-01 00:00:00",
        )
        record_cross_region_observation(
            self.conn, region_id=91, server_ids=new32,
            recorded_at="2026-07-10 00:00:00",
        )
        self.conn.execute(
            "insert into member_monthly_ratings values ('2026-07', 90, 'u1', 'p1', 4, '2026-07-05 00:00:00', 'old')"
        )
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month="2026-07", region_id=90, union_id="u1", player_id="p1",
            rate=3, first_success_at="2026-07-09 00:00:00", source="stale",
        ), 0)
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month="2026-07", region_id=90, union_id="u1", player_id="p1",
            rate=0, first_success_at="2026-07-10 00:00:01", source="fresh", server_id=316001,
        ), 1)
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month="2026-07", region_id=90, union_id="u1", player_id="p1",
            rate=2, first_success_at="2026-07-10 00:00:02", source="same-epoch",
        ), 0)
        current = self.conn.execute(
            "select rate, first_success_at, source from member_monthly_ratings where region_id=90"
        ).fetchone()
        self.assertEqual(tuple(current), (0, "2026-07-10 00:00:01", "fresh"))
        archived = self.conn.execute(
            "select rate, first_success_at, source, invalidated_at from member_monthly_ratings_merge_archive"
        ).fetchall()
        self.assertEqual(len(archived), 1)
        self.assertEqual(tuple(archived[0]), (4, "2026-07-05 00:00:00", "old", "2026-07-10 00:00:00"))

    def test_current_shanghai_month_refresh_requires_newer_timestamp_and_changed_value(self):
        create_monthly_ratings_table(self.conn)
        month = current_shanghai_month()
        original_at = f"{month}-01 10:00:00"
        refresh_at = f"{month}-01 10:00:01"
        same_value_at = f"{month}-02 10:00:00"
        zero_at = f"{month}-03 10:00:00"
        self.conn.execute(
            "insert into member_monthly_ratings values (?, 901, 'u1', 'p1', 4, ?, 'initial')",
            (month, original_at),
        )
        self.conn.execute(
            "insert into member_monthly_ratings values (?, 901, 'u1', 'default-api', 4, ?, 'initial')",
            (month, original_at),
        )
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=901, union_id="u1", player_id="default-api",
            rate=3, first_success_at=refresh_at, source="legacy-default",
        ), 0)

        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=901, union_id="u1", player_id="p1",
            rate=3, first_success_at=refresh_at, source="revision-one", refresh_current=True,
        ), 1)
        # A newer observation with the same value is not a revision.
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=901, union_id="u1", player_id="p1",
            rate=3, first_success_at=same_value_at, source="same-value", refresh_current=True,
        ), 0)
        # A different value at the exact same time, or an older replay, is stale.
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=901, union_id="u1", player_id="p1",
            rate=2, first_success_at=refresh_at, source="duplicate-time", refresh_current=True,
        ), 0)
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=901, union_id="u1", player_id="p1",
            rate=2, first_success_at=original_at, source="older-replay", refresh_current=True,
        ), 0)
        # Zero is a valid changed rating, and an exact replay remains idempotent.
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=901, union_id="u1", player_id="p1",
            rate=0, first_success_at=zero_at, source="revision-two", refresh_current=True,
        ), 1)
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=901, union_id="u1", player_id="p1",
            rate=0, first_success_at=zero_at, source="revision-two-replay", refresh_current=True,
        ), 0)

        current = self.conn.execute(
            "select rate, first_success_at, source from member_monthly_ratings where rating_month=? and region_id=901 and player_id='p1'",
            (month,),
        ).fetchone()
        self.assertEqual(tuple(current), (0, zero_at, "revision-two"))
        archived = self.conn.execute(
            """
            select rate, first_success_at, source, invalidated_at, event_key
            from member_monthly_ratings_merge_archive
            where rating_month=? and region_id=901 and player_id='p1'
            order by archive_id
            """,
            (month,),
        ).fetchall()
        self.assertEqual(
            [tuple(row) for row in archived],
            [
                (4, original_at, "initial", refresh_at, "rating-refresh"),
                (3, refresh_at, "revision-one", zero_at, "rating-refresh"),
            ],
        )
        self.assertEqual(
            self.conn.execute(
                "select last_success_at, last_rate, source from member_monthly_rating_checks where rating_month=? and region_id=901 and player_id='p1'",
                (month,),
            ).fetchone(),
            (zero_at, 0, "revision-two"),
        )

    def test_same_rate_success_watermark_rejects_intervening_late_rating(self):
        create_monthly_ratings_table(self.conn)
        month = current_shanghai_month()
        day1 = f"{month}-01 10:00:00"
        day7 = f"{month}-07 10:00:00"
        day9 = f"{month}-09 10:00:00"
        day10 = f"{month}-10 10:00:00"
        self.conn.execute(
            "insert into member_monthly_ratings values (?, 904, 'u1', 'p1', 4, ?, 'day-one')",
            (month, day1),
        )

        # Same rating at day 9 is a successful observation and raises the
        # watermark, even though it does not revise the monthly snapshot.
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=904, union_id="u1", player_id="p1",
            rate=4, first_success_at=day9, source="same-on-day-nine", refresh_current=True,
        ), 0)
        self.assertEqual(
            self.conn.execute(
                "select rate, first_success_at, source from member_monthly_ratings where rating_month=? and region_id=904 and player_id='p1'",
                (month,),
            ).fetchone(),
            (4, day1, "day-one"),
        )
        self.assertEqual(
            self.conn.execute("select count(*) from member_monthly_ratings_merge_archive where region_id=904").fetchone()[0],
            0,
        )
        # The late day-7 change is later than first_success_at but older than
        # the accepted-rating watermark, so it cannot win.
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=904, union_id="u1", player_id="p1",
            rate=3, first_success_at=day7, source="late-day-seven", refresh_current=True,
        ), 0)
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=904, union_id="u1", player_id="p1",
            rate=3, first_success_at=day9, source="same-time-conflict", refresh_current=True,
        ), 0)
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=904, union_id="u1", player_id="p1",
            rate=3, first_success_at=day10, source="day-ten", refresh_current=True,
        ), 1)
        self.assertEqual(
            self.conn.execute(
                "select rate, first_success_at, source from member_monthly_ratings where rating_month=? and region_id=904 and player_id='p1'",
                (month,),
            ).fetchone(),
            (3, day10, "day-ten"),
        )
        self.assertEqual(
            self.conn.execute(
                "select rate, first_success_at, source from member_monthly_ratings_merge_archive where rating_month=? and region_id=904 and player_id='p1'",
                (month,),
            ).fetchone(),
            (4, day1, "day-one"),
        )

    def test_refresh_is_current_month_only_and_none_is_not_a_rating(self):
        create_monthly_ratings_table(self.conn)
        month = current_shanghai_month()
        old_month = previous_month(month)
        old_at = f"{old_month}-01 10:00:00"
        self.conn.execute(
            "insert into member_monthly_ratings values (?, 902, 'u1', 'prior', 4, ?, 'historical')",
            (old_month, old_at),
        )
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=old_month, region_id=902, union_id="u1", player_id="prior",
            rate=3, first_success_at=f"{old_month}-02 10:00:00", source="late-revision",
            refresh_current=True,
        ), 0)
        row = self.conn.execute(
            "select rate, first_success_at, source from member_monthly_ratings where rating_month=? and player_id='prior'",
            (old_month,),
        ).fetchone()
        self.assertEqual(tuple(row), (4, old_at, "historical"))
        self.assertEqual(
            self.conn.execute("select count(*) from member_monthly_rating_checks").fetchone()[0],
            0,
        )

        with self.assertRaises(ValueError):
            store_monthly_rating(
                self.conn, rating_month=month, region_id=902, union_id="u1", player_id="prior",
                rate=None, first_success_at=f"{month}-02 10:00:00", source="missing",
                refresh_current=True,
            )
        self.assertEqual(
            self.conn.execute("select count(*) from member_monthly_rating_checks").fetchone()[0],
            0,
        )
        current_at = f"{month}-02 10:00:00"
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=902, union_id="u1", player_id="new-player",
            rate=0, first_success_at=current_at, source="first-current", refresh_current=True,
        ), 1)
        self.assertEqual(
            self.conn.execute(
                "select last_success_at, last_rate, source from member_monthly_rating_checks where rating_month=? and region_id=902 and player_id='new-player'",
                (month,),
            ).fetchone(),
            (current_at, 0, "first-current"),
        )
        self.assertEqual(
            self.conn.execute("select count(*) from member_monthly_rating_checks where rating_month=?", (old_month,)).fetchone()[0],
            0,
        )

    def test_merge_cutoff_precedes_refresh_archive_reason_and_allows_first_legal_value(self):
        create_monthly_ratings_table(self.conn)
        month = current_shanghai_month()
        old16 = servers(316101, 16)
        new32 = servers(316101, 32)
        cutoff = f"{month}-15 01:00:00"
        record_cross_region_observation(
            self.conn, region_id=910, server_ids=old16,
            recorded_at=f"{month}-01 01:00:00",
        )
        record_cross_region_observation(
            self.conn, region_id=911, server_ids=new32, recorded_at=cutoff,
        )
        old_at = f"{month}-05 01:00:00"
        self.conn.execute(
            "insert into member_monthly_ratings values (?, 910, 'u1', 'p1', 4, ?, 'pre-merge')",
            (month, old_at),
        )
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=910, union_id="u1", player_id="p1",
            rate=3, first_success_at=f"{month}-14 23:59:59", source="pre-cutoff",
            server_id=316101, refresh_current=True,
        ), 0)
        self.assertIsNone(self.conn.execute(
            "select 1 from member_monthly_rating_checks where rating_month=? and region_id=910 and player_id='p1'",
            (month,),
        ).fetchone())
        fresh_at = f"{month}-15 01:00:01"
        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=910, union_id="u1", player_id="p1",
            rate=3, first_success_at=fresh_at, source="first-post-merge", server_id=316101,
            refresh_current=True,
        ), 1)
        archived = self.conn.execute(
            "select invalidated_at, event_key, source from member_monthly_ratings_merge_archive where region_id=910"
        ).fetchone()
        self.assertEqual(archived[0], cutoff)
        self.assertNotEqual(archived[1], "rating-refresh")
        self.assertTrue(archived[1])
        self.assertEqual(archived[2], "pre-merge")
        self.assertEqual(get_rating_cutoff(self.conn, 910, month), cutoff)
        self.assertEqual(
            self.conn.execute(
                "select last_success_at from member_monthly_rating_checks where rating_month=? and region_id=910 and player_id='p1'",
                (month,),
            ).fetchone()[0],
            fresh_at,
        )

    def test_current_month_refresh_and_archive_rollback_with_outer_transaction(self):
        create_monthly_ratings_table(self.conn)
        month = current_shanghai_month()
        original_at = f"{month}-01 10:00:00"
        refresh_at = f"{month}-02 10:00:00"
        self.conn.execute(
            "insert into member_monthly_ratings values (?, 903, 'u1', 'p1', 4, ?, 'original')",
            (month, original_at),
        )
        self.conn.commit()

        self.assertEqual(store_monthly_rating(
            self.conn, rating_month=month, region_id=903, union_id="u1", player_id="p1",
            rate=2, first_success_at=refresh_at, source="refreshed", refresh_current=True,
        ), 1)
        self.assertTrue(self.conn.in_transaction)
        self.assertEqual(
            self.conn.execute("select count(*) from member_monthly_ratings_merge_archive").fetchone()[0],
            1,
        )
        self.assertEqual(
            self.conn.execute("select count(*) from member_monthly_rating_checks where region_id=903").fetchone()[0],
            1,
        )
        self.conn.rollback()
        row = self.conn.execute(
            "select rate, first_success_at, source from member_monthly_ratings where region_id=903"
        ).fetchone()
        self.assertEqual(tuple(row), (4, original_at, "original"))
        self.assertEqual(
            self.conn.execute("select count(*) from member_monthly_ratings_merge_archive").fetchone()[0],
            0,
        )
        self.assertEqual(
            self.conn.execute("select count(*) from member_monthly_rating_checks where region_id=903").fetchone()[0],
            0,
        )

    def test_record_and_store_leave_no_outer_transaction_uncommitted_until_caller_chooses(self):
        conn = sqlite3.connect(":memory:")
        init_rating_merge_schema(conn)
        conn.commit()
        conn.execute(
            "create table member_monthly_ratings(rating_month text, region_id integer, union_id text, player_id text, rate integer, first_success_at text, source text, primary key(rating_month, region_id, union_id, player_id))"
        )
        conn.commit()
        result = record_cross_region_observation(
            conn, region_id=301, server_ids=servers(319001, 16),
            recorded_at="2026-08-01 00:00:00",
        )
        self.assertEqual(result["status"], "baseline")
        self.assertTrue(conn.in_transaction)
        conn.rollback()
        self.assertEqual(conn.execute("select count(*) from rating_merge_region_baselines").fetchone()[0], 0)

        # Create committed fixture state, then prove a store operation opened
        # its own caller-owned transaction and can be rolled back without an
        # implicit commit through RELEASE of its inner savepoint.
        conn.execute("begin")
        record_cross_region_observation(
            conn, region_id=301, server_ids=servers(319001, 16),
            recorded_at="2026-08-01 00:00:00",
        )
        record_cross_region_observation(
            conn, region_id=302, server_ids=servers(319001, 32),
            recorded_at="2026-08-10 00:00:00",
        )
        conn.execute(
            "insert into member_monthly_ratings values ('2026-08', 301, 'u', 'p', 4, '2026-08-05 00:00:00', 'old')"
        )
        conn.commit()
        self.assertEqual(store_monthly_rating(
            conn, rating_month="2026-08", region_id=301, union_id="u", player_id="p",
            rate=0, first_success_at="2026-08-10 00:00:01", source="fresh",
        ), 1)
        self.assertTrue(conn.in_transaction)
        conn.rollback()
        self.assertEqual(conn.execute("select rate, source from member_monthly_ratings where region_id=301").fetchone(), (4, "old"))
        self.assertEqual(conn.execute("select count(*) from member_monthly_ratings_merge_archive").fetchone()[0], 0)
        conn.close()


if __name__ == "__main__":
    unittest.main()
