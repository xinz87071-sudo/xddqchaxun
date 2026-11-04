"""严格字典序目标函数。

对应原站点 `objective.mjs`：

1. 完成月份（越小越好）
2. 卡战力人数（去重）
3. 卡人初始妖力之和
4. 妖力×天数（exposure）
5. 卡人天数（personDays）
6. 切换次数

注意：目标里的妖力使用 `minimumPower`（进入规划时的妖力），不是当月妖力。
"""

from __future__ import annotations

from datetime import date
from typing import Any


def _days(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def objective(state: dict, env: Any) -> dict:
    held: set[str] = set()
    for at in state.get("timeline", []):
        held.update(at.get("holds") or [])

    source = {a["id"]: int(a["minimumPower"]) for a in env.actors}
    exposure = 0
    person_days = 0
    previous = env.p["overview"]["date"]
    for at in state.get("timeline", []):
        if at.get("month"):
            days = _days(previous, at["date"])
            for mid in at.get("holds") or []:
                person_days += days
                exposure += source.get(mid, 0) * days
        previous = at["date"]

    return {
        "month": state["month"],
        "holders": len(held),
        "heldIds": sorted(held),
        "heldPower": sum(source.get(mid, 0) for mid in held),
        "exposure": exposure,
        "personDays": person_days,
        "switches": state.get("switches", 0),
    }


def compare_objective(a: dict, b: dict, env: Any) -> int:
    x, y = objective(a, env), objective(b, env)
    for key in ("month", "holders", "heldPower", "exposure", "personDays", "switches"):
        if x[key] < y[key]:
            return -1
        if x[key] > y[key]:
            return 1
    return 0
