"""联合搜索：portfolio 播种 + 束搜索 + 事后简化。

对应原站点 `search-v8.mjs`。搜索不是严格全局最优：它先保证找到可行解，
再用目标函数字典序比较；只有部分场景能证明“最早月份”。
"""

from __future__ import annotations

import math
import time
from datetime import date
from functools import cmp_to_key
from typing import Any, Callable

from . import growth, model, special
from .objective import compare_objective, objective
from .planner import (
    BASE_QUOTAS, Env, HoldSet, action_sets, admit, advance_state, config_for,
    count_grades, initial_state, prepare, replay_schedule,
    summarize, verify_sequential,
)


def _key(ids) -> str:
    return ",".join(sorted(ids))


def active_boosts(env: Env, month: int) -> list[str]:
    return list(dict.fromkeys(
        r["id"] for r in env.specials
        if (r["kind"] == "target" and r["month"] == month)
        or (r["kind"] == "rate" and r["month"] <= month < r["month"] + r["duration"])
    ))


def schedule_from(state: dict) -> dict:
    return {
        at["month"]: {
            "holds": list(at.get("holds") or []),
            "releaseIds": list(at.get("releaseIds") or []),
            "boostIds": list(at.get("boostIds") or []),
        }
        for at in state["timeline"] if at.get("month")
    }


def _weak_cmp(a: dict, b: dict) -> int:
    x, y = model.power_key(a.get("power")) or "", model.power_key(b.get("power")) or ""
    if x != y:
        return (x > y) - (x < y)
    return (a["id"] > b["id"]) - (a["id"] < b["id"])


def _obj_cmp(env: Env) -> Callable[[dict, dict], int]:
    def cmp(a: dict, b: dict) -> int:
        return compare_objective(a, b, env)
    return cmp


def _rate_key(env: Env, at: dict) -> tuple:
    return (at["month"], tuple(str(at["powers"].get(a["id"], "")) for a in env.actors))


