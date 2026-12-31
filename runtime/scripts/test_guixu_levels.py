from __future__ import annotations

import unittest

from guixu_levels import GUIXU_REALMS, guixu_realm_type, infer_guixu_level


class GuixuLevelTests(unittest.TestCase):
    def test_battlefield_realms_begin_at_the_configured_level_not_the_next_level(self) -> None:
        starts = [1,50,100,150,200,275,350,425,500,600,700,800,900,1025,1150,1275]
        for realm, start in enumerate(starts, 1):
            self.assertEqual(guixu_realm_type(start), realm)
            self.assertEqual(guixu_realm_type(start-1), realm-1 or None)
        self.assertEqual(guixu_realm_type(2000), 16)
        self.assertEqual([name for _, name in GUIXU_REALMS[6:10]], ["合体","大乘","真仙","天仙"])
        for level in [None, -1, 0, 2001, True]:
            self.assertIsNone(guixu_realm_type(level))

    def test_exp_threshold_is_inclusive_and_not_shifted_one_level(self) -> None:
        for exp, level in [
            (0, 1), (1_999, 1), (2_000, 2),
            (702_092, 83), (702_093, 84), (718_842, 84), (718_843, 85),
            (735_800, 85), ("735801", 86), (752_966, 86), (752_967, 87),
            (2_099_695, 134), (2_099_696, 135),
            (90_069_685, 454), (90_069_686, 455),
            (90_669_685, 455), (90_669_686, 456),
        ]:
            for model in (None, 1, 2):
                with self.subTest(exp=exp, model=model):
                    self.assertEqual(infer_guixu_level(exp, model), level)

    def test_shared_curve_stops_at_end_of_supported_range(self) -> None:
        for model in (None, 2):
            with self.subTest(model=model):
                self.assertEqual(infer_guixu_level(888_401_544, model), 1199)
                self.assertEqual(infer_guixu_level(888_401_545, model), 1200)
                self.assertEqual(infer_guixu_level(889_629_521, model), 1200)
                self.assertIsNone(infer_guixu_level(889_629_522, model))
                self.assertIsNone(infer_guixu_level(900_000_000, model))

    def test_mode_one_keeps_higher_levels_without_fabricating_a_cap(self) -> None:
        self.assertEqual(infer_guixu_level(889_629_522, 1), 1201)
        self.assertEqual(infer_guixu_level(1_896_330_799, 1), 1999)
        self.assertEqual(infer_guixu_level(1_896_330_800, 1), 2000)
        self.assertEqual(infer_guixu_level(1_897_622_725, 1), 2000)
        self.assertIsNone(infer_guixu_level(1_897_622_726, 1))

    def test_mode_zero_uses_its_own_curve_and_explicit_cap(self) -> None:
        self.assertEqual(infer_guixu_level(669_361, 0), 85)
        self.assertEqual(infer_guixu_level(669_361), 82)
        self.assertEqual(infer_guixu_level(1_572_155_064, 0), 1999)
        self.assertEqual(infer_guixu_level(1_572_155_065, 0), 2000)
        self.assertEqual(infer_guixu_level(1_572_155_066, 0), 2000)

    def test_missing_invalid_or_inexact_exp_never_becomes_level_one(self) -> None:
        for exp in (None, "", -1, True, False, 0.0, "nan", "1e3", "1.0", "+20", "１２３", "1" * 5000):
            with self.subTest(exp_type=type(exp), size=len(exp) if isinstance(exp, str) else None):
                self.assertIsNone(infer_guixu_level(exp))

    def test_explicit_unknown_modes_do_not_fall_back(self) -> None:
        for model in (-1, 3, False, True, "1", 1.0, []):
            with self.subTest(model=model):
                self.assertIsNone(infer_guixu_level(735_801, model))


if __name__ == "__main__":
    unittest.main()
