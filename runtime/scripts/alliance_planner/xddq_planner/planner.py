"""规划器核心：准备环境、接人、卡战力动作、状态推进与校验。

本模块是原站点 `sequential-planner.mjs` 的 Python 移植。状态沿用原实现的
字典结构（camelCase 字段），便于逐行对照；对外输出再做一次整理。
"""

from __future__ import annotations

import copy
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Callable, Iterable

from . import model, quota, reserve, special
from .growth import settlement_date, step_power, validate_cohorts
from .quota import BASE_QUOTAS, count_grades, possible_grades, quota_plan
from .validation import checked_ratings, valid_grade

TIERS = ["至尊", "巅峰", "精锐", "逍遥", "云游"]


class Rates(dict):
    """评级映射，附带所有可能 tier 与至尊线。"""

    def __init__(self, *args, possibilities: dict[str, list[int]] | None = None,
                 pool_line: dict | None = None, region_counts: list[dict] | None = None, **kwargs):
        super().__init__(*args, **kwargs)
        self.possibilities = possibilities if possibilities is not None else {
            mid: ([tier] if isinstance(tier, int) else []) for mid, tier in self.items()
        }
        self.pool_line = pool_line or {}
        self.poolLine = self.pool_line
        self.region_counts = region_counts or []
        self.regionCounts = self.region_counts


def config_for(member: dict, p: dict) -> dict:
    return (p.get("memberGrowth") or {}).get(member["id"], {"mode": "auto"})


def growth_profiles(overview: dict, context: dict, region: dict) -> dict:
    if overview.get("date") != context.get("day") or overview.get("date") != region.get("catalogDay"):
        raise ValueError("名册与评级的数据日期未一致，请刷新后重试")
    ratings = context.get("ratings") or {}
    if not ratings.get("ready") or ratings.get("missing") or ratings.get("ratingDate") != region.get("ratingDate"):
        raise ValueError("这个妖盟的本月评级尚不完整")
    if (overview.get("guild") or {}).get("total", 0) > len(overview.get("members") or []) or \
            len({m["id"] for m in overview.get("members") or []}) != len(overview.get("members") or []):
        raise ValueError("妖盟完整名册暂不可用，请稍后重试")

    rates = checked_ratings(overview, context)
    regional = {m["id"]: m for m in region.get("members") or []}
    out = []
    for m in overview.get("members") or []:
        rate = rates.get(m.get("id"))
        source = regional.get(m.get("id"))
        if not valid_grade(rate) or source is None or \
                model.canonical(m.get("power")) is None or \
                model.compare(m.get("power"), source.get("power")) != 0:
            raise ValueError("部分成员名册与评级快照不一致")
        changes = m.get("changes") or {}
        power_change = changes.get("power") or {}
        observed_flat = (
            int(overview.get("days", 0)) >= 7
            and power_change.get("before") is not None
            and power_change.get("after") is not None
            and model.compare(power_change["before"], power_change["after"]) == 0
        )
        out.append({
            "id": m["id"], "name": m.get("name", ""), "currentTier": 4 - rate,
            "power": model.canonical(m["power"]), "minimumPower": model.canonical(m["power"]),
            "observedFlat": observed_flat, "origin": "own",
        })
    return {"members": out}


def _make_targets(p: dict, profile: dict) -> list[dict]:
    own = {m["id"] for m in profile["members"]}
    by_id = {m["id"]: m for m in p["region"]["members"]}
    if p.get("named"):
        seen: set[str] = set()
        out = []
        for person in p["named"]:
            if person["id"] in seen:
                raise ValueError("目标名单里有重复角色")
            seen.add(person["id"])
            source = by_id.get(person["id"])
            if source is None or not valid_grade(source.get("rate")):
                raise ValueError("目标道友不在当前合区或评级记录不完整")
            out.append({
                "id": source["id"], "label": person.get("name", source.get("name", "")),
                "initialTier": 4 - source["rate"], "hypothetical": False,
            })
        return out

    targets: list[dict] = []
    virtuals: list[dict] = []
    arrivals = p.get("arrivals") or [0, 0, 0, 0, 0]
    for tier in range(5):
        needed = arrivals[tier] if tier < len(arrivals) else 0
        if type(needed) is not int or needed < 0 or needed > 200:
            raise ValueError("请填写有效人数")
        group = [
            m for m in p["region"]["members"]
            if m.get("rate") == 4 - tier and m.get("power") is not None
        ]
        group.sort(key=lambda m: model.power_key(m["power"]) or "")
        if needed and not group:
            raise ValueError("这个档位缺少可用参考，请指定道友后再排程。")
        for n in range(needed):
            mean = sum(int(m["power"]) for m in group) // len(group)
            mid = f"@plan_target_{tier}_{n}"
            label = f"目标{TIERS[tier]}{n + 1}"
            targets.append({
                "id": mid, "label": label, "initialTier": tier,
                "hypothetical": True, "referencePower": str(mean),
            })
            virtuals.append({"id": mid, "name": label, "power": str(mean),
                             "rate": 4 - tier, "guildId": None})
    p["region"]["members"].extend(virtuals)
    for m in p["region"].get("candidateModels") or []:
        pool = m.setdefault("pool", {})
        pool["memberCount"] = int(pool.get("memberCount", 0)) + len(virtuals)
        pool.setdefault("topMembers", []).extend({"id": v["id"], "power": v["power"]} for v in virtuals)
    return targets


