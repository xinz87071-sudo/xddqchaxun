"""妖力、评级与至尊线预测。

本模块对应原站点的 `/ratings-assets-20261101-rated/model.mjs`。
原站点用 JS 的 BigInt/字符串比较处理超大妖力；这里用整数与规范化字符串，
保证同样的排序和并列判定。

术语：
- rate：0=云游，1=逍遥，2=精锐，3=巅峰，4=至尊（接口里的 rate）
- tier：0=至尊，1=巅峰，2=精锐，3=逍遥，4=云游（规划器内部使用）
"""

from __future__ import annotations

import math
import re
import unicodedata
from decimal import Decimal
from typing import Any, Iterable

GRADES = ["云游", "逍遥", "精锐", "巅峰", "至尊"]
TIERS = ["至尊", "巅峰", "精锐", "逍遥", "云游"]

_CANON_RE = re.compile(r"^\d+(?:\.\d+)?$")


def canonical(value: Any) -> str | None:
    """把妖力规范化为无多余零的十进制字符串；非法返回 None。"""
    s = str(value if value is not None else "").strip()
    if len(s) > 100 or not _CANON_RE.match(s):
        return None
    whole, _, frac = s.partition(".")
    whole = whole.lstrip("0") or "0"
    frac = frac.rstrip("0")
    return whole + ("." + frac if frac else "")


def power_key(value: Any) -> str | None:
    """与 JS 版一致的排序键：整数部分长度 + 整数部分 + 小数部分。"""
    s = canonical(value)
    if s is None:
        return None
    whole, _, frac = s.partition(".")
    return f"{len(whole):04d}|{whole}|{frac}"


def compare(a: Any, b: Any) -> int:
    x, y = power_key(a), power_key(b)
    if x is None or y is None:
        raise ValueError("缺少有效妖力")
    return (x > y) - (x < y)


def shift(value: Any, places: int) -> str | None:
    """按十进制位移妖力，例如 shift('1.23', 4) -> '12300'。"""
    s = canonical(value)
    if s is None:
        return None
    whole, _, frac = s.partition(".")
    digits = whole + frac
    pos = len(whole) + places
    if pos <= 0:
        out = "0." + "0" * (-pos) + digits
    elif pos >= len(digits):
        out = digits + "0" * (pos - len(digits))
    else:
        out = digits[:pos] + "." + digits[pos:]
    return canonical(out)


_UNIT_EXP = {"万": 4, "亿": 8, "万亿": 12}


def parse_power(text: Any, unit: str = "万亿") -> dict[str, str] | None:
    """解析带单位的妖力，返回 {power,value,unit}。"""
    s = unicodedata.normalize("NFKC", str(text if text is not None else "")).replace(",", "").replace("，", "")
    s = re.sub(r"\s+", "", s)
    m = re.search(r"(万亿|亿|万)$", s)
    if m:
        unit = m.group(1)
        s = s[: -len(unit)]
    if unit not in _UNIT_EXP or len(s) > 40 or canonical(s) is None:
        return None
    return {"power": shift(s, _UNIT_EXP[unit]), "value": canonical(s), "unit": unit}


def in_unit(value: Any, unit: str = "万亿") -> str | None:
    return shift(value, -_UNIT_EXP[unit])


def format_power(value: Any) -> str:
    s = canonical(value)
    if s is None:
        return "—"
    n = Decimal(s)
    if n >= Decimal("1e12"):
        unit, div = "万亿", Decimal("1e12")
    elif n >= Decimal("1e8"):
        unit, div = "亿", Decimal("1e8")
    elif n >= Decimal("1e4"):
        unit, div = "万", Decimal("1e4")
    else:
        unit, div = "", Decimal(1)
    x = (n / div).quantize(Decimal("0.01"))
    text = f"{x:,.2f}".rstrip("0").rstrip(".")
    return text + unit


