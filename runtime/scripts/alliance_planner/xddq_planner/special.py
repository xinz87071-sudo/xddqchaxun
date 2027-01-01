"""特殊成长（冲档 / 固定涨幅 / 储备资源）。

对应原站点的 `special-growth.mjs` 与 `special-preflight.mjs`。
特殊成长只改变个人妖力假设，不会绕过评级规则。
"""

from __future__ import annotations

from typing import Any

from .growth import held_power, step_power
from .model import peak_slots


def normalize_special_growth(rows: list[dict] | None, actor_ids: set[str]) -> list[dict]:
    rows = rows or []
    known = set(actor_ids)
    keys: set[str] = set()
    out: list[dict] = []

    def integer(value):
        if value is None or isinstance(value, bool):
            return None
        try:
            number = float(value)
        except (TypeError, ValueError):
            return None
        return int(number) if number.is_integer() else None

    for raw in rows:
        if not isinstance(raw, dict):
            raise ValueError("特殊成长格式无效")
        r = dict(raw)
        if not isinstance(r.get("id"), str) or r["id"] not in known:
            raise ValueError("特殊成长人员已不在本次名单，请重新选择")
        if r.get("kind") not in ("target", "rate", "reserve"):
            raise ValueError("请选择特殊成长方式")
        r["required"] = r.get("required") is True
        goal = r.get("goalTier")
        r["goalTier"] = None if goal is None else integer(goal)
        if goal is not None and r["goalTier"] is None:
            raise ValueError("请选择希望冲到的评级")
        if r["goalTier"] is not None and not (0 <= r["goalTier"] <= 3):
            raise ValueError("请选择希望冲到的评级")
        r["month"] = integer(r.get("month", 1))
        if r["month"] is None or not (1 <= r["month"] <= 36):
            raise ValueError("特殊成长月份需在第1至36次评级之间")

        if r["kind"] == "rate":
            if r.get("percent") in (None, ""):
                raise ValueError("请填写特别成长的涨幅，0表示不涨")
            r["duration"] = integer(r.get("duration", 1))
            try:
                r["percent"] = float(r["percent"])
            except (TypeError, ValueError):
                raise ValueError("请检查特殊涨幅和持续月数") from None
            if r["duration"] is None or not (1 <= r["duration"]) or r["month"] + r["duration"] > 37:
                raise ValueError("请检查特殊涨幅和持续月数")
            if not (0 <= r["percent"] <= 1000):
                raise ValueError("请检查特殊涨幅和持续月数")
        else:
            field = "power" if r["kind"] == "target" else "amount"
            r[field] = str(r.get(field, ""))
            if not r[field].isdigit() or int(r[field]) <= 0:
                raise ValueError("请填写大于0的预计妖力")
            if r["kind"] == "reserve":
                rm = r.get("releaseMonth")
                r["releaseMonth"] = None if rm is None else integer(rm)
                if rm is not None and r["releaseMonth"] is None:
                    raise ValueError("请选择资源释放时间")
                if r["releaseMonth"] is not None and not (r["month"] <= r["releaseMonth"] <= 36):
                    raise ValueError("资源释放时间不能早于可用时间")

        key = f"{r['id']}:{r['kind']}" + (f":{r['month']}" if r["kind"] in ("target", "rate") else "")
        if key in keys:
            raise ValueError("同一位道友的特别成长月份重复，请合并填写")
        keys.add(key)
        if r["kind"] == "rate" and any(
            x["id"] == r["id"] and x["kind"] == "rate"
            and x["month"] < r["month"] + r["duration"] and r["month"] < x["month"] + x["duration"]
            for x in out
        ):
            raise ValueError("同一位道友的特别成长月份重复，请合并填写")
        out.append(r)

    for mid in known:
        mine = [r for r in out if r["id"] == mid]
        if any(r["kind"] == "target" for r in mine) and any(r["kind"] == "reserve" for r in mine):
            raise ValueError("预计总妖力已包含储备，请在“预计总妖力”和“额外资源”中选择一种，避免重复计算")
    return out


def forced_growth(rows: list[dict], member_id: str, month: int) -> bool:
    return any(
        r["id"] == member_id and r.get("required") and (
            (r["kind"] == "target" and r["month"] == month)
            or (r["kind"] == "rate" and r["month"] <= month < r["month"] + r["duration"])
            or (r["kind"] == "reserve" and r.get("releaseMonth") == month)
        )
        for r in rows
    )


def available_reserves(rows: list[dict], used: set[str], month: int) -> list[dict]:
    return [
        r for r in rows
        if r["kind"] == "reserve" and r["id"] not in used and r["month"] <= month
        and (r.get("releaseMonth") is None or r["releaseMonth"] == month)
    ]


