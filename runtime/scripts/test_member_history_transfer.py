"""Personal history follows a stable player ID, not current guild ownership."""
from contextlib import closing
import datetime as dt
from pathlib import Path
import sqlite3
import json
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import history_db as history


class MemberHistoryTransferTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db = Path(self.temp.name) / 'history.sqlite3'
        with closing(history.connect_db(self.db)):
            pass

    def daily(self, day, union='new', region=102, power='200', player='stable-player', at='12:00:00'):
        history.import_full_member_rows([dict(
            player_id=player, server_id=310001, player_name='same-name',
            region_id=region, union_id=union, fight_power=power, realm_id=10,
            attrs_ok=True, damage_buff=power, damage_reduction='0',
            strong_heal='3', weak_heal='4', strong_spirit='5', weak_spirit='6', rate=4,
        )], recorded_at=f'2026-10-{day:02d} {at}', db_path=self.db,
            successful_unions=[dict(region_id=region, union_id=union)])

    def legacy(self, day, union='old', region=101, power='100', player='stable-player', at='10:00:00'):
        with closing(history.connect_db(self.db)) as conn:
            conn.execute('''insert into member_attr_history (
                region_id,union_id,player_id,server_id,player_name,fight_power,realm_id,
                damage_buff,damage_reduction,strong_heal,weak_heal,strong_spirit,weak_spirit,
                ok,recorded_at,source_path) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''',
                (region, union, player, 310001, 'same-name', power, 10,
                 power, '0', '3', '4', '5', '6', 1, f'2026-10-{day:02d} {at}',
                 f'{region}-{union}-{day}-{at}.json'))
            conn.commit()

    def query(self, **kwargs):
        return history.query_member_power_history(102, 'new', 'stable-player',
            db_path=self.db, include_all_attributes=True, **kwargs)

    def test_current_guild_history_includes_previous_guild_and_region(self):
        self.daily(1, union='old', region=101, power='100')
        self.daily(2)
        self.daily(1, player='another-player', power='999')
        rows = self.query()
        self.assertEqual([row['power'] for row in rows], ['100', '200'])
        self.assertEqual([row['weak_spirit'] for row in rows], ['6', '6'])
        self.assertEqual([row['damage_reduction'] for row in rows], ['0', '0'])

    def test_legacy_dates_are_not_hidden_by_new_daily_records_after_transfer(self):
        self.legacy(1)
        self.daily(2)
        self.assertEqual([row['power'] for row in self.query()], ['100', '200'])

    def test_legacy_only_history_deduplicates_same_day_across_guilds(self):
        self.legacy(1)
        self.legacy(2, power='150')
        self.legacy(2, union='new', region=102, power='200', at='12:00:00')
        self.assertEqual([row['power'] for row in self.query()], ['100', '200'])

    def test_same_day_transfer_keeps_daily_latest_without_duplicates_or_data_mutation(self):
        self.daily(1, union='old', region=101, power='100')
        self.daily(2, union='old', region=101, power='150', at='09:00:00')
        self.legacy(2, power='175', at='10:00:00')
        self.daily(2)
        before = self.db.read_bytes()
        rows = self.query()
        self.assertEqual([row['power'] for row in rows], ['100', '200'])
        self.assertEqual(len(rows), 2)
        self.assertEqual(self.db.read_bytes(), before)
        with closing(sqlite3.connect(self.db)) as conn:
            self.assertEqual(conn.execute('select count(*) from member_daily_history').fetchone()[0], 2)
            self.assertEqual(conn.execute('select count(*) from member_monthly_ratings').fetchone()[0], 2)

    def test_day_filter_and_missing_player_still_work_across_sources(self):
        self.legacy(1)
        self.daily(29)
        now = dt.datetime(2026, 10, 30, 12).timestamp()
        with patch('history_db.time.time', return_value=now):
            self.assertEqual([row['power'] for row in self.query(days=2)], ['200'])
        self.assertEqual(history.query_member_power_history(102, 'new', 'not-present', db_path=self.db), [])

    def test_equal_timestamp_legacy_aliases_produce_one_deterministic_day(self):
        self.legacy(1)
        self.legacy(1, union='new', region=102, power='200')
        self.assertEqual([row['power'] for row in self.query()], ['200'])

    def test_real_history_cli_returns_pre_transfer_attributes_without_exposing_rating(self):
        self.legacy(1)
        self.daily(2)
        completed = subprocess.run([
            sys.executable, str(Path(history.__file__).resolve()), '--db-path', str(self.db),
            'query-member-history', '--region-id', '102', '--union-id', 'new',
            '--player-id', 'stable-player', '--days', '0', '--all-attributes',
        ], check=True, capture_output=True, text=True, encoding='utf-8')
        rows = json.loads(completed.stdout)['rows']
        self.assertEqual([row['power'] for row in rows], ['100', '200'])
        self.assertEqual([row['weak_spirit'] for row in rows], ['6', '6'])
        self.assertTrue(all('rate' not in row for row in rows))


if __name__ == '__main__':
    unittest.main()
