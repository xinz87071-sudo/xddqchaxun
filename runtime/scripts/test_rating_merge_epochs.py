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
        conn.close()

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