def certify_earliest(env: Env, plan: dict) -> dict | None:
    """保守的最早月份证明：只证明“提前接齐不可能”。

    对应原站 `earliest-bound.mjs`。它放宽了真实规则（允许所有演员在任何月份
    都低速成长），因此若某目标在这个更大的可行集里仍被名额卡住，现实里也
    不可能更早接齐。它不证明卡人数最优，也不替代逐月回放校验。
    """
    if env.p.get("_localPolicy") is not None:
        return None  # Legacy proof assumptions do not establish local-policy optimality.
    if plan.get("month") == 1:
        return {"proved": True, "kind": "first-settlement"}
    p = env.p
    initial_quota = p.get("current") or BASE_QUOTAS
    if (
        not plan.get("complete")
        or plan.get("month", 0) > 9
        or env.specials
        or initial_quota[0] != 2
        or initial_quota[1] != 3
        or any(p.get(k) is not None for k in ("growthOverride", "lineGrowth", "targetGrowthOverride"))
        or any((cfg or {}).get("mode") == "manual" for cfg in (p.get("memberGrowth") or {}).values())
    ):
        return None

    permanent = {m["id"] for m in env.members if m["currentTier"] < 4}
    current_peak = sum(1 for m in env.members if m["currentTier"] == 1)
    current_sup = sum(1 for m in env.members if m["id"] in permanent and m["currentTier"] == 0)
    blocked = {
        t["id"] for t in env.targets
        if t["id"] not in env.ownIds and t["initialTier"] == 1
        and current_peak >= 3 and current_sup >= 2
    }
    if not blocked:
        return None

    values = {a["id"]: {int(a["power"])} for a in env.actors}
    checks: list[dict] = []
    previous = p["overview"]["date"]

    for month in range(1, plan["month"]):
        at_date = env.period_date(month)
        days = (date.fromisoformat(at_date) - date.fromisoformat(previous)).days
        ranges: dict[str, tuple[int, int]] = {}
        for actor in env.actors:
            options: set[int] = set()
            for power in values[actor["id"]]:
                options.add(int(env.ops["stepPower"](str(power), days, cohorts=p["cohorts"])))
                options.add(int(env.ops["stepPower"](str(power), days, hold=True, cohorts=p["cohorts"])))
            values[actor["id"]] = options
            ranges[actor["id"]] = (min(options), max(options))
        previous = at_date

        low_powers = {mid: str(r[0]) for mid, r in ranges.items()}
        high_powers = {mid: str(r[1]) for mid, r in ranges.items()}
        min_line = env.rates(month, low_powers).pool_line.get("point")
        max_line = env.rates(month, high_powers).pool_line.get("point")
        if min_line is None or max_line is None:
            return None
        lower, upper = int(min_line), int(max_line)
        population = [
            {
                "id": m["id"],
                "range": ranges.get(m["id"], (int(m["power"]), int(m["power"]))),
            }
            for m in env.worlds[month]["members"] if m.get("power") is not None
        ]
        # Bound the guaranteed end of the peak tier, not a fixed top 13.
        minimum_sup = sum(m["range"][0] > upper for m in population)
        peak_end = minimum_sup + model.peak_slots(minimum_sup)
        if len(population) < peak_end:
            return None

        minimum_own_sup = sum(
            1 for m in env.members
            if m["id"] in permanent and ranges[m["id"]][0] > upper
        )
        # 原实现故意用全部本盟成员（包括云游）估算上界，使证明更保守。
        maximum_own_sup = sum(
            1 for m in env.members if ranges[m["id"]][1] >= lower
        )
        favorable = sorted(
            (
                {
                    "id": m["id"],
                    "own": m["id"] in permanent,
                    "power": m["range"][0] if m["id"] in permanent else m["range"][1],
                }
                for m in population
            ),
            key=lambda m: (-m["power"], 1 if m["own"] else 0),
        )
        own_peak_lower_bound = sum(1 for m in favorable[:peak_end] if m["own"]) - maximum_own_sup
        targets: list[dict] = []
        for mid in sorted(blocked):
            low, high = ranges[mid]
            worst_rank = 1 + sum(
                1 for m in population
                if m["id"] != mid and m["range"][1] >= low
            )
            if (
                minimum_own_sup < 2
                or own_peak_lower_bound < 3
                or high >= lower
                or worst_rank > peak_end
            ):
                blocked.discard(mid)
            else:
                targets.append({"id": mid, "worstRank": worst_rank, "maximumPower": str(high)})
        checks.append({
            "month": month,
            "date": at_date,
            "minimumOwnSup": minimum_own_sup,
            "maximumOwnSup": maximum_own_sup,
            "ownPeakLowerBound": own_peak_lower_bound,
            "blockedTargets": targets,
        })
        if not blocked:
            return None

    return {
        "proved": True,
        "kind": "peak-vacancy-envelope-v1",
        "blockedBeforeFinish": sorted(blocked),
        "checks": checks,
        "scope": "same saved inputs and default growth; holder count not proved",
    }