def reference(members: Iterable[dict]) -> dict:
    """没有候选池时，用当前记录的评级反推至尊线。"""
    valid = [m for m in members if canonical(m.get("power")) is not None]
    supreme = [m for m in valid if m.get("rate") == 4]
    other = [m for m in valid if isinstance(m.get("rate"), int) and 0 <= m["rate"] < 4]

    def min_power(rows):
        best = None
        for m in rows:
            if best is None or compare(m["power"], best) < 0:
                best = m["power"]
        return canonical(best) if best is not None else None

    def max_power(rows):
        best = None
        for m in rows:
            if best is None or compare(m["power"], best) > 0:
                best = m["power"]
        return canonical(best) if best is not None else None

    supreme_min = min_power(supreme)
    non_supreme_max = max_power(other)
    max_p = max_power(valid)
    if supreme_min is None:
        return {"kind": "missing", "low": None, "high": None,
                "supremeMin": supreme_min, "nonSupremeMax": non_supreme_max, "maxPower": max_p}
    if non_supreme_max is None:
        return {"kind": "one-sided", "low": "0", "high": supreme_min,
                "supremeMin": supreme_min, "nonSupremeMax": non_supreme_max, "maxPower": max_p}
    ordered = compare(non_supreme_max, supreme_min) < 0
    return {
        "kind": "ordered" if ordered else "overlap",
        "low": non_supreme_max if ordered else supreme_min,
        "high": supreme_min if ordered else non_supreme_max,
        "supremeMin": supreme_min,
        "nonSupremeMax": non_supreme_max,
        "maxPower": max_p,
    }


def pool_quota(parameter: dict | None, count: int) -> int:
    if not isinstance(count, int) or count < 0:
        raise ValueError("候选分组人数无效")
    parameter = parameter or {}
    if parameter.get("kind") == "fixed":
        x = parameter.get("x")
        if isinstance(x, int) and x >= 0:
            return min(count, x)
    if parameter.get("kind") == "proportion":
        num = str(parameter.get("numerator", ""))
        den = str(parameter.get("denominator", ""))
        if re.fullmatch(r"\d+", num) and re.fullmatch(r"[1-9]\d*", den):
            num_i, den_i = int(num), int(den)
            if num_i > den_i:
                raise ValueError("候选比例无效")
            return count * num_i // den_i
    raise ValueError("候选名额口径无效")


def pool_reference(model: dict | None, power: Any = None, member_id: str | None = None) -> dict:
    if not model or not model.get("pool"):
        return {"kind": "missing", "low": None, "high": None, "point": None, "quota": 0}
    if power is not None and canonical(power) is None:
        raise ValueError("请输入有效妖力")
    replacing = power is not None and bool(member_id)
    pool = model["pool"]
    count = int(pool.get("memberCount", 0)) + (1 if power is not None and not replacing else 0)
    quota = pool_quota(model.get("parameter"), count)
    top = [
        {"id": m["id"], "power": canonical(m["power"])}
        for m in pool.get("topMembers", [])
        if not replacing or m["id"] != member_id
    ]
    if power is not None:
        top.append({"id": "@candidate", "power": canonical(power)})
    top.sort(key=lambda m: (power_key(m["power"]) or ""), reverse=True)
    if not quota:
        return {"kind": "pool", "point": None, "low": None, "high": None,
                "quota": quota, "count": count, "tied": False,
                "officialScopeConfirmed": False, "validatedForFuturePrediction": False}
    if len(top) < quota:
        raise ValueError("候选分组边缘数据不足")
    point = top[quota - 1]["power"]
    tied = len(top) > quota and compare(point, top[quota]["power"]) == 0
    return {"kind": "pool", "point": point, "low": point, "high": point,
            "quota": quota, "count": count, "tied": tied,
            "officialScopeConfirmed": False, "validatedForFuturePrediction": False}


def endpoints(line: dict) -> list[dict]:
    if line.get("kind") == "pool":
        point = line.get("point")
        if point is None:
            return [{"threshold": None, "strict": False}]
        if line.get("tied"):
            return [{"threshold": point, "strict": False}, {"threshold": point, "strict": True}]
        return [{"threshold": point, "strict": False}]
    if line.get("kind") == "missing":
        return [{"threshold": None, "strict": False}]
    return [
        {"threshold": line.get("low"), "strict": line.get("kind") == "ordered"},
        {"threshold": line.get("high"), "strict": line.get("kind") == "overlap"},
    ]


def peak_slots(supreme: int) -> int:
    """巅峰通常 9 人，至尊较少时最多补到 10 人。"""
    return min(10, max(9, 13 - supreme))


def merged_rank_limits(supreme: int, population: int) -> list[int]:
    """Cumulative rank ends on a single merged board; see mergedRankLimits in TS."""
    peak_end = supreme + peak_slots(supreme)
    return [min(n, population) for n in (supreme, peak_end, peak_end + 15, peak_end + 30)]


