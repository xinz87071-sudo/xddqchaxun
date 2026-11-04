"""妖盟评级名额规则。

对应原站点的 `quota-plan.mjs` 的 `quotaPlan` 与评级计数部分。

名额基数：至尊 2、巅峰 3、精锐 5、逍遥 5，共 15 个；云游不占名额。
名额可以向下调剂；向上恢复时不能超过原始各档上限，且任意前缀不能超过基数前缀。
"""

from __future__ import annotations

from collections import deque
from typing import Any, Iterable

from .validation import valid_grade

BASE_QUOTAS = [2, 3, 5, 5]
TIERS = ["至尊", "巅峰", "精锐", "逍遥", "云游"]


def _valid_ints(a: Any, n: int | None = None) -> bool:
    return isinstance(a, (list, tuple)) and all(type(x) is int and x >= 0 for x in a) and (n is None or len(a) == n)


def possible_grades(rates: Any, member_id: str) -> list[int]:
    """返回该成员所有可能的 tier（0=至尊..4=云游）。"""
    poss = getattr(rates, "possibilities", None)
    if poss is None and isinstance(rates, dict):
        poss = rates.get("possibilities")
    if poss is not None:
        return list(poss.get(member_id, [rates.get(member_id)]))
    value = rates.get(member_id)
    return [] if value is None else [value]


def count_grades(team: Iterable[str], rates: Any) -> list[int] | None:
    counts = [0, 0, 0, 0, 0]
    for mid in team:
        options = possible_grades(rates, mid)
        if not options or any(not valid_grade(t) for t in options):
            return None
        for t in options:
            counts[t] += 1
    return counts


def quota_plan(counts: list[int], arrivals: list[int], *,
               base: list[int] | None = None, current: list[int] | None = None,
               target: list[int] | None = None) -> dict | None:
    """BFS 找一组可执行的名额分配与最少转移步骤。

    counts: 当前各 tier 人数（含可能评级，可能重复计数）
    arrivals: 本次想接的各 tier 人数（第 5 位云游不占名额）
    current: 当前名额
    target: 直接指定目标名额（可选）
    """
    base = list(base or BASE_QUOTAS)
    current = list(current or base)
    if not (_valid_ints(counts, 5) and _valid_ints(arrivals, 5) and
            _valid_ints(current, 4) and _valid_ints(base, 4)):
        raise ValueError("评级人数或名额无效")
    total = sum(base)
    if sum(current) != total:
        raise ValueError("可分配的评级名额总数不符")
    for i in range(4):
        if sum(current[: i + 1]) > sum(base[: i + 1]):
            raise ValueError("当前名额超过可调整的原始上限")

    start = tuple(current)
    queue = deque([(list(current), [])])
    seen = {start}
    target_key = tuple(target) if target is not None else None

    while queue:
        q, steps = queue.popleft()
        if target_key is not None:
            ok = tuple(q) == target_key
        else:
            ok = all(not arrivals[i] or q[i] >= counts[i] + arrivals[i] for i in range(4))
        if ok:
            return {"quota": q, "transfers": steps, "reachable": len(seen)}

        for frm in range(4):
            if q[frm] <= counts[frm]:
                continue
            for to in range(4):
                if frm == to:
                    continue
                if not (to > frm or q[to] < base[to]):
                    continue
                nxt = q[:]
                nxt[frm] -= 1
                nxt[to] += 1
                legal = True
                for i in range(4):
                    if sum(nxt[: i + 1]) > sum(base[: i + 1]):
                        legal = False
                        break
                if not legal:
                    continue
                key = tuple(nxt)
                if key in seen:
                    continue
                seen.add(key)
                queue.append((nxt, steps + [{"from": frm, "to": to, "count": 1}]))
    return None
