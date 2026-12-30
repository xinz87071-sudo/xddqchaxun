"""Sensitivity replay for site plans, kept separate from the approved baseline."""
from bisect import bisect_left, bisect_right
from copy import deepcopy
from datetime import date

from .planner import prepare, verify_sequential
from .growth import step_power
from . import reserve


def replay(p, plan, **changes):
    """Keep every action and settlement fixed; reprice all actors and competitors."""
    case = deepcopy(p)
    case['cohorts'].update(changes)
    env = prepare(case)
    powers = {m['id']: m['minimumPower'] for m in env.actors}
    previous = date.fromisoformat(p['overview']['date'])
    steps = []
    team, pending = set(env.ownIds), {}
    for index, step in enumerate(plan['timeline']):
        day = date.fromisoformat(step['date'])
        days = (day - previous).days
        if step['month']:
            held = set(step['holds'])
            opening = powers.copy()
            for mid, power in opening.items():
                if mid in held:
                    value = int(case['cohorts']['_localPolicy'].hold(power, days))
                    value = changes.get('trialCaps', {}).get((step['month'], mid), value)
                    value += int(power) * changes.get('holdSlipBps', 0) * days // 300000
                    powers[mid] = str(value)
                else:
                    powers[mid] = step_power(power, days, cohorts=case['cohorts'], member_id=mid)
            pending = reserve.accrue(case['cohorts'], pending, opening, powers, held, days)
        for event in step['events']:
            if event['type'] == 'arrival':
                team.add(event['id'])
            elif event['type'] == 'retire':
                team.discard(event['id'])
        following = plan['timeline'][index+1] if index+1 < len(plan['timeline']) else None
        pending, paid = reserve.settle(pending, team, set(following['holds']) if following else set(),
                                       env.release_percent(index))
        steps.append({**step, 'powers': powers.copy(), 'reserveReleases': paid, 'reserveBalance': reserve.available(pending, team)})
        powers = reserve.after(powers, paid)
        previous = day
    verify_sequential(env, {**plan, 'timeline': steps})


def trial(p, plan, **changes):
    try:
        replay(p, plan, **changes)
        return 'passed'
    except ValueError as error:
        if str(error).startswith('planner_'):
            return 'unsupported'
        return 'changed'


def assess(p, plan, members, env):
    policy = p['cohorts']['_localPolicy']
    hints = {m['id']: m['growthBps'] for m in members if 'growthBps' in m}
    previous = {m['id']: m['minimumPower'] for m in env.actors}
    prior_day = date.fromisoformat(p['overview']['date'])
    limits, near, proposals = [], {}, {}
    departed = set()
    for at in plan['timeline']:
        if not at['month']:
            departed.update(e['id'] for e in at['events'] if e['type'] == 'retire')
            continue
        month = at['month']
        env.ensure_world(month)
        powers = at['powers']
        pools = [(sorted(int(m['power']) for m in group), prefixes)
                 for group, prefixes in env.rank_groups(month, powers)]
        def ranking(mid):
            return pools[1 if len(pools) > 1 and mid in env.peer_ids else 0]
        rates = env.rates(month, powers)
        for mid, value in powers.items():
            if mid in departed or mid in near:
                continue
            population, prefixes = ranking(mid)
            boundaries = [v for v in prefixes if 0 < v < len(population)]
            start = len(population) - bisect_right(population, int(value)) + 1
            end = len(population) - bisect_left(population, int(value))
            if any(start <= n + 2 and end >= n - 1 for n in boundaries):
                near[mid] = dict(id=mid, month=month, low=start, high=end)
        departed.update(e['id'] for e in at['events'] if e['type'] == 'retire')
        day = date.fromisoformat(at['date'])
        for mid in at['holds']:
            planned = int(powers[mid])
            tier = rates.get(mid)
            ceiling = planned
            if tier and len(rates.possibilities[mid]) == 1:
                population, prefixes = ranking(mid)
                prefix = prefixes[tier - 1]
                boundary = population[-prefix] if 0 < prefix < len(population) else None
                if tier == 1 and month >= env.merge_month and env.supreme_line(month):
                    # Even when neither plane currently has a supreme member,
                    # a peak member can cross the shared cutoff.
                    boundary = int(env.supreme_line(month))
                if boundary is not None:
                    # Stop halfway to the higher tier, never target a tie.
                    gap = boundary - 1 - planned
                    if gap > 1:
                        try:
                            natural = int(step_power(previous[mid], (day - prior_day).days, member_id=mid, cohorts=p['cohorts']))
                            ceiling = max(planned, min(natural, planned + gap // 2))
                        except ValueError:
                            pass
            proposals[month, mid] = ceiling
            row = dict(id=mid, month=month, date=at['date'], startPower=previous[mid],
                       plannedPower=str(planned), cap=str(ceiling))
            if mid in hints:
                try:
                    row['personalPower'] = step_power(previous[mid], (day - prior_day).days, member_id=mid,
                        cohorts={**p['cohorts'], 'personalBps': hints})
                except ValueError:
                    pass  # Outside the approved bands: do not extrapolate.
            limits.append(row)
        previous, prior_day = reserve.after(powers, at.get('reserveReleases', {})), day
    scenarios = {}
    if plan['month']:
        scenarios['faster'] = trial(p, plan, extraGrowthBps=200)
        if hints and not policy.personal:
            scenarios['personal'] = trial(p, plan, personalBps=hints)
        if limits:
            scenarios['slip'] = trial(p, plan, holdSlipBps=100)
            # A set of individually reasonable ceilings may break a later step.
            # Widen only if the entire group can follow the same schedule together.
            if any(row['cap'] != row['plannedPower'] for row in limits):
                passed = trial(p, plan, trialCaps=proposals) == 'passed'
                if passed and hints:
                    passed = trial(p, plan, trialCaps=proposals, personalBps=hints) == 'passed'
                if not passed:
                    for row in limits:
                        row['cap'] = row['plannedPower']
    return dict(limits=limits, nearCount=len(near), near=list(near.values()), personalCount=len(hints),
                referenceCount=len(members), scenarios=scenarios, prefixes=policy.prefixes)
