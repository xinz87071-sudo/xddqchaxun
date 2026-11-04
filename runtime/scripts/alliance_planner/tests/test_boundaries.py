"""Security regressions for the three reproduced source-core gaps."""
import copy
import unittest

from _fixtures import make_case, case_one_peak_target
from xddq_planner.cloud_only import cloud_only_plan
from xddq_planner.planner import prepare, verify_sequential
from xddq_planner.quota import count_grades
from xddq_planner.search import plan_sequential


class BoundaryTests(unittest.TestCase):
    def test_cloud_fast_path_cannot_bypass_readiness(self):
        p = make_case()
        for ratings in ({'ready': False, 'missing': True, 'members': []},
                        {**p['context']['ratings'], 'ready': 'true'},
                        {**p['context']['ratings'], 'members': []}):
            context = {**p['context'], 'ratings': ratings}
            with self.subTest(ratings=ratings.get('ready')):
                with self.assertRaises(ValueError):
                    cloud_only_plan(p['overview'], context, 1, 65)

    def test_named_rates_outside_zero_to_four_are_not_cloud(self):
        for rate in (-1, 5, True, False, 1.5, None):
            p = make_case()
            p['named'] = [{'id': 'out_00'}]
            next(row for row in p['region']['members'] if row['id'] == 'out_00')['rate'] = rate
            with self.subTest(rate=rate):
                with self.assertRaises(ValueError):
                    prepare(p)

    def test_invalid_tier_never_indexes_into_cloud_or_other_slots(self):
        for tier in (-1, 5, True, False, 1.5, None):
            with self.subTest(tier=tier):
                self.assertIsNone(count_grades(['actor'], {'actor': tier}))

    def test_own_boolean_rating_is_rejected_at_core_boundary(self):
        p = make_case()
        next(row for row in p['context']['ratings']['members'] if row['id'] == 'own_a')['rate'] = True
        with self.assertRaises(ValueError):
            prepare(p)

    def test_replay_rejects_unknown_operation_in_otherwise_valid_plan(self):
        p = case_one_peak_target()
        plan = plan_sequential(copy.deepcopy(p), budget_ms=500)
        self.assertTrue(plan['complete'])
        self.assertTrue(verify_sequential(prepare(copy.deepcopy(p)), plan)['admissionsAndSlotsChecked'])
        plan['timeline'][0]['events'].append({'type': 'unrecognized-test-operation'})
        with self.assertRaises(ValueError):
            verify_sequential(prepare(copy.deepcopy(p)), plan)

    def test_missing_requested_model_does_not_select_first_candidate(self):
        p = make_case()
        p['region']['defaultModel'] = 'not-installed'
        with self.assertRaises(ValueError):
            prepare(p)
