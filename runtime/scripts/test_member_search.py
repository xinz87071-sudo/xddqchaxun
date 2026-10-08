from contextlib import closing
from pathlib import Path
import tempfile
import unittest
import sqlite3

from history_db import connect_db
from member_search import iter_search_members, search_members


class MemberSearchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.conn = connect_db(Path(self.temp.name) / 'test.sqlite3')
        self.addCleanup(self.conn.close)
        for player, day, server, power in [
            ('a', '2026-09-01', 311099, '21000000000000'),
            ('a', '2026-09-02', 311100, '22000000000000'),
            ('b', '2026-09-01', 311099, '20000000000001'),
            ('c', '2026-09-02', 311101, '20000000000000'),
            ('d', '2026-09-02', 311099, '9000000000000'),
        ]:
            self.conn.execute('''insert into member_daily_history
                (player_id, recorded_day, recorded_at, region_id, union_id, server_id,
                 player_name, union_name, fight_power, realm_id)
                values (?, ?, ?, 1, 'u', ?, ?, '妖盟', ?, 100)''',
                (player, day, day, server, player, power))
        self.conn.execute('''insert into member_latest_attributes
            (player_id, region_id, union_id, damage_buff, universe_level,
             universe_puzzle_level, divine_spinal_level, updated_at)
            values ('b', 1, 'u', '30000', 18, 0, 7, '2026-09-01')''')

    def test_combat_attributes_preserve_raw_values_and_missing_daily_fallback(self):
        self.conn.execute('''update member_latest_attributes set
            parry='0', reduce_parry=null, breaking_armor='900719925474099312345',
            reduce_breaking_armor='12.50' where player_id='b' ''')
        self.conn.execute('''update member_daily_history set
            parry='999', reduce_parry='27' where player_id='b' ''')
        row = search_members(self.conn, 'b', {})['rows'][0]
        self.assertEqual(row['parry'], '0')
        self.assertEqual(row['reduce_parry'], '27')
        self.assertEqual(row['breaking_armor'], '900719925474099312345')
        self.assertEqual(row['reduce_breaking_armor'], '12.50')
        missing = search_members(self.conn, 'c', {})['rows'][0]
        for key in ('parry', 'reduce_parry', 'breaking_armor', 'reduce_breaking_armor'):
            self.assertIsNone(missing[key])

    def test_readonly_old_schema_returns_missing_combat_without_migrating(self):
        combat = ('parry', 'reduce_parry', 'breaking_armor', 'reduce_breaking_armor')
        for table in ('member_daily_history', 'member_latest_attributes', 'member_attr_history'):
            for column in combat:
                self.conn.execute(f'alter table {table} drop column {column}')
        self.conn.execute('''insert into member_attr_history
            (region_id, union_id, player_id, player_name, damage_buff, damage_reduction,
             strong_heal, weak_heal, strong_spirit, weak_spirit, ok, recorded_at, source_path)
            values (1, 'u', 'legacy', 'legacy', '1', '2', '3', '4', '5', '6', 1,
                    '2026-09-02', 'fixture')''')
        self.conn.commit()
        db_path = Path(self.temp.name) / 'test.sqlite3'
        with closing(sqlite3.connect(f'{db_path.as_uri()}?mode=ro', uri=True)) as readonly:
            readonly.row_factory = sqlite3.Row
            result = search_members(readonly, '', {})
            self.assertEqual(result['total'], 5)
            for row in result['rows']:
                for column in combat:
                    self.assertIsNone(row[column])
            self.assertEqual(search_members(readonly, 'legacy', {})['total'], 1)
            for table in ('member_daily_history', 'member_latest_attributes', 'member_attr_history'):
                self.assertFalse(set(combat) & {row[1] for row in readonly.execute(f'pragma table_info({table})')})

    def test_multi_servers_and_exact_decimal_power_before_paging(self):
        result = search_members(self.conn, '', {'servers': [311099, 311100],
            'conditions': [{'field': 'power', 'op': 'gt', 'value': '20'}]}, limit=1)
        self.assertEqual(result['total'], 2)
        self.assertEqual([r['player_id'] for r in result['rows']], ['a'])
        result = search_members(self.conn, '', {'servers': [311099, 311100],
            'conditions': [{'field': 'power', 'op': 'gt', 'value': '20'}]}, limit=1, offset=1)
        self.assertEqual([r['player_id'] for r in result['rows']], ['b'])

    def test_default_order_is_numeric_power_descending(self):
        for filters in ({}, {'sort': 'default', 'direction': 'asc'}):
            result = search_members(self.conn, '', filters)
            self.assertEqual([r['player_id'] for r in result['rows']], ['a', 'b', 'c', 'd'])

    def test_only_latest_player_server_matches_and_old_days_remain_searchable(self):
        result = search_members(self.conn, '', {'servers': [311099]})
        self.assertEqual([r['player_id'] for r in result['rows']], ['b', 'd'])

    def test_attributes_use_display_percent_and_missing_is_not_zero(self):
        result = search_members(self.conn, '', {'conditions': [
            {'field': 'damage_buff', 'op': 'gte', 'value': '3000'},
            {'field': 'damage_buff', 'op': 'lte', 'value': '3000'}]})
        self.assertEqual([r['player_id'] for r in result['rows']], ['b'])
        result = search_members(self.conn, '', {'conditions': [
            {'field': 'damage_buff', 'op': 'lt', 'value': '1'}]})
        self.assertEqual(result['total'], 0)

    def test_returns_world_and_spinal_levels_from_latest_attributes(self):
        result = search_members(self.conn, '', {})
        row = next(row for row in result['rows'] if row['player_id'] == 'b')
        self.assertEqual(row['universe_level'], 18)
        self.assertEqual(row['universe_puzzle_level'], 0)
        self.assertEqual(row['divine_spinal_level'], 7)

    def test_rejects_invalid_fields_and_ranges(self):
        for condition in [{'field': 'sql', 'op': 'gt', 'value': '0'},
                          {'field': 'power', 'op': 'gt', 'value': 'NaN'},
                          {'field': 'power', 'op': 'between', 'value': '20', 'max': '10'}]:
            with self.assertRaises(ValueError):
                search_members(self.conn, '', {'conditions': [condition]})

    def test_excludes_hidden_unions_before_counting_and_paging(self):
        self.assertEqual(search_members(self.conn, '', {}, excluded_unions=['u'])['total'], 0)

    def test_streams_page_in_sorted_batches_before_the_total_scan(self):
        statements = []
        self.conn.set_trace_callback(statements.append)
        batches = iter_search_members(self.conn, '', {}, batch_size=2)
        first = next(batches)
        self.assertEqual([row['player_id'] for row in first['rows']], ['a', 'b'])
        self.assertFalse(any('select count(*) from search_candidates_' in sql for sql in statements))
        rest = list(batches)
        self.assertEqual([row['player_id'] for row in rest[0]['rows']], ['c', 'd'])
        self.assertEqual(rest[1], {'type': 'member-total', 'total': 4})
        self.assertEqual(sum('from member_daily_history group by player_id' in sql for sql in statements), 1)
        self.assertEqual(self.conn.execute("select count(*) from sqlite_temp_master where name like 'search_candidates_%'").fetchone()[0], 0)

    def test_abandoned_stream_cleans_up_its_temporary_results(self):
        batches = iter_search_members(self.conn, '', {}, batch_size=1)
        next(batches)
        batches.close()
        self.assertEqual(self.conn.execute("select count(*) from sqlite_temp_master where name like 'search_candidates_%'").fetchone()[0], 0)

    def test_stream_and_json_wrapper_are_equal_with_paging_filters_and_exclusions(self):
        options = dict(limit=1, offset=1, excluded_unions=[])
        filters = {'servers': [311099, 311100], 'conditions': [{'field': 'power', 'op': 'gt', 'value': '20'}]}
        events = list(iter_search_members(self.conn, '', filters, **options))
        result = search_members(self.conn, '', filters, **options)
        self.assertEqual(result['rows'], [row for event in events if event['type'] == 'members' for row in event['rows']])
        self.assertEqual(result['total'], events[-1]['total'])


if __name__ == '__main__':
    unittest.main()
