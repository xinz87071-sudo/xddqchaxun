#!/usr/bin/env python3
# -*- coding: utf-8 -*-

from __future__ import annotations

from contextlib import closing
from pathlib import Path
import tempfile
import unittest

from history_db import connect_db, search_latest_local_data


class HistoryDbSearchTests(unittest.TestCase):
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
                  strong_spirit, weak_spirit, updated_at, last_error
                ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ''',
                ('1002', 311186, 408, 'new-union', '寻道友', '无极妖盟',
                 '101', '102', '103', '104', '105', '106', '2026-08-01 20:00:00', ''),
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