def personal_step(*, rows: list[dict], member_id: str, month: int, power: Any, days: int,
                  hold: bool, percent: float | None, cohorts: dict,
                  releases: set[str] | None = None, used: set[str] | None = None,
                  boosts: set[str] | None = None) -> dict:
    releases = releases or set()
    used = used or set()
    boosts = boosts or set()
    if not rows and member_id not in releases:
        nxt = int(step_power(power, days, hold=hold, percent=percent,
                             cohorts=cohorts, member_id=member_id))
        if hold:
            nxt = cohorts.get("trialCaps", {}).get((month, member_id), nxt)
            nxt += int(power) * cohorts.get("holdSlipBps", 0) * days // 300000
        return {"power": str(nxt), "actions": []}
    schedule = [r for r in rows if r["id"] == member_id]
    target = next((r for r in schedule if r["kind"] == "target" and r["month"] == month
                   and (r.get("required") or member_id in boosts)), None)
    rate = next((r for r in schedule if r["kind"] == "rate"
                 and r["month"] <= month < r["month"] + r["duration"]
                 and (r.get("required") or member_id in boosts)), None)
    reserve = next((r for r in schedule if r["kind"] == "reserve"), None)
    release = member_id in releases
    mandatory = bool(reserve and reserve.get("required") and reserve.get("releaseMonth") == month
                     and member_id not in used)

    if release and (not reserve or member_id in used or month < reserve["month"]
                    or (reserve.get("releaseMonth") is not None and reserve["releaseMonth"] != month)):
        raise ValueError("资源释放重复或月份不符合设置")
    if mandatory and not release:
        raise ValueError("遗漏了指定月份释放的资源")
    if hold and (target or rate or release):
        raise ValueError("同一月份不能既卡战力又执行特殊成长")

    actions = []
    if target:
        nxt = int(target["power"]) if int(target["power"]) > int(power) else int(power)
        actions.append({"id": member_id, "month": month, "kind": "target",
                        "power": str(nxt), "requestedPower": target["power"]})
    else:
        nxt = int(step_power(power, days, hold=hold, member_id=member_id,
                             percent=rate["percent"] if rate else percent, cohorts=cohorts))
        if hold:
            nxt = cohorts.get("trialCaps", {}).get((month, member_id), nxt)
            nxt += int(power) * cohorts.get("holdSlipBps", 0) * days // 300000
    if rate and not target:
        actions.append({"id": member_id, "month": month, "kind": "rate",
                        "percent": rate["percent"], "power": str(nxt)})
    if release:
        nxt += int(reserve["amount"])
        actions.append({"id": member_id, "month": month, "kind": "reserve",
                        "amount": reserve["amount"], "power": str(nxt)})
    return {"power": str(nxt), "actions": actions}


def release_choices(rows: list[dict], used: set[str], month: int) -> list[list[str]]:
    all_rows = available_reserves(rows, used, month)
    fixed = [r["id"] for r in all_rows if r.get("required") and r.get("releaseMonth") == month]
    optional = [r["id"] for r in all_rows if not r.get("required") or r.get("releaseMonth") is None]
    choices = [fixed]
    if len(optional) <= 3:
        for mask in range(1, 2 ** len(optional)):
            choices.append(fixed + [x for i, x in enumerate(optional) if mask & (1 << i)])
    else:
        choices.append(fixed + optional)
        choices.extend(fixed + [x] for x in optional)
    return choices


def special_use_meets_goals(rows: list[dict], timeline: list[dict], grade_for) -> bool:
    for r in rows:
        # 原站 JS 里 `g <= null` 会把 null 当作 0；Python 不能直接比较 None。
        # 未填写 goalTier 的可选特殊成长因此按“冲到至尊”处理，保持原站语义。
        goal = 0 if r.get("goalTier") is None else r["goalTier"]
        if r["kind"] == "rate":
            deadline = r["month"] + r["duration"] - 1
        elif r["kind"] == "target":
            deadline = r["month"]
        else:
            deadline = r.get("releaseMonth") or 10**9
        used = any(
            r["month"] <= at["month"] <= deadline
            and any(a["id"] == r["id"] and a["kind"] == r["kind"] for a in at.get("growthActions", []))
            for at in timeline
        )
        if not used:
            continue
        reached = False
        for at in timeline:
            if not (r["month"] <= at["month"] <= deadline):
                continue
            grades = grade_for(at, r["id"])
            if grades and all(g <= goal for g in grades):
                reached = True
                break
        if not reached:
            return False
    return True


def _normal_bounds(lo: int, hi: int, days: int, percent: float | None,
                   cohorts: dict, step) -> tuple[int, int]:
    if percent is not None:
        return int(step(str(lo), days, percent=percent, cohorts=cohorts)), int(step(str(hi), days, percent=percent, cohorts=cohorts))
    from .growth import _whole
    bands = [
        b for b in cohorts["bands"]
        if _whole(b["lower"]) <= hi and (b.get("upper") is None or _whole(b["upper"]) > lo)
    ]
    gains = [int(b["effectiveDailyGain"]) for b in bands]
    return lo + min(gains) * days, hi + max(gains) * days


