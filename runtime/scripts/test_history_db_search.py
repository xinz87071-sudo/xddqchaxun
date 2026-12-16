#!/usr/bin/env python3
# -*- coding: utf-8 -*-

from __future__ import annotations

from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest

from history_db import connect_db, iter_search_latest_local_data, search_latest_local_data


class HistoryDbSearchTests(unittest.TestCase):
    def test_extra_json_is_read_only_for_paged_daily_and_legacy_rows_and_old_schemas_still_work(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / 'history.sqlite3'
            self.seed(path)
            with closing(sqlite3.connect(path)) as conn:
                conn.execute("delete from member_daily_history where player_id='1001'")
                conn.execute("update member_attr_history set extra_attributes=? where player_id='1001'", ('{"反击":"0"}',))
                conn.execute("update member_daily_history set extra_attributes=? where player_id='1002'", ('{"攻击":"123"}',))
                conn.commit()
            for offset, raw in enumerate(('{"攻击":"123"}', '{"反击":"0"}')):
                rows = search_latest_local_data('道友', scope='members', limit=1, offset=offset, db_path=path)
                self.assertEqual(rows['member_total'], 2)
                self.assertEqual(rows['members'][0]['extra_attributes'], raw)
            with closing(sqlite3.connect(path)) as conn:
                for table in ('member_latest_attributes', 'member_daily_history', 'member_attr_history'):
                    conn.execute(f'alter table {table} drop column extra_attributes')
                conn.commit()
            legacy = search_latest_local_data('道友', scope='members', db_path=path)
            self.assertEqual([row.get('extra_attributes') for row in legacy['members']], [None, None])
            with closing(sqlite3.connect(path)) as conn:
                self.assertNotIn('extra_attributes', [col[1] for col in conn.execute('pragma table_info(member_daily_history)')])

    def test_abandoned_parent_stream_drops_temp_results_before_closing_connection(self) -> None:
        from unittest.mock import patch
        closed_without_temp = []

        class ObservedConnection(sqlite3.Connection):
            def close(self):
                count = self.execute("select count(*) from sqlite_temp_master where name like 'search_candidates_%'").fetchone()[0]
                closed_without_temp.append(count == 0)
                super().close()

        connect = sqlite3.connect
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = Path(temp_dir) / 'history.sqlite3'
            self.seed(db_path)
            with patch('history_db.sqlite3.connect', side_effect=lambda *args, **kwargs: connect(*args, **kwargs, factory=ObservedConnection)):
                batches = iter_search_latest_local_data('道友', scope='all', db_path=db_path)
                self.assertEqual(next(batches)['type'], 'captured-regions')
                self.assertEqual(next(batches)['type'], 'alliances')
                self.assertEqual(next(batches)['type'], 'members')
                batches.close()
            self.assertEqual(closed_without_temp, [True])

    def test_stream_preserves_the_existing_json_results_without_initializing_schema(self) -> None:
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = Path(temp_dir) / 'history.sqlite3'
            self.seed(db_path)
            with patch('history_db.init_db', side_effect=AssertionError('search may not initialize schema')):
                streamed = list(iter_search_latest_local_data('道友', scope='all', db_path=db_path))
                combined = search_latest_local_data('道友', scope='all', db_path=db_path)
            self.assertEqual(streamed[0]['type'], 'captured-regions')
            self.assertEqual(streamed[1]['type'], 'alliances')
            self.assertEqual([row for event in streamed if event['type'] == 'members' for row in event['rows']], combined['members'])
            self.assertEqual(streamed[-1], {'type': 'member-total', 'total': combined['member_total']})

    def test_missing_database_does_not_create_one_during_search(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / 'missing.sqlite3'
            result = search_latest_local_data('道友', member_filters={}, db_path=path)
            self.assertEqual(result['members'], [])
            self.assertEqual(result['member_total'], 0)
            self.assertFalse(path.exists())

    def test_alliances_sort_by_exact_power_before_limit_not_regional_rank(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = Path(temp_dir) / 'history.sqlite3'
            self.seed(db_path)
            with closing(connect_db(db_path)) as conn:
                conn.execute("update union_power_history set total_power = '9000000000000', union_rank = 1 where union_id = 'new-union'")
                conn.execute("update union_power_history set total_power = '20000000000000', union_rank = 3 where union_id = 'literal-percent'")
                conn.commit()
            result = search_latest_local_data('妖盟', scope='alliances', limit=1, db_path=db_path)
            self.assertEqual([row['union_id'] for row in result['alliances']], ['literal-percent'])

    def seed(self, db_path: Path) -> None:
        with closing(connect_db(db_path)) as conn:
            for region_id, recorded_at, source_path in (
                (408, '2026-08-01 08:00:00', '408-old.json'),
                (408, '2026-08-01 20:00:00', '408-new.json'),
                (409, '2026-08-01 09:00:00', '409.json'),
            ):
                conn.execute(
                    'insert into collection_runs (region_id, recorded_at, source_path) values (?, ?, ?)',
                    (region_id, recorded_at, source_path),
                )
            conn.executemany(
                '''
                insert into union_power_history (
                  region_id, union_id, server_id, union_name, union_rank,
                  total_power, member_count, leader_name, recorded_at, source_path
                ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ''',
                [
                    (408, 'old-union', 311185, '旧无极', 1, '100', 60, '旧盟主', '2026-08-01 08:00:00', '408-old.json'),
                    (408, 'new-union', 311186, '无极妖盟', 1, '200', 65, '新盟主', '2026-08-01 20:00:00', '408-new.json'),
                    (409, 'literal-percent', 311217, '100%妖盟', 1, '300', 65, '盟主乙', '2026-08-01 09:00:00', '409.json'),
                ],
            )
            conn.executemany(
                '''
                insert into member_attr_history (
                  region_id, union_id, player_id, server_id, player_name, union_name,
                  fight_power, realm_id, recorded_at, source_path
                ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ''',
                [
                    (408, 'old-union', '1001', 311185, '旧道友', '旧无极', '10', '1', '2026-08-01 08:00:00', '408-old.json'),
                    (408, 'new-union', '1002', 311186, '寻道友', '无极妖盟', '20', '2', '2026-08-01 20:00:00', '408-new.json'),
                    (409, 'literal-percent', '1003', 311217, '百分号', '100%妖盟', '30', '3', '2026-08-01 09:00:00', '409.json'),
                ],
            )
            conn.executemany(
                '''
                insert into member_daily_history (
                  player_id, recorded_day, recorded_at, region_id, union_id,
                  server_id, player_name, union_name, fight_power, realm_id,
                  position, rate
                ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ''',
                [
                    ('1001', '2026-07-31', '2026-07-31 20:00:00', 408, 'old-union', 311185, '旧道友', '旧无极', '10', 1, '', ''),
                    ('1002', '2026-08-01', '2026-08-01 20:00:00', 408, 'new-union', 311186, '寻道友', '无极妖盟', '20', 2, '2', '3'),
                    ('1003', '2026-08-01', '2026-08-01 20:00:00', 409, 'literal-percent', 311217, '百分号', '100%妖盟', '30', 3, '', ''),
                ],
            )
            conn.execute(
                '''
                insert into member_latest_attributes (
                  player_id, server_id, region_id, union_id, player_name, union_name,
                  damage_buff, damage_reduction, strong_heal, weak_heal,
                  strong_spirit, weak_spirit, parry, reduce_parry,
                  breaking_armor, reduce_breaking_armor, updated_at, last_error
                ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ''',
                ('1002', 311186, 408, 'new-union', '寻道友', '无极妖盟',
                 '101', '102', '103', '104', '105', '106', '0', '0.25',
                 '987654321098765432109876543210', '12345678901234567890.000007',
                 '2026-08-01 20:00:00', ''),
            )
            conn.commit()

    def test_search_keeps_each_players_latest_record_across_collection_days(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = Path(temp_dir) / 'history.sqlite3'
            self.seed(db_path)

            result = search_latest_local_data('无极', db_path=db_path)

            self.assertEqual([row['union_id'] for row in result['alliances']], ['new-union'])
            self.assertEqual([row['player_id'] for row in result['members']], ['1002', '1001'])
            self.assertEqual(result['members'][0]['damage_buff'], '101')
            self.assertEqual(result['members'][0]['weak_spirit'], '106')
            self.assertEqual(result['members'][0]['parry'], '0')
            self.assertEqual(result['members'][0]['reduce_parry'], '0.25')
            self.assertEqual(result['members'][0]['breaking_armor'], '987654321098765432109876543210')
            self.assertEqual(result['members'][0]['reduce_breaking_armor'], '12345678901234567890.000007')
            self.assertEqual(result['region_ids'], [408, 409])
            self.assertEqual(
                result['regions'],
                [
                    {'region_id': 408, 'recorded_at': '2026-08-01 20:00:00'},
                    {'region_id': 409, 'recorded_at': '2026-08-01 09:00:00'},
                ],
            )

    def test_search_treats_sql_like_wildcards_as_literal_keyword_characters(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = Path(temp_dir) / 'history.sqlite3'
            self.seed(db_path)

            result = search_latest_local_data('%', scope='alliances', db_path=db_path)

            self.assertEqual([row['union_id'] for row in result['alliances']], ['literal-percent'])
            self.assertEqual(result['members'], [])

    def test_search_scope_limits_results_to_members(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = Path(temp_dir) / 'history.sqlite3'
            self.seed(db_path)

            result = search_latest_local_data('道友', scope='members', db_path=db_path)

            self.assertEqual(result['alliances'], [])
            self.assertEqual([row['name'] for row in result['members']], ['寻道友', '旧道友'])


if __name__ == '__main__':
    unittest.main()
