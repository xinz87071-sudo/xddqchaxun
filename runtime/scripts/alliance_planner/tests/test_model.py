from __future__ import annotations

import unittest

import _fixtures  # noqa: F401  (把 src 加入 sys.path)
from xddq_planner import model


class TestCanonical(unittest.TestCase):
    def test_canonical_strips_zeros_and_rejects_text(self):
        self.assertEqual(model.canonical("001.2300"), "1.23")
        self.assertEqual(model.canonical("0.000"), "0")
        self.assertIsNone(model.canonical("1.2.3"))
        self.assertIsNone(model.canonical(""))
        self.assertIsNone(model.canonical("-1"))
        self.assertIsNone(model.canonical("1e9"))

    def test_power_key_sorts_by_numeric_value(self):
        values = ["99", "100", "1000", "9.5", "10"]
        ordered = sorted(values, key=model.power_key)
        self.assertEqual(ordered, ["9.5", "10", "99", "100", "1000"])
        self.assertEqual(model.compare("100", "99"), 1)
        self.assertEqual(model.compare("1.0", "1"), 0)

    def test_shift(self):
        self.assertEqual(model.shift("1", 4), "10000")
        self.assertEqual(model.shift("1.5", 2), "150")
        self.assertIsNone(model.shift("x", 2))


class TestPowerFormatting(unittest.TestCase):
    def test_parse_power(self):
        self.assertEqual(model.parse_power("1.5亿", "万"), {
            "power": "150000000", "value": "1.5", "unit": "亿",
        })
        self.assertEqual(model.parse_power("1.2万"), {
            "power": "12000", "value": "1.2", "unit": "万",
        })
        self.assertEqual(model.parse_power("12,345")["power"], "12345000000000000")
        self.assertIsNone(model.parse_power("-1"))
        self.assertIsNone(model.parse_power("abc"))

    def test_format_power(self):
        self.assertEqual(model.format_power(0), "0")
        self.assertEqual(model.format_power(1234), "1,234")
        self.assertEqual(model.format_power(123456789), "1.23亿")
        self.assertEqual(model.format_power(100000000), "1亿")
        self.assertEqual(model.format_power(123456789012), "1,234.57亿")


class TestPoolModel(unittest.TestCase):
    def setUp(self):
        self.rows = [{"id": f"p{i}", "power": str(1000 - i * 10), "rate": 0} for i in range(20)]
        self.pool = {
            "id": "calibrated",
            "parameter": {"kind": "proportion", "numerator": "1", "denominator": "10"},
            "pool": {
                "memberCount": 20,
                "topMembers": [{"id": m["id"], "power": m["power"]} for m in self.rows],
            },
        }

    def test_pool_quota(self):
        self.assertEqual(model.pool_quota({"kind": "fixed", "x": 3}, 20), 3)
        self.assertEqual(model.pool_quota({"kind": "fixed", "x": 30}, 20), 20)
        self.assertEqual(model.pool_quota({"kind": "proportion", "numerator": "1", "denominator": "10"}, 20), 2)
        with self.assertRaises(ValueError):
            model.pool_quota({"kind": "proportion", "numerator": "2", "denominator": "1"}, 20)
        with self.assertRaises(ValueError):
            model.pool_quota({}, 20)

    def test_pool_reference_candidate_and_replacement(self):
        no_candidate = model.pool_reference(self.pool)
        self.assertEqual(no_candidate["quota"], 2)
        self.assertEqual(no_candidate["point"], "990")

        candidate = model.pool_reference(self.pool, "2000")
        self.assertEqual(candidate["count"], 21)
        self.assertEqual(candidate["point"], "1000")

        replacement = model.pool_reference(self.pool, "985", "p0")
        self.assertEqual(replacement["count"], 20)
        self.assertEqual(replacement["point"], "985")

    def test_endpoints_and_ranks(self):
        self.assertEqual(model.endpoints({"kind": "pool", "point": "100", "tied": False}),
                         [{"threshold": "100", "strict": False}])
        self.assertEqual(len(model.endpoints({"kind": "pool", "point": "100", "tied": True})), 2)
        self.assertEqual(model.possible_from_ranks(1, 1, 11), [3])
        self.assertEqual(model.possible_from_ranks(11, 12, 11), [3, 2])
        self.assertEqual(model.possible_from_ranks(14, 14, 11), [2])
        self.assertEqual(model.possible_from_ranks(29, 29, 11), [1])
        self.assertEqual(model.possible_from_ranks(44, 44, 11), [0])

    def test_forecast_reports_line_and_member_grades(self):
        result = model.forecast(self.rows, pool_model=self.pool)
        self.assertEqual(result["line"]["point"], "990")
        self.assertEqual(result["population"], 20)
        self.assertEqual(result["byMember"]["p0"], [4])
        self.assertEqual(result["byMember"]["p2"], [3])
        self.assertEqual(result["target"], None)

        candidate = model.forecast(self.rows, power="2000", pool_model=self.pool)
        self.assertEqual(candidate["target"]["rank"], [1, 1])
        self.assertEqual(candidate["target"]["grades"], [4])


if __name__ == "__main__":
    unittest.main()
