"""Offline-only model-adapter tests using synthetic PNGs and a fake detector."""
from __future__ import annotations

import copy
import hashlib
import struct
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest import mock

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

try:
    import cv2
    import numpy as np
except ImportError:  # The production adapter reports dependency_missing instead.
    cv2 = None
    np = None

from .common import CaptchaFailure
from . import model


def make_geometry():
    return {
        "outer": {
            "frame": {"x": 20, "y": 10, "width": 100, "height": 100},
            "viewport": {"width": 200, "height": 120},
            "frame_border": [0, 0, 0, 0],
            "frame_transform": "none",
            "device_pixel_ratio": 1,
        },
        "inner": {
            "viewport": {"width": 100, "height": 100},
            "background": {"x": 10, "y": 20, "width": 70, "height": 30},
            "watermark": {"x": 20, "y": 60, "width": 20, "height": 10},
            "handle": {"x": 10, "y": 70, "width": 10, "height": 10},
            "candidates": [
                {"is_handle": True, "rect": {"x": 10, "y": 70, "width": 10, "height": 10}},
                {"is_handle": False, "rect": {"x": 5, "y": 70, "width": 70, "height": 8}},
            ],
            "background_fingerprint": "synthetic-background-fingerprint",
        },
        "captured_at_ms": 1000,
    }


def synthetic_png():
    if cv2 is None or np is None:
        raise unittest.SkipTest("OpenCV and NumPy are needed for PNG decoding tests")
    image = np.zeros((120, 200, 3), dtype=np.uint8)
    image[:, :, 0] = np.arange(200, dtype=np.uint8)[None, :]
    image[:, :, 1] = np.arange(120, dtype=np.uint8)[:, None]
    image[30:80, 30:100, 2] = 73
    ok, encoded = cv2.imencode(".png", image)
    if not ok:
        raise AssertionError("OpenCV failed to encode synthetic PNG")
    return image, encoded.tobytes()


def detector(**changes):
    output = {
        "bbox": [50, 10, 60, 20],
        "score": 0.95,
        "piece_offset_x": 20,
        "piece_score": 0.92,
    }
    output.update(changes)
    return lambda _crop: output


