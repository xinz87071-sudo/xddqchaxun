"""Anonymous historical diagnostic. Never trains or activates a planner model."""
from collections import Counter, defaultdict
from contextlib import closing
from datetime import date, timedelta
from pathlib import Path
import argparse
import json
import sqlite3

from alliance_planner.xddq_planner.model import peak_slots


def rank_boundaries(supreme):
    peak_end = supreme + peak_slots(supreme)
    return [supreme, peak_end, peak_end + 15, peak_end + 30]


def grade(rank, boundaries):
    return 4 - sum(rank > n for n in boundaries)


def labels(db, month):
    pools = defaultdict(dict)
    for region, mid, low, high in db.execute("""
            SELECT region_id, player_id, min(rate), max(rate) FROM member_monthly_ratings
            WHERE rating_month=? AND source IN ('game','full-member')
            AND first_success_at>=? AND first_success_at<? AND rate BETWEEN 0 AND 4
            GROUP BY region_id,player_id""", (month, month+'-01', month+'-03')):
        if low == high and region > 0:
            pools[region][mid] = low
    return pools


def audit(db, month):
    cutoff = date.fromisoformat(month+'-01')
    prev = (cutoff - timedelta(days=1)).isoformat()[:7]
    train, test = labels(db, prev), labels(db, month)
    report = dict(month=month, previousMonth=prev, timelyRegions=len(test), priorRegions=len(train))
    merged = {row[0] for row in db.execute("SELECT DISTINCT region_id FROM rating_merge_events WHERE recorded_at>=? AND recorded_at<?",
                                           (prev+'-01', month+'-03'))}
    excluded = set()
    for table, col in [('member_daily_backfill_provenance','recorded_day'),('member_daily_projection_audit','target_day')]:
        excluded.update(db.execute(f'SELECT player_id,{col} FROM {table} WHERE {col}>=? AND {col}<?',
                                   ((cutoff-timedelta(days=3)).isoformat(), cutoff.isoformat())))
    totals = Counter()
    for region, actual in test.items():
        if region not in train or region in merged or len(train[region]) < 50 or len(actual) < 50:
            continue
        totals['candidateRegions'] += 1
        powers = {}
        for mid in actual:
            for day, power, stamp, zone in db.execute("""SELECT recorded_day,fight_power,recorded_at,region_id
                     FROM member_daily_history WHERE player_id=? AND recorded_day>=? AND recorded_day<?
                     ORDER BY recorded_day DESC""", (mid, (cutoff-timedelta(days=3)).isoformat(), cutoff.isoformat())):
                if (zone == region and (mid, day) not in excluded and str(power).isdigit()
                        and str(stamp)[:10] == day and int(power)>0):
                    powers[mid] = int(power)
                    break
        totals['eligibleMembers'] += len(actual)
        totals['pairedMembers'] += len(powers)
        local = dict(paired=len(powers), observed=len(actual))
        if region == 407:
            report['region407'] = local
        if len(powers) != len(actual):
            continue
        previous = [sum(r >= i for r in train[region].values()) for i in (4,3,2,1)]
        proposed = rank_boundaries(previous[0])
        order = sorted(powers, key=powers.get, reverse=True)
        if any(powers[order[i-1]] == powers[order[i]] for i in set(previous+proposed) if 0<i<len(order)):
            totals['boundaryTies'] += 1
            continue
        stats = Counter()
        for rank, mid in enumerate(order, 1):
            known = actual[mid]
            pred = grade(rank, proposed)
            stats['members'] += 1
            prior = grade(rank, previous)
            stats['priorCountsCorrect'] += int(prior == known)
            if known in (1, 2, 3):
                stats['middleMembers'] += 1
                stats['middlePriorCorrect'] += int(prior == known)
            if any(0 < n < len(order) and n-1 <= rank <= n+2 for n in previous):
                stats['nearPriorBoundary'] += 1
                stats['nearPriorCorrect'] += int(prior == known)
            stats['rankRuleCorrect'] += int(pred == known)
            if any(0 < n < len(order) and n-1 <= rank <= n+2 for n in proposed):
                stats['nearBoundary'] += 1
                stats['nearCorrect'] += int(pred == known)
        stats['evaluatedRegions'] += 1
        local.update(stats)
        totals.update(stats)
    report['metrics'] = dict(totals)
    return report


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('--db', type=Path, required=True)
    args = cli.parse_args()
    with closing(sqlite3.connect(args.db.resolve().as_uri()+'?mode=ro', uri=True)) as conn:
        conn.execute('PRAGMA query_only=ON')
        conn.execute('BEGIN')
        months = [row[0] for row in conn.execute('SELECT DISTINCT rating_month FROM member_monthly_ratings ORDER BY 1')]
        print(json.dumps(dict(latestDay=conn.execute('SELECT max(recorded_day) FROM member_daily_history').fetchone()[0],
            limits='Retrospective observed region panels only; no proof of complete physical population or historical topology. 48h labels, prior 72h powers. Not a forward forecast.',
            results=[audit(conn, m) for m in months[-3:]]), indent=2))
