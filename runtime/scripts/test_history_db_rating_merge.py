"""End-to-end rating-period regression using only disposable SQLite fixtures."""
from __future__ import annotations

from contextlib import closing
import datetime as dt
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from history_db import (
    backfill_monthly_ratings, import_full_member_rows, import_snapshot_file,
    init_db, persist_game_ratings, query_current_union_members,
    normalize_recorded_at,
    query_monthly_rated_members_from_db, query_monthly_rating_union_keys,
    query_union_rating_state,
)
from member_search import search_members
from query_rating_management import query_rating_management
from rating_merge_epochs import record_cross_region_observation


class RatingMergeIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.db_path = Path(self.root.name) / 'fixture.sqlite3'
        with closing(sqlite3.connect(self.db_path)) as conn:
            init_db(conn)
        self.members = [
            self.member(101, 'a', 'p1', 310001, 4),
            self.member(101, 'a', 'p2', 310016, 3),
            self.member(102, 'b', 'p3', 310017, 4),
            self.member(103, 'other', 'p4', 310101, 2),
        ]
        self.collect(self.members, '2026-09-01 10:00:00')
        self.collect(self.members, '2026-10-01 10:00:00')
        for region, start in ((101, 310001), (102, 310017), (103, 310101)):
            self.observe(region, start, 16, '2026-10-01 10:01:00')

    def tearDown(self):
        self.root.cleanup()

    @staticmethod
    def member(region, union, player, server, rate):
        return {
            'region_id': region, 'union_id': union, 'union_name': union,
            'player_id': player, 'server_id': server, 'player_name': player,
            'fight_power': '12345678901234', 'realm_id': 88, 'rate': rate,
            'attrs_ok': True, 'damage_buff': '120', 'damage_reduction': '240',
            'parry': '0', 'reduce_parry': '5',
        }

    def collect(self, members, at):
        return import_full_member_rows(
            members, recorded_at=at, db_path=self.db_path,
            successful_unions=[{'region_id': r, 'union_id': u} for r, u in {
                (member['region_id'], member['union_id']) for member in members
            }],
        )

    def observe(self, region, start, size, at):
        with closing(sqlite3.connect(self.db_path)) as conn:
            result = record_cross_region_observation(
                conn, region_id=region, server_ids=list(range(start, start + size)),
                recorded_at=at,
            )
            conn.commit()
            return result

    def upgrade(self):
        result = self.observe(201, 310001, 32, '2026-10-08 12:00:00')
        self.assertEqual(result['status'], 'upgrade')
        self.assertEqual(result['affectedRegionIds'], [101, 102, 201])

    def visible(self, region=101, union='a', month='2026-10'):
        return query_current_union_members(region, union, db_path=self.db_path, rating_month=month)

    def rates(self, region=101, union='a', month='2026-10'):
        return {row['player_id']: row['rate'] for row in self.visible(region, union, month)}

    def game(self, player, rate, at, sequence=1):
        return persist_game_ratings(
            [{'playerId': player, 'rate': rate}], region_id=101, union_id='a',
            recorded_at=at, job_id='fixture-job', attempt_sequence=sequence,
            db_path=self.db_path,
        )

    def test_actual_16_to_32_expires_both_halves_not_other_regions_or_history(self):
        self.assertEqual(self.rates(), {'p1': '4', 'p2': '3'})
        self.upgrade()
        self.assertEqual(self.rates(), {'p1': None, 'p2': None})
        self.assertEqual(self.rates(102, 'b'), {'p3': None})
        self.assertEqual(self.rates(103, 'other'), {'p4': '2'})
        self.assertEqual(self.rates(month='2026-09'), {'p1': '4', 'p2': '3'})
        self.assertEqual(query_monthly_rating_union_keys(self.db_path, '2026-10'), ['103:other'])
        self.assertEqual(query_monthly_rated_members_from_db(self.db_path, '2026-10'), {(103, 'other', 'p4'): 2})
        with closing(sqlite3.connect(self.db_path)) as conn:
            self.assertEqual(conn.execute('select count(*) from member_monthly_ratings').fetchone()[0], 8)
            self.assertEqual(conn.execute("select rate from member_union_status where player_id='p1'").fetchone()[0], '4')

    def test_post_merge_power_update_does_not_renew_old_rates_and_all_read_surfaces_agree(self):
        self.upgrade()
        self.collect([{**member, 'rate': None} for member in self.members], '2026-10-08 13:00:00')
        self.assertEqual(self.rates(), {'p1': None, 'p2': None})
        state = query_union_rating_state(
            self.db_path, region_ids=[101, 201], union_id='a', rating_month='2026-10',
        )
        self.assertEqual(state, {'invalidatedAt': '2026-10-08 12:00:00', 'rates': {}})
        own = query_union_rating_state(
            self.db_path, region_ids=[], union_id='a', rating_month='2026-10', server_ids=[310001],
        )
        self.assertEqual(own, state)
        view = query_rating_management(self.db_path, '2026-10', [
            {'unionId': 'a', 'sourceRegionIds': [101, 201]},
        ])
        self.assertTrue(view['dataAvailable'])
        self.assertEqual(view['rows'][0]['ratedMembers'], 0)
        with closing(sqlite3.connect(self.db_path)) as conn:
            conn.row_factory = sqlite3.Row
            found = search_members(conn, 'p1', {}, rating_month='2026-10')
        self.assertEqual(found['rows'][0]['rate'], None)
        class FixedNow(dt.datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2026, 10, 9, 10, tzinfo=tz)
        with patch('history_db.dt.datetime', FixedNow):
            default = query_current_union_members(101, 'a', db_path=self.db_path)
        self.assertTrue(all(row['rate'] is None for row in default))

    @patch('rating_merge_epochs._current_shanghai_month', return_value='2026-10')
    def test_partial_fresh_zero_archives_expired_snapshot_and_restores_only_collected_member(self, _month):
        self.upgrade()
        result = self.game('p1', 0, '2026-10-08 12:01:00')
        self.assertEqual(result['monthlyUpdated'], 1)
        self.assertEqual(self.rates(), {'p1': '0', 'p2': None})
        self.assertEqual(self.game('p1', 4, '2026-10-08 12:02:00', 2)['monthlyUpdated'], 1)
        self.assertEqual(self.rates(), {'p1': '4', 'p2': None})
        with closing(sqlite3.connect(self.db_path)) as conn:
            archived = conn.execute(
                'select rate,first_success_at,invalidated_at from member_monthly_ratings_merge_archive'
            ).fetchall()
        self.assertEqual(archived, [
            (4, '2026-10-01 10:00:00', '2026-10-08 12:00:00'),
            (0, '2026-10-08 12:01:00', '2026-10-08 12:02:00'),
        ])
        self.assertEqual(query_monthly_rating_union_keys(self.db_path, '2026-10'), ['101:a', '103:other'])
        self.assertEqual(query_union_rating_state(
            self.db_path, region_ids=[201], union_id='a', rating_month='2026-10',
        )['rates'], {'p1': 4})

    def test_second_upgrade_expires_new_period_again_and_keeps_both_archives(self):
        self.upgrade()
        self.game('p1', 0, '2026-10-08 12:01:00')
        self.assertEqual(self.observe(301, 310001, 64, '2026-10-09 12:00:00')['status'], 'upgrade')
        self.assertEqual(self.rates(), {'p1': None, 'p2': None})
        self.assertEqual(self.game('p1', 3, '2026-10-09 12:01:00', 2)['monthlyUpdated'], 1)
        self.assertEqual(self.rates(), {'p1': '3', 'p2': None})
        self.assertEqual(self.observe(401, 310001, 64, '2026-10-09 12:02:00')['status'], 'same_topology')
        self.assertEqual(self.rates(), {'p1': '3', 'p2': None})
        with closing(sqlite3.connect(self.db_path)) as conn:
            self.assertEqual(conn.execute('select rate from member_monthly_ratings_merge_archive order by archive_id').fetchall(), [(4,), (0,)])
            self.assertEqual(conn.execute('select count(*) from rating_merge_events').fetchone()[0], 2)

    def test_observation_only_restore_backfill_and_pre_cutoff_replay_cannot_revive(self):
        self.upgrade()
        self.assertEqual(self.game('p1', 4, '2026-10-07 12:00:00')['monthlyUpdated'], 0)
        self.assertEqual(self.rates(), {'p1': None, 'p2': None})
        with closing(sqlite3.connect(self.db_path)) as conn:
            conn.execute('insert into member_rating_observations values (?,?,?,?,?,?,?)',
                         ('fixture-fresh', 1, 101, 'a', 'p2', 0, '2026-10-08 12:03:00'))
            conn.commit()
        self.assertEqual(self.rates(), {'p1': None, 'p2': '0'})
        backfill_monthly_ratings(db_path=self.db_path)
        backfill_monthly_ratings(db_path=self.db_path)
        self.assertEqual(self.rates(), {'p1': None, 'p2': '0'})
        with closing(sqlite3.connect(self.db_path)) as conn:
            self.assertEqual(conn.execute('select count(*) from member_monthly_ratings_merge_archive').fetchone()[0], 1)

    def test_source_alias_without_region_marker_is_gated_by_actual_server(self):
        self.upgrade()
        self.collect([self.member(999, 'alias', 'pa', 310018, None)], '2026-10-08 13:00:00')
        with closing(sqlite3.connect(self.db_path)) as conn:
            conn.execute('insert into member_monthly_ratings values (?,?,?,?,?,?,?)',
                         ('2026-10', 999, 'alias', 'pa', 4, '2026-10-01 10:00:00', 'fixture'))
            conn.commit()
        self.assertEqual(self.rates(999, 'alias'), {'pa': None})
        self.assertNotIn('999:alias', query_monthly_rating_union_keys(self.db_path, '2026-10'))
        self.collect([self.member(999, 'alias', 'pa', 310018, 0)], '2026-10-08 14:00:00')
        self.assertEqual(self.rates(999, 'alias'), {'pa': '0'})

    def test_snapshot_exact_scope_is_reference_only_and_replay_cannot_clear_ratings(self):
        artifact = {
            'createdAt': '2026-10-08 12:00:00', 'crossServers': list(range(310001, 310033)),
            'topN': 0, 'unionCount': 0, 'memberCount': 0, 'okCount': 0,
            'topUnions': [], 'unions': [],
        }
        path = Path(self.root.name) / 'snapshot.json'
        path.write_text(json.dumps(artifact), encoding='utf-8')
        import_snapshot_file(path, region_id=201, db_path=self.db_path)
        self.assertEqual(self.rates(), {'p1': '4', 'p2': '3'})
        # Even a successful exact response is not a member-observed upgrade.
        artifact.update(createdAt='2026-10-08 12:01:00', crossServersRet=0)
        path.write_text(json.dumps(artifact), encoding='utf-8')
        import_snapshot_file(path, region_id=201, db_path=self.db_path)
        self.assertEqual(self.rates(), {'p1': '4', 'p2': '3'})
        import_snapshot_file(path, region_id=201, db_path=self.db_path)
        with closing(sqlite3.connect(self.db_path)) as conn:
            self.assertEqual(conn.execute('select count(*) from rating_merge_events').fetchone()[0], 0)

    def test_read_only_cli_preserves_db_and_reports_empty_then_fresh(self):
        self.upgrade()
        command = [sys.executable, str(Path(__file__).with_name('history_db.py')),
                   '--db-path', str(self.db_path), 'query-union-rating-state',
                   '--region-ids', '101,201', '--union-id', 'a', '--rating-month', '2026-10']
        before = self.db_path.read_bytes()
        result = subprocess.run(command, capture_output=True, check=True, encoding='utf-8')
        self.assertEqual(json.loads(result.stdout)['rates'], {})
        self.assertEqual(self.db_path.read_bytes(), before)
        self.game('p1', 0, '2026-10-08 12:01:00')
        result = subprocess.run(command, capture_output=True, check=True, encoding='utf-8')
        self.assertEqual(json.loads(result.stdout)['rates'], {'p1': 0})

    def test_utc_rating_timestamps_are_compared_as_beijing_time_not_host_timezone(self):
        self.assertEqual(normalize_recorded_at('2026-09-30T16:01:00Z'), '2026-10-01 00:01:00')
        self.assertEqual(normalize_recorded_at('2026-10-08T12:01:00+08:00'), '2026-10-08 12:01:00')
        self.assertEqual(normalize_recorded_at('2026-10-08 12:01:00'), '2026-10-08 12:01:00')
        self.upgrade()
        self.game('p1', 0, '2026-10-08T04:01:00Z')
        self.assertEqual(self.rates(), {'p1': '0', 'p2': None})

    def test_legacy_zero_server_placeholder_does_not_break_region_scoped_recollection(self):
        self.upgrade()
        with closing(sqlite3.connect(self.db_path)) as conn:
            conn.execute("update member_union_status set server_id=0 where player_id='p1'")
            conn.commit()
        self.assertEqual(self.game('p1', 0, '2026-10-08 12:01:00')['monthlyUpdated'], 1)
        self.assertEqual(self.rates(), {'p1': '0', 'p2': None})


if __name__ == '__main__':
    unittest.main()
