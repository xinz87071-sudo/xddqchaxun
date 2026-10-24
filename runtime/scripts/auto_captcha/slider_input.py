"""Pure translation from parent viewport CSS points to child-frame CSS points."""
from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
import math
from numbers import Real
from typing import Any

from .slider_geometry import SliderMotionPlan


_EPSILON = 1e-3


@dataclass(frozen=True, slots=True)
class ChildFrameInputPlan:
    """Immutable child-local CSS proposal; it never dispatches input."""

    start_child_css_xy: tuple[float, float]
    end_child_css_xy: tuple[float, float]
    source_basis: str = field(default="parent_viewport_css", init=False)
    planned_only: bool = field(default=True, init=False)
    no_acceptance: bool = field(default=True, init=False)


def _number(name: str, value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (Real, Decimal)):
        raise ValueError(f"{name} must be a finite real number")
    try:
        result = float(value)
    except (OverflowError, TypeError, ValueError) as exc:
        raise ValueError(f"{name} must be a finite real number") from exc
    if not math.isfinite(result):
        raise ValueError(f"{name} must be finite")
    return result


def _tuple(name: str, value: Any, length: int) -> tuple[float, ...]:
    if isinstance(value, (str, bytes, bytearray, dict, set, frozenset)):
        raise ValueError(f"{name} must contain exactly {length} numbers")
    try:
        values = tuple(value)
    except TypeError as exc:
        raise ValueError(f"{name} must contain exactly {length} numbers") from exc
    if len(values) != length:
        raise ValueError(f"{name} must contain exactly {length} numbers")
    return tuple(_number(f"{name}[{index}]", item) for index, item in enumerate(values))


def plan_child_frame_input(
    motion_plan: SliderMotionPlan,
    iframe_rect_css: Any,
) -> ChildFrameInputPlan:
    """Translate parent-viewport CSS points into child-frame local CSS.

    This operation assumes an untransformed, borderless iframe with a 1:1
    parent/child CSS mapping. The caller must enforce those conditions and
    verify the target input API's coordinate origin before dispatch.
    """
    if type(motion_plan) is not SliderMotionPlan:
        raise ValueError("motion_plan must be a SliderMotionPlan")
    iframe_x, iframe_y, iframe_width, iframe_height = _tuple("iframe_rect_css", iframe_rect_css, 4)
    if iframe_width <= 0 or iframe_height <= 0:
        raise ValueError("iframe dimensions must be positive")
    right, bottom = iframe_x + iframe_width, iframe_y + iframe_height
    if not math.isfinite(right) or not math.isfinite(bottom):
        raise ValueError("iframe bounds must be finite")
    points = []
    for name, value in (("start_css_xy", motion_plan.start_css_xy),
                         ("end_css_xy", motion_plan.end_css_xy)):
        x, y = _tuple(name, value, 2)
        if (x < iframe_x - _EPSILON or y < iframe_y - _EPSILON
                or x > right + _EPSILON or y > bottom + _EPSILON):
            raise ValueError(f"{name} is outside iframe bounds")
        points.append((x - iframe_x, y - iframe_y))
    return ChildFrameInputPlan(start_child_css_xy=points[0], end_child_css_xy=points[1])
