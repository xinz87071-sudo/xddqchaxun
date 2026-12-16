from __future__ import annotations

import json
import pathlib
import sqlite3
import tempfile
import unittest
from contextlib import closing

import history_db
from history_db import (
    import_full_member_rows,
    import_snapshot_file,
    init_db,
    query_current_union_members,
    query_member_power_history,
)


COMBAT_VALUES = {
    'parry': '0',
    'reduce_parry': '0.125',
    'breaking_armor': '900719925474099312345678901234567890',
    'reduce_breaking_armor': '12345678901234567890.000005',
}
COMBAT_COLUMNS = tuple(COMBAT_VALUES)


class HistoryDbCombatAttributeTest(unittest.TestCase):
    def test_idempotently_migrates_old_member_tables_with_nullable_text_columns(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = pathlib.Path(temp_dir) / 'old-history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                conn.executescript(
                    '''
                    create table member_attr_history (
                      region_id integer not null, union_id text not null, player_id text not null,
                      server_id integer, player_name text, union_name text, fight_power text,
                      position text, rate text, realm_id text, damage_buff text,
                      damage_reduction text, strong_heal text, weak_heal text,
                      strong_spirit text, weak_spirit text, universe_level integer,
                      universe_puzzle_level integer, divine_spinal_level integer,
                      ok integer, error text, recorded_at text not null, source_path text not null,
                      primary key (region_id, union_id, player_id, recorded_at)
                    );
                    create table member_daily_history (
                      player_id text not null, recorded_day text not null, recorded_at text not null,
                      region_id integer not null, union_id text not null, server_id integer,
                      player_name text, union_name text, fight_power text not null, realm_id integer,
                      position text, rate text, damage_buff text, damage_reduction text,
                      universe_level integer, universe_puzzle_level integer,
                      divine_spinal_level integer, primary key (player_id, recorded_day)
                    );
                    create table member_latest_attributes (
                      player_id text primary key, server_id integer, region_id integer not null,
                      union_id text not null, player_name text, union_name text,
                      damage_buff text, damage_reduction text, strong_heal text, weak_heal text,
                      strong_spirit text, weak_spirit text, universe_level integer,
                      universe_puzzle_level integer, divine_spinal_level integer,
                      updated_at text not null, last_error text
                    );
                    insert into member_attr_history (
                      region_id, union_id, player_id, fight_power, recorded_at, source_path
                    ) values (371, 'u', 'p', '100', '2026-09-01 10:00:00', 'old.json');
                    insert into member_daily_history (
                      player_id, recorded_day, recorded_at, region_id, union_id, fight_power
                    ) values ('p', '2026-09-01', '2026-09-01 10:00:00', 371, 'u', '100');
                    insert into member_latest_attributes (
                      player_id, region_id, union_id, updated_at
                    ) values ('p', 371, 'u', '2026-09-01 10:00:00');
                    '''
                )

                init_db(conn)
                init_db(conn)

                columns_by_table = {
                    table: {
                        row[1]: (row[2].upper(), row[3])
                        for row in conn.execute(f'pragma table_info({table})')
                    }
                    for table in (
                        'member_attr_history',
                        'member_daily_history',
                        'member_latest_attributes',
                    )
                }
                for columns in columns_by_table.values():
                    self.assertEqual(columns['extra_attributes'], ('TEXT', 0))
                    for column in COMBAT_COLUMNS:
                        self.assertEqual(columns[column], ('TEXT', 0))
                self.assertEqual(
                    conn.execute(
                        'select parry, reduce_parry, breaking_armor, reduce_breaking_armor '
                        'from member_attr_history'
                    ).fetchone(),
                    (None, None, None, None),
                )
                self.assertEqual(
                    conn.execute(
                        'select parry, reduce_parry, breaking_armor, reduce_breaking_armor '
                        'from member_daily_history'
                    ).fetchone(),
                    (None, None, None, None),
                )
                self.assertEqual(
                    conn.execute(
                        'select parry, reduce_parry, breaking_armor, reduce_breaking_armor '
                        'from member_latest_attributes'
                    ).fetchone(),
                    (None, None, None, None),
                )

    def test_full_member_pool_round_trips_raw_strings_and_preserves_missing_rereads(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = pathlib.Path(temp_dir) / 'history.sqlite3'
            member = {
                'region_id': 371,
                'union_id': 'u',
                'union_name': '原始值盟',
                'player_id': 'p',
                'server_id': 310004,
                'player_name': '甲',
                'fight_power': '1234567890123456789012345',
                'realm_id': 10,
                'attrs_ok': True,
                'damage_buff': '1',
                'damage_reduction': '2',
                'strong_heal': '3',
                'weak_heal': '4',
                'strong_spirit': '5',
                'weak_spirit': '6',
                **COMBAT_VALUES,
            }
            import_full_member_rows([member], recorded_at='2026-09-01 10:00:00', db_path=db_path)

            missing_reread = {
                **member,
                'fight_power': '1234567890123456789012346',
                **{column: None for column in COMBAT_COLUMNS},
            }
            import_full_member_rows([missing_reread], recorded_at='2026-09-01 20:00:00', db_path=db_path)

            next_day_missing = {
                **member,
                'fight_power': '1234567890123456789012347',
                **{column: None for column in COMBAT_COLUMNS},
            }
            import_full_member_rows([next_day_missing], recorded_at='2026-09-02 10:00:00', db_path=db_path)

            current = query_current_union_members(371, 'u', db_path=db_path)
            self.assertEqual(len(current), 1)
            self.assertEqual(
                {column: current[0][column] for column in COMBAT_COLUMNS},
                COMBAT_VALUES,
            )

            history = query_member_power_history(371, 'u', 'p', db_path=db_path)
            self.assertEqual(len(history), 2)
            self.assertEqual(history[0]['recorded_at'], '2026-09-01 20:00:00')
            self.assertEqual(
                {column: history[0][column] for column in COMBAT_COLUMNS},
                COMBAT_VALUES,
            )
            self.assertEqual(history[1]['recorded_at'], '2026-09-02 10:00:00')
            self.assertEqual(
                {column: history[1][column] for column in COMBAT_COLUMNS},
                {column: None for column in COMBAT_COLUMNS},
            )

            with closing(sqlite3.connect(db_path)) as conn:
                for table in (
                    'member_attr_history',
                    'member_daily_history',
                    'member_latest_attributes',
                ):
                    columns = {
                        row[1]: row[2].upper()
                        for row in conn.execute(f'pragma table_info({table})')
                    }
                    self.assertEqual(
                        {column: columns[column] for column in COMBAT_COLUMNS},
                        {column: 'TEXT' for column in COMBAT_COLUMNS},
                    )

    def test_history_all_attributes_uses_same_day_member_attributes(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = pathlib.Path(temp_dir) / 'daily-history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.execute(
                    '''insert into member_daily_history (
                       player_id, recorded_day, recorded_at, region_id, union_id, server_id,
                       player_name, union_name, fight_power, realm_id, position, rate,
                       damage_buff, damage_reduction, parry, reduce_parry,
                       breaking_armor, reduce_breaking_armor
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                    ('p', '2026-09-03', '2026-09-03 10:00:00', 371, 'u', 1,
                     '甲', '测试盟', '100', 10, '1', '4',
                     '101', '102', '107', '108', '109', '110'),
                )
                conn.execute(
                    '''insert into member_attr_history (
                       region_id, union_id, player_id, fight_power, realm_id,
                       strong_heal, weak_heal, strong_spirit, weak_spirit,
                       ok, recorded_at, source_path
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                    (371, 'u', 'p', '100', 10, '103', '104', '105', '106', 1,
                     '2026-09-03 10:01:00', 'same-day.json'),
                )
                conn.commit()

            rows = query_member_power_history(371, 'u', 'p', include_all_attributes=True, db_path=db_path)

        self.assertEqual(rows, [{
            'recorded_at': '2026-09-03 10:00:00',
            'power': '100',
            'role_level': 10,
            'damage_buff': '101',
            'damage_reduction': '102',
            'strong_heal': '103',
            'weak_heal': '104',
            'strong_spirit': '105',
            'weak_spirit': '106',
            'parry': '107',
            'reduce_parry': '108',
            'breaking_armor': '109',
            'reduce_breaking_armor': '110',
        }])

    def test_full_member_pool_writes_heal_and_spirit_attributes_to_daily_history(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = pathlib.Path(temp_dir) / 'daily-attributes.sqlite3'
            member = {
                'region_id': 371,
                'union_id': 'u',
                'union_name': '每日属性盟',
                'player_id': 'p',
                'server_id': 310004,
                'player_name': '甲',
                'fight_power': '123',
                'realm_id': 10,
                'attrs_ok': True,
                'damage_buff': '1',
                'damage_reduction': '2',
                'strong_heal': '3',
                'weak_heal': '4',
                'strong_spirit': '5',
                'weak_spirit': '6',
            }
            import_full_member_rows([member], recorded_at='2026-09-04 10:00:00', db_path=db_path)

            rows = query_member_power_history(
                371, 'u', 'p', include_all_attributes=True, db_path=db_path,
            )

        self.assertEqual(len(rows), 1)
        self.assertEqual(
            {column: rows[0][column] for column in ('strong_heal', 'weak_heal', 'strong_spirit', 'weak_spirit')},
            {'strong_heal': '3', 'weak_heal': '4', 'strong_spirit': '5', 'weak_spirit': '6'},
        )

    def test_extra_values_survive_partial_reads_without_inventing_history(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db = pathlib.Path(temp_dir) / 'history.sqlite3'
            huge = '912345678901234567890123456789'
            def write(at, extra, ok=True):
                import_full_member_rows([{
                    'region_id': 371, 'union_id': 'u', 'player_id': 'p', 'player_name': '新属性',
                    'fight_power': '123', 'attrs_ok': ok, 'extra_attributes': extra,
                }], recorded_at='2026-09-' + at, db_path=db)

            write('01 08:00:00', {'攻击': huge, '闪避': 5, '未知': '88', '灵压': False})
            write('01 10:00:00', json.dumps({'攻击': ' ', '闪避': 0, '反击': None, '增伤': 5}))
            write('01 09:00:00', {'闪避': 99})
            write('01 11:00:00', 'not-json')
            write('01 12:00:00', {'闪避': 88}, False)
            expected = {'攻击': huge, '闪避': '0'}
            for month in (None, '2026-09'):
                current = query_current_union_members(371, 'u', db_path=db, rating_month=month)
                self.assertEqual(json.loads(current[0]['extra_attributes']), expected)
            search = history_db.search_latest_local_data('新属性', scope='members', db_path=db)
            self.assertEqual(json.loads(search['members'][0]['extra_attributes']), expected)
            write('02 08:00:00', {'反击': '43'})
            history = query_member_power_history(371, 'u', 'p', db_path=db, include_all_attributes=True)
            self.assertEqual([json.loads(row['extra_attributes']) for row in history], [expected, {'反击': '43'}])
            self.assertNotIn('extra_attributes', query_member_power_history(371, 'u', 'p', db_path=db)[0])
            with closing(sqlite3.connect(db)) as conn:
                conn.execute('delete from member_latest_attributes')
                conn.execute('delete from member_union_status')
                conn.execute('delete from member_union_collection_runs')
                conn.commit()
            for month in (None, '2026-09'):
                current = query_current_union_members(371, 'u', db_path=db, rating_month=month)
                self.assertEqual(json.loads(current[0]['extra_attributes']), {'反击': '43'})

    def test_snapshot_selected_raw_labels_import_without_making_new_attrs_required(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = pathlib.Path(temp_dir)
            db_path = root / 'history.sqlite3'
            snapshot_path = root / 'outputs' / '408' / 'cross_top3_union_member_attrs_20260903_100000.json'
            selected_raw = {
                '增伤': '101', '减伤': '102', '强疗': '103', '弱疗': '104',
                '强灵': '105', '弱灵': '106',
                '格挡': '0', '抗格挡': '0.25',
                '破甲': '987654321098765432109876543210',
                '抗破甲': '12345678901234567890.000007',
            }
            member_results = [
                {
                    'ok': True,
                    'member': {
                        'playerId': 'has-combat', 'serverId': 4081, 'name': '有新属性',
                        'fight_raw': '1000', 'realmsId': 10, 'position': '1', 'rate': 4,
                    },
                    'selectedRaw': {**selected_raw, '生命': '90071992547409931234567', '抗暴击': 0},
                },
                {
                    'ok': True,
                    'member': {
                        'playerId': 'legacy-only', 'serverId': 4081, 'name': '旧六项足够',
                        'fight_raw': '900', 'realmsId': 9, 'position': '2', 'rate': 3,
                    },
                    'selectedRaw': {
                        key: value for key, value in selected_raw.items()
                        if key not in ('格挡', '抗格挡', '破甲', '抗破甲')
                    },
                },
            ]
            artifact = {
                'createdAt': '2026-09-03 10:00:00',
                'crossServers': [4081],
                'topN': 1,
                'unionCount': 1,
                'memberCount': 2,
                'okCount': 2,
                'topUnions': [{
                    'union_rank': 1, 'union_name': '原始属性盟', 'unionId': 'u',
                    'serverId': 4081, 'union_fight_raw': '1900', 'amount': 2,
                    'leaderName': '有新属性',
                }],
                'unions': [{
                    'union': {'union_rank': 1, 'union_name': '原始属性盟', 'unionId': 'u'},
                    'memberCount': 2,
                    'okCount': 2,
                    'detailRet': 0,
                    'memberResults': member_results,
                }],
            }
            snapshot_path.parent.mkdir(parents=True)
            snapshot_path.write_text(json.dumps(artifact, ensure_ascii=False), encoding='utf-8')

            imported = import_snapshot_file(snapshot_path, region_id=408, db_path=db_path)

            self.assertEqual(imported['memberRows'], 2)
            current = query_current_union_members(408, 'u', db_path=db_path)
            by_player = {row['player_id']: row for row in current}
            expected = {'生命': '90071992547409931234567', '抗暴击': '0'}
            self.assertEqual(json.loads(by_player['has-combat']['extra_attributes']), expected)
            self.assertIsNone(by_player['legacy-only'].get('extra_attributes'))
            with closing(sqlite3.connect(db_path)) as conn:
                for table in ('member_attr_history', 'member_daily_history', 'member_latest_attributes'):
                    value = conn.execute(f"select extra_attributes from {table} where player_id='has-combat'").fetchone()[0]
                    self.assertEqual(json.loads(value), expected)
                conn.execute("update member_daily_history set extra_attributes=null where player_id='has-combat'")
                conn.commit()
                for _ in range(2):
                    detailed = query_member_power_history(408, 'u', 'has-combat', db_path=db_path, include_all_attributes=True)
                    self.assertEqual(json.loads(detailed[0]['extra_attributes']), expected)
                    conn.execute("delete from member_daily_history where player_id='has-combat'")
                    conn.commit()
            self.assertEqual(
                {column: by_player['has-combat'][column] for column in COMBAT_COLUMNS},
                {
                    'parry': '0',
                    'reduce_parry': '0.25',
                    'breaking_armor': '987654321098765432109876543210',
                    'reduce_breaking_armor': '12345678901234567890.000007',
                },
            )
            self.assertEqual(
                {column: by_player['legacy-only'][column] for column in COMBAT_COLUMNS},
                {column: None for column in COMBAT_COLUMNS},
            )
            history = query_member_power_history(408, 'u', 'has-combat', db_path=db_path)
            self.assertEqual(
                {column: history[0][column] for column in COMBAT_COLUMNS},
                {column: by_player['has-combat'][column] for column in COMBAT_COLUMNS},
            )
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(
                    conn.execute(
                        'select ok, parry, reduce_parry, breaking_armor, reduce_breaking_armor '
                        'from member_attr_history where player_id = ?',
                        ('legacy-only',),
                    ).fetchone(),
                    (1, None, None, None, None),
                )

    def test_snapshot_mapping_prefers_selected_raw_and_falls_back_to_snake_case(self):
        values = history_db.member_combat_attribute_values(
            {'selectedRaw': {'格挡': '0', '破甲': ''}},
            {
                'parry': '999', 'reduce_parry': '0.75',
                'breaking_armor': '888', 'reduce_breaking_armor': '777',
            },
        )
        self.assertEqual(values, ('0', '0.75', '888', '777'))


if __name__ == '__main__':
    unittest.main()
