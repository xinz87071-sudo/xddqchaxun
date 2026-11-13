#!/usr/bin/env python3
"""Pure, offline quality checks for Supreme-line segment estimates.

This module does not read the database or decide the game rule.  It audits the
shape and consistency of estimator rows and, where evidence is sufficient,
compares a segment only with at least two non-overlapping peers of the same
sequence and merge-size tier.

Input rows may be flat estimator dictionaries augmented with geometry, or
wrappers containing ``estimate`` plus that geometry.  ``audit_segments``
returns corresponding shallow copies with ``auditStatus``, ``auditFlags`` and
``auditComparison`` added; inputs are never mutated.

Thresholds are deliberately explicit and conservative policy checks, not
statistical confidence limits or official game rules:

* estimated range width must be no more than 20% of its center (the estimator
  itself applies the same maximum range ratio);
* a next-month center moving up by more than 50%, or down by more than 10%,
  from today's center is unusual;
* local peer deviation is flagged only when the center differs from the peer
  median by more than 50%, and only after two comparable peers are available.
"""
from __future__ import annotations

import datetime as dt
import re
from fractions import Fraction
from typing import Any, Iterable, Mapping


MAX_ESTIMATE_RANGE_RATIO = Fraction(1, 5)
MAX_NEXT_MONTH_INCREASE_RATIO = Fraction(1, 2)
MAX_NEXT_MONTH_DECREASE_RATIO = Fraction(1, 10)
MAX_PEER_DEVIATION_RATIO = Fraction(1, 2)
_POSITIVE_INTEGER_TEXT = re.compile(r"^[0-9]+$")
_SHANGHAI = dt.timezone(dt.timedelta(hours=8), "Asia/Shanghai")


