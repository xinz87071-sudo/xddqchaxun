"""Fresh game ratings must not be blocked by pre-deployment monthly snapshots."""
from contextlib import closing
import datetime as dt
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

import history_db as history


class CurrentRatingRefreshTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 'history.sqlite3'
        self.month = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime('%Y-%m')
        self.at = lambda day: f'{self.month}-{day:02d} 10:00:00'
        self.member = {
            'region_id': 1049, 'union_id': '31144645414', 'player_id': 'fixture-player',
            'server_id': 3114464, 'union_name': 'fixture', 'player_name': 'fixture',
            'fight_power': '1000', 'rate': 4, 'attrs_ok': False,
        }
        history.import_full_member_rows(
            [self.member], recorded_at=self.at(1), db_path=self.path,
            successful_unions=[{'region_id': 1049, 'union_id': '31144645414'}],
        )

    def tearDown(self):
        self.temp.cleanup()

    def game(self, rate, day, sequence):
        return history.persist_game_ratings(
            [{'playerId': 'fixture-player', 'rate': rate}], region_id=1049,
            union_id='31144645414', recorded_at=self.at(day),
            job_id='fixture-game', attempt_sequence=sequence, db_path=self.path,
        )

    def old_deployment_observation(self, rate=3, day=3, sequence=1):
        with closing(sqlite3.connect(self.path)) as conn:
            conn.execute('''insert into member_rating_observations
                (job_id,attempt_sequence,region_id,union_id,player_id,rate,recorded_at)
                values (?,?,?,?,?,?,?)''', (
                'blocked-old-deployment', sequence, 1049, '31144645414',
                'fixture-player', rate, self.at(day),
            ))
            conn.commit()

    def state(self):
        with closing(sqlite3.connect(self.path)) as conn:
            return (
                conn.execute('select rate,first_success_at from member_monthly_ratings').fetchall(),
                conn.execute('select rate,event_key from member_monthly_ratings_merge_archive order by archive_id').fetchall(),
            )

    def test_fresh_game_value_replaces_old_grade_without_merge_marker(self):
        self.assertEqual(self.game(3, 3, 1)['monthlyUpdated'], 1)
        self.assertEqual(self.state(), ([(3, self.at(3))], [(4, 'rating-refresh')]))
        visible = history.query_current_union_members(
            1049, '31144645414', db_path=self.path, rating_month=self.month,
        )
        self.assertEqual(visible[0]['rate'], '3')
        with closing(sqlite3.connect(self.path)) as conn:
            self.assertEqual(conn.execute('select count(*) from rating_merge_events').fetchone()[0], 0)

    def test_full_member_new_zero_and_missing_later_preserve_success(self):
        history.import_full_member_rows(
            [{**self.member, 'rate': 0}], recorded_at=self.at(3), db_path=self.path,
        )
        history.import_full_member_rows(
            [{**self.member, 'rate': None}], recorded_at=self.at(4), db_path=self.path,
        )
        self.assertEqual(self.state(), ([(0, self.at(3))], [(4, 'rating-refresh')]))

    def test_same_value_fresh_success_prevents_older_changed_reply(self):
        self.assertEqual(self.game(4, 5, 1)['monthlyUpdated'], 0)
        self.assertEqual(self.game(3, 3, 2)['monthlyUpdated'], 0)
        self.assertEqual(self.state(), ([(4, self.at(1))], []))

    def test_repair_preview_is_read_only_apply_archives_and_repeat_is_idempotent(self):
        self.old_deployment_observation()
        before = self.path.read_bytes()
        preview = history.refresh_current_month_ratings_from_observations(db_path=self.path)
        self.assertEqual(preview['candidateMembers'], 1)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(self.state(), ([(4, self.at(1))], []))
        applied = history.refresh_current_month_ratings_from_observations(
            db_path=self.path, apply=True, expected_plan_sha256=preview['planSha256'],
        )
        self.assertEqual((applied['updated'], applied['archived']), (1, 1))
        self.assertEqual(self.state(), ([(3, self.at(3))], [(4, 'rating-refresh')]))
        again = history.refresh_current_month_ratings_from_observations(
            db_path=self.path, apply=True, expected_plan_sha256=preview['planSha256'],
        )
        self.assertEqual((again['updated'], again['archived']), (0, 0))

    def test_changed_preview_aborts_before_any_rating_write(self):
        self.old_deployment_observation()
        preview = history.refresh_current_month_ratings_from_observations(db_path=self.path)
        self.old_deployment_observation(rate=0, day=4, sequence=2)
        with self.assertRaisesRegex(ValueError, 'preview changed'):
            history.refresh_current_month_ratings_from_observations(
                db_path=self.path, apply=True, expected_plan_sha256=preview['planSha256'],
            )
        self.assertEqual(self.state(), ([(4, self.at(1))], []))

    def test_repair_cannot_override_newer_full_member_success(self):
        history.import_full_member_rows(
            [self.member], recorded_at=self.at(5), db_path=self.path,
            successful_unions=[{'region_id': 1049, 'union_id': '31144645414'}],
        )
        self.old_deployment_observation(rate=3, day=3)
        preview = history.refresh_current_month_ratings_from_observations(db_path=self.path)
        self.assertEqual(preview['candidateMembers'], 0)

    def test_apply_requires_preview_hash_and_rejects_historical_month(self):
        with self.assertRaisesRegex(ValueError, 'SHA256'):
            history.refresh_current_month_ratings_from_observations(db_path=self.path, apply=True)
        with self.assertRaisesRegex(ValueError, 'current Shanghai month'):
            history.refresh_current_month_ratings_from_observations(
                db_path=self.path, rating_month='2000-01',
            )

    def test_cli_preview_and_apply_use_the_same_actual_writer(self):
        self.old_deployment_observation(rate=0)
        args = [sys.executable, str(Path(history.__file__)), '--db-path', str(self.path),
                'refresh-current-month-ratings', '--rating-month', self.month]
        preview = json.loads(subprocess.check_output(args))
        result = json.loads(subprocess.check_output(
            [*args, '--apply', '--expected-plan-sha256', preview['planSha256']],
        ))
        self.assertEqual(result['updated'], 1)
        self.assertEqual(self.state()[0][0][0], 0)


if __name__ == '__main__':
    unittest.main()
