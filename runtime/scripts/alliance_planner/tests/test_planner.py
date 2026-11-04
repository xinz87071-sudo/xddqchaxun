from __future__ import annotations

import unittest

import _fixtures  # noqa: F401
from _fixtures import case_one_peak_target, make_case
from xddq_planner import model, planner, search


class TestPrepare(unittest.TestCase):
    def test_count_targets_are_virtual_and_reference_power_is_mean(self):
        p = make_case()
        env = planner.prepare(p)
        self.assertEqual(len(env.targets), 4)
        self.assertTrue(all(t["hypothetical"] for t in env.targets))
        self.assertEqual(env.targets[0]["referencePower"], "1190")
        self.assertEqual(len(env.actors), 9)
        self.assertEqual(env.actors[-1]["origin"], "target")
        # prepare 不应修改调用方传入的 region
        self.assertEqual(len(p["region"]["members"]), 50)

    def test_named_target_uses_region_rating(self):
        p = make_case()
        p["arrivals"] = [0, 0, 0, 0, 0]
        p["named"] = [{"id": "out_02", "name": "外2"}]
        env = planner.prepare(p)
        self.assertFalse(env.targets[0]["hypothetical"])
        self.assertEqual(env.targets[0]["initialTier"], 1)
        self.assertEqual(len(env.actors), 6)

    def test_requires_target_or_arrivals(self):
        p = make_case()
        p["arrivals"] = [0, 0, 0, 0, 0]
        with self.assertRaises(ValueError):
            planner.prepare(p)

    def test_capacity_validation(self):
        p = make_case()
        p["capacity"] = 0
        with self.assertRaises(ValueError):
            planner.prepare(p)


class TestAdmission(unittest.TestCase):
    def test_one_peak_target_is_admitted_in_month_zero(self):
        p = case_one_peak_target()
        env = planner.prepare(p)
        initial = planner.initial_state(env)
        state = planner.admit(env, initial, 0, env.currentRates)
        self.assertEqual(state["remaining"], [])
        self.assertIn("@plan_target_1_0", state["team"])
        self.assertIn("arrival", [e["type"] for e in state["timeline"][-1]["events"]])
        self.assertEqual(state["quota"], [1, 4, 5, 5])

    def test_capacity_forces_cloud_retirement(self):
        p = make_case()
        p["capacity"] = 4
        p["arrivals"] = [0, 0, 0, 0, 1]
        env = planner.prepare(p)
        state = planner.admit(env, planner.initial_state(env), 0, env.currentRates)
        self.assertEqual(state["remaining"], [])
        self.assertIn("own_e", state["retired"])
        self.assertEqual(len(state["team"]), 4)

    def test_cloud_targets_are_ordered_before_non_cloud_targets(self):
        p = make_case()
        p["capacity"] = 4
        p["arrivals"] = [0, 1, 0, 0, 1]
        env = planner.prepare(p)
        state = planner.admit(env, planner.initial_state(env), 0, env.currentRates)
        # 原站 admit 的比较器把云游目标排在前面；容量只剩 1 个位置时先接云游。
        self.assertIn("@plan_target_4_0", state["team"])
        self.assertNotIn("@plan_target_1_0", state["team"])
        self.assertEqual(state["remaining"], ["@plan_target_1_0"])

    def test_not_enough_cloud_members_leaves_target_waiting(self):
        p = make_case()
        p["capacity"] = 3
        p["arrivals"] = [0, 0, 0, 0, 1]
        env = planner.prepare(p)
        state = planner.admit(env, planner.initial_state(env), 0, env.currentRates)
        # 只能踢掉 own_e / own_d 中的一人，仍无法在容量 3 中接人
        self.assertEqual(state["remaining"], ["@plan_target_4_0"])


class TestVerifyAndSummary(unittest.TestCase):
    def test_summary_verifies(self):
        p = case_one_peak_target()
        env = planner.prepare(p)
        state = planner.admit(env, planner.initial_state(env), 0, env.currentRates)
        plan = planner.summarize(env, state)
        result = planner.verify_sequential(env, plan)
        self.assertTrue(result["allTargetsPresent"])
        self.assertTrue(result["admissionsAndSlotsChecked"])

    def test_tampered_final_team_is_rejected(self):
        p = case_one_peak_target()
        env = planner.prepare(p)
        state = planner.admit(env, planner.initial_state(env), 0, env.currentRates)
        plan = planner.summarize(env, state)
        plan["finalTeam"] = plan["finalTeam"][:-1]
        with self.assertRaises(ValueError):
            planner.verify_sequential(env, plan)

    def test_tampered_arrival_tier_is_rejected(self):
        p = case_one_peak_target()
        env = planner.prepare(p)
        state = planner.admit(env, planner.initial_state(env), 0, env.currentRates)
        plan = planner.summarize(env, state)
        for event in plan["timeline"][0]["events"]:
            if event["type"] == "arrival":
                event["tier"] = 4
                break
        with self.assertRaises(ValueError):
            planner.verify_sequential(env, plan)


class TestSearch(unittest.TestCase):
    def test_multimonth_search_finds_verified_plan(self):
        p = make_case()
        plan = search.plan_sequential(p, budget_ms=5000)
        self.assertEqual(plan["status"], "ok")
        self.assertEqual(plan["month"], 1)
        self.assertTrue(plan["verification"]["allTargetsPresent"])
        self.assertEqual(len(plan["timeline"]), 2)
        self.assertEqual(len(plan["finalTeam"]), 9)

    def test_immediate_search_has_trivial_optimality(self):
        p = case_one_peak_target()
        plan = search.plan_sequential(p, budget_ms=2000)
        self.assertEqual(plan["status"], "ok")
        self.assertEqual(plan["month"], 0)
        self.assertTrue(plan["optimality"]["earliestMonthProven"])
        self.assertIn("holderCount", plan)
        self.assertIn("heldIds", plan)
        self.assertEqual(plan["holderCount"], 0)
        self.assertEqual(plan["heldIds"], [])
        self.assertEqual(plan["holdStrength"], "0")

    def test_final_team_and_holds_are_deterministically_sorted(self):
        p = make_case()
        env = planner.prepare(p)
        plan = search.plan_sequential(p, budget_ms=5000)
        self.assertEqual(plan["status"], "ok")

        initial = {a["id"]: a["minimumPower"] for a in env.actors}
        expected = sorted(
            plan["finalTeam"],
            key=lambda mid: (model.power_key(initial.get(mid, "0")) or "", mid),
            reverse=True,
        )
        self.assertEqual(plan["finalTeam"], expected)

        for at in plan["timeline"]:
            holds = at.get("holds") or []
            powers = at.get("powers") or {}
            expected_holds = sorted(
                holds,
                key=lambda mid: (model.power_key(powers.get(mid, "0")) or "", mid),
                reverse=True,
            )
            self.assertEqual(holds, expected_holds)

    def test_certificate_first_settlement_and_manual_guard(self):
        p = make_case()
        p["memberGrowth"] = {}
        env = planner.prepare(p)
        plan = search.plan_sequential(p, budget_ms=5000)
        self.assertEqual(plan["month"], 1)
        certificate = search.certify_earliest(env, plan)
        self.assertIsNotNone(certificate)
        self.assertTrue(certificate["proved"])
        self.assertEqual(certificate["kind"], "first-settlement")

        p2 = make_case()  # 合成夹具含 manual；月 2 的证书应保守地放弃
        env2 = planner.prepare(p2)
        self.assertIsNone(search.certify_earliest(env2, {
            "complete": True, "month": 2, "timeline": [],
        }))


if __name__ == "__main__":
    unittest.main()