def solve_joint(env: Env, budget_ms: int = 10000, on_progress: Callable[[dict], None] | None = None) -> dict:
    on_progress = on_progress or (lambda info: None)
    start = time.perf_counter()
    deadline = start + budget_ms / 1000.0

    def now() -> float:
        return time.perf_counter()

    initial = initial_state(env)
    goal = len(initial["remaining"])

    # Retirement is allowed once a member is 云游 in that settlement month.
    # A member who is not 云游 today can become 云游 after months of holding,
    # so the precheck may only reject when even every unprotected ordinary
    # member retiring could not make room.
    potential_retire = sum(
        1 for m in env.members
        if m["id"] not in env.locked
        and m["id"] not in env.targetIds
        and not any(r["id"] == m["id"] for r in env.specials)
    )
    retained = len(initial["team"]) + env.reserved_own - potential_retire
    required = retained + len(initial["remaining"])
    capacity = env.p["capacity"]
    if required > capacity:
        maximum = max(0, capacity - retained)
        return {
            "status": "infeasible", "complete": False,
            "reason": (f"还差 {required - capacity} 个位置。当前容量最多招募 {maximum} 人，"
                       f"接齐所选成员至少需要 {required} 个位置。"),
        }

    first = admit(env, initial, 0, env.currentRates)
    if not first["remaining"]:
        plan = summarize(env, first)
        cost = objective(first, env)
        plan.update({
            "holderCount": cost["holders"],
            "heldIds": cost["heldIds"],
            "holdStrength": str(cost["heldPower"]),
            "holdPersonDays": cost["personDays"],
            "verification": verify_sequential(env, plan),
            "optimality": {
                "earliestMonthProven": True, "holdersProven": True,
                "reason": "already_admissible",
            },
        })
        return plan

    preflight = special.preflight_special_growth(env)
    if not preflight.get("ok"):
        return {
            "status": "special_unreachable", "complete": False,
            "preflight": preflight,
            "reason": "有特别成长安排达不到所选评级，请先调整或忽略这些安排。",
        }

    best: dict | None = None
    optimal_found = False
    checked = 0
    frontier: list[dict] = []
    answers: list[dict] = []
    by_month: dict[int, dict] = {}
    without_sup: dict | None = None
    last_notice = 0.0
    rate_cache: dict[tuple, Any] = {}

    def rates_at(at: dict):
        key = _rate_key(env, at)
        if key not in rate_cache:
            rate_cache[key] = env.rates(at["month"], at["powers"])
        return rate_cache[key]

    def valid_specials(s: dict) -> bool:
        return special.special_use_meets_goals(
            env.specials, s["timeline"],
            lambda at, mid: (rates_at(at).possibilities.get(mid) or [rates_at(at).get(mid)]),
        )

    def accept(s: dict | None) -> bool:
        nonlocal best, without_sup, last_notice, checked, optimal_found
        if not s or s["remaining"] or not valid_specials(s):
            return False
        checked += 1
        old = by_month.get(s["month"])
        if old is None or compare_objective(s, old, env) < 0:
            by_month[s["month"]] = s
        held = objective(s, env)["heldIds"]
        no_sup = not any(
            mid in env.ownIds and next((a for a in env.actors if a["id"] == mid), {}).get("currentTier") == 0
            for mid in held
        )
        if no_sup and (without_sup is None or compare_objective(s, without_sup, env) < 0):
            without_sup = s
        if len(answers) < 30:
            answers.append(s)
        if best is None or compare_objective(s, best, env) < 0:
            best = s
            m = objective(s, env)
            # Month 0 was already tried by the immediate admit. A month-1 plan
            # with no holds is optimal on month and all holder metrics.
            if s["month"] == 1 and m["holders"] == 0:
                optimal_found = True
            t = now()
            if t - last_notice > 0.1:
                on_progress({
                    "phase": "improving", "month": s["month"], "holders": m["holders"],
                    "message": f"已找到第{s['month']}次评级接齐、{m['holders']}人低速成长的安排，继续比较…",
                })
                last_notice = t
            return True
        return False

    def replay(schedule: dict, finish: int, order: list[str] | None = None) -> dict | None:
        nonlocal checked
        if now() > deadline:
            return None
        checked += 1
        start_state = {**initial, "admissionOrder": order} if order else initial
        return replay_schedule(env, start_state, schedule, finish)

    # ---------- 1. 多样化整表回放（portfolio） ----------
    own = [
        m for m in env.members
        if config_for(m, env.p).get("mode", "auto") == "auto" and m["id"] not in env.locked
    ]
    targets = [t["id"] for t in env.targets if t["id"] not in env.ownIds]
    weak = cmp_to_key(_weak_cmp)

    target_sets: list[list[str]] = [[], targets, *[[mid] for mid in targets]]
    if len(targets) <= 3:
        for mask in range(1 << len(targets)):
            target_sets.append([mid for i, mid in enumerate(targets) if mask & (1 << i)])
    sup = [m for m in own if m["currentTier"] == 0]
    sup_sets: list[list[str]] = [[], [m["id"] for m in sup], *[[m["id"]] for m in sup]]
    if len(sup) <= 3:
        for mask in range(1 << len(sup)):
            sup_sets.append([m["id"] for i, m in enumerate(sup) if mask & (1 << i)])

    def patterns():
        # Generate on demand: most combinations will never fit the time budget.
        yield from target_sets
        for mask in (28, 30, 31, 12, 14, 15, 24, 16, 3, 2, 1, 4, 8):
            for ts in target_sets:
                yield [*ts, *(m["id"] for m in own if mask & (1 << m["currentTier"]))]
        groups = [sorted([m for m in own if m["currentTier"] >= tier], key=weak) for tier in range(4)]
        for ts in target_sets:
            for group in groups:
                for k in range(1, len(group) + 1):
                    yield [*ts, *(m["id"] for m in group[:k])]
            for mask in range(1, 32):
                yield [*ts, *(m["id"] for m in own if mask & (1 << m["currentTier"]))]
        non_sup = groups[1]
        for ts in target_sets:
            for ss in sup_sets:
                for k in range(len(non_sup) + 1):
                    yield [*ts, *ss, *(m["id"] for m in non_sup[:k])]

    orders: list[list[str]] = []
    for o in [targets, list(reversed(targets)),
              *[[mid, *(x for x in targets if x != mid)] for mid in targets]]:
        if o not in orders:
            orders.append(o)

    # A merge in the last selectable month must still leave time to stagger
    # admissions. Keep the ordinary search window and the same time budget.
    search_end = min(env.horizon, max(12, env.merge_month + 3))
    portfolio_end = start + budget_ms * 0.32 / 1000.0

    def trials():
        # For big rosters, don't spend the whole first pass permuting one
        # natural-growth plan before trying any coordinated holds.
        seeds = set()
        if len(targets) > 3:
            ranked = sorted(targets, key=lambda mid: int(env.byId[mid]["power"]), reverse=True)
            for group in ([], targets, [*targets, *(m["id"] for m in own)],
                          ranked[:len(ranked)//2], ranked[len(ranked)//2:]):
                ids = list(dict.fromkeys([*env.baselineHolds, *group]))
                key = _key(ids)
                if key not in seeds:
                    seeds.add(key)
                    yield ids, orders[:1]
        seen = set()
        for group in patterns():
            if now() > portfolio_end:
                return
            ids = list(dict.fromkeys([*env.baselineHolds, *group]))
            key = _key(ids)
            if key not in seen:
                seen.add(key)
                yield ids, orders[1:] if key in seeds else orders

    for boost in (False, True):
        if optimal_found:
            break
        if boost and not env.specials:
            continue
        for ids, trial_orders in trials():
            if optimal_found or now() > portfolio_end:
                break
            horizon = best["month"] if best else search_end
            schedule = {
                m: {
                    "holds": list(ids),
                    "releaseIds": [],
                    "boostIds": active_boosts(env, m) if boost else [],
                }
                for m in range(1, horizon + 1)
            }
            # Compare both policies before spending the budget on order variants.
            variants = [schedule]
            if env.p["cohorts"].get("reserveRecoveryPercent") and env.targetIds.intersection(ids):
                variants.append({m: {**s, "releaseJoined": True} for m, s in schedule.items()})
            for order in trial_orders:
                if optimal_found or now() > portfolio_end:
                    break
                for variant in variants:
                    if optimal_found:
                        break
                    accept(replay(variant, horizon, order))
        if optimal_found or now() > portfolio_end:
            break

    # ---------- 2. 束搜索 ----------
    # 键用 id(state) 时不能只缓存分数：Python 可能回收状态并复用 id。
    # 同时保留状态对象引用，确认命中的是同一个对象（对应原站的 WeakMap）。
    heuristic_cache: dict[int, tuple[dict, float]] = {}

    def heuristic(s: dict) -> float:
        key = id(s)
        cached = heuristic_cache.get(key)
        if cached is not None and cached[0] is s:
            return cached[1]
        rates = env.rates(s["month"], s["powers"])
        counts = env.quota_counts(set(s["team"]), rates)
        pressure = 0
        for mid in s["remaining"]:
            t = rates.get(mid)
            if t == 4:
                continue
            if isinstance(t, int) and 0 <= t < 4:
                pressure += max(0, (counts[t] if counts else 100) - s["quota"][t] + 1)
            else:
                pressure += 100
        o = objective(s, env)
        value = len(s["remaining"]) * 1000 + pressure * 8 + o["holders"] * 0.2 + o["personDays"] * 0.0001
        heuristic_cache[key] = (s, value)
        return value

    trim_objective_cache: dict[int, tuple[dict, tuple]] = {}

    def trim(nodes: list[dict], width: int) -> list[dict]:
        def sort_key(s: dict) -> tuple:
            key = id(s)
            cached = trim_objective_cache.get(key)
            if cached is not None and cached[0] is s:
                return cached[1]
            o = objective(s, env)
            value = (heuristic(s), o["month"], o["holders"], o["heldPower"],
                     o["exposure"], o["personDays"], o["switches"])
            trim_objective_cache[key] = (s, value)
            return value

        nodes.sort(key=sort_key)
        selected: list[dict] = []
        seen: set[tuple] = set()

        def add_state(s: dict) -> None:
            k = (
                tuple(sorted(s["remaining"])), tuple(s["quota"]), tuple(sorted(s["holds"])),
                tuple(s.get("usedReserves") or []), tuple(str(v) for v in s["powers"].values()),
                tuple(sorted(s.get("pendingGrowth", {}).items())),
            )
            if k not in seen:
                seen.add(k)
                selected.append(s)

        for s in nodes[: width * 2]:
            add_state(s)
        heuristic_cache.clear()  # 只在本次 trim 内复用，避免长期持有状态
        trim_objective_cache.clear()
        return selected[:width]

    beam = [admit(env, {**initial, "admissionOrder": order}, 0, env.currentRates) for order in orders]
    beam_end = start + budget_ms * 0.70 / 1000.0
    max_month = best["month"] if best else search_end
    for month in range(1, max_month + 1):
        if optimal_found or now() >= beam_end:
            break
        on_progress({"phase": "searching", "month": month,
                     "message": f"正在比较第{month}次评级的整批接人安排…"})
        next_states: list[dict] = []
        for i, state in enumerate(beam):
            if optimal_found or now() >= beam_end:
                break
            rates = env.rates(month - 1, state["powers"])
            actions = action_sets(env, state, rates, month, i < 2)
            for holds in actions["sets"]:
                if optimal_found or now() > beam_end:
                    break
                checked += 1
                node = advance_state(env, state, holds, actions["advance"], month)
                if not node:
                    continue
                if node["remaining"]:
                    next_states.append(node)
                else:
                    accept(node)
        if optimal_found or not next_states:
            break
        beam = trim(next_states, 28)
        frontier = beam

    # ---------- 3. 反事实简化 ----------
    refinement_seeds = sorted(answers, key=cmp_to_key(_obj_cmp(env)))
    refinement_seeds = [s for s in refinement_seeds if best and s["month"] == best["month"]][:5]
    if best is not None and not any(s is best for s in refinement_seeds):
        refinement_seeds.insert(0, best)

    def improve(seed: dict) -> dict:
        nonlocal best
        current = seed
        schedule = schedule_from(seed)

        def try_schedule(trial: dict) -> bool:
            nonlocal current, schedule
            s = replay(trial, current["month"], current.get("admissionOrder"))
            if s and not s["remaining"] and valid_specials(s) and compare_objective(s, current, env) < 0:
                current = s
                schedule = schedule_from(s)
                accept(s)
                return True
            return False

        def removable() -> list[str]:
            held = objective(current, env)["heldIds"]
            values = [
                mid for mid in held
                if config_for(next(a for a in env.actors if a["id"] == mid), env.p).get("mode", "auto") == "auto"
                and mid not in env.locked
            ]

            def cmp(a: str, b: str) -> int:
                pa = model.power_key(next(m for m in env.actors if m["id"] == a)["power"]) or ""
                pb = model.power_key(next(m for m in env.actors if m["id"] == b)["power"]) or ""
                if pa != pb:
                    return -1 if pa > pb else 1
                return (a > b) - (a < b)

            return sorted(values, key=cmp_to_key(cmp))

        def remove(ids) -> dict:
            remove_set = set(ids)
            return {
                m: {**s, "holds": [x for x in s["holds"] if x not in remove_set]}
                for m, s in schedule.items()
            }

        # 先让所有至尊正常成长，再按妖力从强到弱移除
        try_schedule(remove([
            mid for mid in removable()
            if mid in env.ownIds
            and next(a for a in env.actors if a["id"] == mid)["currentTier"] == 0
        ]))
        for _round in range(2):
            if now() >= deadline:
                break
            values = removable()
            size = max(1, math.ceil(len(values) / 2))
            while size >= 1 and now() < deadline:
                for k in range(0, len(values), size):
                    if now() >= deadline:
                        break
                    try_schedule(remove(values[k:k + size]))
                size //= 2
            for mid in removable():
                if now() > deadline:
                    break
                for cut in range(1, current["month"] + 1):
                    if now() >= deadline:
                        break
                    late = {
                        m: {**s, "holds": ([x for x in s["holds"] if x != mid] if m <= cut else list(s["holds"]))}
                        for m, s in schedule.items()
                    }
                    try_schedule(late)
                    early = {
                        m: {**s, "holds": ([x for x in s["holds"] if x != mid] if m >= cut else list(s["holds"]))}
                        for m, s in schedule.items()
                    }
                    try_schedule(early)
        # 同月份、同卡人数：尝试用更弱的未卡成员替换更强的卡人
        for old in removable():
            if now() >= deadline:
                break
            old_power = model.power_key(next(a for a in env.actors if a["id"] == old)["power"]) or ""
            held = set(objective(current, env)["heldIds"])
            candidates = [
                a for a in own
                if a["id"] not in held and (model.power_key(a["power"]) or "") < old_power
            ]
            candidates.sort(key=cmp_to_key(_weak_cmp))
            for replacement in candidates[:8]:
                if now() >= deadline:
                    break
                trial = {
                    m: {**s, "holds": [replacement["id"] if x == old else x for x in s["holds"]]}
                    for m, s in schedule.items()
                }
                try_schedule(trial)
        return current

    for seed in refinement_seeds:
        if optimal_found or now() >= deadline:
            break
        improve(seed)

    if best is None:
        missing = env.growth_limited_remaining
        reason = "还没找到能接齐整批目标的安排。可调整人数或成长预期后再试。"
        if missing is not None:
            progress = f"这些方案中最多排入了 {goal - missing}/{goal} 人。" if missing < goal else ""
            reason = f"部分方案的远期战力超出模型预测范围。{progress}尚未找到接齐全部成员的方案，建议分批规划。"
        return {
            "status": "limited" if missing is None and now() >= deadline else "incomplete",
            "complete": False,
            "reason": reason,
            "checked": checked,
            "runtimeMs": round((now() - start) * 1000),
        }

    plan = summarize(env, best)
    cost = objective(best, env)
    plan["holderCount"] = cost["holders"]
    plan["heldIds"] = cost["heldIds"]
    plan["holdStrength"] = str(cost["heldPower"])
    plan["holdPersonDays"] = cost["personDays"]
    plan["specialPreflight"] = preflight
    plan["verification"] = verify_sequential(env, plan)
    plan["checked"] = checked
    plan["runtimeMs"] = round((now() - start) * 1000)
    certificate = certify_earliest(env, plan)
    if certificate and certificate.get("proved"):
        # 原站把它放在顶层；这里同时保留在 optimality 里，方便消费。
        plan["earliestProof"] = certificate
    plan["optimality"] = {
        "earliestMonthProven": bool(certificate and certificate.get("proved")),
        "holdersProven": False,
        "searchComplete": False,
        "bestFound": True,
        "earliestProof": certificate,
    }

    alternatives: list[dict] = []

    def make_alternative(state: dict | None, label: str) -> None:
        if state is None or state is best:
            return
        alt = summarize(env, state)
        metric = objective(state, env)
        alt["holderCount"] = metric["holders"]
        alt["heldIds"] = metric["heldIds"]
        alt["holdStrength"] = str(metric["heldPower"])
        alt["holdPersonDays"] = metric["personDays"]
        alt["verification"] = verify_sequential(env, alt)
        alt["choiceLabel"] = label
        alt["optimality"] = {"bestFound": True, "searchComplete": False}
        alternatives.append(alt)

    if without_sup is not None and without_sup["month"] <= best["month"] + 2:
        make_alternative(without_sup, "不安排至尊低速成长")
    fewer = sorted(
        [s for s in by_month.values()
         if s["month"] > best["month"] and s["month"] <= best["month"] + 1
         and objective(s, env)["holders"] < cost["holders"]],
        key=cmp_to_key(_obj_cmp(env)),
    )
    if fewer and fewer[0] is not without_sup:
        make_alternative(fewer[0], "多等一期、少卡人")
    lighter = sorted(
        [s for s in answers
         if s["month"] > best["month"] and objective(s, env)["holders"] < cost["holders"]],
        key=cmp_to_key(lambda a, b: (
            (objective(a, env)["holders"] > objective(b, env)["holders"]) -
            (objective(a, env)["holders"] < objective(b, env)["holders"])
            or compare_objective(a, b, env)
        )),
    )
    if lighter:
        candidate = lighter[0]
        if not any(a["month"] == candidate["month"] and a["holderCount"] == objective(candidate, env)["holders"]
                   for a in alternatives):
            make_alternative(candidate, "少卡人，但要多等")
    plan["alternativePlans"] = alternatives
    return plan


def plan_sequential(input_p: dict, budget_ms: int = 10000,
                    on_progress: Callable[[dict], None] | None = None) -> dict:
    env = prepare(input_p)
    env.ops = {
        "admit": admit,
        "actionSets": action_sets,
        "advanceState": advance_state,
        "replaySchedule": replay_schedule,
        "summarize": summarize,
        "countGrades": count_grades,
        "verifySequential": verify_sequential,
        "stepPower": growth.step_power,
    }
    return solve_joint(env, budget_ms=budget_ms, on_progress=on_progress)
