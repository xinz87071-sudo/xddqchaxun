import unittest
from planner_test_support import planner_fixture, seed_current_scope
from planner_local_data import audit_scope


class SnapshotTests(unittest.TestCase):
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