@unittest.skipIf(cv2 is None or np is None, "OpenCV/NumPy unavailable")
class AutoCaptchaModelTests(unittest.TestCase):
    def test_fake_detector_returns_bound_child_local_plan_without_outputs(self):
        _image, png = synthetic_png()
        geometry = make_geometry()
        plan = model.plan_capture(png, geometry, detector=detector())

        self.assertEqual(plan.start_child_css_xy, (15.0, 75.0))
        self.assertEqual(plan.end_child_css_xy, (45.0, 75.0))
        self.assertEqual(plan.gap_score, 0.95)
        self.assertEqual(plan.piece_score, 0.92)
        self.assertRegex(plan.crop_sha256, r"^[0-9a-f]{64}$")
        self.assertRegex(plan.geometry_sha256, r"^[0-9a-f]{64}$")
        self.assertTrue(plan.planned_only)
        self.assertTrue(plan.no_acceptance)
        self.assertIsNone(model.assert_capture_matches(plan, png, geometry))

    def test_low_confidence_fails_with_fixed_reason(self):
        _image, png = synthetic_png()
        with self.assertRaises(CaptchaFailure) as caught:
            model.plan_capture(png, make_geometry(), detector=detector(score=0.79))
        self.assertEqual(caught.exception.reason, "model_low_confidence")
        self.assertEqual(str(caught.exception), "auto_captcha:model_low_confidence")

    def test_out_of_crop_bbox_and_piece_offset_fail_closed(self):
        _image, png = synthetic_png()
        for change in (
            {"bbox": [69, 10, 71, 20]},
            {"bbox": [50, 10, 60, 51]},
            {"piece_offset_x": 70},
        ):
            with self.subTest(change=change):
                with self.assertRaises(CaptchaFailure) as caught:
                    model.plan_capture(png, make_geometry(), detector=detector(**change))
                self.assertEqual(caught.exception.reason, "model_invalid")

    def test_decoded_crop_pixel_change_invalidates_plan(self):
        image, png = synthetic_png()
        geometry = make_geometry()
        plan = model.plan_capture(png, geometry, detector=detector())
        image[31, 31, 2] ^= 1
        ok, encoded = cv2.imencode(".png", image)
        self.assertTrue(ok)
        changed_png = encoded.tobytes()
        self.assertNotEqual(model.capture_fingerprint(png, geometry)[0],
                            model.capture_fingerprint(changed_png, geometry)[0])
        with self.assertRaises(CaptchaFailure) as caught:
            model.assert_capture_matches(plan, changed_png, geometry)
        self.assertEqual(caught.exception.reason, "challenge_changed")

    def test_geometry_change_invalidates_plan_but_capture_timestamp_does_not(self):
        _image, png = synthetic_png()
        geometry = make_geometry()
        plan = model.plan_capture(png, geometry, detector=detector())

        timestamp_only = copy.deepcopy(geometry)
        timestamp_only["captured_at_ms"] = 999999
        self.assertIsNone(model.assert_capture_matches(plan, png, timestamp_only))

        changed = copy.deepcopy(geometry)
        changed["inner"]["background_fingerprint"] = "different-but-same-pixels"
        with self.assertRaises(CaptchaFailure) as caught:
            model.assert_capture_matches(plan, png, changed)
        self.assertEqual(caught.exception.reason, "challenge_changed")

    def test_dpr_transform_border_and_viewport_mismatch_are_rejected(self):
        _image, png = synthetic_png()
        mutations = (
            ("dpr", lambda g: g["outer"].update(device_pixel_ratio=2)),
            ("transform", lambda g: g["outer"].update(frame_transform="scale(0.9)")),
            ("border", lambda g: g["outer"].update(frame_border=[1, 0, 0, 0])),
            ("child_viewport", lambda g: g["inner"]["viewport"].update(width=99)),
            ("parent_viewport", lambda g: g["outer"]["viewport"].update(width=199)),
        )
        for name, mutate in mutations:
            with self.subTest(name=name):
                geometry = make_geometry()
                mutate(geometry)
                with self.assertRaises(CaptchaFailure) as caught:
                    model.plan_capture(png, geometry, detector=detector())
                self.assertEqual(caught.exception.reason, "unsupported_layout")

    def test_png_byte_and_pixel_limits_are_checked_before_decode(self):
        _image, png = synthetic_png()
        with mock.patch.object(model, "MAX_IMAGE_BYTES", len(png) - 1):
            with self.assertRaises(CaptchaFailure) as caught:
                model.plan_capture(png, make_geometry(), detector=detector())
            self.assertEqual(caught.exception.reason, "model_invalid")

        oversized_dimensions = (model.PNG_SIGNATURE + struct.pack(">I", 13) + b"IHDR"
                                + struct.pack(">II", 8000, 6000) + bytes([8, 2, 0, 0, 0]))
        with self.assertRaises(CaptchaFailure) as caught:
            model.plan_capture(oversized_dimensions, make_geometry(), detector=detector())
        self.assertEqual(caught.exception.reason, "model_invalid")

    def test_missing_image_dependencies_have_fixed_reason(self):
        with mock.patch.object(model.importlib, "import_module", side_effect=ImportError("private")):
            with self.assertRaises(CaptchaFailure) as caught:
                model._image_deps()
        self.assertEqual(caught.exception.reason, "dependency_missing")
        self.assertNotIn("private", str(caught.exception))

    def test_default_model_hash_mismatch_maps_to_fixed_model_invalid(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            slider_path = root / "slider.py"
            model_path = root / "slider.onnx"
            slider_path.write_bytes(b"synthetic slider module")
            model_path.write_bytes(b"synthetic model")

            class FakeDistribution:
                @staticmethod
                def locate_file(name):
                    return slider_path if name.endswith("slider.py") else model_path

            model._verified_slider_instance.cache_clear()
            try:
                with mock.patch.object(model.metadata, "version", return_value="1.0.2"), \
                     mock.patch.object(model.metadata, "distribution", return_value=FakeDistribution()), \
                     mock.patch.object(model, "EXPECTED_SLIDER_PY_SHA256", "0" * 64), \
                     mock.patch.object(model, "EXPECTED_MODEL_SHA256", hashlib.sha256(b"synthetic model").hexdigest()):
                    with self.assertRaises(CaptchaFailure) as caught:
                        model._verified_slider_instance()
                self.assertEqual(caught.exception.reason, "model_invalid")
                self.assertNotIn(str(root), str(caught.exception))
            finally:
                model._verified_slider_instance.cache_clear()

    def test_missing_default_model_maps_to_dependency_missing(self):
        model._verified_slider_instance.cache_clear()
        try:
            with mock.patch.object(model.metadata, "version",
                                   side_effect=model.metadata.PackageNotFoundError("absent")), \
                 mock.patch.object(model.metadata, "distribution",
                                   side_effect=AssertionError("distribution lookup must not run")):
                with self.assertRaises(CaptchaFailure) as caught:
                    model._verified_slider_instance()
            self.assertEqual(caught.exception.reason, "dependency_missing")
            self.assertNotIn("absent", str(caught.exception))
        finally:
            model._verified_slider_instance.cache_clear()


if __name__ == "__main__":
    unittest.main()