def _parse_positive_integer(value: Any) -> int | None:
    """Accept JSON-safe exact integer values; reject booleans and floats."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, str) and _POSITIVE_INTEGER_TEXT.fullmatch(value.strip()):
        try:
            parsed = int(value.strip())
        except ValueError:
            return None
        return parsed if parsed > 0 else None
    return None


def _parse_nonnegative_integer(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value >= 0 else None
    if isinstance(value, str) and re.fullmatch(r"^[0-9]+$", value.strip()):
        try:
            return int(value.strip())
        except ValueError:
            return None
    return None


def _parse_iso_date(value: Any) -> dt.date | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = dt.date.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.isoformat() == value else None


def _next_month_first(value: dt.date) -> dt.date:
    if value.month == 12:
        return dt.date(value.year + 1, 1, 1)
    return dt.date(value.year, value.month + 1, 1)


def _parse_timestamp_day(value: Any) -> dt.date | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip().replace("T", " ", 1)
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=_SHANGHAI)
    else:
        parsed = parsed.astimezone(_SHANGHAI)
    return parsed.date()


def _fraction_text(value: Fraction) -> str:
    """Render integer/half-integer medians as deterministic decimal text."""
    if value.denominator == 1:
        return str(value.numerator)
    # A median of integer powers can only introduce a denominator of two.
    sign = "-" if value.numerator < 0 else ""
    whole, remainder = divmod(abs(value.numerator), value.denominator)
    if value.denominator == 2 and remainder:
        return f"{sign}{whole}.5"
    return f"{sign}{whole}"


def _percent_text(value: Fraction) -> str:
    """Format a fractional ratio as a stable percentage with two decimals."""
    # Avoid float conversion for exact and potentially very large power values.
    from decimal import Decimal, localcontext

    with localcontext() as context:
        context.prec = 50
        percent = Decimal(value.numerator) * Decimal(100) / Decimal(value.denominator)
        return f"{percent:.2f}"


def _estimate_for(row: Mapping[str, Any]) -> Mapping[str, Any] | None:
    nested = row.get("estimate")
    if isinstance(nested, Mapping):
        return nested
    # Also accept a flat estimate_supreme_lines() result.
    if "today" in row or "nextMonth" in row or "asOfDay" in row:
        return row
    return None


def _add_flag(
    flags: list[dict[str, str]],
    seen: set[str],
    *,
    code: str,
    message: str,
    severity: str,
) -> None:
    if code in seen:
        return
    seen.add(code)
    flags.append({"code": code, "severity": severity, "message": message})


def _line_amounts(
    line: Mapping[str, Any] | None,
    *,
    line_name: str,
    flags: list[dict[str, str]],
    seen: set[str],
) -> tuple[int | None, int | None, int | None, bool]:
    """Return center/lower/upper and whether an estimated line is usable."""
    if not isinstance(line, Mapping):
        _add_flag(
            flags,
            seen,
            code=f"{line_name}_line_missing",
            severity="insufficient",
            message=f"缺少 {line_name} 估算行，无法核验目标日期与数值范围。",
        )
        return None, None, None, False

    status = line.get("status")
    if status != "estimated":
        # Status-specific flags are emitted by the caller. Non-estimated lines
        # are expected to have no numeric result, as in query_supreme_lines.
        if line.get("power") is not None or line.get("range") is not None:
            _add_flag(
                flags,
                seen,
                code=f"{line_name}_nonestimated_has_amounts",
                severity="review",
                message=f"{line_name} 状态不是 estimated，却携带了战力或范围数值。",
            )
        return None, None, None, False

    center = _parse_positive_integer(line.get("power"))
    raw_range = line.get("range")
    if center is None:
        _add_flag(
            flags,
            seen,
            code=f"{line_name}_power_invalid",
            severity="insufficient",
            message=f"{line_name} estimated 行的 power 缺失或不是正整数。",
        )
    if not isinstance(raw_range, Mapping):
        _add_flag(
            flags,
            seen,
            code=f"{line_name}_range_missing",
            severity="insufficient",
            message=f"{line_name} estimated 行缺少 lower/upper 范围。",
        )
        return center, None, None, False

    lower = _parse_positive_integer(raw_range.get("lower"))
    upper = _parse_positive_integer(raw_range.get("upper"))
    if lower is None or upper is None:
        _add_flag(
            flags,
            seen,
            code=f"{line_name}_range_invalid",
            severity="insufficient",
            message=f"{line_name} 范围端点缺失或不是正整数。",
        )
        return center, lower, upper, False
    if lower > upper:
        _add_flag(
            flags,
            seen,
            code=f"{line_name}_range_reversed",
            severity="insufficient",
            message=f"{line_name} 范围 lower 大于 upper。",
        )
        return center, lower, upper, False
    if center is None or not lower <= center <= upper:
        _add_flag(
            flags,
            seen,
            code=f"{line_name}_power_outside_range",
            severity="insufficient",
            message=f"{line_name} 中心战力不在声明的 lower/upper 范围内。",
        )
        return center, lower, upper, False
    if Fraction(upper - lower, center) > MAX_ESTIMATE_RANGE_RATIO:
        _add_flag(
            flags,
            seen,
            code=f"{line_name}_range_too_wide",
            severity="review",
            message=f"{line_name} 范围宽度超过中心战力的 20% 审核阈值。",
        )
    return center, lower, upper, True


def _geometry(row: Mapping[str, Any]) -> tuple[str, int, int, int, int] | None:
    sequence = row.get("sequenceKey")
    bid = _parse_positive_integer(row.get("bid"))
    eid = _parse_positive_integer(row.get("eid"))
    merge_size = _parse_positive_integer(row.get("mergeSize"))
    scope_count = (
        _parse_positive_integer(row.get("scopeCount"))
        if "scopeCount" in row
        else 1
    )
    if (
        not isinstance(sequence, str)
        or not sequence.strip()
        or bid is None
        or eid is None
        or merge_size is None
        or scope_count is None
        or eid < bid
        or eid - bid + 1 != merge_size * scope_count
    ):
        return None
    return sequence, bid, eid, merge_size, scope_count


def _check_sample_diagnostics(
    row: Mapping[str, Any],
    estimate: Mapping[str, Any],
    *,
    flags: list[dict[str, str]],
    seen: set[str],
) -> None:
    diagnostics = row.get("sampleDiagnostics")
    if not isinstance(diagnostics, Mapping):
        diagnostics = row.get("datasetDiagnostics")
    if not isinstance(diagnostics, Mapping):
        diagnostics = estimate

    values: dict[str, int] = {}
    for field in ("sampleCount", "supremeCount", "growthSampleCount"):
        if field not in diagnostics:
            continue
        parsed = _parse_nonnegative_integer(diagnostics.get(field))
        if parsed is None:
            _add_flag(
                flags,
                seen,
                code=f"{field}_invalid",
                severity="review",
                message=f"样本诊断 {field} 不是非负整数。",
            )
        else:
            values[field] = parsed

    if "sampleCount" in values and "supremeCount" in values:
        if values["supremeCount"] > values["sampleCount"]:
            _add_flag(
                flags,
                seen,
                code="sample_counts_inconsistent",
                severity="review",
                message="supremeCount 大于 sampleCount，样本诊断彼此矛盾。",
            )
        today = estimate.get("today")
        if values["sampleCount"] == 0 and isinstance(today, Mapping) and today.get("status") == "estimated":
            _add_flag(
                flags,
                seen,
                code="estimated_without_samples",
                severity="review",
                message="today 标记为 estimated，但 sampleCount 为 0。",
            )


def _audit_one(row: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    output = dict(row)
    flags: list[dict[str, str]] = []
    seen: set[str] = set()
    estimate = _estimate_for(row)
    today_center: int | None = None
    next_center: int | None = None
    today_valid = False
    next_valid = False
    today_target: dt.date | None = None
    today_date_matches_as_of = False
    next_date_matches_as_of = False
    as_of_day: dt.date | None = None
    today_fresh = False

    if estimate is None:
        _add_flag(
            flags,
            seen,
            code="estimate_missing",
            severity="insufficient",
            message="缺少 Supreme 估算记录。",
        )
    else:
        as_of_day = _parse_iso_date(estimate.get("asOfDay"))
        if estimate.get("asOfDay") is None:
            _add_flag(
                flags,
                seen,
                code="as_of_day_missing",
                severity="insufficient",
                message="缺少 asOfDay，无法核验今天线及下月线的目标日期。",
            )
        elif as_of_day is None:
            _add_flag(
                flags,
                seen,
                code="as_of_day_invalid",
                severity="review",
                message="asOfDay 不是规范 YYYY-MM-DD 日期。",
            )

        line_specs = (("today", "today"), ("nextMonth", "next_month"))
        usable: dict[str, bool] = {}
        parsed_centers: dict[str, int | None] = {}
        for field, flag_prefix in line_specs:
            line = estimate.get(field)
            if not isinstance(line, Mapping):
                _add_flag(
                    flags,
                    seen,
                    code=f"{flag_prefix}_line_missing",
                    severity="insufficient",
                    message=f"缺少 {field} 估算行。",
                )
                usable[field] = False
                parsed_centers[field] = None
                continue

            status = line.get("status")
            if not isinstance(status, str) or not status:
                _add_flag(
                    flags,
                    seen,
                    code=f"{flag_prefix}_status_missing",
                    severity="insufficient",
                    message=f"{field} 行缺少 status，无法解释其数值含义。",
                )
            elif status == "stale":
                _add_flag(
                    flags,
                    seen,
                    code=f"{flag_prefix}_stale",
                    severity="review",
                    message=f"{field} 行标记为 stale，不能视为当前有效估算。",
                )
            elif status == "insufficient":
                _add_flag(
                    flags,
                    seen,
                    code=f"{flag_prefix}_insufficient",
                    severity="insufficient",
                    message=f"{field} 行本身标记为 insufficient。",
                )
            elif status != "estimated":
                _add_flag(
                    flags,
                    seen,
                    code=f"{flag_prefix}_status_unrecognized",
                    severity="review",
                    message=f"{field} 行状态 {status!r} 不属于已知状态。",
                )

            target = _parse_iso_date(line.get("targetDate"))
            if target is None:
                _add_flag(
                    flags,
                    seen,
                    code=f"{flag_prefix}_target_date_missing_or_invalid",
                    severity="insufficient",
                    message=f"{field} 行 targetDate 缺失或不是规范日期。",
                )
            elif field == "today":
                today_target = target
                today_date_matches_as_of = as_of_day is not None and target == as_of_day
                if as_of_day is not None and target != as_of_day:
                    _add_flag(
                        flags,
                        seen,
                        code="today_target_date_mismatch",
                        severity="review",
                        message="today.targetDate 与估算 asOfDay 不一致。",
                    )
            else:
                next_date_matches_as_of = (
                    target.day == 1
                    and as_of_day is not None
                    and target == _next_month_first(as_of_day)
                )
                if target.day != 1:
                    _add_flag(
                        flags,
                        seen,
                        code="next_month_target_not_month_start",
                        severity="review",
                        message="nextMonth.targetDate 不是目标月份第一天。",
                    )
                if as_of_day is not None and target != _next_month_first(as_of_day):
                    _add_flag(
                        flags,
                        seen,
                        code="next_month_target_date_mismatch",
                        severity="review",
                        message="nextMonth.targetDate 与 asOfDay 后的下月首日不一致。",
                    )

            center, _lower, _upper, amount_valid = _line_amounts(
                line,
                line_name=flag_prefix,
                flags=flags,
                seen=seen,
            )
            parsed_centers[field] = center
            usable[field] = status == "estimated" and amount_valid and target is not None

        today_center = parsed_centers.get("today")
        next_center = parsed_centers.get("nextMonth")
        today_valid = usable.get("today", False)
        next_valid = usable.get("nextMonth", False)

        today_line = estimate.get("today")
        if isinstance(today_line, Mapping) and today_line.get("status") == "estimated":
            latest_power_day = _parse_timestamp_day(estimate.get("latestPowerAt"))
            if latest_power_day is None:
                _add_flag(
                    flags,
                    seen,
                    code="latest_power_timestamp_missing_or_invalid",
                    severity="review",
                    message="today estimated 但 latestPowerAt 缺失或不是可解析时间。",
                )
            elif as_of_day is not None and latest_power_day != as_of_day:
                _add_flag(
                    flags,
                    seen,
                    code="latest_power_day_mismatch",
                    severity="review",
                    message="today estimated，但 latestPowerAt 的本地日期不等于 asOfDay。",
                )
            else:
                today_fresh = (
                    as_of_day is not None
                    and latest_power_day == as_of_day
                    and today_date_matches_as_of
                    and today_valid
                )

        _check_sample_diagnostics(row, estimate, flags=flags, seen=seen)

        if (
            today_valid
            and next_valid
            and today_date_matches_as_of
            and next_date_matches_as_of
            and today_center is not None
            and next_center is not None
        ):
            movement = Fraction(next_center - today_center, today_center)
            if movement > MAX_NEXT_MONTH_INCREASE_RATIO:
                _add_flag(
                    flags,
                    seen,
                    code="next_month_movement_unusually_high",
                    severity="review",
                    message=(
                        "nextMonth 中心相对 today 上升超过 50% 审核阈值 "
                        f"（{_percent_text(movement)}%）。"
                    ),
                )
            elif movement < -MAX_NEXT_MONTH_DECREASE_RATIO:
                _add_flag(
                    flags,
                    seen,
                    code="next_month_movement_unusually_low",
                    severity="review",
                    message=(
                        "nextMonth 中心相对 today 下降超过 10% 审核阈值 "
                        f"（{_percent_text(-movement)}%）。"
                    ),
                )

    # Missing geometry prevents local peer comparison but does not by itself
    # invalidate the estimator's individual line values.
    output["auditFlags"] = flags
    if any(flag["severity"] == "insufficient" for flag in flags):
        output["auditStatus"] = "insufficient"
    elif flags:
        output["auditStatus"] = "review"
    else:
        output["auditStatus"] = "ok"

    geometry = _geometry(row)
    peer_eligible = row.get("peerEligible") is not False
    if estimate is not None and today_target is not None:
        line = estimate.get("today")
        peer_eligible = peer_eligible and isinstance(line, Mapping) and line.get("status") == "estimated"
    peer_eligible = peer_eligible and today_fresh and geometry is not None
    audit_info = {
        "geometry": geometry,
        "estimate": estimate,
        "todayTarget": today_target,
        "todayCenter": today_center,
        "nextCenter": next_center if next_valid and next_date_matches_as_of else None,
        "todayValid": today_fresh,
        "peerEligible": peer_eligible,
    }
    return output, audit_info


def audit_segments(rows: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """Audit rows without I/O, returning a stable row-aligned result list.

    Rows are comparable only when they have the same non-empty ``sequenceKey``,
    same valid ``mergeSize``, same today target date, and valid contiguous
    ``bid``/``eid`` bounds that do not overlap. A candidate needs at least two
    such peers. ``peerEligible=False`` explicitly excludes a row from being a
    comparison candidate and from serving as another row's peer.

    ``scopeCount`` defaults to one for a single-scope row. When present, it must
    be a positive integer and the inclusive hull width must equal
    ``mergeSize * scopeCount``. Local comparison reports ``not_compared`` rather
    than treating the absence of peers as an anomaly. The 50% deviation
    threshold is a review heuristic, not an inferred game rule.
    """
    audited: list[dict[str, Any]] = []
    details: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, Mapping):
            raise TypeError("each row must be a mapping")
        output, info = _audit_one(row)
        audited.append(output)
        details.append(info)

    for index, (row, info) in enumerate(zip(audited, details)):
        comparison: dict[str, Any] = {
            "status": "not_compared",
            "peerCount": 0,
            "eligiblePeerCount": 0,
            "reason": "fewer_than_two_comparable_nonoverlap_peers",
        }
        geometry = info["geometry"]
        if row.get("peerEligible") is False:
            comparison["reason"] = "peer_comparison_disabled"
        elif geometry is None:
            comparison["reason"] = "missing_or_invalid_geometry"
        elif not info["todayValid"] or info["todayTarget"] is None:
            comparison["reason"] = "candidate_today_line_unavailable"
        elif not info["peerEligible"]:
            comparison["reason"] = "candidate_not_eligible"
        else:
            sequence, bid, eid, merge_size, _scope_count = geometry
            peers: list[tuple[int, tuple[str, int, int, int, int], int, int | None]] = []
            for peer_index, peer_info in enumerate(details):
                if peer_index == index or not peer_info["peerEligible"]:
                    continue
                peer_geometry = peer_info["geometry"]
                peer_center = peer_info["todayCenter"]
                if peer_geometry is None or peer_center is None:
                    continue
                peer_sequence, peer_bid, peer_eid, peer_merge_size, _peer_scope_count = peer_geometry
                if (
                    peer_sequence != sequence
                    or peer_merge_size != merge_size
                    or peer_info["todayTarget"] != info["todayTarget"]
                    or (peer_bid <= eid and bid <= peer_eid)
                ):
                    continue
                if peer_eid < bid:
                    distance = bid - peer_eid
                else:
                    distance = peer_bid - eid
                peers.append((distance, peer_geometry, peer_center, peer_info["nextCenter"]))

            peers.sort(key=lambda item: (item[0], item[1]))
            # Select the nearest two candidate peers, while ensuring the
            # selected peers do not overlap one another. This prevents nested
            # or shifted windows from being counted twice as independent
            # neighboring evidence.
            selected_peers: list[tuple[int, tuple[str, int, int, int, int], int, int | None]] = []
            for peer in peers:
                _distance, peer_geometry, _peer_center, _next_center = peer
                _peer_sequence, peer_bid, peer_eid, _peer_merge_size, _peer_scope_count = peer_geometry
                if any(
                    chosen[1][1] <= peer_eid and peer_bid <= chosen[1][2]
                    for chosen in selected_peers
                ):
                    continue
                selected_peers.append(peer)
                if len(selected_peers) == 2:
                    break

            comparison["peerCount"] = len(selected_peers)
            comparison["eligiblePeerCount"] = len(peers)
            if len(selected_peers) >= 2:
                selected_peers.sort(key=lambda item: item[1])
                peer_centers = sorted(center for _distance, _peer_geometry, center, _next_center in selected_peers)
                midpoint = len(peer_centers) // 2
                if len(peer_centers) % 2:
                    peer_median = Fraction(peer_centers[midpoint], 1)
                else:
                    peer_median = Fraction(
                        peer_centers[midpoint - 1] + peer_centers[midpoint], 2
                    )
                candidate_center = info["todayCenter"]
                deviation = Fraction(abs(Fraction(candidate_center) - peer_median), 1) / max(
                    peer_median, Fraction(1, 1)
                )
                is_outlier = deviation > MAX_PEER_DEVIATION_RATIO
                comparison = {
                    "status": "compared",
                    "peerCount": len(selected_peers),
                    "eligiblePeerCount": len(peers),
                    "reason": "same_sequence_same_tier_same_target_nonoverlap_peers",
                    "peerSegments": [
                        {
                            "bid": peer[1][1],
                            "eid": peer[1][2],
                            "scopeCount": peer[1][4],
                        }
                        for peer in selected_peers
                    ],
                    "peerMedianPower": _fraction_text(peer_median),
                    "deviationPercent": _percent_text(deviation),
                    "reviewThresholdPercent": _percent_text(MAX_PEER_DEVIATION_RATIO),
                    "deviationExceeded": is_outlier,
                }
                if is_outlier:
                    flags = row["auditFlags"]
                    _add_flag(
                        flags,
                        {flag["code"] for flag in flags},
                        code="local_peer_deviation",
                        severity="review",
                        message=(
                            "today 中心相对至少两个同序列、同 mergeSize 且不重叠区段的中位数偏离超过 "
                            f"50% 阈值（{_percent_text(deviation)}%）；仅作离线复核线索。"
                        ),
                    )
                    row["auditStatus"] = "review"
                future = [peer[3] for peer in selected_peers if peer[3] is not None]
                if info["nextCenter"] is not None and len(future) == 2:
                    next_median = Fraction(sum(future), 2)
                    next_deviation = abs(info["nextCenter"] - next_median) / next_median
                    comparison.update(nextMonthPeerMedianPower=_fraction_text(next_median),
                                      nextMonthDeviationPercent=_percent_text(next_deviation),
                                      nextMonthDeviationExceeded=next_deviation > MAX_PEER_DEVIATION_RATIO)
                    if comparison["nextMonthDeviationExceeded"]:
                        flags = row["auditFlags"]
                        _add_flag(flags, {flag["code"] for flag in flags},
                                  code="local_next_month_peer_deviation", severity="review",
                                  message=f"下月预测相对同档邻段偏离超过 50%（{_percent_text(next_deviation)}%），需复核。")
                        row["auditStatus"] = "review"
        row["auditComparison"] = comparison

    return audited


__all__ = ["audit_segments"]
