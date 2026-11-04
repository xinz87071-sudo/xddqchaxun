from __future__ import annotations

import unittest

import _fixtures  # noqa: F401
from _fixtures import make_case
from xddq_planner.cloud_only import cloud_only_plan


class TestCloudOnly(unittest.TestCase):
    def setUp(self):
        p = make_case()
        self.overview = p["overview"]
        self.context = p["context"]

    def test_retires_weakest_cloud_in_reverse_order(self):
        result = cloud_only_plan(self.overview, self.context, 1, 5)
        self.assertTrue(result["complete"])
        self.assertEqual(result["vacate"], 1)
        self.assertEqual([x["id"] for x in result["retired"]], ["own_e"])

    def test_protected_member_is_not_retired(self):
        result = cloud_only_plan(self.overview, self.context, 1, 5, locked_ids=["own_e"])
        self.assertEqual([x["id"] for x in result["retired"]], ["own_d"])

    def test_incomplete_when_too_few_cloud_members(self):
        result = cloud_only_plan(self.overview, self.context, 4, 5)
        self.assertFalse(result["complete"])
        self.assertEqual(result["status"], "incomplete")
        self.assertEqual(len(result["retired"]), 2)

    def test_no_vacancy(self):
        result = cloud_only_plan(self.overview, self.context, 1, 10)
        self.assertEqual(result["vacate"], 0)
        self.assertEqual(result["retired"], [])
        self.assertEqual(result["spare"], 5)

    def test_named_member_already_present(self):
        named = [{"id": "own_e", "name": "戊", "rate": 0}]
        result = cloud_only_plan(self.overview, self.context, 1, 5, named=named)
        self.assertEqual(result["alreadyPresent"], 1)
        self.assertEqual(result["expectedTotal"], 2)
        self.assertEqual(result["retired"], [{"id": "own_d", "name": "丁"}])

    def test_invalid_capacity_or_count(self):
        with self.assertRaises(ValueError):
            cloud_only_plan(self.overview, self.context, 0, 5)
        with self.assertRaises(ValueError):
            cloud_only_plan(self.overview, self.context, 1, 0)
        with self.assertRaises(ValueError):
            cloud_only_plan(self.overview, self.context, 6, 5)


if __name__ == "__main__":
    unittest.main()
