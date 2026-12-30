"""Read-only rolling-origin evaluation. Produces aggregate metrics, never an active model."""
import argparse
from contextlib import closing
from datetime import date, timedelta
from fractions import Fraction
import json
from pathlib import Path

from planner_local_data import derived_keys, digest, growth_hints, open_readonly
from planner_local_policies import personal_prediction


def observed(conn, day, ids=None):
    if ids is None:
        ids = [r[0] for r in conn.execute(
            "SELECT player_id FROM member_daily_history WHERE recorded_day=?", (day,))]
    excluded = derived_keys(conn, 'member_daily_backfill_provenance', 'recorded_day', day, ids)
    excluded |= derived_keys(conn, 'member_daily_projection_audit', 'target_day', day, ids)
    rows = {}
    for i in range(0, len(ids), 800):
        batch = ids[i:i+800]
        marks = ','.join('?' for _ in batch)
        for mid, region, server, power, at in conn.execute(
                f"""SELECT d.player_id,d.region_id,d.server_id,d.fight_power,d.recorded_at
                    FROM member_daily_history d WHERE d.recorded_day=? AND d.player_id IN ({marks})
                    AND EXISTS (SELECT 1 FROM member_union_collection_runs r WHERE r.region_id=d.region_id
                      AND r.union_id=d.union_id AND r.recorded_at=d.recorded_at)""", [day, *batch]):
            if ((mid, day) not in excluded and str(at).startswith(day) and server
                    and str(power).isdigit() and int(power) > 0):
                rows[mid] = dict(playerId=mid, regionId=region, serverId=server, power=power)
    return rows


def evaluate(conn, bundle, start, end, days=None):
    if (bundle['source'] != 'site-only' or bundle['growth']['kind'] != 'exact-day-power-bands-v1'
            or start.isoformat() <= bundle['validation']['testEnd'] or end <= start):
        raise ValueError('Require an out-of-time period after baseline validation')
    bands = bundle['growth']['bands']
    results = []
    while start < end:
        stop = start + timedelta(days=days) if days else (start.replace(day=28)+timedelta(days=4)).replace(day=1)
        if stop > end:
            break
        interval = (stop-start).days
        factors = [(int(b['lower']), int(b['upper']), Fraction(b['factors'][str(interval)]))
                   for b in bands if str(interval) in b['factors']]
        opening = observed(conn, start.isoformat())
        growth_hints(conn, start.isoformat(), list(opening.values()))
        hinted = [mid for mid, row in opening.items() if 'growthBps' in row]
        actual = observed(conn, stop.isoformat(), hinted)
        n = base_error = blend_error = 0
        for mid, row in actual.items():
            m = opening[mid]
            if (row['serverId'], row['regionId']) != (m['serverId'], m['regionId']):
                continue
            power, truth = int(m['power']), int(row['power'])
            factor = next((v for low, high, v in factors if low <= power < high), None)
            if factor is None:
                continue
            base = power * factor.numerator // factor.denominator
            blend = personal_prediction(base, power, m['growthBps'], interval)
            n += 1
            # Keep declines in evaluation; never condition membership on the outcome.
            base_error += abs(base-truth)*1_000_000 // truth
            blend_error += abs(blend-truth)*1_000_000 // truth
        results.append(dict(start=start.isoformat(), end=stop.isoformat(), observed=len(opening),
                            hinted=len(hinted), samples=n, baselinePpm=base_error//n if n else None,
                            personalPpm=blend_error//n if n else None))
        start = stop
    return dict(kind='personal-half-v1', growthSha256=digest(bands), periods=results)


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument('--db', type=Path, required=True)
    cli.add_argument('--model', type=Path, required=True)
    cli.add_argument('--start', type=date.fromisoformat, required=True)
    cli.add_argument('--end', type=date.fromisoformat, required=True)
    cli.add_argument('--days', type=int, choices=range(1, 32))
    args = cli.parse_args()
    baseline = json.loads(args.model.read_text(encoding='utf-8-sig'))
    with closing(open_readonly(args.db)) as db:
        print(json.dumps(evaluate(db, baseline, args.start, args.end, args.days), indent=2))


if __name__ == '__main__':
    main()
