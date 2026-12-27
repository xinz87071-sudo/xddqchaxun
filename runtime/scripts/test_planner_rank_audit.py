"""Small retrospective panels with known ranks, not game evidence."""
from contextlib import closing
import sqlite3
import unittest
from planner_rank_audit import audit, labels


class RankAuditTests(unittest.TestCase):
    def test_time_cutoff_conflicting_labels_and_missing_reference(self):
        with closing(sqlite3.connect(':memory:')) as db:
            db.executescript("""
                CREATE TABLE member_monthly_ratings(region_id,player_id,rate,rating_month,source,first_success_at);
                CREATE TABLE member_daily_history(player_id,recorded_day,fight_power,recorded_at,region_id);
                CREATE TABLE member_daily_backfill_provenance(player_id,recorded_day);
                CREATE TABLE member_daily_projection_audit(player_id,target_day);
                CREATE TABLE rating_merge_events(region_id,recorded_at);
                INSERT INTO member_monthly_ratings VALUES
                    (2,'late',3,'2026-11','game','2026-11-03 00:00:00'),
                    (2,'conflict',3,'2026-11','full-member','2026-11-01 00:00:00'),
                    (2,'conflict',2,'2026-11','game','2026-11-02 00:00:00');
            """)
            for i in range(50):
                for month in ('2026-10', '2026-11'):
                    db.execute("insert into member_monthly_ratings values (1,?,?,?,'game',?)",
                               (i, max(0, 4-i//5), month, month+'-01 10:00:00'))
                db.execute("insert into member_daily_history values (?, '2026-10-31', ?, '2026-10-31 23:55:00', 1)",
                           (i, str(10**21 - i)))
                db.execute("insert into member_daily_history values (?, '2026-11-01', ?, '2026-11-01 00:01:00', 1)",
                           (i, str(10**21 + i)))
            self.assertNotIn(2, labels(db, '2026-11'))
            metrics = audit(db, '2026-11')['metrics']
            self.assertEqual((metrics['priorCountsCorrect'], metrics['nearPriorCorrect'], metrics['middlePriorCorrect']),
                             (50, 16, 15))
            self.assertLess(metrics['rankRuleCorrect'], 50)
            db.execute("insert into member_daily_projection_audit values (0, '2026-10-31')")
            missing = audit(db, '2026-11')['metrics']
            self.assertEqual(missing['pairedMembers'], 49)
            self.assertNotIn('evaluatedRegions', missing)
            db.execute("insert into rating_merge_events values (1, '2026-10-31')")
            self.assertEqual(audit(db, '2026-11')['metrics'], {})
