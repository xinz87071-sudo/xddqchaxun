import datetime as dt
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing

import history_db


class JoinedUnionMembersTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db = pathlib.Path(self.temp.name) / 'history.sqlite3'
        self.union = {'region_id': 371, 'union_id': '3100040043'}

    def member(self, player_id, power='100', name='fixture成员'):
        return {**self.union, 'union_name': 'fixture妖盟', 'player_id': player_id,
                'player_name': name, 'server_id': 310004, 'fight_power': power,
                'realm_id': 10, 'attrs_ok': False}

    def collect(self, rows, at, success=True):
        history_db.import_full_member_rows(rows, recorded_at=at,
            successful_unions=[self.union] if success else [], db_path=self.db)

    def joined(self, at='2026-10-13 12:00:00', days=30):
        return history_db.query_joined_union_members(371, self.union['union_id'],
            days=days, as_of=at, db_path=self.db)

    def test_baseline_failed_stale_and_repeated_snapshots_do_not_invent_joins(self):
        baseline = [self.member('1001'), self.member('1002')]
        self.collect(baseline, '2026-10-01 10:00:00')
        self.assertEqual(self.joined(), [])
        self.collect([self.member('1001'), self.member('1003')], '2026-10-02 10:00:00', success=False)
        self.assertEqual(self.joined(), [])
        self.collect(baseline + [self.member('1003')], '2026-10-03 10:00:00')
        self.collect(baseline + [self.member('1004')], '2026-10-02 11:00:00')
        self.collect(baseline + [self.member('1003')], '2026-10-03 10:00:00')
        self.collect(baseline + [self.member('1003')], '2026-10-04 10:00:00')
        rows = self.joined()
        self.assertEqual([(r['player_id'], r['joined_at']) for r in rows], [('1003', '2026-10-03 10:00:00')])
        self.assertEqual(rows[0]['current_member'], 1)

    def test_rejoins_deduplicate_by_id_and_keep_latest_event_power_and_departed_status(self):
        base = self.member('1001')
        big_id = '900719925474099312345'
        self.collect([base], '2026-10-01 10:00:00')
        self.collect([base, self.member(big_id, '200', '第一次名字')], '2026-10-02 10:00:00')
        self.collect([base], '2026-10-03 10:00:00')
        self.collect([base, self.member(big_id, '300', '新名字'), self.member('1003', '400', '新名字')], '2026-10-04 10:00:00')
        self.collect([base, self.member(big_id, '500', '后来改名')], '2026-10-05 10:00:00')
        rows = self.joined()
        self.assertEqual([r['player_id'] for r in rows], ['1003', big_id])
        self.assertEqual([r['current_member'] for r in rows], [0, 1])
        self.assertEqual(rows[1], {'player_id': big_id, 'player_name': '新名字',
            'joined_power': '300', 'realm_id': 10, 'joined_at': '2026-10-04 10:00:00', 'current_member': 1})
        # Existing summary counts event occurrences; the new list counts people.
        summary = history_db.query_union_member_changes(371, self.union['union_id'],
            as_of='2026-10-13 12:00:00', db_path=self.db)
        self.assertEqual(summary, {'days': 30, 'joined': 3, 'left': 2})

    def test_time_window_and_guild_region_isolation_and_unknown_status(self):
        with closing(history_db.connect_db(self.db)) as conn:
            events = [
                (371, self.union['union_id'], 'old', '2026-09-13 11:59:59'),
                (371, self.union['union_id'], 'cutoff', '2026-09-13 12:00:00'),
                (371, self.union['union_id'], 'now', '2026-10-13 12:00:00'),
                (371, self.union['union_id'], 'future', '2026-10-13 12:00:01'),
                (372, self.union['union_id'], 'other-region', '2026-10-13 12:00:00'),
                (371, 'another-union', 'other-union', '2026-10-13 12:00:00'),
            ]
            conn.executemany('''insert into member_union_events
                (region_id, union_id, player_id, event_at, event_type, player_name, last_power, realm_id)
                values (?, ?, ?, ?, 'joined', 'fixture', '100', 10)''', events)
            conn.commit()
        self.assertEqual([r['player_id'] for r in self.joined()], ['now', 'cutoff'])
        self.assertTrue(all(r['current_member'] is None for r in self.joined()))
        self.assertEqual([r['player_id'] for r in self.joined(days=0)], ['now', 'cutoff', 'old'])

    def test_empty_database_returns_no_confirmed_joins(self):
        self.assertEqual(self.joined(), [])

    def test_cli_keeps_old_shape_and_opt_in_adds_details(self):
        now = dt.datetime.strptime(history_db.normalize_recorded_at(None), '%Y-%m-%d %H:%M:%S')
        self.collect([self.member('1001')], (now - dt.timedelta(days=2)).isoformat())
        self.collect([self.member('1001'), self.member('1002')], (now - dt.timedelta(days=1)).isoformat())
        command = [sys.executable, str(pathlib.Path(history_db.__file__)), '--db-path', str(self.db),
                   'query-union-member-changes', '--region-id', '371', '--union-id', self.union['union_id']]
        old = json.loads(subprocess.check_output(command, text=True, encoding='utf-8'))
        new = json.loads(subprocess.check_output(command + ['--include-joined-members'], text=True, encoding='utf-8'))
        self.assertEqual(old, {'days': 30, 'joined': 1, 'left': 0})
        self.assertEqual({k: v for k, v in new.items() if k != 'joinedMembers'}, old)
        self.assertEqual([r['player_id'] for r in new['joinedMembers']], ['1002'])


if __name__ == '__main__':
    unittest.main()
