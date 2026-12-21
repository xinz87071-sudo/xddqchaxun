"""Member-observed merge epochs, using disposable databases only."""
from contextlib import closing
import datetime as dt
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

import collect_full_member_pool as collector
import history_db
import member_merge_observations as observations
from member_merge_observations import infer_member_merge_scopes, record_member_merge_observations
from rating_merge_epochs import get_rating_cutoff
from member_search import search_members
from query_rating_management import query_rating_management
from rating_merge_epochs import record_cross_region_observation


class MemberObservedRatingMergeTests(unittest.TestCase):
    def test_sparse_groups_never_imply_missing_servers_or_special_merge_slots(self):
        catalog = json.loads((Path(__file__).resolve().parents[2] / 'samples/mountains.json').read_text(encoding='utf8'))
        grids = observations._mountain_grids(catalog['mountains'])
        for server in [3121079, 3121130, 3199998, 3199999]:
            self.assertFalse(any(row['bid'] <= server <= row['eid'] for row in grids))
        for server, sid in [(3121078, 1054), (3121080, 1054), (3121131, 1057), (3121228, 1062)]:
            self.assertEqual([row['sid'] for row in grids if row['bid'] <= server <= row['eid']], [sid])

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db = Path(self.temp.name) / 'history.sqlite3'
        self.month = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime('%Y-%m')
        self.a = '3100011234'
        self.b = '3100171234'
        self.other = '3100331234'

    def tearDown(self):
        self.temp.cleanup()

    def at(self, day):
        return f'{self.month}-{day:02d} 10:00:00'

    def rows(self, union, region, servers, rate=4):
        return [dict(
            region_id=region, union_id=union, player_id=f'{union}:{server}',
            server_id=server, player_name=str(server), fight_power='100',
            rate=rate, attrs_ok=False,
        ) for server in servers]

    def collect(self, rows, day):
        return collector.persist_completed_union(rows, recorded_at=self.at(day), db_path=self.db)

    def rates(self, region, union, month=None):
        return {row['player_id']: row['rate'] for row in history_db.query_current_union_members(
            region, union, db_path=self.db, rating_month=month or self.month,
        )}

    def test_sparse_members_detect_upgrade_and_expire_every_guild_in_scope_only(self):
        # Two unobserved slots do not prevent establishing the 16-server tier.
        self.collect(self.rows(self.a, 101, range(310001, 310015)), 1)
        self.collect(self.rows(self.b, 102, range(310017, 310031)), 1)
        # Another real guild supplies a slot absent from the later observation.
        edge = '3100161234'
        self.collect(self.rows(edge, 101, [310016]), 1)
        # Source region IDs can route multiple live groups; do not clear all 101.
        self.collect(self.rows(self.other, 101, range(310033, 310041)), 1)
        self.collect(self.rows(self.a, 101, range(310001, 310031), None), 8)

        self.assertTrue(self.rates(101, self.a))
        self.assertTrue(all(rate is None for rate in self.rates(101, self.a).values()))
        self.assertTrue(all(rate is None for rate in self.rates(102, self.b).values()))
        self.assertEqual(list(self.rates(101, edge).values()), [None])
        self.assertTrue(all(rate == '4' for rate in self.rates(101, self.other).values()))
        self.assertEqual(history_db.query_monthly_rating_union_keys(self.db, self.month), [f'101:{self.other}'])
        self.assertEqual(set(history_db.query_monthly_rated_members_from_db(self.db, self.month)),
                         {(101, self.other, f'{self.other}:{server}') for server in range(310033, 310041)})
        management = query_rating_management(self.db, self.month, [
            {'unionId': self.a, 'sourceRegionIds': [101]},
            {'unionId': self.b, 'sourceRegionIds': [102]},
        ])
        self.assertEqual([row['ratedMembers'] for row in management['rows']], [0, 0])
        with closing(sqlite3.connect(self.db)) as conn:
            conn.row_factory = sqlite3.Row
            result = search_members(conn, f'{self.a}:310001', {}, rating_month=self.month)
            self.assertEqual(result['rows'][0]['rate'], None)

    def test_first_observation_and_same_tier_one_or_two_missing_slots_do_not_clear(self):
        self.collect(self.rows(self.a, 101, range(310001, 310015)), 1)
        for day, end in ((2, 310016), (3, 310017), (4, 310015)):
            self.collect(self.rows(self.a, 101, range(310001, end), None), day)
        with closing(sqlite3.connect(self.db)) as conn:
            self.assertEqual(conn.execute('select count(*) from rating_merge_events').fetchone()[0], 0)
        saved = self.rates(101, self.a)
        self.assertEqual(saved[f'{self.a}:310001'], '4')

    def test_history_preserved_and_fresh_zero_and_unchanged_grade_restore_individually(self):
        first_day = dt.date.fromisoformat(f'{self.month}-01')
        previous_month = (first_day - dt.timedelta(days=1)).strftime('%Y-%m')
        history_db.import_full_member_rows(self.rows(self.a, 101, range(310001, 310015)),
            recorded_at=f'{previous_month}-01 10:00:00', db_path=self.db,
            successful_unions=[{'region_id': 101, 'union_id': self.a}])
        self.collect(self.rows(self.a, 101, range(310001, 310015)), 1)
        fresh = self.rows(self.a, 101, range(310001, 310031), None)
        fresh[0]['rate'] = 0
        fresh[1]['rate'] = 4
        self.collect(fresh, 8)
        rates = self.rates(101, self.a)
        self.assertEqual(rates[f'{self.a}:310001'], '0')
        self.assertEqual(rates[f'{self.a}:310002'], '4')
        self.assertTrue(all(rate is None for player, rate in rates.items()
                            if player not in (f'{self.a}:310001', f'{self.a}:310002')))
        historical = self.rates(101, self.a, previous_month)
        self.assertEqual({player: rate for player, rate in historical.items() if rate is not None},
                         {f'{self.a}:{server}': '4' for server in range(310001, 310015)})
        with closing(sqlite3.connect(self.db)) as conn:
            self.assertEqual(conn.execute('select count(*) from member_monthly_ratings_merge_archive').fetchone()[0], 2)

    def test_repeated_collection_alias_and_remote_transfer_do_not_clear_fresh_rating_again(self):
        self.collect(self.rows(self.a, 101, range(310001, 310015)), 1)
        self.collect(self.rows(self.a, 101, range(310001, 310031), None), 8)
        self.collect(self.rows(self.a, 101, range(310001, 310032), 0), 9)
        self.collect(self.rows(self.b, 999, range(310001, 310031), None), 10)
        self.assertTrue(all(rate == '0' for rate in self.rates(101, self.a).values()))
        with closing(sqlite3.connect(self.db)) as conn:
            self.assertEqual(conn.execute('select count(*) from rating_merge_events').fetchone()[0], 1)
            self.assertEqual(get_rating_cutoff(conn, 0, self.month, server_id=310032), self.at(8))

    def test_import_replay_and_attribute_only_update_do_not_create_merge_events(self):
        self.collect(self.rows(self.a, 101, range(310001, 310015)), 1)
        rows = self.rows(self.a, 101, range(310001, 310031), None)
        history_db.import_full_member_rows(rows, recorded_at=self.at(5), db_path=self.db,
            successful_unions=[{'region_id': 101, 'union_id': self.a}])
        collector.persist_completed_union(rows, recorded_at=self.at(6), db_path=self.db, update_membership=False)
        with closing(sqlite3.connect(self.db)) as conn:
            self.assertEqual(conn.execute('select count(*) from rating_merge_events').fetchone()[0], 0)
        # Importing a file cannot silently advance a known live epoch and
        # suppress invalidation when the next genuine roster proves a merge.
        self.collect(rows, 8)
        self.assertTrue(all(rate is None for rate in self.rates(101, self.a).values()))

    def test_existing_successful_roster_seeds_upgrade_without_prior_new_code_baseline(self):
        history_db.import_full_member_rows(self.rows(self.a, 101, range(310001, 310015)),
            recorded_at=self.at(1), db_path=self.db,
            successful_unions=[{'region_id': 101, 'union_id': self.a}])
        self.collect(self.rows(self.a, 101, range(310001, 310031), None), 8)
        self.assertTrue(all(rate is None for rate in self.rates(101, self.a).values()))

    def test_exact_route_scope_does_not_replace_or_block_member_observed_lower_bound(self):
        with closing(history_db.connect_db(self.db)) as conn:
            record_cross_region_observation(conn, region_id=101,
                server_ids=list(range(310001, 310033)), recorded_at=self.at(1))
            conn.commit()
        self.collect(self.rows(self.a, 101, range(310001, 310015)), 2)
        self.collect(self.rows(self.a, 101, range(310001, 310031), None), 8)
        self.assertTrue(all(rate is None for rate in self.rates(101, self.a).values()))

    def test_members_without_player_identity_cannot_manufacture_upgrade(self):
        self.collect(self.rows(self.a, 101, range(310001, 310015)), 1)
        malformed = self.rows(self.a, 101, range(310015, 310031), None)
        for row in malformed:
            row.pop('player_id')
        self.collect(self.rows(self.a, 101, range(310001, 310015), None) + malformed, 8)
        with closing(sqlite3.connect(self.db)) as conn:
            self.assertEqual(conn.execute('select count(*) from rating_merge_events').fetchone()[0], 0)

    def test_live_member_snapshot_path_participates_but_file_replay_does_not(self):
        import json
        self.collect(self.rows(self.a, 101, range(310001, 310015)), 1)
        snapshot = Path(self.temp.name) / 'snapshot.json'
        members = [{
            'ok': True,
            'member': {'playerId': row['player_id'], 'serverId': row['server_id'],
                       'fight_raw': '100', 'rate': None},
            'selectedRaw': {'增伤': '1', '减伤': '1'},
        } for row in self.rows(self.a, 101, range(310001, 310031), None)]
        artifact = dict(createdAt=self.at(8), memberCount=30, okCount=30,
                        topUnions=[{'unionId': self.a}],
                        unions=[{'union': {'unionId': self.a}, 'memberCount': 30,
                                 'okCount': 30, 'memberResults': members}])
        snapshot.write_text(json.dumps(artifact), encoding='utf-8')
        history_db.import_snapshot_file(snapshot, region_id=101, db_path=self.db)
        with closing(sqlite3.connect(self.db)) as conn:
            self.assertEqual(conn.execute('select count(*) from rating_merge_events').fetchone()[0], 0)
        artifact['createdAt'] = self.at(9)
        snapshot.write_text(json.dumps(artifact), encoding='utf-8')
        history_db.import_snapshot_file(snapshot, region_id=101, db_path=self.db, observe_member_merge=True)
        self.assertTrue(all(rate is None for rate in self.rates(101, self.a).values()))

    def test_cross_servers_alone_cannot_clear_member_ratings(self):
        import json
        self.collect(self.rows(self.a, 101, range(310001, 310015)), 1)
        snapshot = Path(self.temp.name) / 'route-only.json'
        for day, count in ((2, 16), (3, 32)):
            snapshot.write_text(json.dumps(dict(createdAt=self.at(day), crossServersRet=0,
                crossServers=list(range(310001, 310001 + count)), topUnions=[], unions=[],
                memberCount=0, okCount=0)), encoding='utf-8')
            history_db.import_snapshot_file(snapshot, region_id=101, db_path=self.db)
        self.assertTrue(all(rate == '4' for rate in self.rates(101, self.a).values()))
        with closing(sqlite3.connect(self.db)) as conn:
            self.assertEqual(conn.execute('select count(*) from rating_merge_events').fetchone()[0], 0)