class Env:
    def __init__(self, p: dict, members: list[dict], actors: list[dict], own_ids: set[str],
                 target_ids: set[str], targets: list[dict], by_id: dict[str, dict],
                 locked: set[str], model_ref: dict, current_rates: dict[str, int],
                 baseline_holds: set[str], worlds: list[dict], horizon: int,
                 specials: list[dict]):
        self.p = p
        self.members = members
        self.actors = actors
        self.ownIds = own_ids
        self.reserved_own = p.get("reservedOwn", 0)
        known = p.get("reservedTiers", [0]*5)
        unknown = self.reserved_own - sum(known)
        self.reserved_quota = [unknown + n for n in known[:4]]
        self.targetIds = target_ids
        self.targets = targets
        self.byId = by_id
        self.locked = locked
        self.model = model_ref
        self.currentRates = current_rates
        self.baselineHolds = baseline_holds
        self.worlds = worlds
        self.horizon = horizon
        self.growth_limited_remaining: int | None = None
        self.specials = specials
        self.rating_date = p["region"]["ratingDate"]
        self.rateCache: dict[Any, Rates] = {}
        self.quotaCache: dict[Any, dict | None] = {}
        self.ops: dict[str, Callable] = {"stepPower": step_power}
        self.merge_month = p.get("merge", {}).get("offset", 0)
        # Timeline indices count rating events. A mid-month merge inserts one
        # more event, while a merge on the first replaces that day's rating.
        self.periods = [p["overview"]["date"]] + [
            settlement_date(self.rating_date, i) for i in range(1, horizon + 3)]
        merge_date = p.get("merge", {}).get("date")
        if merge_date and not merge_date.endswith("-01"):
            self.periods.insert(self.merge_month, merge_date)
        self.peer_ids = p.get("peerIds", set())
        self.merge_estimates = {}
        self.side_prefixes = {}
        if self.merge_month:
            for peer in (False, True):
                side = [m for m in worlds[0]["members"] if (m["id"] in self.peer_ids) == peer]
                self.side_prefixes[peer] = [sum(m["rate"] >= r for m in side) for r in (4,3,2,1)]

    # ---------- 世界与评级 ----------

    def quota_counts(self, team, rates):
        counts = count_grades(team, rates, upper=True)
        if counts and self.reserved_own:
            # An unverified occupant can hold any tier. Use upper bounds for
            # quota decisions only, never invent an actor or a displayed grade.
            for tier in range(4):
                counts[tier] += self.reserved_quota[tier]
        return counts

    def release_percent(self, period):
        schedule = self.p.get("releaseByDate")
        return schedule.get(self.period_date(period), 0) if schedule else None

    def period_date(self, period: int) -> str:
        return self.periods[period]

    def period_days(self, period: int) -> int:
        return (date.fromisoformat(self.period_date(period)) -
                date.fromisoformat(self.period_date(period - 1))).days

    def project_power(self, power: str, start: int, end: int) -> str:
        for period in range(start + 1, end + 1):
            power = step_power(power, self.period_days(period), cohorts=self.p["cohorts"])
        return power

    def ensure_world(self, month: int) -> None:
        while len(self.worlds) <= month:
            k = len(self.worlds)
            days = self.period_days(k)
            target_override = self.p.get("targetGrowthOverride")
            line_growth = self.p.get("lineGrowth")
            policy = self.p.get("_localPolicy")

            def scale(m: dict) -> dict:
                power = m.get("power")
                if power is None:
                    return {**m}
                percent = target_override if m["id"] in self.targetIds else line_growth
                # The site model is nondecreasing. Once a supported step takes
                # an uninvolved rival past the last band, only a lower bound is
                # known. Never extrapolate them or use a bound for a participant.
                if (policy is not None and k > 1 and percent is None
                        and m["id"] not in self.ownIds and m["id"] not in self.targetIds
                        and int(power) >= policy.bands[-1][1]):
                    return {**m, "power": None, "rankFloor": power}
                return {**m, "power": step_power(power, days, percent=percent, cohorts=self.p["cohorts"], member_id=m["id"])}

            members = [scale(m) for m in self.worlds[k - 1]["members"]]
            # The site policy ranks the complete reference set once. The
            # independent top-member pool is only used by the legacy policy.
            pool = members if self.model.get("_localPolicy") is not None else [
                scale(m) for m in self.worlds[k - 1]["pool"]]
            self.worlds.append({"members": members, "pool": pool})

    def projected_estimate(self, month: int) -> dict:
        if month not in self.merge_estimates:
            estimate = self.p["estimate"]
            anchors = sorted((self.project_power(estimate[k], 0, month)
                              for k in ("lowerPower", "power", "upperPower")), key=int)
            self.merge_estimates[month] = {**estimate, "lowerPower":anchors[0], "power":anchors[1], "upperPower":anchors[2]}
        return self.merge_estimates[month]

    def supreme_line(self, month):
        if self.p.get("estimate"):
            return self.projected_estimate(month)["power"]
        site = self.p.get("merge", {}).get("siteLine")
        if not site:
            return None
        anchor = site.get("next")
        if not anchor:
            return self.project_power(site["today"], 0, month)
        first = self.periods.index(anchor["date"])
        if month >= first:
            return self.project_power(anchor["power"], first, month)
        # An extra mid-month rating occurs before the published next-month line.
        start = date.fromisoformat(self.period_date(0))
        span = (date.fromisoformat(anchor["date"]) - start).days
        elapsed = (date.fromisoformat(self.period_date(month)) - start).days
        return str(int(site["today"]) + (int(anchor["power"]) - int(site["today"])) * elapsed // span)

    @staticmethod
    def _rank_pool(rows: list[dict], prefixes: list[int], line: int | None = None, *, merged=False):
        floors = [int(r["rankFloor"]) for r in rows if "rankFloor" in r]
        if floors:
            # Check *after* applying this schedule's powers, on every rating
            # date. The unknown order within a guaranteed supreme block cannot
            # affect any grade, tie or participant's rank. Otherwise fail closed.
            top = max((int(r["power"]) for r in rows if "rankFloor" not in r), default=-1)
            if (min(floors) <= top or (line is not None and min(floors) < line)
                    or (line is None and len(floors) > prefixes[0])):
                raise ValueError("planner_growth_outside_validated_support")
            for row in rows:
                if "rankFloor" in row:
                    row["power"] = row["rankFloor"]  # ordering key only, never a projected power
        if merged:
            supreme = sum(int(r["power"]) >= line for r in rows) if line is not None else prefixes[0]
            prefixes = model.merged_rank_limits(supreme, len(rows))
        return rows, prefixes

    def rank_groups(self, month: int, powers: dict):
        """One ranking pool per plane before the merge; a joint pool afterwards."""
        self.ensure_world(month)
        rows = [{**m, "power": powers.get(m["id"], m["power"])} for m in self.worlds[month]["members"]]
        if month < self.merge_month:
            return [self._rank_pool([r for r in rows if (r["id"] in self.peer_ids) == peer], self.side_prefixes[peer])
                    for peer in (False, True)]
        prefixes = self.p["_localPolicy"].prefixes
        # Only this pair's population above the shared line occupies rank slots.
        power = self.supreme_line(month)
        line = int(power) if power else None
        return [self._rank_pool(rows, prefixes, line, merged=bool(self.merge_month))]

    def rates(self, month: int, powers: dict[str, Any]) -> Rates:
        if month == 0:
            return Rates(self.currentRates)
        # Omitted powers use the projected world, not the day-zero roster.
        cache_key = (month, tuple(powers.get(a["id"]) for a in self.actors))
        cached = self.rateCache.get(cache_key)
        if cached is not None:
            return cached
        if self.model.get("_localPolicy") is None:
            self.ensure_world(month)
            world = self.worlds[month]

            def replace(m: dict) -> dict:
                return {**m, "power": powers.get(m["id"], m.get("power"))}

            rows = [replace(m) for m in world["members"]]
            top = {m["id"]: replace(m) for m in world["pool"]}
            for row in rows:
                if row["id"] in self.ownIds or row["id"] in self.targetIds:
                    top[row["id"]] = row
            top_members = sorted(top.values(), key=lambda m: model.power_key(m.get("power")) or "", reverse=True)
            pool_model = {
                **self.model,
                "pool": {**self.model.get("pool", {}), "topMembers": top_members},
            }
            result = model.forecast(rows, pool_model=pool_model)
        else:
            result = {"byMember": {}}
            tie_slots = {}
            for side, (group, prefixes) in enumerate(self.rank_groups(month, powers)):
                rated = self.p["_localPolicy"].forecast(group, prefixes=prefixes)
                result["byMember"].update(rated["byMember"])
                tie_slots.update({mid: ((side, low), slots) for mid, (low, slots) in rated["tieSlots"].items()})
                if not self.merge_month:
                    result["line"] = rated["line"]
        possibilities: dict[str, list[int]] = {}
        for mid, grades in (result.get("byMember") or {}).items():
            possibilities[mid] = sorted(4 - g for g in grades)
        mapped = {mid: (opts[0] if opts else None) for mid, opts in possibilities.items()}
        region_counts = []
        for t in range(5):
            region_counts.append({
                "tier": t,
                "minimum": sum(1 for g in possibilities.values() if len(g) == 1 and g[0] == t),
                "maximum": sum(1 for g in possibilities.values() if t in g),
            })
        rates = Rates(mapped, possibilities=possibilities, pool_line=result.get("line") or {},
                      region_counts=region_counts)
        if self.model.get("_localPolicy") is not None:
            rates.tie_slots = tie_slots
        if len(self.rateCache) >= 192:
            self.rateCache.pop(next(iter(self.rateCache)))
        self.rateCache[cache_key] = rates
        return rates


def prepare(input_p: dict) -> Env:
    p = {**input_p, "region": copy.deepcopy(input_p["region"])}
    p.setdefault("current", list(BASE_QUOTAS))
    p.setdefault("memberGrowth", {})
    p.setdefault("lockedIds", [])
    p.setdefault("specialGrowth", [])
    p.setdefault("arrivals", [0, 0, 0, 0, 0])
    profile = growth_profiles(p["overview"], p["context"], p["region"])
    validate_cohorts(p["cohorts"], p["overview"]["date"])
    targets = _make_targets(p, profile)
    if not targets:
        raise ValueError("请先填写人数或选择目标道友")
    capacity = p.get("capacity")
    if type(capacity) is not int or capacity < 1 or capacity > 200:
        raise ValueError("请检查妖盟总容量")
    members = profile["members"]
    own_ids = {m["id"] for m in members}
    target_ids = {t["id"] for t in targets}
    by_id = {m["id"]: m for m in p["region"]["members"]}
    locked = set(p.get("lockedIds") or [])
    model_ref = next(
        (m for m in p["region"].get("candidateModels") or [] if m.get("id") == p["region"].get("defaultModel")),
        None,
    )
    if model_ref is None:
        raise ValueError("评级参考暂不可用")

    current_rates = {
        m["id"]: 4 - m["rate"] for m in p["region"]["members"]
        if valid_grade(m.get("rate"))
    }
    for m in members:
        current_rates[m["id"]] = m["currentTier"]
    horizon = 36

    actors = list(members)
    for t in targets:
        if t["id"] in own_ids:
            continue
        source = by_id[t["id"]]
        actors.append({
            "id": t["id"], "name": t["label"], "currentTier": t["initialTier"],
            "power": model.canonical(source["power"]), "minimumPower": model.canonical(source["power"]),
            "observedFlat": False, "origin": "target",
        })
    baseline_holds = {m["id"] for m in members if config_for(m, p).get("mode") == "hold"}
    worlds = [{
        "members": [{**m} for m in p["region"]["members"]],
        "pool": [{**m} for m in model_ref.get("pool", {}).get("topMembers", [])],
    }]
    actor_ids = {a["id"] for a in actors}
    specials = special.normalize_special_growth(p.get("specialGrowth"), actor_ids)
    by_actor = {a["id"]: a for a in actors}
    for r in specials:
        if r.get("goalTier") is None:
            r["goalTier"] = max(0, by_actor[r["id"]]["currentTier"] - 1)

    env = Env(p, members, actors, own_ids, target_ids, targets, by_id, locked,
              model_ref, current_rates, baseline_holds, worlds, horizon, specials)
    return env


def initial_state(env: Env) -> dict:
    return {
        "month": 0,
        "team": [m["id"] for m in env.members],
        "remaining": [t["id"] for t in env.targets if t["id"] not in env.ownIds],
        "quota": list(env.p.get("current") or BASE_QUOTAS),
        "powers": {a["id"]: a["minimumPower"] for a in env.actors},
        "holds": sorted(env.baselineHolds),
        "retired": [],
        "timeline": [],
        "adjusted": [],
        "switches": 0,
        "holdMonths": 0,
        "usedReserves": [],
        "releaseIds": [],
        "boostIds": [],
        "growthActions": [],
    }
# ---------- 接人 ----------


class HoldSet(set):
    """动作集合，附带资源释放、冲档与成长操作。"""

    def __init__(self, *args):
        super().__init__(*args)
        self.strategy = ""
        self.releaseIds: list[str] = []
        self.boostIds: list[str] = []
        self.growthActions: list[dict] = []
        self.pending: dict[str, int] = {}
        self.released_before: dict[str, str] = {}
        self.balance_before: dict[str, str] = {}
        self.usedReserves: list[str] = []


def _ordered_remaining(remaining: list[str], rates: Rates, order: list[str]) -> list[str]:
    order_index = {mid: i for i, mid in enumerate(order)}

    def cmp(a: str, b: str) -> int:
        x, y = rates.get(a), rates.get(b)
        # 与原站 admit 的排序一致：云游目标先入盟（不占名额），再按调用方顺序/档位。
        c = (0 if x == 4 else 1) - (0 if y == 4 else 1)
        if c:
            return c
        ai, bi = order_index.get(a, -1), order_index.get(b, -1)
        if ai >= 0 and bi >= 0 and ai != bi:
            return ai - bi
        xv = x if isinstance(x, int) else 10
        yv = y if isinstance(y, int) else 10
        if xv != yv:
            return xv - yv
        return (a > b) - (a < b)

    from functools import cmp_to_key
    return sorted(remaining, key=cmp_to_key(cmp))


def admit(env: Env, state: dict, month: int, rates: Rates) -> dict:
    p = env.p
    team = set(state["team"])
    remaining = list(state["remaining"])
    q = list(state["quota"])
    retired_order = list(dict.fromkeys(state.get("retired") or []))
    retired = set(retired_order)
    events: list[dict] = []
    needed = max(0, len(team) + env.reserved_own + len(remaining) - p["capacity"])
    eligible = [
        m for m in env.members
        if m["id"] in team and rates.get(m["id"]) == 4
        and m["id"] not in env.targetIds and m["id"] not in env.locked
        and (not env.specials or not any(r["id"] == m["id"] for r in env.specials))
    ]
    eligible.sort(key=lambda m: (model.power_key(m["power"]) or "", m["id"]))
    for m in eligible:
        if not needed:
            break
        team.discard(m["id"])
        retired.add(m["id"])
        if m["id"] not in retired_order:
            retired_order.append(m["id"])
        events.append({"type": "retire", "id": m["id"], "label": m["name"]})
        needed -= 1

    ordered = _ordered_remaining(remaining, rates, state.get("admissionOrder") or [])
    for mid in ordered:
        if month < env.merge_month and mid in env.peer_ids:
            continue
        if len(team) + env.reserved_own >= p["capacity"]:
            break
        tier = rates.get(mid)
        possible = possible_grades(rates, mid)
        if not isinstance(tier, int) or not possible:
            continue
        counts = env.quota_counts(team, rates)
        if counts is None:
            continue
        need = [0, 0, 0, 0, 0]
        for t in possible:
            need[t] = 1
        if all(t == 4 for t in possible):
            route = {"quota": q, "transfers": []}
        else:
            # When a new member shares a split tie with an incumbent,
            # together they cannot occupy more than that tie's rank slots.
            required = (env.quota_counts(team | {mid}, rates) if len(possible) > 1
                        else [c + n for c, n in zip(counts, need)])
            key = (tuple(counts), tuple(need), tuple(q), tuple(required))
            if key in env.quotaCache:
                route = env.quotaCache[key]
            else:
                route = quota_plan(counts, need, current=q, base=p.get("baseQuotas"), required=required)
                env.quotaCache[key] = route
        if not route:
            continue
        for t in route["transfers"]:
            events.append({"type": "quota", **t})
        q[:] = route["quota"]
        team.add(mid)
        remaining.remove(mid)
        target = next((t for t in env.targets if t["id"] == mid), None)
        events.append({
            "type": "arrival", "id": mid,
            "label": target["label"] if target else mid,
            "tier": tier, "tiers": possible,
            "initialTier": target["initialTier"] if target else tier,
            "hypothetical": bool(target and target.get("hypothetical")),
        })

    # A child action decides whether its parent settlement should pay out.
    # Never mutate the common parent timeline shared by other search branches.
    timeline = list(state["timeline"])
    prior_release = state.get("releasedBefore")
    if prior_release:
        timeline[-1] = {**timeline[-1], "reserveReleases": prior_release}
    if timeline and state.get("balanceBefore"):
        timeline[-1] = {**timeline[-1], "reserveBalance": state["balanceBefore"]}
    pending = state.get("pendingGrowth", {})
    final_release = {}
    if not remaining and pending:
        pending, final_release = reserve.settle(pending, team, set(), env.release_percent(month))
    return {
        **state,
        "pendingGrowth": pending,
        "team": list(team),
        "remaining": remaining,
        "quota": q,
        "retired": retired_order,
        "timeline": timeline + [{
            "month": month,
            "date": env.period_date(month),
            "events": events,
            "holds": list(state.get("holds") or []),
            "powers": dict(state["powers"]),
            **({"reserveReleases": final_release} if final_release else {}),
            **({"reserveBalance": reserve.available(pending, team)} if not remaining and pending else {}),
            "releaseIds": list(state.get("releaseIds") or []),
            "growthActions": list(state.get("growthActions") or []),
            "boostIds": list(state.get("boostIds") or []),
        }],
    }


# ---------- 卡战力动作 ----------


def eligible_hold(env, mid, team, rates, previous_holds, month):
    if month <= env.merge_month and (mid in team or mid in env.targetIds):
        return True  # Either plane may prepare before the merge-day regrade.
    # Reaching 云游 allows entry; it need not end a hold already in progress.
    return rates.get(mid) != 4 or (bool(env.p["cohorts"].get("reserveRecoveryPercent"))
                                   and mid in team and mid in previous_holds)


def action_sets(env: Env, state: dict, start_rates: Rates, month: int,
                suggest: bool = False, only_advance: bool = False) -> dict:
    p = env.p
    team = set(state["team"])
    fixed: set[str] = set()
    auto: list[dict] = []
    for m in env.actors:
        if m["id"] not in team and m["id"] not in env.targetIds:
            continue
        c = config_for(m, p)
        if env.specials and special.forced_growth(env.specials, m["id"], month):
            continue
        if c.get("mode") == "hold":
            fixed.add(m["id"])
        elif c.get("mode") == "auto" and m["id"] not in env.locked and eligible_hold(
                env, m["id"], team, start_rates, state.get("holds", []), month):
            auto.append(m)
        elif m["id"] in env.locked and m["id"] in env.baselineHolds:
            fixed.add(m["id"])

    valid = {m["id"] for m in auto}

    def make(ids: Iterable[str]) -> HoldSet:
        return HoldSet([*fixed, *(mid for mid in ids if mid in valid)])

    sets: list[HoldSet] = []

    def add(ids: Iterable[str], strategy: str) -> None:
        s = make(ids)
        s.strategy = strategy
        sets.append(s)

    if not only_advance:
        add([], "grow")
        add(state.get("holds") or [], "continue")
        if state.get("pendingGrowth"):
            add((mid for mid in state["holds"] if mid not in team), "releaseJoined")
        add(env.baselineHolds, "baseline")
        add((m["id"] for m in auto), "holdAll")
        for tier in range(4):
            add((m["id"] for m in auto if start_rates.get(m["id"]) == tier), f"tier{tier}")
            add((m["id"] for m in auto if m["id"] in team and start_rates.get(m["id"]) == tier), f"own{tier}")
            add((m["id"] for m in auto if m["id"] in env.targetIds and start_rates.get(m["id"]) == tier), f"target{tier}")
        for m in auto:
            add([m["id"]], f"single:{m['id']}")
        for mid in state.get("holds") or []:
            add((x for x in (state.get("holds") or []) if x != mid), f"release:{mid}")
        for tier in range(4):
            group = sorted(
                (m for m in auto if m["id"] in team and isinstance(start_rates.get(m["id"]), int)
                 and tier <= start_rates.get(m["id"]) < 4),
                key=lambda m: (model.power_key(m["power"]) or "", m["id"]),
            )
            for k in range(1, len(group) + 1):
                add((m["id"] for m in group[:k]), f"weak{tier}:{k}")
        target_auto = [m["id"] for m in auto if m["id"] in env.targetIds]
        for tier in range(1, 4):
            group = sorted(
                (m for m in auto if m["id"] in team and isinstance(start_rates.get(m["id"]), int)
                 and tier <= start_rates.get(m["id"]) < 4),
                key=lambda m: (model.power_key(m["power"]) or "", m["id"]),
            )
            for k in range(0, len(group) + 1):
                add([*target_auto, *(m["id"] for m in group[:k])], f"weakTargets{tier}:{k}")
        if len(auto) <= 8:
            for mask in range(1, 1 << len(auto)):
                add((m["id"] for i, m in enumerate(auto) if mask & (1 << i)), f"exact{mask}")

    days = env.period_days(month)

    def advance(hold: HoldSet) -> dict[str, str]:
        pending, hold.released_before = reserve.settle(state.get("pendingGrowth", {}), team, hold,
                                                        env.release_percent(month - 1))
        hold.balance_before = reserve.available(pending, team)
        opening = reserve.after(state["powers"], hold.released_before)
        releases = set(hold.releaseIds or [])
        used = set(state.get("usedReserves") or [])
        growth_actions: list[dict] = []
        powers: dict[str, str] = {}
        specials = env.specials
        boosts = set(hold.boostIds or [])
        member_growth = p.get("memberGrowth") or {}
        cohorts = p["cohorts"]
        for m in env.actors:
            c = member_growth.get(m["id"])
            mode = c.get("mode") if c else "auto"
            in_team = m["id"] in team
            if m.get("origin") == "target":
                percent = p.get("targetGrowthOverride")
            elif in_team:
                percent = c.get("percent") if mode == "manual" else p.get("growthOverride")
            else:
                percent = p.get("lineGrowth")
            power = opening.get(m["id"], m["minimumPower"])
            hold_member = (in_team or m["id"] in env.targetIds) and m["id"] in hold
            if specials or releases or boosts:
                x = special.personal_step(
                    rows=specials, member_id=m["id"], month=month,
                    power=power, days=days, hold=hold_member,
                    percent=percent, cohorts=cohorts,
                    releases=releases, used=used, boosts=boosts,
                )
                if x["actions"]:
                    growth_actions.extend(x["actions"])
                powers[m["id"]] = x["power"]
                continue
            nxt = int(step_power(power, days, hold=hold_member, percent=percent,
                                 cohorts=cohorts, member_id=m["id"]))
            if hold_member:
                nxt = cohorts.get("trialCaps", {}).get((month, m["id"]), nxt)
                nxt += int(power) * cohorts.get("holdSlipBps", 0) * days // 300000
            powers[m["id"]] = str(nxt)
        hold.growthActions = growth_actions
        hold.pending = reserve.accrue(p["cohorts"], pending, opening, powers, hold, days)
        hold.usedReserves = list(dict.fromkeys([*used, *releases]))
        return powers

    if only_advance:
        return {"sets": [], "advance": advance}

    # 原站在 suggest=True 时会用 planMonth 的最小费用流加一个提示动作；
    # 这里省略该提示，动作集合/状态转移仍然完整，但搜索本身仍是启发式的（见文档）。

    unique: dict[str, HoldSet] = {}
    choices = special.release_choices(env.specials, set(state.get("usedReserves") or []), month)
    active = list(dict.fromkeys(
        r["id"] for r in env.specials
        if (r["kind"] == "target" and r["month"] == month)
        or (r["kind"] == "rate" and r["month"] <= month < r["month"] + r["duration"])
    ))
    required = [mid for mid in active if any(r["id"] == mid and r.get("required") for r in env.specials)]
    optional = [mid for mid in active if mid not in required]
    boost_choices = [required, [*required, *optional], *([*required, mid] for mid in optional)]
    if len(optional) <= 3:
        for mask in range(1, 1 << len(optional)):
            boost_choices.append([*required, *(mid for i, mid in enumerate(optional) if mask & (1 << i))])
    for base in sets:
        for release_ids in choices:
            for boost_ids in boost_choices:
                s = HoldSet(base)
                for mid in [*release_ids, *boost_ids]:
                    s.discard(mid)
                s.releaseIds = list(release_ids)
                s.boostIds = list(boost_ids)
                s.strategy = base.strategy + ("+resource" if release_ids else "") + ("+boost" if boost_ids else "")
                key = (
                    ",".join(sorted(s)) + "|" + ",".join(sorted(release_ids))
                    + "|" + ",".join(sorted(boost_ids))
                )
                if key not in unique:
                    unique[key] = s
    return {"sets": list(unique.values()), "advance": advance}
# ---------- 状态推进与重放 ----------


def _difference(a: Iterable[str], b: set[str]) -> list[str]:
    return [x for x in a if x not in b]


def advance_state(env: Env, state: dict, hold: HoldSet,
                  advance: Callable[[HoldSet], dict], month: int) -> dict | None:
    try:
        powers = advance(hold)
        rates = env.rates(month, powers)
    except ValueError as error:
        if str(error) != "planner_growth_outside_validated_support":
            raise
        # A late projection may fail even when a shorter schedule is valid.
        # Discard this candidate only; never extrapolate or accept a partial plan.
        remaining = len(state["remaining"])
        if env.growth_limited_remaining is None or remaining < env.growth_limited_remaining:
            env.growth_limited_remaining = remaining
        return None
    team = set(state["team"])
    if count_grades(team, rates) is None:
        return None
    changed = set(state.get("adjusted") or [])
    for m in env.actors:
        if (m["id"] in hold or (m["id"] in env.baselineHolds and m["id"] not in hold)) \
                and (m["id"] in team or m["id"] in env.targetIds):
            changed.add(m["id"])
    for x in hold.growthActions or []:
        changed.add(x["id"])
    switches = len(hold - set(state.get("holds") or [])) + \
        len(set(state.get("holds") or []) - hold)
    return admit(env, {
        **state,
        "month": month,
        "powers": powers,
        "holds": list(hold),
        "strategy": hold.strategy,
        "adjusted": list(changed),
        "switches": state.get("switches", 0) + switches,
        "holdMonths": state.get("holdMonths", 0) + len(hold),
        "usedReserves": hold.usedReserves,
        "pendingGrowth": hold.pending,
        "releasedBefore": hold.released_before,
        "balanceBefore": hold.balance_before,
        "boostIds": hold.boostIds,
        "releaseIds": hold.releaseIds,
        "growthActions": hold.growthActions,
    }, month, rates)


def replay_schedule(env: Env, initial: dict, schedule: dict, finish: int) -> dict | None:
    state = admit(env, initial, 0, env.currentRates)
    if not state["remaining"]:
        return state
    for month in range(1, finish + 1):
        start_rates = env.rates(month - 1, state["powers"])
        team = set(state["team"])
        scheduled = schedule.get(month) or {}
        if isinstance(scheduled, list):
            requested = set(scheduled)
            sched_release: list[str] = []
            sched_boost: list[str] = []
        else:
            requested = set(scheduled.get("holds") or [])
            if scheduled.get("releaseJoined"):
                requested -= team & env.targetIds
            sched_release = list(scheduled.get("releaseIds") or [])
            sched_boost = list(scheduled.get("boostIds") or [])
        hold = HoldSet()
        for m in env.actors:
            eligible = m["id"] in team or m["id"] in env.targetIds
            if not eligible:
                continue
            c = config_for(m, env.p)
            if env.specials and special.forced_growth(env.specials, m["id"], month):
                continue
            if c.get("mode") == "hold" or (m["id"] in env.locked and m["id"] in env.baselineHolds):
                hold.add(m["id"])
            elif c.get("mode") == "auto" and m["id"] not in env.locked \
                    and eligible_hold(env, m["id"], team, start_rates, state["holds"], month) and m["id"] in requested:
                hold.add(m["id"])
        required_reserves = [
            r["id"] for r in env.specials
            if r["kind"] == "reserve" and r.get("required") and r.get("releaseMonth") == month
            and r["id"] not in (state.get("usedReserves") or [])
        ]
        hold.releaseIds = list(dict.fromkeys([*sched_release, *required_reserves]))
        hold.boostIds = list(dict.fromkeys(sched_boost))
        for mid in [*hold.releaseIds, *hold.boostIds]:
            hold.discard(mid)
        actions = action_sets(env, state, start_rates, month, False, True)
        state = advance_state(env, state, hold, actions["advance"], month)
        if state is None:
            return None
        if not state["remaining"]:
            return state
    return None


# ---------- 展示与总结 ----------


def presentation_timeline(env: Env, steps: list[dict]) -> list[dict]:
    team = set(env.ownIds)
    quota = list(env.p.get("current") or BASE_QUOTAS)
    out = []
    for at in steps:
        rates = env.rates(at["month"], at["powers"])
        ratings = {m["id"]: possible_grades(rates, m["id"]) for m in env.actors}
        counts_before = count_grades(team, rates)
        quota_before = quota[:]
        events = []
        for raw in at.get("events") or []:
            e = dict(raw)
            if e["type"] == "retire":
                team.discard(e["id"])
            elif e["type"] == "quota":
                quota[e["from"]] -= 1
                quota[e["to"]] += 1
            elif e["type"] == "arrival":
                counts = env.quota_counts(team, rates)
                e["availableBefore"] = [
                    {"tier": t, "slots": None if t == 4 else max(0, quota[t] - (counts[t] if counts else 0))}
                    for t in (e.get("tiers") or [e["tier"]])
                ]
                team.add(e["id"])
            events.append(e)
        counts_after = count_grades(team, rates)
        previous = next((x for x in steps if x["month"] == at["month"] - 1), None)
        prior_rates = env.rates(previous["month"], previous["powers"]) if previous else rates
        # 回放事件得到本月开始前的队伍：先移除本月到达，再补回本月踢出。
        prior_team = set(team)
        for e in reversed(events):
            if e["type"] == "arrival":
                prior_team.discard(e["id"])
            elif e["type"] == "retire":
                prior_team.add(e["id"])
        prior_counts = count_grades(prior_team, prior_rates)
        cb = env.quota_counts(prior_team, rates) or [0] * 5
        pc = env.quota_counts(prior_team, prior_rates) or cb
        ca = env.quota_counts(team, rates) or [0] * 5
        free_before = [max(0, quota_before[t] - cb[t]) for t in range(4)]
        vacancy_change = [
            free_before[t] - max(0, quota_before[t] - pc[t]) for t in range(4)
        ]
        out.append({
            **at,
            "events": events,
            "ratings": ratings,
            "regionCounts": rates.region_counts or None,
            "previousCounts": prior_counts,
            "freeBefore": free_before,
            "vacancyChange": vacancy_change,
            "countsBefore": counts_before,
            "countsAfter": counts_after,
            "quotaBefore": quota_before,
            "quotaAfter": quota[:],
            "freeAfter": [max(0, quota[t] - ca[t]) for t in range(4)],
            "joinedTotal": sum(1 for t in env.targets if t["id"] in team),
        })
        # 展示顺序固定为当月妖力从高到低，避免 Python set 的随机遍历影响输出。
        out[-1]["holds"] = sorted(
            out[-1].get("holds") or [],
            key=lambda mid: (
                model.power_key((at.get("powers") or {}).get(mid, "0")) or "",
                mid,
            ),
            reverse=True,
        )
    return out


def defer_retirements(env: Env, steps: list[dict]) -> list[dict]:
    """Keep the original witnesses, but use an empty slot only when needed.

    Retain the initial valid fallback if a later grade or transition disallows
    postponement. Only ordinary, unprotected cloud members can be moved.
    """
    if len(steps) < 2:
        return steps
    occupied = len(env.ownIds) + env.reserved_own
    spare, candidates = [], []
    for i, step in enumerate(steps):
        for event in step.get("events", []):
            if event["type"] == "arrival":
                occupied += 1
            elif event["type"] == "retire":
                occupied -= 1
                candidates.append((i, event))
        spare.append(env.p["capacity"] - occupied)
    if not candidates:
        return steps
    moved = [dict(at, events=list(at.get("events", []))) for at in steps]
    rates = [env.rates(at["month"], at["powers"]) for at in steps]
    for start, event in reversed(candidates):
        mid = event["id"]
        if mid in env.locked or mid in env.targetIds:
            continue
        last = start
        for j in range(start + 1, len(steps)):
            # Until it leaves the member must remain unambiguously cloud.
            # Otherwise it may consume a slot used by a transfer or arrival.
            if spare[j-1] <= 0 or possible_grades(rates[j], mid) != [4]:
                break
            last = j
        if last != start:
            moved[start]["events"].remove(event)
            moved[last]["events"].insert(0, event)
            for i in range(start, last):
                spare[i] -= 1
    return moved


def summarize(env: Env, state: dict) -> dict:
    initial_power = {a["id"]: a["minimumPower"] for a in env.actors}
    final_team = sorted(
        state["team"],
        key=lambda mid: (model.power_key(initial_power.get(mid, "0")) or "", mid),
        reverse=True,
    )
    steps = defer_retirements(env, state["timeline"])
    if steps is not state["timeline"]:
        try:
            verify_sequential(env, {"timeline": steps, "finalTeam": final_team})
        except ValueError:
            steps = state["timeline"]
    return {
        "status": "ok",
        "complete": True,
        "expectedTotal": len(env.targets),
        "completedTotal": len(env.targets),
        "month": state["month"],
        "date": env.period_date(state["month"]),
        "targets": env.targets,
        "initiallyPresent": sum(1 for t in env.targets if t["id"] in env.ownIds),
        "adjustments": len(state.get("adjusted") or []),
        "adjustedIds": state.get("adjusted") or [],
        "specialGrowth": env.specials,
        "switches": state.get("switches", 0),
        "holdMonths": state.get("holdMonths", 0),
        "retired": [
            {"id": mid, "name": next((m["name"] for m in env.members if m["id"] == mid), mid)}
            for mid in state.get("retired") or []
        ],
        "timeline": presentation_timeline(env, steps),
        "finalTeam": final_team,
        "pendingGrowth": state.get("pendingGrowth", {}),
        "remaining": [],
        "hypothetical": any(t.get("hypothetical") for t in env.targets),
        "modelReference": True,
    }


# ---------- 独立校验 ----------


def verify_sequential(env: Env, plan: dict) -> dict:
    p = env.p
    team = {m["id"] for m in env.members}
    quota = list(p.get("current") or BASE_QUOTAS)
    powers = {a["id"]: a["minimumPower"] for a in env.actors}
    arrived = {t["id"] for t in env.targets if t["id"] in team}
    used: set[str] = set()

    pending = {}
    steps = plan.get("timeline") or []
    for index, at in enumerate(steps):
        if at["month"] != index:
            raise ValueError("排程月份缺失")
        before = env.period_date(max(0,index-1))
        expected_date = env.period_date(index)
        if at["date"] != expected_date:
            raise ValueError("评级结算时间不一致")
        if at["month"]:
            days = (date.fromisoformat(at["date"]) - date.fromisoformat(before)).days
            held = set(at.get("holds") or [])
            if len(held) != len(at.get("holds") or []):
                raise ValueError("卡增长名单重复")
            releases = set(at.get("releaseIds") or [])
            previous = steps[index - 1]
            start_rates = env.rates(at["month"] - 1, previous["powers"])
            opening = powers.copy()
            if len(releases) != len(at.get("releaseIds") or []) or \
                    any(mid not in {a["id"] for a in env.actors} for mid in releases):
                raise ValueError("资源名单重复或无效")
            for mid in held:
                m = next((a for a in env.actors if a["id"] == mid), None)
                c = config_for(m, p) if m else {}
                if not m or (mid not in team and mid not in env.targetIds) \
                        or special.forced_growth(env.specials, mid, at["month"]) \
                        or mid in releases \
                        or (c.get("mode") != "hold" and
                            (c.get("mode") != "auto" or mid in env.locked or not eligible_hold(
                                env, mid, team, start_rates, previous.get("holds", []), index))):
                    raise ValueError("卡战力安排不符合成员保护或成长选择")
            expected_actions: list[dict] = []
            for m in env.actors:
                c = config_for(m, p)
                in_team = m["id"] in team
                if (in_team or m["id"] in env.targetIds) and c.get("mode") == "hold" \
                        and not special.forced_growth(env.specials, m["id"], at["month"]) \
                        and m["id"] not in releases and m["id"] not in (at.get("boostIds") or []) \
                        and m["id"] not in held:
                    raise ValueError("遗漏了指定卡战力的成员")
                if m.get("origin") == "target":
                    percent = p.get("targetGrowthOverride")
                elif in_team:
                    percent = c.get("percent") if c.get("mode") == "manual" else p.get("growthOverride")
                else:
                    percent = p.get("lineGrowth")
                x = special.personal_step(
                    rows=env.specials, member_id=m["id"], month=at["month"],
                    power=powers[m["id"]], days=days,
                    hold=(in_team or m["id"] in env.targetIds) and m["id"] in held,
                    percent=percent, cohorts=p["cohorts"], releases=releases, used=used,
                    boosts=set(at.get("boostIds") or []),
                )
                if x["power"] != at["powers"].get(m["id"]) or int(x["power"]) < int(powers[m["id"]]):
                    raise ValueError("卡住期间、特殊成长或恢复后的妖力衔接不一致")
                powers[m["id"]] = x["power"]
                expected_actions.extend(x["actions"])
            if expected_actions != (at.get("growthActions") or []):
                raise ValueError("特殊成长操作与妖力结果不一致")
            pending = reserve.accrue(p["cohorts"], pending, opening, powers, held, days)
            for mid in releases:
                used.add(mid)
        else:
            if any(at["powers"].get(m["id"]) != powers[m["id"]] for m in env.actors):
                raise ValueError("当前妖力基准被改动")

        rates = env.rates(at["month"], powers)
        for e in at.get("events") or []:
            if not isinstance(e, dict) or e.get("type") not in {"retire", "quota", "arrival"}:
                raise ValueError("排程含未知操作，不能通过独立回放")
            if e["type"] == "retire":
                member = next((m for m in env.members if m["id"] == e["id"]), None)
                if not member or e["id"] not in team \
                        or rates.get(e["id"]) != 4 or e["id"] in env.locked \
                        or e["id"] in env.targetIds \
                        or any(r["id"] == e["id"] for r in env.specials):
                    raise ValueError("腾位人选不满足云游/保护规则")
                team.discard(e["id"])
            elif e["type"] == "quota":
                if any(type(e.get(k)) is not int or not 0 <= e[k] <= 3 for k in ("from", "to")) \
                        or type(e.get("count")) is not int or e["count"] != 1:
                    raise ValueError("名额移动参数无效")
                counts = env.quota_counts(team, rates)
                if not counts or quota[e["from"]] <= counts[e["from"]] or e["from"] == e["to"] \
                        or (e["to"] < e["from"] and quota[e["to"]] >= p.get("baseQuotas", BASE_QUOTAS)[e["to"]]):
                    raise ValueError("名额移动不可执行")
                quota[e["from"]] -= 1
                quota[e["to"]] += 1
                a = b = 0
                for i in range(4):
                    a += quota[i]
                    b += p.get("baseQuotas", BASE_QUOTAS)[i]
                    if a > b:
                        raise ValueError("名额超过原始预算")
            elif e["type"] == "arrival":
                if at["month"] < env.merge_month and e["id"] in env.peer_ids:
                    raise ValueError("对面成员不能在合区前入盟")
                tier = rates.get(e["id"])
                options = possible_grades(rates, e["id"])
                counts = env.quota_counts(team | {e["id"]}, rates)
                if e["id"] not in env.targetIds or e["id"] in arrived or e["id"] in team \
                        or tier != e["tier"] or e.get("tiers", options) != options or len(team) + env.reserved_own >= p["capacity"] \
                        or any(t != 4 and (not counts or quota[t] < counts[t]) for t in options):
                    raise ValueError("目标入盟的等级、名额或人数条件不满足")
                team.add(e["id"])
                arrived.add(e["id"])
        next_holds = set(steps[index+1].get("holds", [])) if index+1 < len(steps) else set()
        pending, paid = reserve.settle(pending, team, next_holds, env.release_percent(index))
        if at.get("reserveReleases", {}) != paid or at.get("reserveBalance", {}) != reserve.available(pending, team):
            raise ValueError("储备释放日期、人员或金额与卡增长记录不一致")
        powers = reserve.after(powers, paid)

    # A shrinking roster may start above its target. Each arrival already
    # requires a free seat, so only retirements can change an oversized team.
    if len(team) + env.reserved_own > p["capacity"]:
        raise ValueError("妖盟总人数超限")
    if not special.special_use_meets_goals(
        env.specials, plan.get("timeline") or [],
        lambda at, mid: possible_grades(env.rates(at["month"], at["powers"]), mid),
    ):
        raise ValueError("已启用的特别成长没有达到所选评级，不能当作有效冲档")
    if any(t["id"] not in team for t in env.targets) or len(arrived) != len(env.targets):
        raise ValueError("目标人物未完整进盟，不能算完成")
    final = plan.get("finalTeam") or []
    if len(final) != len(team) or any(mid not in team for mid in final) or len(set(final)) != len(team):
        raise ValueError("最终名册与逐月安排不一致")
    return {
        "allTargetsPresent": True,
        "powersNeverDecrease": True,
        "monthlyTransitionsChecked": True,
        "admissionsAndSlotsChecked": True,
        "memberChoicesChecked": True,
    }
