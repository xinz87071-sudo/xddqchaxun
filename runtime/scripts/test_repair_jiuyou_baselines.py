import copy
import json
import os
import pathlib
import sqlite3
import tempfile
import unittest
from contextlib import closing
from unittest.mock import patch

import repair_jiuyou_baselines as repair
from test_jiuyou_baseline import capture


class RepairJiuyouBaselinesTests(unittest.TestCase):
    @staticmethod
    def database(path, captures):
        with closing(sqlite3.connect(path)) as db:
            db.execute('CREATE TABLE jiuyou_captures(id TEXT PRIMARY KEY, created_at TEXT, payload TEXT)')
            db.executemany('INSERT INTO jiuyou_captures VALUES(?,?,?)',
                           [(c['id'], c['createdAt'], json.dumps(c)) for c in captures])
            db.commit()

    def records(self):
        previous = capture('previous', 2, [20] * 12, 100009)
        target = capture('target', 3, range(21, 33))
        target.update({'status': 'confirmed', 'publishedAt': '2026-10-17T00:00:00Z',
                       'accountId': 'private-fixture-id', 'reviewedAt': '2026-10-17T00:00:00Z'})
        target['groups'][0]['factions'] = [{'label': '原阵营', 'unionIds': ['3100010001']}]
        for row in target['groups'][0]['alliances']:
            row.update({'settlementBaselineScore': 0, 'finalRank': None, 'weeklyPoints': None,
                        'power': '1000', 'overallRank': 9})
        return [previous, target]

    def test_dry_run_is_read_only_and_report_never_contains_private_payloads(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'jiuyou.sqlite3'
            self.database(path, self.records())
            before = path.read_bytes()
            with patch.dict(os.environ, {'XDDQ_JIUYOU_DB': str(path)}):
                plan = repair.repair('2026-10', 3)
            self.assertEqual(path.read_bytes(), before)
            self.assertEqual(plan['filledRowCount'], 12)
            self.assertNotIn('private-fixture-id', json.dumps(plan))

    def test_apply_requires_exact_plan_and_integrity_checked_backup_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'jiuyou.sqlite3'
            original = self.records()
            self.database(path, original)
            with patch.dict(os.environ, {'XDDQ_JIUYOU_DB': str(path)}):
                plan = repair.repair('2026-10', 3)
                result = repair.repair('2026-10', 3, apply=True, expected_plan=plan['planSha256'],
                                       backup_dir=pathlib.Path(tmp) / 'backup')
                self.assertEqual(result['backup']['integrity'], 'ok')
                self.assertEqual(repair.repair('2026-10', 3)['changedGroupCount'], 0)
            with closing(sqlite3.connect(path)) as db:
                updated = json.loads(db.execute('SELECT payload FROM jiuyou_captures WHERE id="target"').fetchone()[0])
            rows = updated['groups'][0]['alliances']
            self.assertEqual([row['weeklyPoints'] for row in rows], list(range(1, 13)))
            masked = copy.deepcopy(updated)
            for old, new in zip(original[1]['groups'][0]['alliances'], masked['groups'][0]['alliances']):
                for key in repair.FIELDS:
                    new.pop(key, None)
                    if key in old:
                        new[key] = old[key]
            self.assertEqual(masked, original[1])

    def test_changed_plan_is_rejected_before_backup_or_update(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'jiuyou.sqlite3'
            self.database(path, self.records())
            before = path.read_bytes()
            with patch.dict(os.environ, {'XDDQ_JIUYOU_DB': str(path)}):
                with self.assertRaisesRegex(ValueError, 'plan changed'):
                    repair.repair('2026-10', 3, apply=True, expected_plan='0' * 64,
                                  backup_dir=pathlib.Path(tmp) / 'backup')
            self.assertFalse((pathlib.Path(tmp) / 'backup').exists())
            self.assertEqual(path.read_bytes(), before)

    def test_short_groups_are_repaired_but_invalid_or_unprovenanced_groups_are_not(self):
        partial = self.records()
        partial[1]['groups'][0]['alliances'].pop()
        plan, updated = repair.plan_repair(partial, '2026-10', 3)
        self.assertEqual(plan['changedGroupCount'], 1)
        self.assertEqual(plan['eligibleGroupCount'], 1)
        self.assertEqual(plan['filledRowCount'], 11)
        rows = updated[1]['groups'][0]['alliances']
        self.assertEqual(len(rows), 11)
        self.assertEqual([row['weeklyPoints'] for row in rows], list(range(1, 12)))
        self.assertEqual([row['finalRank'] for row in rows], list(range(12, 1, -1)))

        for variant in ('duplicate_delta', 'no_period_evidence'):
            records = self.records()
            if variant == 'duplicate_delta':
                records[1]['groups'][0]['alliances'][0]['score'] = 22
            else:
                records = records[1:]
            plan, updated = repair.plan_repair(records, '2026-10', 3)
            self.assertEqual(plan['changedGroupCount'], 0, variant)
            self.assertEqual(records, updated, variant)

    def test_backup_failure_rolls_back_without_updating_payloads(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'jiuyou.sqlite3'
            self.database(path, self.records())
            before = path.read_bytes()
            with patch.dict(os.environ, {'XDDQ_JIUYOU_DB': str(path)}):
                plan = repair.repair('2026-10', 3)
                with patch.object(repair, '_backup', side_effect=ValueError('backup failed')):
                    with self.assertRaisesRegex(ValueError, 'backup failed'):
                        repair.repair('2026-10', 3, apply=True, expected_plan=plan['planSha256'],
                                      backup_dir=pathlib.Path(tmp) / 'backup')
            self.assertEqual(path.read_bytes(), before)

    def test_other_month_week_and_final_metadata_are_not_targets(self):
        for key, value in [('eventMonth', '2026-09'), ('weekIndex', 2), ('half', 'final')]:
            records = self.records()
            records[1][key] = value
            plan, updated = repair.plan_repair(records, '2026-10', 3)
            self.assertEqual(plan['changedGroupCount'], 0)
            self.assertEqual(records, updated)


if __name__ == '__main__':
    unittest.main()
