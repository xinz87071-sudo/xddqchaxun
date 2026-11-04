from __future__ import annotations

import unittest

import _fixtures  # noqa: F401
from xddq_planner import growth
from _fixtures import DAY, RATING


class TestGrowth(unittest.TestCase):
    def test_held_power_is_one_point_five_percent_per_30_days(self):
        self.assertEqual(growth.held_power("1000000", 30), "1015000")
        self.assertEqual(growth.held_power("1000000", 31), "1015500")
        self.assertEqual(growth.held_power("1000000", 0), "1000000")
        with self.assertRaises(ValueError):
            growth.held_power("1.5", 30)

    def test_cohort_boundaries_are_lower_inclusive_upper_exclusive(self):
        cohorts = {
            "day": DAY,
            "sampleMinimum": 1,
            "bands": [
                {"lower": "0", "upper": "100", "effectiveDailyGain": "1", "effectiveSamples": 10},
                {"lower": "100", "upper": None, "effectiveDailyGain": "2", "effectiveSamples": 10},
            ],
        }
        growth.validate_cohorts(cohorts, DAY)
        self.assertEqual(growth.cohort_for("99", cohorts)["effectiveDailyGain"], "1")
        self.assertEqual(growth.cohort_for("100", cohorts)["effectiveDailyGain"], "2")

    def test_validate_cohorts_rejects_gap_and_wrong_day(self):
        with self.assertRaises(ValueError):
            growth.validate_cohorts({"day": "2020-01-01", "bands": []}, DAY)
        with self.assertRaises(ValueError):
            growth.validate_cohorts({
                "day": DAY,
                "bands": [
                    {"lower": "0", "upper": "100", "effectiveDailyGain": "1", "effectiveSamples": 1},
                    {"lower": "101", "upper": None, "effectiveDailyGain": "1", "effectiveSamples": 1},
                ],
            }, DAY)

    def test_step_power_uses_normal_growth(self):
        cohorts = {
            "day": DAY,
            "bands": [
                {"lower": "0", "upper": None, "effectiveDailyGain": "100", "effectiveSamples": 1},
            ],
        }
        self.assertEqual(growth.step_power("1000", 30, cohorts=cohorts), "4000")
        self.assertEqual(growth.step_power("1000", 0, cohorts=cohorts), "1000")

    def test_step_power_manual_percent_uses_js_rounding(self):
        cohorts = {"day": DAY, "bands": [
            {"lower": "0", "upper": None, "effectiveDailyGain": "100", "effectiveSamples": 1},
        ]}
        # 10% / 月，30 天；系数为 1.1，向下取整。
        self.assertEqual(growth.step_power("1000", 30, percent=10, cohorts=cohorts), "1100")
        self.assertEqual(growth.step_power("1000", 15, percent=10, cohorts=cohorts), "1050")
        self.assertEqual(growth.step_power("1000", 30, percent=0, cohorts=cohorts), "1000")
        with self.assertRaises(ValueError):
            growth.step_power("1000", 30, percent=1001, cohorts=cohorts)

    def test_settlement_date(self):
        self.assertEqual(growth.settlement_date(RATING, 0), "2026-11-01")
        self.assertEqual(growth.settlement_date(RATING, 1), "2026-12-01")
        self.assertEqual(growth.settlement_date(RATING, 2), "2027-01-01")
        self.assertEqual(growth.settlement_date(RATING, 13), "2027-12-01")
        self.assertEqual(growth.settlement_date("2026-12-15", 1), "2027-01-01")

    def test_projected(self):
        cohorts = {
            "day": DAY,
            "bands": [
                {"lower": "0", "upper": None, "effectiveDailyGain": "10", "effectiveSamples": 1},
            ],
        }
        self.assertEqual(
            growth.projected("1000", day=DAY, rating_date=RATING, month=2, cohorts=cohorts),
            "1610",
        )
        self.assertEqual(
            growth.projected("1000", day=DAY, rating_date=RATING, month=1, cohorts=cohorts, hold=True),
            "1015",
        )


if __name__ == "__main__":
    unittest.main()