def possible_from_ranks(first: int, last: int, peak: int) -> list[int]:
    bands = [
        (3, 1, peak),
        (2, peak + 1, peak + 15),
        (1, peak + 16, peak + 30),
        (0, peak + 31, math.inf),
    ]
    return [grade for grade, a, b in bands if first <= b and last >= a]


def scenario(population: list[dict], endpoint: dict) -> dict:
    threshold = endpoint.get("threshold")
    strict = endpoint.get("strict", False)

    def is_supreme(m):
        if threshold is None:
            return False
        c = compare(m["power"], threshold)
        return c > 0 if strict else c >= 0

    supreme = [m for m in population if is_supreme(m)]
    others = sorted([m for m in population if not is_supreme(m)],
                    key=lambda m: (power_key(m["power"]) or ""), reverse=True)
    peak = peak_slots(len(supreme))
    grades: dict[str, list[int]] = {}
    for m in supreme:
        grades[m["id"]] = [4]
    i = 0
    while i < len(others):
        j = i + 1
        while j < len(others) and compare(others[i]["power"], others[j]["power"]) == 0:
            j += 1
        values = possible_from_ranks(i + 1, j, peak)
        for k in range(i, j):
            grades[others[k]["id"]] = values
        i = j
    return {"supreme": len(supreme), "peak": peak, "grades": grades}


def forecast(members: Iterable[dict], power: Any = None, member_id: str | None = None,
             pool_model: dict | None = None) -> dict:
    members = list(members)
    if pool_model and pool_model.get("_localPolicy") is not None:
        if power is not None or member_id is not None:
            raise ValueError("本站规划策略不支持隐式外部候选")
        return pool_model["_localPolicy"].forecast(members)
    line = pool_reference(pool_model, power, member_id) if pool_model else reference(members)
    valid = [m for m in members if canonical(m.get("power")) is not None]
    candidate_id = "@candidate" if power is not None else None
    if member_id and not any(m["id"] == member_id for m in members):
        raise ValueError("请选择本合区内的道友")
    if power is not None and canonical(power) is None:
        raise ValueError("请输入有效妖力")
    population = [
        {"id": m["id"], "power": canonical(m["power"])}
        for m in valid
        if power is None or m["id"] != member_id
    ]
    if candidate_id:
        population.append({"id": candidate_id, "power": canonical(power)})
    scenarios = [scenario(population, ep) for ep in endpoints(line)]

    def union(mid):
        out = set()
        for s in scenarios:
            out.update(s["grades"].get(mid, []))
        return sorted(out, reverse=True)

    population_ids = {m["id"] for m in population}
    by_member = {
        m["id"]: union(m["id"])
        for m in valid
        if m["id"] in population_ids
    }
    target = None
    if candidate_id:
        higher = sum(1 for m in population if compare(m["power"], power) > 0)
        equal = sum(1 for m in population if compare(m["power"], power) == 0)
        grades = union(candidate_id)
        target = {
            "grades": grades,
            "status": "insufficient" if line.get("kind") == "missing"
            else "boundary" if len(grades) > 1
            else "trial" if pool_model else "estimate",
            "rank": [higher + 1, higher + equal],
            "replacesExisting": bool(member_id),
        }

    def rng(key):
        vals = [s[key] for s in scenarios]
        return [min(vals), max(vals)]

    return {"line": line, "target": target, "byMember": by_member,
            "supreme": rng("supreme"), "peak": rng("peak"), "population": len(population)}


def row_order(members: Iterable[dict]) -> list[dict]:
    def key(m):
        p = canonical(m.get("power"))
        if p is None:
            return (1, "", str(m.get("id", "")))
        return (0, power_key(p) or "", str(m.get("id", "")))
    # 妖力降序，缺失放最后
    return sorted(members, key=lambda m: (
        1 if canonical(m.get("power")) is None else 0,
        "" if canonical(m.get("power")) is None else _desc_key(m.get("power")),
        str(m.get("id", "")),
    ))


def _desc_key(value: Any) -> str:
    """把 key 反转，便于升序排序实现降序。"""
    key = power_key(value) or ""
    return "".join(chr(255 - ord(c)) if ord(c) < 255 else c for c in key)
