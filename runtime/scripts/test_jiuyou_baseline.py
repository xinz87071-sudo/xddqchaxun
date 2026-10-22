import copy
import unittest

import collect_jiuyou_admin_groups as collector


def capture(capture_id, week, scores, group_id=100001):
    return {
        'id': capture_id, 'eventMonth': '2026-10', 'weekIndex': week,
        'resultWeekIndex': week, 'createdAt': f'2026-10-{week * 7 - 5:02d}T16:15:00Z',
        'zone': 1, 'half': 'upper', 'hasSettledScores': True,
        'groups': [{'gameType': 2, 'groupId': group_id, 'groupLabel': '神威A',
                    'alliances': [{'unionId': str(3100010001 + index), 'seedRank': index + 1,
                                   'name': f'测试盟{index}', 'score': score}
                                  for index, score in enumerate(scores)]}],
    }


class JiuyouBaselineTests(unittest.TestCase):
    def test_third_week_two_empty_and_one_wrong_rank_regression(self):
        previous = capture('previous', 2, [18, 13, 16, 16, 16, 14, 1, 8, 6, 0, 0, 0], 100009)
        target = capture('target', 3, [27, 25, 27, 26, 17, 16, 6, 11, 12, 4, 7, 8], 100008)
        for row, saved in zip(target['groups'][0]['alliances'], [18, None, 16, 16, 16, 14, 0, 8, 0, 0, 0, 0, 0]):
            if saved is not None:
                row['settlementBaselineScore'] = saved
        collector._auto_settle([previous, target], target, target_id='target')
        rows = target['groups'][0]['alliances']
        self.assertEqual([row['weeklyPoints'] for row in rows], [9, 12, 11, 10, 1, 2, 5, 3, 6, 4, 7, 8])
        self.assertEqual(sorted(row['finalRank'] for row in rows), list(range(1, 13)))

    def baseline(self, captures, target, **kwargs):
        sources = {}
        values = collector._snapshot_baseline_scores(captures, target, target['groups'][0], sources=sources, **kwargs)
        return list(values.values()), sources

    def test_latest_result_period_wins_over_older_same_group(self):
        old = capture('old', 1, [0] * 12)
        previous = capture('previous', 2, [20] * 12, 100009)
        target = capture('target', 3, range(21, 33))
        values, sources = self.baseline([old, previous, target], target)
        self.assertEqual(values, [20] * 12)
        self.assertTrue(all(value['captureId'] == 'previous' for value in sources.values()))

    def test_legacy_zero_is_revalidated_and_new_evidence_is_idempotent(self):
        previous = capture('previous', 2, [20] * 12)
        target = capture('target', 3, range(21, 33))
        for row in target['groups'][0]['alliances']:
            row['settlementBaselineScore'] = 0
        captures = [previous, target]
        collector._auto_settle(captures, target, target_id='target')
        rows = target['groups'][0]['alliances']
        self.assertEqual([row['weeklyPoints'] for row in rows], list(range(1, 13)))
        self.assertTrue(all(row['settlementBaselineScore'] == 20 for row in rows))
        before = copy.deepcopy(target)
        collector._auto_settle(captures, target, target_id='target')
        self.assertEqual(target, before)

    def test_bound_pre_match_zero_is_preserved(self):
        previous = capture('previous', 2, [20] * 12)
        target = capture('target', 3, range(1, 13))
        for row in target['groups'][0]['alliances']:
            row['settlementBaselineScore'] = 0
            row['settlementBaselineSource'] = {'kind': 'pre_match', 'captureId': 'target', 'resultWeekIndex': 2}
        self.assertEqual(self.baseline([previous, target], target)[0], [0] * 12)

    def test_misbound_pre_match_tag_cannot_mask_previous_result(self):
        previous = capture('previous', 2, [20] * 12)
        target = capture('target', 3, range(21, 33))
        for row in target['groups'][0]['alliances']:
            row['settlementBaselineScore'] = 0
            row['settlementBaselineSource'] = {'kind': 'pre_match', 'captureId': 'other', 'resultWeekIndex': 2}
        self.assertEqual(self.baseline([previous, target], target)[0], [20] * 12)

    def test_missing_adjacent_result_never_uses_two_week_delta(self):
        old = capture('old', 1, [20] * 12)
        target = capture('target', 3, range(21, 33))
        self.assertEqual(self.baseline([old, target], target)[0], [])

    def test_ambiguous_union_blocks_legacy_fallback(self):
        previous = capture('previous', 2, [20] * 12)
        previous['groups'].append({'gameType': 2, 'groupId': 100002,
                                   'alliances': [copy.deepcopy(previous['groups'][0]['alliances'][0])]})
        target = capture('target', 3, range(21, 33))
        target['groups'][0]['alliances'][0]['settlementBaselineScore'] = 0
        values = collector._snapshot_baseline_scores([previous, target], target, target['groups'][0])
        self.assertNotIn('3100010001', values)

    def test_same_week_pre_merge_observation_and_zero_are_retained(self):
        previous = capture('previous', 2, [20] * 12)
        target = capture('target', 3, range(1, 13))
        target['resultWeekIndex'] = 2
        overrides = {((2, 100001), str(3100010001 + index)): 0 for index in range(12)}
        values, sources = self.baseline([previous, target], target, overrides=overrides)
        self.assertEqual(values, [0] * 12)
        self.assertTrue(all(value['kind'] == 'pre_match' for value in sources.values()))

    def test_future_or_different_scope_snapshots_are_not_baselines(self):
        for key, value in [('createdAt', '2026-10-30T00:00:00Z'), ('eventMonth', '2026-09'),
                           ('zone', 2), ('half', 'lower')]:
            previous = capture('previous', 2, [20] * 12)
            previous[key] = value
            target = capture('target', 3, range(21, 33))
            self.assertEqual(self.baseline([previous, target], target)[0], [])

    def test_unsettled_donor_or_old_result_gap_does_not_become_trusted_evidence(self):
        previous = capture('previous', 2, [20] * 12)
        previous['hasSettledScores'] = False
        target = capture('target', 3, range(21, 33))
        self.assertEqual(self.baseline([previous, target], target)[0], [])
        target['resultWeekIndex'] = 1
        self.assertEqual(self.baseline([target], target)[0], [])

    def test_conflicting_new_deltas_invalidate_old_derived_ranks(self):
        previous = capture('previous', 2, [20] * 12)
        target = capture('target', 3, [21] * 12)
        for index, row in enumerate(target['groups'][0]['alliances']):
            row.update({'weeklyPoints': index + 1, 'finalRank': 12 - index,
                        'settlementBaselineScore': 0})
        collector._auto_settle([previous, target], target, target_id='target')
        self.assertTrue(all('finalRank' not in row and 'weeklyPoints' not in row
                            for row in target['groups'][0]['alliances']))


if __name__ == '__main__':
    unittest.main()
