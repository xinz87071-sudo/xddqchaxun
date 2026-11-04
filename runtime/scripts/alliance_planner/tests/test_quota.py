from __future__ import annotations

import unittest

import _fixtures  # noqa: F401
from xddq_planner.planner import Rates
from xddq_planner.quota import BASE_QUOTAS, count_grades, possible_grades, quota_plan


class TestQuota(unittest.TestCase):
    def test_count_grades_counts_all_possibilities(self):
        rates = Rates(
            {"a": 1, "b": 2},
            possibilities={"a": [1], "b": [1, 2], "c": [4]},
        )
        self.assertEqual(count_grades(["a", "b", "c"], rates), [0, 2, 1, 0, 1])

    def test_count_grades_rejects_unrated_member(self):
        rates = Rates({"a": 1}, possibilities={"a": [1]})
        self.assertIsNone(count_grades(["a", "missing"], rates))

    def test_possible_grades_falls_back_to_plain_mapping(self):
        rates = Rates({"a": 3})
        self.assertEqual(possible_grades(rates, "a"), [3])
        self.assertEqual(possible_grades({}, "a"), [])

    def test_quota_plan_transfers_to_peak(self):
        result = quota_plan([1, 3, 2, 3, 1], [0, 1, 0, 0, 0], current=[2, 3, 5, 5])
        self.assertIsNotNone(result)
        self.assertEqual(result["quota"], [1, 4, 5, 5])
        self.assertEqual(result["transfers"], [{"from": 0, "to": 1, "count": 1}])

    def test_quota_plan_cloud_only_needs_no_transfer(self):
        result = quota_plan([1, 3, 2, 3, 1], [0, 0, 0, 0, 1], current=[2, 3, 5, 5])
        self.assertEqual(result["quota"], [2, 3, 5, 5])
        self.assertEqual(result["transfers"], [])

    def test_quota_plan_rejects_impossible_arrival(self):
        self.assertIsNone(quota_plan([3, 3, 5, 4, 0], [0, 1, 0, 0, 0], current=[2, 3, 5, 5]))

    def test_quota_plan_can_use_explicit_target(self):
        result = quota_plan([0, 3, 5, 5, 0], [0, 0, 0, 0, 0],
                            current=[2, 3, 5, 5], target=[0, 5, 5, 5])
        self.assertIsNotNone(result)
        self.assertEqual(result["quota"], [0, 5, 5, 5])

    def test_invalid_quota_inputs(self):
        with self.assertRaises(ValueError):
            quota_plan([0, 0, 0, 0, 0], [0, 0, 0, 0, 0], current=[1, 1, 1, 1])
        with self.assertRaises(ValueError):
            quota_plan([0, 0, 0, 0], [0, 0, 0, 0, 0], current=[2, 3, 5, 5])
        with self.assertRaises(ValueError):
            quota_plan([0] * 5, [0] * 5, current=[3, 2, 5, 5])

    def test_base_quota_total(self):
        self.assertEqual(sum(BASE_QUOTAS), 15)


if __name__ == "__main__":
    unittest.main()