def preflight_special_growth(env) -> dict:
    if not env.specials:
        return {"ok": True, "checks": []}
    checks = []
    p = env.p
    step = env.ops["stepPower"]
    for row in env.specials:
        if row["kind"] == "reserve" and row.get("releaseMonth") is None:
            continue
        actor = next(a for a in env.actors if a["id"] == row["id"])
        goal = row.get("goalTier")
        if goal is None:
            goal = max(0, actor["currentTier"] - 1)
        if row["kind"] == "rate":
            end = row["month"] + row["duration"] - 1
        elif row["kind"] == "reserve":
            end = row["releaseMonth"]
        else:
            end = row["month"]

        baseline = {a["id"]: int(a["minimumPower"]) for a in env.actors}
        bounds = {a["id"]: [int(a["minimumPower"]), int(a["minimumPower"])] for a in env.actors}
        used: set[str] = set()
        reached = optimistic = False
        grades: list[int] = []
        power = int(actor["power"])
        for month in range(1, end + 1):
            days = env.period_days(month)
            boosts = {
                r["id"] for r in env.specials
                if (r["kind"] == "target" and r["month"] == month)
                or (r["kind"] == "rate" and r["month"] <= month < r["month"] + r["duration"])
            }
            releases = {
                r["id"] for r in env.specials
                if r["kind"] == "reserve" and r["id"] not in used
                and (r.get("releaseMonth") == month or (r.get("releaseMonth") is None and r["month"] == month))
            }
            for a in env.actors:
                cfg = (p.get("memberGrowth") or {}).get(a["id"], {"mode": "auto"})
                percent = (p.get("targetGrowthOverride") if a.get("origin") == "target"
                           else cfg.get("percent") if cfg.get("mode") == "manual"
                           else p.get("growthOverride"))
                baseline[a["id"]] = int(personal_step(
                    rows=env.specials, member_id=a["id"], month=month, power=baseline[a["id"]],
                    days=days, hold=False, percent=percent, cohorts=p["cohorts"],
                    releases=releases, used=used, boosts=boosts,
                )["power"])
                lo, hi = bounds[a["id"]]
                nlo, nhi = _normal_bounds(lo, hi, days, percent, p["cohorts"], step)
                nlo = min(nlo, int(held_power(str(lo), days)))
                nhi = max(nhi, int(held_power(str(hi), days)))
                for r in [x for x in env.specials if x["id"] == a["id"]]:
                    if r["kind"] == "target" and r["month"] == month:
                        nhi = max(nhi, int(r["power"]))
                    if r["kind"] == "rate" and r["month"] <= month < r["month"] + r["duration"]:
                        nhi = max(nhi, int(step(str(hi), days, percent=r["percent"], cohorts=p["cohorts"])))
                    if r["kind"] == "reserve" and month >= r["month"]:
                        nhi += int(r["amount"])
                bounds[a["id"]] = [nlo, nhi]
            used.update(releases)

            rates = env.rates(month, baseline)
            # Env.rates 的 possibilities 已经是规划器 tier（0=至尊..4=云游）；
            # 这里直接使用，避免把接口的 rate 与 tier 混在一起比较。
            g = rates.possibilities.get(row["id"], [rates.get(row["id"])])
            all_low = {a["id"]: str(bounds[a["id"]][0]) for a in env.actors}
            line = env.rates(month, all_low).pool_line
            local = [m for m in env.worlds[month]["members"] if m.get("power") is not None]
            hi = bounds[row["id"]][1]
            point = line.get("point") if line else None

            def lo_of(m):
                return bounds[m["id"]][0] if m["id"] in bounds else int(m["power"])

            def hi_of(m):
                return bounds[m["id"]][1] if m["id"] in bounds else int(m["power"])

            if point is not None and hi >= int(point):
                best_tier = 0
            else:
                sup_max = 0 if point is None else sum(1 for m in local if hi_of(m) >= int(point))
                rank_min = 1 + sum(1 for m in local if m["id"] != row["id"] and lo_of(m) > hi)
                peak_end = sup_max + peak_slots(sup_max)
                best_tier = 1 if rank_min <= peak_end else 2 if rank_min <= peak_end + 15 else 3 if rank_min <= peak_end + 30 else 4
            if month >= row["month"]:
                if g and all(t <= goal for t in g):
                    reached = True
                if best_tier <= goal:
                    optimistic = True
            grades = g
            power = baseline[row["id"]]

        checks.append({
            "id": row["id"], "kind": row["kind"], "month": row["month"],
            "name": actor["name"], "goalTier": goal,
            "date": env.period_date(end), "power": str(power),
            "grades": grades, "baselineReachesGoal": reached,
            "optimisticReachesGoal": optimistic, "blocked": not optimistic,
        })
    return {"ok": all(not c["blocked"] for c in checks), "checks": checks,
            "blocked": [c for c in checks if c["blocked"]]}
