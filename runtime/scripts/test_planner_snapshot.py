import unittest
from planner_test_support import planner_fixture, seed_current_scope
from planner_local_data import audit_scope
import sqlite3
from contextlib import closing


class SnapshotTests(unittest.TestCase):
    def test_only_current_valid_collected_ratings_can_release_a_snapshot(self):
        for sql in [
            'DELETE FROM member_monthly_ratings',
            "UPDATE member_monthly_ratings SET source='manual'",
            'UPDATE member_monthly_ratings SET source=NULL',
            "UPDATE member_monthly_ratings SET rating_month='2026-10'",
            "INSERT INTO rating_merge_invalidations VALUES(101,'2026-11-02 00:00:00','synthetic-merge')",
        ]:
            with self.subTest(sql=sql), planner_fixture() as f:
                seed_current_scope(f)
                with closing(sqlite3.connect(f.db_path)) as conn, conn:
                    conn.execute(sql)
                # Explicitly supplied quota does not replace game evidence.
                f.scope['currentQuota'] = [1,1,1,1]
                result = audit_scope(f.db_path, f.scope, f.evidence_root, include_snapshot=True)
                self.assertEqual(result['audit']['dataState'], 'blocked')
                self.assertIn('rating_missing', {i['code'] for i in result['audit']['issues']})
                self.assertIsNone(result['snapshot'])

    def test_snapshot_uses_same_read_transaction_and_preserves_integer_power(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            result = audit_scope(f.db_path, f.scope, f.evidence_root, include_snapshot=True)
            self.assertEqual(result['audit']['dataState'], 'ready')
            self.assertEqual(result['snapshot']['snapshotVersion'], result['audit']['snapshotVersion'])
            self.assertEqual(result['snapshot']['members'][0]['power'], '9007199254740993123')
            self.assertEqual(result['snapshot']['members'][0]['name'], '合成测试')
            self.assertEqual(len(result['snapshot']['members']), 3)

    def test_incomplete_data_never_returns_partial_snapshot(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            f.scope['guilds'][1]['disposition'] = 'failed'
            result = audit_scope(f.db_path, f.scope, f.evidence_root, include_snapshot=True)
            self.assertEqual(result['audit']['dataState'], 'blocked')
            self.assertIsNone(result['snapshot'])
