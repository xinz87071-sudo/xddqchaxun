"""纯云游目标的快速路径。

当目标全部是云游（或没有评级名额需求）时，原站点不走完整规划器，
而是直接检查“是否踢得出足够云游”。这里按 `cloud-only.mjs` 移植。
"""

from __future__ import annotations

from .validation import checked_ratings


def cloud_only_plan(overview: dict, context: dict, count: int, capacity: int,
                    locked_ids: list[str] | None = None,
                    named: list[dict] | None = None) -> dict:
    rates = checked_ratings(overview, context)
    named = named or []
    if not isinstance(count, int) or isinstance(count, bool) or count < 1:
        raise ValueError("请检查云游人数和妖盟总容量")
    if not isinstance(capacity, int) or isinstance(capacity, bool) or not (1 <= capacity <= 200):
        raise ValueError("请检查云游人数和妖盟总容量")
    if count > capacity:
        raise ValueError("请检查云游人数和妖盟总容量")

    current = max(len(overview.get("members") or []), (overview.get("guild") or {}).get("total", 0) or 0)
    vacate = max(0, current + count - capacity)
    protected = {*(locked_ids or []), *(x["id"] for x in named)}
    candidates = [
        m for m in reversed(overview.get("members") or [])
        if rates.get(m.get("id")) == 0 and m.get("id") not in protected
    ]
    already_present = sum(
        1 for t in named
        if any(m.get("id") == t.get("id") for m in overview.get("members") or [])
    )
    enough = len(candidates) >= vacate
    return {
        "status": "ok" if enough else "incomplete",
        "complete": enough,
        "cloudOnly": True,
        "current": current,
        "capacity": capacity,
        "newcomers": count,
        "alreadyPresent": already_present,
        "expectedTotal": count + already_present,
        "spare": max(0, capacity - current),
        "vacate": vacate,
        "retired": [{"id": m["id"], "name": m.get("name", "")} for m in candidates[:vacate]],
        "identifiedEnough": enough,
    }
