"""成长模型：正常成长、低速成长（卡战力）、手动涨幅、结算日期。

对应原站点的 `growth.mjs`、`low-growth.mjs`，以及
`sequential-planner.mjs` 里的 `stepPower`。
"""

from __future__ import annotations

import math
from datetime import date
from typing import Any

from .model import canonical


def _whole(value: Any) -> int:
    s = canonical(value)
    if s is None or "." in s:
        raise ValueError("缺少有效妖力")
    return int(s)


def held_power(power: Any, days: int) -> str:
    """低速成长：30 天 1.5%，且不补涨。

    原式：BigInt(power) * (2000 + days) / 2000（整数除法）。
    """
    if not isinstance(days, int) or days < 0:
        raise ValueError("成长天数无效")
    p = _whole(power)
    return str(p * (2000 + days) // 2000)


def validate_cohorts(cohorts: dict, day: str) -> None:
    if cohorts.get("day") == day and cohorts.get("_localPolicy") is not None:
        return  # Constructed only inside the trusted, validated-policy worker.
    if cohorts.get("day") != day or not isinstance(cohorts.get("bands"), list) or not cohorts["bands"]:
        raise ValueError("当天成长参数尚未准备好，请稍后再试。")
    previous = 0
    bands = cohorts["bands"]
    for b in bands:
        lower = _whole(b.get("lower"))
        if lower != previous:
            raise ValueError("相近妖力段的成长参数不完整")
        gain = b.get("effectiveDailyGain")
        samples = b.get("effectiveSamples")
        if gain is None or not isinstance(samples, int) or samples < int(cohorts.get("sampleMinimum", 0)):
            raise ValueError("相近妖力段的成长参数不完整")
        _whole(gain)
        upper = b.get("upper")
        previous = -1 if upper is None else _whole(upper)
    if previous != -1:
        raise ValueError("成长参数覆盖范围不完整")


def cohort_for(power: Any, cohorts: dict) -> dict:
    p = _whole(power)
    for b in cohorts["bands"]:
        lower = _whole(b["lower"])
        upper = b.get("upper")
        if p >= lower and (upper is None or p < _whole(upper)):
            return b
    raise ValueError("这个妖力段暂无可用的成长参数")


def settlement_date(rating_date: str, month: int) -> str:
    """第 month 次评级日期：以 rating_date 所在月为第 0 月，向后推 month 个月，取 1 号。"""
    d = date.fromisoformat(rating_date)
    total = d.year * 12 + (d.month - 1) + month
    year, mon = divmod(total, 12)
    return f"{year:04d}-{mon + 1:02d}-01"


def _js_round(x: float) -> int:
    # JS Math.round 对正数是 floor(x + 0.5)
    return math.floor(x + 0.5)


def step_power(power: Any, days: int, *, hold: bool = False, percent: float | None = None,
               cohorts: dict, member_id: str | None = None) -> str:
    """推进一次妖力。

    - hold：低速成长（1.5%/30 天）
    - percent：手动月涨幅（按天数折算）
    - 否则：按该妖力段的日均成长
    """
    p = _whole(power)
    if hold:
        if cohorts.get("_localPolicy") is not None:
            return cohorts["_localPolicy"].hold(str(p), days)
        return held_power(power, days)
    if percent is not None:
        if not math.isfinite(percent) or percent < 0 or percent > 1000:
            raise ValueError("请检查自定涨幅")
        factor = _js_round((1 + percent / 100 * days / 30) * 1_000_000)
        return str(p * factor // 1_000_000)
    if cohorts.get("_localPolicy") is not None:
        base = int(cohorts["_localPolicy"].grow(str(p), days))
        bps = cohorts.get("personalBps", {}).get(member_id)
        if bps is not None:
            from planner_local_policies import personal_prediction
            base = personal_prediction(base, p, bps, days)
        extra = cohorts.get("extraGrowthBps", 0)
        return str(base + p * extra * days // 300000)
    gain = _whole(cohort_for(power, cohorts)["effectiveDailyGain"])
    return str(p + gain * days)


def projected(power: Any, *, day: str, rating_date: str, month: int, cohorts: dict,
              percent: float | None = None, hold: bool = False) -> str:
    p = _whole(power)
    previous = day
    for i in range(1, month + 1):
        when = settlement_date(rating_date, i)
        days = (date.fromisoformat(when) - date.fromisoformat(previous)).days
        if days < 0 or days > 62:
            raise ValueError("评级日期与当前数据日期不一致")
        if hold:
            p = int(step_power(str(p), days, hold=True, cohorts=cohorts))
        elif percent is None:
            p = int(step_power(str(p), days, cohorts=cohorts))
        else:
            factor = _js_round((1 + percent / 100 * days / 30) * 1_000_000)
            p = p * factor // 1_000_000
        previous = when
    return str(p)
