# -*- coding: utf-8 -*-
"""P0-2 tests: finer image_locate substages.

Run:
  python runtime/scripts/test_captcha_image_reason.py
"""
from __future__ import annotations

import builtins
import unittest
from unittest.mock import patch

import numpy as np  # noqa: E402
import tencent_captcha as tc  # noqa: E402
import login_diagnostics as ld  # noqa: E402


def challenge() -> tc.Challenge:
    return tc.Challenge("offline", "", "", "", 1, (0, 0), (120, 120), (50, 62), {}, (50, 552))


def arrays():
    bg = np.zeros((390, 672), dtype=np.float32)
    gray = np.zeros((120, 120), dtype=np.float32)
    mask = np.zeros((120, 120), dtype=bool)
    mask[10:30, 10:30] = True
    return (np, bg, gray, mask, 120, 120)


class ImageReasonTest(unittest.TestCase):
    def test_invalid_image_reports_bad_input(self):
        with self.assertRaises(tc.LoginStageError) as caught:
            tc._load_slide_images(b'not-an-image', b'not-an-image', challenge())
        self.assertEqual(caught.exception.status, 'invalid_response')
        self.assertEqual(caught.exception.substage, 'image_locate_bad_input')

    def test_missing_numpy_reports_dependency_without_loading_images(self):
        real_import = builtins.__import__

        def import_without_numpy(name, *args, **kwargs):
            if name == 'numpy':
                raise ImportError('fixture only')
            return real_import(name, *args, **kwargs)

        with patch('builtins.__import__', side_effect=import_without_numpy):
            with self.assertRaises(tc.LoginStageError) as caught:
                tc._load_slide_images(b'', b'', challenge())
        self.assertEqual(caught.exception.substage, 'image_locate_dependency')

    def test_v1_low_score_is_typed(self):
        with patch.object(tc, "_load_slide_images", return_value=arrays()), \
             patch.object(tc, "_scan_slide", return_value=(0.50, 0.10, 100, 62)):
            with self.assertRaises(tc.ImageConfidenceError) as ctx:
                tc.locate_piece(b"", b"", challenge())
        self.assertEqual(ctx.exception.substage, "image_locate_low_score")

    def test_v1_ambiguous_is_not_fallback_eligible(self):
        with patch.object(tc, "_load_slide_images", return_value=arrays()), \
             patch.object(tc, "_scan_slide", return_value=(0.90, 0.89, 100, 62)):
            with self.assertRaises(tc.LoginStageError) as ctx:
                tc.locate_piece(b"", b"", challenge())
        self.assertEqual(ctx.exception.substage, "image_locate_ambiguous")

    def test_v1_no_hit_is_bad_input(self):
        with patch.object(tc, "_load_slide_images", return_value=arrays()), \
             patch.object(tc, "_scan_slide", return_value=None):
            with self.assertRaises(tc.LoginStageError) as ctx:
                tc.locate_piece(b"", b"", challenge())
        self.assertEqual(ctx.exception.substage, "image_locate_bad_input")

    def test_v2_dual_mismatch(self):
        with patch.object(tc, "locate_piece", side_effect=tc.ImageConfidenceError()), \
             patch.object(tc, "_load_slide_images", return_value=arrays()), \
             patch.object(tc, "_scan_slide",
                          side_effect=[(0.70, 0.50, 100, 62), (0.60, 0.40, 120, 62)]):
            with self.assertRaises(tc.LoginStageError) as ctx:
                tc.locate_piece_v2(b"", b"", challenge())
        self.assertEqual(ctx.exception.substage, "image_locate_dual_mismatch")

    def test_v2_low_score(self):
        with patch.object(tc, "locate_piece", side_effect=tc.ImageConfidenceError()), \
             patch.object(tc, "_load_slide_images", return_value=arrays()), \
             patch.object(tc, "_scan_slide",
                          side_effect=[(0.60, 0.50, 100, 62), (0.60, 0.40, 102, 62)]):
            with self.assertRaises(tc.LoginStageError) as ctx:
                tc.locate_piece_v2(b"", b"", challenge())
        self.assertEqual(ctx.exception.substage, "image_locate_low_score")

    def test_v2_accepts_when_both_metrics_agree(self):
        with patch.object(tc, "locate_piece", side_effect=tc.ImageConfidenceError()), \
             patch.object(tc, "_load_slide_images", return_value=arrays()), \
             patch.object(tc, "_scan_slide",
                          side_effect=[(0.70, 0.50, 100, 62), (0.60, 0.40, 102, 62)]):
            self.assertEqual(tc.locate_piece_v2(b"", b"", challenge()), (100, 62))

    def test_new_substages_survive_diagnostics_allowlist(self):
        for name in (
            "image_locate_bad_input",
            "image_locate_low_score",
            "image_locate_ambiguous",
            "image_locate_dual_mismatch",
            "image_locate_dependency",
        ):
            merged = ld.mark_stage(None, "captcha", "failed", substage=name)
            self.assertEqual(merged["stages"]["captcha"]["substage"], name)


if __name__ == "__main__":
    unittest.main(verbosity=2)
