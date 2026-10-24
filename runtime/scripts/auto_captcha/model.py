"""Offline, in-memory adapter for the locally pinned slider detector.

The public API accepts a PNG byte string and observed DOM geometry, returns a
bounded plan, and never writes an image, report, credential, proof, or response.
The default model is imported lazily; tests may inject a detector function.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import importlib
import json
import math
from numbers import Real
from functools import lru_cache
from importlib import metadata
from pathlib import Path
from typing import Any, Callable

from .common import CaptchaFailure
from .slider_geometry import MIN_CONFIDENCE, SliderMotionPlan, plan_slider_motion
from .slider_input import plan_child_frame_input


MAX_IMAGE_BYTES = 32 * 1024 * 1024
MAX_PIXELS = 40_000_000
MAX_GEOMETRY_BYTES = 128 * 1024
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
PACKAGE_NAME = "captcha-recognizer"
PACKAGE_VERSION = "1.0.2"
EXPECTED_SLIDER_PY_SHA256 = "91ae54223ffef44997bd377d84d914e92dddd14f638bd05ca4f0d91693efb23e"
EXPECTED_MODEL_SHA256 = "caabd60274af1748d9bc8d5c3b2231521000f4d3c10608485ce251503bb97d9a"
_GEOMETRY_EPSILON = 1e-3


@dataclass(frozen=True, slots=True)
class CapturePlan:
    """A single-use caller proposal, not evidence of execution or acceptance."""

    start_child_css_xy: tuple[float, float]
    end_child_css_xy: tuple[float, float]
    gap_score: float
    piece_score: float
    crop_sha256: str
    geometry_sha256: str
    planned_only: bool = field(default=True, init=False)
    no_acceptance: bool = field(default=True, init=False)


def _image_deps():
    try:
        cv2 = importlib.import_module("cv2")
        numpy = importlib.import_module("numpy")
    except Exception:
        raise CaptchaFailure("dependency_missing") from None
    return cv2, numpy


def _finite_number(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, Real):
        raise CaptchaFailure("unsupported_layout")
    try:
        result = float(value)
    except (OverflowError, TypeError, ValueError):
        raise CaptchaFailure("unsupported_layout") from None
    if not math.isfinite(result):
        raise CaptchaFailure("unsupported_layout")
    return result


def _object(value: Any) -> dict:
    if type(value) is not dict:
        raise CaptchaFailure("unsupported_layout")
    return value


def _field(obj: dict, key: str) -> Any:
    if key not in obj:
        raise CaptchaFailure("unsupported_layout")
    return obj[key]


def _size(value: Any) -> tuple[float, float]:
    obj = _object(value)
    width = _finite_number(_field(obj, "width"))
    height = _finite_number(_field(obj, "height"))
    if width <= 0 or height <= 0:
        raise CaptchaFailure("unsupported_layout")
    return width, height


def _rect(value: Any) -> tuple[float, float, float, float]:
    obj = _object(value)
    x = _finite_number(_field(obj, "x"))
    y = _finite_number(_field(obj, "y"))
    width = _finite_number(_field(obj, "width"))
    height = _finite_number(_field(obj, "height"))
    if width <= 0 or height <= 0:
        raise CaptchaFailure("unsupported_layout")
    return x, y, width, height


def _inside(rect: tuple[float, float, float, float], width: float, height: float) -> bool:
    x, y, rect_width, rect_height = rect
    return (x >= -_GEOMETRY_EPSILON and y >= -_GEOMETRY_EPSILON
            and x + rect_width <= width + _GEOMETRY_EPSILON
            and y + rect_height <= height + _GEOMETRY_EPSILON)


def _canonical_geometry_bytes(geometry: Any) -> bytes:
    """Canonicalize the entire JSON-like geometry, omitting capture timestamps."""
    def clean(value: Any):
        if type(value) is dict:
            if any(type(key) is not str for key in value):
                raise ValueError("invalid geometry key")
            return {key: clean(item) for key, item in value.items() if key != "captured_at_ms"}
        if type(value) in (list, tuple):
            return [clean(item) for item in value]
        if value is None or type(value) in (str, bool, int):
            return value
        if type(value) is float and math.isfinite(value):
            return value
        raise ValueError("invalid geometry value")

    try:
        canonical = json.dumps(clean(geometry), ensure_ascii=False, sort_keys=True,
                               separators=(",", ":"), allow_nan=False).encode("utf-8")
    except (TypeError, ValueError, UnicodeError, RecursionError):
        raise CaptchaFailure("unsupported_layout") from None
    if len(canonical) > MAX_GEOMETRY_BYTES:
        raise CaptchaFailure("unsupported_layout")
    return canonical


def _png_dimensions(png: bytes) -> tuple[int, int]:
    if type(png) is not bytes or len(png) > MAX_IMAGE_BYTES or len(png) < 24:
        raise CaptchaFailure("model_invalid")
    if (not png.startswith(PNG_SIGNATURE) or png[8:12] != b"\x00\x00\x00\x0d"
            or png[12:16] != b"IHDR"):
        raise CaptchaFailure("model_invalid")
    width = int.from_bytes(png[16:20], "big")
    height = int.from_bytes(png[20:24], "big")
    if width <= 0 or height <= 0 or width * height > MAX_PIXELS:
        raise CaptchaFailure("model_invalid")
    return width, height


def _capture_inputs(geometry: Any, screenshot_size: tuple[int, int]) -> dict[str, Any]:
    """Validate the CUA geometry schema and derive crop and parent CSS rects."""
    geometry = _object(geometry)
    outer = _object(_field(geometry, "outer"))
    inner = _object(_field(geometry, "inner"))
    frame = _rect(_field(outer, "frame"))
    parent_width, parent_height = _size(_field(outer, "viewport"))
    child_width, child_height = _size(_field(inner, "viewport"))

    # Child-frame input coordinates use a pure translation only. Fail closed
    # unless the adapter has proved DPR 1, no border, no transform, and a 1:1
    # iframe content viewport.
    dpr = _finite_number(_field(outer, "device_pixel_ratio"))
    if dpr != 1.0:
        raise CaptchaFailure("unsupported_layout")
    if _field(outer, "frame_transform") != "none":
        raise CaptchaFailure("unsupported_layout")
    border = _field(outer, "frame_border")
    if (type(border) not in (list, tuple) or len(border) != 4
            or any(_finite_number(value) != 0.0 for value in border)):
        raise CaptchaFailure("unsupported_layout")
    if (abs(child_width - frame[2]) > _GEOMETRY_EPSILON
            or abs(child_height - frame[3]) > _GEOMETRY_EPSILON):
        raise CaptchaFailure("unsupported_layout")
    if (parent_width != screenshot_size[0] or parent_height != screenshot_size[1]
            or frame[0] < 0 or frame[1] < 0
            or frame[0] + frame[2] > parent_width + _GEOMETRY_EPSILON
            or frame[1] + frame[3] > parent_height + _GEOMETRY_EPSILON):
        raise CaptchaFailure("unsupported_layout")

    background = _rect(_field(inner, "background"))
    watermark = _rect(_field(inner, "watermark"))
    handle = _rect(_field(inner, "handle"))
    background_fingerprint = _field(inner, "background_fingerprint")
    if type(background_fingerprint) is not str or not background_fingerprint or len(background_fingerprint) > 512:
        raise CaptchaFailure("unsupported_layout")
    if not all(_inside(rect, child_width, child_height)
               for rect in (background, watermark, handle)):
        raise CaptchaFailure("unsupported_layout")

    candidates = _field(inner, "candidates")
    if type(candidates) is not list:
        raise CaptchaFailure("unsupported_layout")
    tracks = []
    for item in candidates:
        item = _object(item)
        if _field(item, "is_handle") is not False:
            continue
        candidate = _rect(_field(item, "rect"))
        if not _inside(candidate, child_width, child_height):
            raise CaptchaFailure("unsupported_layout")
        if (abs(candidate[2] - background[2]) < 1.0
                and 0 < candidate[3] < handle[3]):
            tracks.append(candidate)
    if len(tracks) != 1:
        raise CaptchaFailure("unsupported_layout")
    track = tracks[0]

    # Screenshot CSS pixels are identical under the enforced DPR-1 contract.
    left = math.floor(frame[0] + background[0])
    top = math.floor(frame[1] + background[1])
    right = math.ceil(frame[0] + background[0] + background[2])
    bottom = math.ceil(frame[1] + watermark[1] + watermark[3])
    crop = (left, top, right - left, bottom - top)
    if (left < 0 or top < 0 or right > screenshot_size[0] or bottom > screenshot_size[1]
            or crop[2] <= 0 or crop[3] <= 0):
        raise CaptchaFailure("unsupported_layout")

    def parent_rect(rect):
        return [frame[0] + rect[0], frame[1] + rect[1], rect[2], rect[3]]

    return {
        "screenshot_size": screenshot_size,
        "viewport_css_size": (parent_width, parent_height),
        "crop_xywh": crop,
        "handle_rect_css": parent_rect(handle),
        "track_rect_css": parent_rect(track),
        "iframe_rect_css": frame,
    }


def _decode_and_crop(png: bytes, geometry: dict):
    width, height = _png_dimensions(png)
    inputs = _capture_inputs(geometry, (width, height))
    cv2, numpy = _image_deps()
    try:
        encoded = numpy.frombuffer(png, dtype=numpy.uint8)
        image = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
    except Exception:
        raise CaptchaFailure("model_invalid") from None
    if (image is None or getattr(image, "ndim", 0) != 3
            or image.shape[0] != height or image.shape[1] != width
            or image.shape[2] != 3 or image.dtype != numpy.uint8):
        raise CaptchaFailure("model_invalid")
    x, y, crop_width, crop_height = inputs["crop_xywh"]
    crop = image[y:y + crop_height, x:x + crop_width].copy()
    if crop.size == 0:
        raise CaptchaFailure("unsupported_layout")
    contiguous = numpy.ascontiguousarray(crop)
    digest = hashlib.sha256()
    digest.update(b"bgr-u8\0")
    digest.update(json.dumps([int(v) for v in contiguous.shape], separators=(",", ":")).encode("ascii"))
    digest.update(b"\0")
    digest.update(contiguous.tobytes())
    geometry_sha256 = hashlib.sha256(_canonical_geometry_bytes(geometry)).hexdigest()
    return inputs, crop, digest.hexdigest(), geometry_sha256


def capture_fingerprint(png: bytes, geometry: dict) -> tuple[str, str]:
    """Return decoded crop-pixel SHA-256 and canonical geometry SHA-256.

    ``captured_at_ms`` is the sole ignored geometry field; all other geometry
    fields, including background fingerprint and viewport measurements, bind
    the plan to the current capture.
    """
    _, _, crop_sha256, geometry_sha256 = _decode_and_crop(png, geometry)
    return crop_sha256, geometry_sha256


@lru_cache(maxsize=1)
def _verified_slider_instance():
    try:
        installed_version = metadata.version(PACKAGE_NAME)
        distribution = metadata.distribution(PACKAGE_NAME)
    except metadata.PackageNotFoundError:
        raise CaptchaFailure("dependency_missing") from None
    except Exception:
        raise CaptchaFailure("model_invalid") from None
    if installed_version != PACKAGE_VERSION:
        raise CaptchaFailure("model_invalid")
    try:
        slider_path = Path(distribution.locate_file("captcha_recognizer/slider.py"))
        model_path = Path(distribution.locate_file("captcha_recognizer/models/slider.onnx"))
        if (not slider_path.is_file() or not model_path.is_file()
                or hashlib.sha256(slider_path.read_bytes()).hexdigest() != EXPECTED_SLIDER_PY_SHA256
                or hashlib.sha256(model_path.read_bytes()).hexdigest() != EXPECTED_MODEL_SHA256):
            raise CaptchaFailure("model_invalid")
        slider_module = importlib.import_module("captcha_recognizer.slider")
        slider_class = getattr(slider_module, "Slider", None)
        if not callable(slider_class):
            raise CaptchaFailure("model_invalid")
        return slider_class()
    except CaptchaFailure:
        raise
    except Exception:
        raise CaptchaFailure("model_invalid") from None


def _default_detector(crop_ndarray) -> dict[str, Any]:
    slider = _verified_slider_instance()
    try:
        bbox, score = slider.identify(source=crop_ndarray, show=False)
        piece_offset_x, piece_score = slider.identify_offset(source=crop_ndarray, show=False)
    except Exception:
        raise CaptchaFailure("model_invalid") from None
    return {"bbox": bbox, "score": score,
            "piece_offset_x": piece_offset_x, "piece_score": piece_score}


def _prediction_values(output: Any, crop_width: int, crop_height: int):
    if type(output) is not dict or set(output) != {"bbox", "score", "piece_offset_x", "piece_score"}:
        raise CaptchaFailure("model_invalid")
    raw_bbox = output["bbox"]
    if isinstance(raw_bbox, (str, bytes, bytearray)):
        raise CaptchaFailure("model_invalid")
    try:
        bbox = tuple(raw_bbox)
    except TypeError:
        raise CaptchaFailure("model_invalid") from None
    if len(bbox) != 4:
        raise CaptchaFailure("model_invalid")
    try:
        bbox = tuple(_finite_number(item) for item in bbox)
        score = _finite_number(output["score"])
        offset = _finite_number(output["piece_offset_x"])
        piece_score = _finite_number(output["piece_score"])
    except CaptchaFailure:
        raise CaptchaFailure("model_invalid") from None
    if (not 0 <= score <= 1 or not 0 <= piece_score <= 1
            or bbox[2] <= bbox[0] or bbox[3] <= bbox[1]
            or bbox[0] < -_GEOMETRY_EPSILON or bbox[1] < -_GEOMETRY_EPSILON
            or bbox[2] > crop_width + _GEOMETRY_EPSILON
            or bbox[3] > crop_height + _GEOMETRY_EPSILON
            or offset < 0 or offset >= crop_width):
        raise CaptchaFailure("model_invalid")
    return bbox, score, offset, piece_score


def plan_capture(
    png: bytes,
    geometry: dict,
    *,
    detector: Callable[[Any], dict] | None = None,
) -> CapturePlan:
    """Infer against the in-memory PNG crop and return a child-local proposal."""
    inputs, crop, crop_sha256, geometry_sha256 = _decode_and_crop(png, geometry)
    inference = detector if detector is not None else _default_detector
    if not callable(inference):
        raise CaptchaFailure("model_invalid")
    try:
        output = inference(crop)
    except CaptchaFailure as exc:
        if exc.reason == "dependency_missing":
            raise CaptchaFailure("dependency_missing") from None
        raise CaptchaFailure("model_invalid") from None
    except Exception:
        raise CaptchaFailure("model_invalid") from None

    bbox, gap_score, piece_offset_x, piece_score = _prediction_values(
        output, crop.shape[1], crop.shape[0])
    if gap_score < MIN_CONFIDENCE or piece_score < MIN_CONFIDENCE:
        raise CaptchaFailure("model_low_confidence")
    try:
        motion: SliderMotionPlan = plan_slider_motion(
            screenshot_size=inputs["screenshot_size"],
            viewport_css_size=inputs["viewport_css_size"],
            crop_xywh=inputs["crop_xywh"],
            gap_bbox=bbox,
            gap_score=gap_score,
            piece_offset_x=piece_offset_x,
            piece_score=piece_score,
            handle_rect_css=inputs["handle_rect_css"],
            track_rect_css=inputs["track_rect_css"],
        )
        child = plan_child_frame_input(motion, inputs["iframe_rect_css"])
    except Exception:
        raise CaptchaFailure("unsupported_layout") from None
    return CapturePlan(
        start_child_css_xy=child.start_child_css_xy,
        end_child_css_xy=child.end_child_css_xy,
        gap_score=gap_score,
        piece_score=piece_score,
        crop_sha256=crop_sha256,
        geometry_sha256=geometry_sha256,
    )


def assert_capture_matches(plan: CapturePlan, png: bytes, geometry: dict) -> None:
    """Fail closed if pixels or canonical DOM geometry differ from the plan."""
    if type(plan) is not CapturePlan:
        raise CaptchaFailure("challenge_changed")
    try:
        crop_sha256, geometry_sha256 = capture_fingerprint(png, geometry)
    except CaptchaFailure as exc:
        if exc.reason == "dependency_missing":
            raise
        raise CaptchaFailure("challenge_changed") from None
    except Exception:
        raise CaptchaFailure("challenge_changed") from None
    if (crop_sha256 != plan.crop_sha256
            or geometry_sha256 != plan.geometry_sha256):
        raise CaptchaFailure("challenge_changed")
