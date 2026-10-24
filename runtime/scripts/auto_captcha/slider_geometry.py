"""Pure screenshot/CSS slider geometry planner.

This module computes a bounded motion proposal only. It has no image, browser,
network, persistence, or input-device dependency and never claims acceptance.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
import math
from numbers import Real
from typing import Any


MIN_CONFIDENCE = 0.80
_EPSILON = 1e-3
_MAX_SCALE_RELATIVE_MISMATCH = 0.01


@dataclass(frozen=True, slots=True)
class SliderMotionPlan:
    """Immutable proposal in screenshot-pixel and CSS-pixel coordinates."""

    start_screenshot_xy: tuple[float, float]
    end_screenshot_xy: tuple[float, float]
    start_css_xy: tuple[float, float]
    end_css_xy: tuple[float, float]
    distance_screenshot_px: float
    distance_css_px: float
    scale_xy: tuple[float, float]
    planned_only: bool = field(default=True, init=False)
    no_acceptance: bool = field(default=True, init=False)


def _finite_number(name: str, value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (Real, Decimal)):
        raise ValueError(f"{name} must be a finite real number")
    try:
        number = float(value)
    except (OverflowError, TypeError, ValueError) as exc:
        raise ValueError(f"{name} must be a finite real number") from exc
    if not math.isfinite(number):
        raise ValueError(f"{name} must be finite")
    return number


def _number_tuple(name: str, value: Any, length: int) -> tuple[float, ...]:
    if isinstance(value, (str, bytes, bytearray, dict, set, frozenset)):
        raise ValueError(f"{name} must contain exactly {length} numbers")
    try:
        values = tuple(value)
    except TypeError as exc:
        raise ValueError(f"{name} must contain exactly {length} numbers") from exc
    if len(values) != length:
        raise ValueError(f"{name} must contain exactly {length} numbers")
    return tuple(_finite_number(f"{name}[{index}]", item) for index, item in enumerate(values))


def _positive_size(name: str, value: Any) -> tuple[float, float]:
    width, height = _number_tuple(name, value, 2)
    if width <= 0 or height <= 0:
        raise ValueError(f"{name} dimensions must be positive")
    return width, height


def _rect(name: str, value: Any) -> tuple[float, float, float, float]:
    x, y, width, height = _number_tuple(name, value, 4)
    if width <= 0 or height <= 0:
        raise ValueError(f"{name} dimensions must be positive")
    return x, y, width, height


def _inside(name: str, left: float, top: float, right: float, bottom: float,
            width: float, height: float) -> None:
    if (left < -_EPSILON or top < -_EPSILON
            or right > width + _EPSILON or bottom > height + _EPSILON):
        raise ValueError(f"{name} is outside the screenshot bounds")


def plan_slider_motion(
    *,
    screenshot_size: Any,
    viewport_css_size: Any,
    crop_xywh: Any,
    gap_bbox: Any,
    gap_score: Any,
    piece_offset_x: Any,
    piece_score: Any,
    handle_rect_css: Any,
    track_rect_css: Any,
    min_confidence: Any = MIN_CONFIDENCE,
) -> SliderMotionPlan:
    """Return a validated, non-executing slider motion proposal.

    Model detections are relative to ``crop_xywh`` in screenshot pixels.
    DOM rectangles and the resulting input points are in viewport CSS pixels.
    Callers must independently verify the coordinate basis of their input API.
    """
    screenshot_width, screenshot_height = _positive_size("screenshot_size", screenshot_size)
    viewport_width, viewport_height = _positive_size("viewport_css_size", viewport_css_size)
    sx, sy = screenshot_width / viewport_width, screenshot_height / viewport_height
    if (not math.isfinite(sx) or not math.isfinite(sy) or sx <= 0 or sy <= 0
            or abs(sx - sy) / max(sx, sy) > _MAX_SCALE_RELATIVE_MISMATCH):
        raise ValueError("screenshot and CSS scales are inconsistent")

    threshold = _finite_number("min_confidence", min_confidence)
    if threshold < MIN_CONFIDENCE or threshold > 1:
        raise ValueError("min_confidence is outside the supported range")
    for name, raw_score in (("gap_score", gap_score), ("piece_score", piece_score)):
        score = _finite_number(name, raw_score)
        if not 0 <= score <= 1 or score < threshold:
            raise ValueError(f"{name} is below the supported confidence")

    crop_x, crop_y, crop_width, crop_height = _rect("crop_xywh", crop_xywh)
    if (crop_x < -_EPSILON or crop_y < -_EPSILON
            or crop_x + crop_width > screenshot_width + _EPSILON
            or crop_y + crop_height > screenshot_height + _EPSILON):
        raise ValueError("crop_xywh is outside the screenshot")

    gap_x1, gap_y1, gap_x2, gap_y2 = _number_tuple("gap_bbox", gap_bbox, 4)
    if gap_x2 <= gap_x1 or gap_y2 <= gap_y1:
        raise ValueError("gap_bbox has invalid dimensions")
    if (gap_x1 < -_EPSILON or gap_y1 < -_EPSILON
            or gap_x2 > crop_width + _EPSILON or gap_y2 > crop_height + _EPSILON):
        raise ValueError("gap_bbox is outside crop_xywh")

    piece_x = _finite_number("piece_offset_x", piece_offset_x)
    if piece_x < -_EPSILON or piece_x > crop_width + _EPSILON:
        raise ValueError("piece_offset_x is outside crop_xywh")
    distance_screenshot = gap_x1 - piece_x
    if distance_screenshot <= 0:
        raise ValueError("slider motion must be strictly positive")
    distance_css = distance_screenshot / sx

    handle_x, handle_y, handle_width, handle_height = _rect("handle_rect_css", handle_rect_css)
    track_x, track_y, track_width, track_height = _rect("track_rect_css", track_rect_css)
    _inside("track", track_x, track_y, track_x + track_width, track_y + track_height,
            viewport_width, viewport_height)

    start_left, start_top = handle_x * sx, handle_y * sy
    start_right, start_bottom = (handle_x + handle_width) * sx, (handle_y + handle_height) * sy
    end_left_css = handle_x + distance_css
    end_right_css = end_left_css + handle_width
    end_left, end_right = end_left_css * sx, end_right_css * sx
    _inside("starting handle", start_left, start_top, start_right, start_bottom,
            screenshot_width, screenshot_height)
    _inside("ending handle", end_left, start_top, end_right, start_bottom,
            screenshot_width, screenshot_height)

    track_left, track_right = track_x * sx, (track_x + track_width) * sx
    if (start_left < track_left - _EPSILON or start_right > track_right + _EPSILON
            or end_left < track_left - _EPSILON or end_right > track_right + _EPSILON):
        raise ValueError("handle does not remain within track bounds")

    start_css = (handle_x + handle_width / 2, handle_y + handle_height / 2)
    end_css = (start_css[0] + distance_css, start_css[1])
    start_screenshot = (start_css[0] * sx, start_css[1] * sy)
    end_screenshot = (start_screenshot[0] + distance_screenshot, start_screenshot[1])
    return SliderMotionPlan(
        start_screenshot_xy=start_screenshot,
        end_screenshot_xy=end_screenshot,
        start_css_xy=start_css,
        end_css_xy=end_css,
        distance_screenshot_px=distance_screenshot,
        distance_css_px=distance_css,
        scale_xy=(sx, sy),
    )
