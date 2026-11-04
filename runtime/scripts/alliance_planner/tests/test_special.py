from __future__ import annotations

import unittest

import _fixtures  # noqa: F401
from _fixtures import make_case
from xddq_planner import planner, search, special


class TestNormalizeSpecialGrowth(unittest.TestCase):
    def test_valid_rows_are_normalized(self):
        rows = [
            {"id": "own_a", "kind": "target", "month": 1, "power": "5000", "goalTier": 0},
            {"id": "own_b", "kind": "rate", "month": 1, "percent": 20, "duration": 2, "goalTier": 1},
            {"id": "own_c", "kind": "reserve", "month": 1, "amount": "100", "releaseMonth": 2, "goalTier": 2},
        ]
        out = special.normalize_special_growth(rows, {"own_a", "own_b", "own_c"})
        self.assertEqual(len(out), 3)
        self.assertFalse(out[0]["required"])
        self.assertEqual(out[1]["duration"], 2)
        self.assertEqual(out[2]["releaseMonth"], 2)

    def test_rejects_unknown_member_and_bad_integer(self):
        with self.assertRaises(ValueError):
            special.normalize_special_growth(
                [{"id": "missing", "kind": "target", "month": 1, "power": "1"}], {"own_a"},
            )
        with self.assertRaises(ValueError):
            special.normalize_special_growth(
                [{"id": "own_a", "kind": "target", "month": 1.5, "power": "1"}], {"own_a"},
            )
        with self.assertRaises(ValueError):
            special.normalize_special_growth(
                [{"id": "own_a", "kind": "target", "month": 1, "power": "1.5"}], {"own_a"},
            )

    def test_rejects_non_object_row(self):
        with self.assertRaises(ValueError):
            special.normalize_special_growth([1], {"own_a"})

    def test_rejects_target_and_reserve_for_same_actor(self):
        with self.assertRaises(ValueError):
            special.normalize_special_growth([
                {"id": "own_a", "kind": "target", "month": 1, "power": "5000"},
                {"id": "own_a", "kind": "reserve", "month": 1, "amount": "100"},
            ], {"own_a"})


class TestPersonalStep(unittest.TestCase):
    def test_target_never_lowers_current_power(self):
        rows = special.normalize_special_growth(
            [{"id": "own_a", "kind": "target", "month": 1, "power": "5000", "goalTier": 0}],
            {"own_a"},
        )
        p = make_case()
        step = special.personal_step(
            rows=rows, member_id="own_a", month=1, power="6000", days=30,
            hold=False, percent=None, cohorts=p["cohorts"],
            boosts={"own_a"},
        )
        self.assertEqual(step["power"], "6000")
        self.assertEqual(step["actions"][0]["requestedPower"], "5000")

    def test_hold_and_special_cannot_happen_together(self):
        rows = special.normalize_special_growth(
            [{"id": "own_a", "kind": "target", "month": 1, "power": "5000", "goalTier": 0}],
            {"own_a"},
        )
        p = make_case()
        with self.assertRaises(ValueError):
            special.personal_step(
                rows=rows, member_id="own_a", month=1, power="1500", days=30,
                hold=True, percent=None, cohorts=p["cohorts"], boosts={"own_a"},
            )


class TestPreflightAndSearch(unittest.TestCase):
    def test_preflight_rejects_clear_shortfall(self):
        p = make_case()
        p["specialGrowth"] = [
            {"id": "own_a", "kind": "target", "month": 1, "power": "2000",
             "goalTier": 0, "required": True},
        ]
        preflight = special.preflight_special_growth(planner.prepare(p))
        self.assertFalse(preflight["ok"])
        self.assertTrue(preflight["blocked"])

    def test_search_accepts_reachable_special_growth(self):
        p = make_case()
        p["specialGrowth"] = [
            {"id": "own_a", "kind": "target", "month": 1, "power": "5000",
             "goalTier": 0, "required": True},
        ]
        plan = search.plan_sequential(p, budget_ms=5000)
        self.assertEqual(plan["status"], "ok")
        self.assertEqual(plan["month"], 1)
        self.assertTrue(plan["verification"]["allTargetsPresent"])
        self.assertTrue(any(
            a["id"] == "own_a" and a["kind"] == "target"
            for at in plan["timeline"] for a in at.get("growthActions", [])
        ))

    def test_special_goal_without_goal_tier_does_not_crash(self):
        # 原站 JS 中 null 会被当作 0；这里只验证 Python 不会因 None 抛异常。
        rows = special.normalize_special_growth(
            [{"id": "own_a", "kind": "target", "month": 1, "power": "5000"}],
            {"own_a"},
        )
        timeline = [{
            "month": 1,
            "growthActions": [{"id": "own_a", "kind": "target"}],
        }]
        self.assertFalse(special.special_use_meets_goals(rows, timeline, lambda at, mid: [1]))
        self.assertTrue(special.special_use_meets_goals(rows, timeline, lambda at, mid: [0]))


if __name__ == "__main__":
    unittest.main()