class MemberMergeCatalogPathTests(unittest.TestCase):
    def test_shared_runtime_reads_active_release_catalog_not_stale_root(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            module = root / 'runtime/scripts/member_merge_observations.py'
            module.parent.mkdir(parents=True)
            module.touch()
            active = root / 'current/samples/mountains.json'
            active.parent.mkdir(parents=True)
            active.write_text(json.dumps({'mountains': [{'sid': 1000}]}), encoding='utf-8')
            legacy = root / 'samples/mountains.json'
            legacy.parent.mkdir(parents=True)
            legacy.write_text(json.dumps({'mountains': [{'sid': 1}]}), encoding='utf-8')
            with patch.object(observations, '__file__', str(module)), patch.dict(os.environ, {'XDDQ_MOUNTAIN_CATALOG_FILE': ''}):
                self.assertEqual(observations.load_member_merge_mountains(), ({'sid': 1000},))
                legacy.unlink()
                self.assertEqual(observations.load_member_merge_mountains(), ({'sid': 1000},))

    def test_source_layout_and_explicit_missing_catalog_remain_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            module = root / 'runtime/scripts/member_merge_observations.py'
            module.parent.mkdir(parents=True)
            module.touch()
            catalog = root / 'samples/mountains.json'
            catalog.parent.mkdir(parents=True)
            catalog.write_text(json.dumps({'mountains': [{'sid': 1}]}), encoding='utf-8')
            with patch.object(observations, '__file__', str(module)), patch.dict(os.environ, {'XDDQ_MOUNTAIN_CATALOG_FILE': ''}):
                self.assertEqual(observations.load_member_merge_mountains(), ({'sid': 1},))
            with patch.object(observations, '__file__', str(module)), patch.dict(os.environ, {'XDDQ_MOUNTAIN_CATALOG_FILE': str(root / 'missing.json')}):
                self.assertEqual(observations.load_member_merge_mountains(), ())


class MemberObservedScopeTests(unittest.TestCase):
    mountains = [{'sid': 1, 'bid': 310001, 'eid': 310100}]

    def rows(self, servers, union='3100011234', region=101):
        return [dict(region_id=region, union_id=union, server_id=server) for server in servers]

    def observe(self, conn, servers, at, **kwargs):
        return record_member_merge_observations(conn, self.rows(servers),
            recorded_at=f'2026-10-{at:02d} 10:00:00', mountains=self.mountains, **kwargs)

    def test_lower_bound_tiers_match_website_without_full_server_or_guild_counts(self):
        for count, want in ((1, 1), (2, 4), (3, 4), (4, 4), (6, 8), (7, 8),
                            (8, 8), (14, 16), (15, 16), (16, 16), (30, 32), (31, 32)):
            with self.subTest(count=count):
                scopes = infer_member_merge_scopes(self.rows(range(310001, 310001 + count)), self.mountains)
                self.assertEqual(scopes[0]['mergeSize'], want)
                self.assertEqual(scopes[0]['observedServerCount'], count)

    def test_remote_or_wrong_width_member_is_not_evidence_of_a_local_merge(self):
        scopes = infer_member_merge_scopes(self.rows([310001, 310002, 310003, 310004, 310080, 3110001]), self.mountains)
        self.assertEqual(scopes[0]['mergeSize'], 4)
        self.assertEqual(scopes[0]['observedServerCount'], 4)

    def test_distinct_small_guilds_in_one_routing_region_are_not_aggregated_into_a_fake_merge(self):
        rows = self.rows(range(310001, 310005)) + self.rows(range(310005, 310009), '3100051234')
        self.assertEqual([row['mergeSize'] for row in infer_member_merge_scopes(rows, self.mountains)], [4, 4])

    def test_invalid_or_ambiguous_reference_does_not_invent_boundaries(self):
        for mountains in ([], [*self.mountains, *self.mountains], [{'sid': 1, 'bid': 310001, 'eid': 310014}]):
            with self.subTest(mountains=mountains):
                self.assertEqual(infer_member_merge_scopes(self.rows(range(310001, 310015)), mountains), [])

    def test_seven_digit_and_non_origin_reference_keep_their_own_grid(self):
        scopes = infer_member_merge_scopes(self.rows(range(3112001, 3112015), '31120011234'),
            [{'sid': 1000, 'bid': 3112001, 'eid': 3112064}])
        self.assertEqual((scopes[0]['bid'], scopes[0]['eid']), (3112001, 3112016))

    def test_largest_batch_observation_seeds_first_and_old_replays_cannot_create_upgrade(self):
        with closing(sqlite3.connect(':memory:')) as conn:
            rows = self.rows(range(310001, 310015)) + self.rows(range(310001, 310031), '3100171234')
            record_member_merge_observations(conn, rows, recorded_at='2026-10-01 10:00:00', mountains=self.mountains)
            self.observe(conn, range(310001, 310031), 2)
            self.assertEqual(conn.execute('select count(*) from rating_merge_events').fetchone()[0], 0)
        with closing(sqlite3.connect(':memory:')) as conn:
            self.observe(conn, range(310001, 310015), 1)
            self.observe(conn, range(310001, 310016), 10)
            result = self.observe(conn, range(310001, 310031), 5)
            self.assertEqual(result[0]['reason'], 'stale_observation')
            self.assertEqual(conn.execute('select count(*) from rating_merge_events').fetchone()[0], 0)

    def test_observations_do_not_commit_and_failed_marker_write_rolls_back_event_and_epoch(self):
        with closing(sqlite3.connect(':memory:')) as conn:
            self.observe(conn, range(310001, 310015), 1)
            conn.commit()
            conn.execute('''create trigger reject_marker before insert on rating_merge_server_invalidations
                begin select raise(abort, 'fixture-write-failure'); end''')
            conn.commit()
            with self.assertRaisesRegex(sqlite3.IntegrityError, 'fixture-write-failure'):
                self.observe(conn, range(310001, 310031), 8)
            self.assertEqual(conn.execute('select count(*) from rating_merge_events').fetchone()[0], 0)
            self.assertEqual(conn.execute('select count(*) from rating_member_merge_baselines').fetchone()[0], 1)
            conn.execute('drop trigger reject_marker')
            conn.commit()
            self.observe(conn, range(310001, 310031), 8)
            conn.rollback()
            self.assertEqual(conn.execute('select count(*) from rating_merge_events').fetchone()[0], 0)


if __name__ == '__main__':
    unittest.main()
