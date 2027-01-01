"""Daily shared-segment predictions; support and error checks are diagnostics, not gates.

Monthly ratings remain labels at the first of the month. No game collection,
database writes, quota inference, local-count whitelist, or frozen research values.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from decimal import Decimal, localcontext, ROUND_HALF_UP
import datetime as dt
import json
import math
from pathlib import Path
import sqlite3
from statistics import median
import time

from query_supreme_lines import _as_of, _db_datetime, _exact_power, _integer
from supreme_segment_audit import audit_segments


def fit_boundary(samples):
    """Minimum balanced classification error over exact integer power boundaries."""
    negative = Counter(p for grade, p in samples if grade == 3 and p > 0)
    positive = Counter(p for grade, p in samples if grade == 4 and p > 0)
    n, p = sum(negative.values()), sum(positive.values())
    if not n or not p:
        return None  # Identifiability, not a minimum sample-size policy.
    values = sorted(negative.keys() | positive.keys())
    fp, fn = n, 0
    candidates = [(n*p, values[0], values[0], fp, fn)]
    for i, value in enumerate(values):
        fp -= negative[value]
        fn += positive[value]
        low = value+1
        high = values[i+1] if i+1 < len(values) else low
        candidates.append((fp*p+fn*n, low, high, fp, fn))
    best_error = min(x[0] for x in candidates)
    best = [x for x in candidates if x[0] == best_error]
    chosen = max(best, key=lambda x: (x[2]-x[1], -x[1]))
    power = (chosen[1]+chosen[2])//2
    flags = []
    if max(negative) >= min(positive): flags.append('overlapping_labels')
    if best_error: flags.append('classification_residual')
    if 5*(best[-1][2]-best[0][1]) > power: flags.append('wide_scenario')
    return dict(power=power, lower=best[0][1], upper=best[-1][2],
                peakCount=n, supremeCount=p, ber=best_error/(2*n*p), flags=flags)


def _scale(power, log_gain):
    with localcontext() as ctx:
        ctx.prec = 60
        return max(1, int((Decimal(power)*Decimal(str(log_gain)).exp()).to_integral_value(rounding=ROUND_HALF_UP)))


def _key(scope):
    origin = scope.get('originMountain', 1)
    at = (scope['firstMountain']+scope['lastMountain'])//2
    tier = scope['mergeSize']
    k = (4*(at-origin+1)-1)//(13*tier)
    low = origin+(k*13*tier)//4
    high = origin+((k+1)*13*tier)//4-1
    return scope['sequenceKey'], tier, low, high


def _rates(rows, recent=False):
    classes = {3: [], 4: []}
    for row in rows:
        first = row['recentPower'] if recent else row['anchorPower']
        at = row['recentAt'] if recent else row['anchorAt']
        seconds = (_as_of(row['latestAt']+'+08:00')-_as_of(at+'+08:00')).total_seconds()
        if first > 0 and seconds > 0:
            classes[row['grade']].append(math.log(row['latestPower']/first)*86400/seconds)
    centers = [median(values) for values in classes.values() if values]
    rates = [value for values in classes.values() for value in values]
    return (sum(centers)/len(centers), len(rates)) if centers else (None, 0)


def _rate_spread(rows, recent=False):
    values=[]
    for grade in (3,4):
        subset=[r for r in rows if r['grade']==grade]
        rate,_=_rates(subset,recent=recent)
        if rate is not None: values.append(rate)
    return (max(values)-min(values))/2 if len(values)>1 else 0.0


def _borrow(key, fits, scales=None):
    seq, tier, low, high = key
    available = [(k, f) for k, f in fits.items() if k[0] == seq]
    same = [(k, f) for k, f in available if k[1] == tier]
    if same:
        # Nearest same-tier segment; ties prefer the preceding server band.
        source, fit = min(same, key=lambda x: (abs((x[0][2]+x[0][3])-(low+high)), x[0][2]))
        return dict(fit), [source], ['borrowed_same_tier']
    if scales and key in scales:
        calibrated=[(k,f) for k,f in available if k in scales]
        if calibrated:
            source,fit=min(calibrated,key=lambda x:(abs((x[0][2]+x[0][3])-(low+high)),x[0][2]))
            gain=math.log(scales[key]/scales[source])
            adjusted={**fit,**{name:_scale(fit[name],gain) for name in ('power','lower','upper')}}
            return adjusted,[source],['power_distribution_transfer']
    if len({k[1] for k, _ in available}) < 2:
        return None, [], ['no_identifiable_reference']
    # Missing tier: learn log(power) versus log2(merge size), weighted by
    # physical mountain distance. No fixed cross-tier multiplier is invented.
    xs, ys, weights = [], [], []
    for k, fit in available:
        xs.append(math.log2(k[1])); ys.append(math.log(fit['power']))
        width = 13*max(tier, k[1])/4
        weights.append(1/(1+abs((k[2]+k[3]-low-high)/2)/width)**2)
    total = sum(weights)
    mx = sum(w*x for w, x in zip(weights, xs))/total
    my = sum(w*y for w, y in zip(weights, ys))/total
    variance = sum(w*(x-mx)**2 for w, x in zip(weights, xs))
    slope = sum(w*(x-mx)*(y-my) for w, x, y in zip(weights, xs, ys))/variance
    prediction = my+slope*(math.log2(tier)-mx)
    residual = math.sqrt(sum(w*(y-my-slope*(x-mx))**2 for w, x, y in zip(weights, xs, ys))/total)
    value = _scale(1, prediction)
    fit = dict(power=value, lower=_scale(value, -residual), upper=_scale(value, residual),
               peakCount=sum(f['peakCount'] for _, f in available),
               supremeCount=sum(f['supremeCount'] for _, f in available), ber=None, flags=[])
    return fit, [k for k, _ in available], ['tier_regression']


def predict_catalog(scopes, observations, as_of, *, power_scales=None):
    now = _as_of(as_of)
    anchor = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    target = (anchor.replace(day=28)+dt.timedelta(days=4)).replace(day=1)
    scope_by_id = {r['id']: r for r in scopes}
    groups = defaultdict(list)
    for scope in scopes: groups[_key(scope)].append(scope)
    scales={key:median(power_scales[r['id']] for r in regs if r['id'] in power_scales)
            for key,regs in groups.items() if power_scales and any(r['id'] in power_scales for r in regs)}
    rows_by_key = defaultdict(list)
    for row in observations:
        scope = scope_by_id.get(row['scopeId'])
        if scope and not scope.get('expanded'):
            rows_by_key[_key(scope)].append(row)
    def boundary_power(row):
        latest = _exact_power(row.get('latestPower'))
        return latest if latest is not None else row['anchorPower']

    def local_time(value):
        try:
            parsed = dt.datetime.fromisoformat(str(value).replace(' ', 'T'))
        except (TypeError, ValueError):
            return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=now.tzinfo)
        return parsed.astimezone(now.tzinfo)

    fits = {}
    for key, rows in rows_by_key.items():
        fit = fit_boundary([(r['grade'], boundary_power(r)) for r in rows])
        if fit is not None: fits[key] = fit
    models, segments = {}, []
    for key, regs in groups.items():
        fit = fits.get(key)
        sources, flags = [key], []
        if fit is None: fit, sources, flags = _borrow(key, fits,scales)
        source_rows = [r for source in sources for r in rows_by_key[source]]
        own_rows = rows_by_key[key]
        growth_rows = own_rows or source_rows
        growth, growth_count = _rates(growth_rows)
        recent, _ = _rates(growth_rows, recent=True)
        if growth is None:
            growth, growth_count = _rates(source_rows)
        if recent is None: recent, _ = _rates(source_rows, recent=True)
        if growth is None:
            # Explicit persistence is the zero-trend forecasting model, not a
            # fabricated observed growth measurement.
            growth = 0.0; flags = [*flags, 'persistence_trend']
        if recent is None: recent = growth
        recent_spread=_rate_spread(growth_rows or source_rows,recent=True)
        flags = list(dict.fromkeys(flags+(fit['flags'] if fit else [])))
        if any(r.get('anchorBackcast') for r in source_rows): flags.append('model_backcast_anchor')
        latest = max((r['latestAt'] for r in source_rows+own_rows), default=None)
        if latest and latest[:10] < now.date().isoformat(): flags.append('older_observations_extrapolated')
        firsts = sorted(regs, key=lambda s:s['bid'])
        if any(a['eid']+1 != b['bid'] for a,b in zip(firsts, firsts[1:])): flags.append('physical_gap')
        latest_dt = local_time(latest) if latest else None
        elapsed_days = max(0.0, (now-latest_dt).total_seconds()/86400) if latest_dt else 0.0
        remaining_days = max(0.0, (target-now).total_seconds()/86400)
        today_gain = recent*elapsed_days
        next_gain = recent*(elapsed_days+remaining_days)
        source_for_fit = source_rows or own_rows
        backcast_share = (
            sum(1 for r in source_for_fit if r.get('anchorBackcast'))/len(source_for_fit)
            if source_for_fit else 0.0
        )
        fit_ber = fit['ber'] if fit and fit.get('ber') is not None else 0.05
        uncertainty = min(0.085, max(0.04+0.45*fit_ber+0.03*backcast_share, 0.0))
        for scope in regs:
            model_flags = list(dict.fromkeys(flags+(['expanded_scope'] if scope.get('expanded') else [])))
            def line(day, gain, spread):
                if fit is None:
                    return dict(targetDate=day, power=None, range=None, status='insufficient',
                                message='同序列当前可用历史尚不能识别战力边界；未填造数值。')
                center = _scale(fit['power'], gain)
                base_lower = min(fit['lower'], _scale(fit['power'], -uncertainty))
                base_upper = max(fit['upper'], _scale(fit['power'], uncertainty))
                return dict(targetDate=day, power=str(center),
                            range=dict(lower=str(min(center, _scale(base_lower, gain-spread))),
                                       upper=str(max(center, _scale(base_upper, gain+spread)))),
                            status='estimated', message='分段共享模型预测，核算标记仅作诊断，不按人数或误差阈值隐藏。')
            models[str(scope['id'])] = dict(
                scope={k:scope[k] for k in ('id','name','mergeSize','sequenceKey','bid','eid')}, asOfDay=now.date().isoformat(),
                latestPowerAt=latest, anchorAt=anchor.strftime('%Y-%m-%d %H:%M:%S'), anchorKind='monthly',
                sampleCount=(fit['peakCount']+fit['supremeCount']) if fit else 0,
                supremeCount=fit['supremeCount'] if fit else 0, growthSampleCount=growth_count,
                today=line(now.date().isoformat(), today_gain,recent_spread*elapsed_days),
                nextMonth=line(target.date().isoformat(), next_gain,recent_spread*(elapsed_days+remaining_days)),
                assumptions='评级标签按每月1日锚定；边界按最新已采集战力拟合，并按近10日增速向目标日外推；本跨服样本少时共享分段、借用同序列同档邻段；无本档样本时按已观测档位拟合。仅适用于当前合区范围，不是官方门槛。',
                model=dict(method='shared_segments_v1', sequenceKey=key[0], segment=[key[2],key[3]],
                           sourceSegments=[list(k) for k in sources], flags=model_flags,
                           balancedError=fit['ber'] if fit else None,
                           localSampleCount=sum(r['scopeId']==scope['id'] for r in observations),
                           anchorBackcastCount=sum(bool(r.get('anchorBackcast')) for r in source_rows)))
        segments.append(dict(sequenceKey=key[0], mergeSize=key[1], mountainRange=[key[2],key[3]],
                             scopeIds=[r['id'] for r in regs], flags=flags, modelAvailable=fit is not None))
    audit_rows=[]
    for segment in segments:
        regs=[scope_by_id[sid] for sid in segment['scopeIds']]
        first=models[str(regs[0]['id'])]
        audit_rows.append(dict(estimate=first,sequenceKey=segment['sequenceKey'],
            mergeSize=segment['mergeSize'],bid=min(r['bid'] for r in regs),eid=max(r['eid'] for r in regs),
            scopeCount=len(regs),peerEligible='physical_gap' not in segment['flags']))
    for segment,checked in zip(segments,audit_segments(audit_rows)):
        segment.update({k:checked[k] for k in ('auditStatus','auditFlags','auditComparison')})
        for sid in segment['scopeIds']:
            models[str(sid)]['model']['auditStatus']=checked['auditStatus']
            models[str(sid)]['model']['flags']=list(dict.fromkeys(models[str(sid)]['model']['flags']+
                [f['code'] for f in checked['auditFlags']]))
    return dict(asOf=now.isoformat(), byScope=models, segments=segments,
                summary=dict(scopes=len(scopes), predicted=sum(r['today']['power'] is not None for r in models.values()),
                             trainingObservations=len(observations), segments=len(segments)))


def load_observations(db_path, scopes, now, *, query_timeout_seconds=120):
    """Read actual monthly labels and same-identity power history, never mutate DB."""
    anchor = now.replace(day=1,hour=0,minute=0,second=0,microsecond=0)
    at = now.strftime('%Y-%m-%d %H:%M:%S')
    by_region = defaultdict(list)
    for scope in scopes:
        if not scope.get('expanded'):
            for rid in scope['sourceRegionIds']: by_region[rid].append(scope)
    conn = sqlite3.connect(Path(db_path).resolve().as_uri()+'?mode=ro',uri=True)
    conn.execute('PRAGMA query_only=ON')
    indexes={r[1] for r in conn.execute('PRAGMA index_list(member_daily_history)')}
    player_index=' indexed by idx_member_daily_player' if 'idx_member_daily_player' in indexes else ''
    deadline = time.monotonic()+query_timeout_seconds
    conn.set_progress_handler(lambda:int(time.monotonic()>deadline),10000)
    observations = []
    try:
        labels = conn.execute("""select region_id,union_id,player_id,rate from member_monthly_ratings
            where rating_month=? and rate in (3,4) and source in ('game','full-member')
            and first_success_at<=?""",(now.strftime('%Y-%m'),at)).fetchall()
        for rid, union, player, grade in labels:
            choices = by_region.get(rid)
            if not choices: continue
            raw = conn.execute(f"""select recorded_at,server_id,fight_power from member_daily_history{player_index}
                where player_id=? and region_id=? and union_id=? and recorded_at<=?
                order by recorded_day,recorded_at""",(player,rid,union,at))
            powers = []
            for timestamp, server, value in raw:
                power, instant, home = _exact_power(value), _db_datetime(timestamp), _integer(server,positive=True)
                if power is not None and instant is not None and instant<=now and home is not None:
                    powers.append((instant,home,power))
            if not powers: continue
            latest = powers[-1]
            matches = [s for s in choices if s['bid']<=latest[1]<=s['eid']]
            if len(matches)!=1: continue
            scope = matches[0]
            powers = [p for p in powers if scope['bid']<=p[1]<=scope['eid']]
            before = [p for p in powers if p[0]<=anchor]
            after = [p for p in powers if p[0]>=anchor]
            if before:
                base = before[-1]; base_power = base[2]; base_at = base[0]; backcast=False
            elif after:
                base=after[0]; seconds=(latest[0]-base[0]).total_seconds()
                trend=math.log(latest[2]/base[2])*86400/seconds if seconds>0 else 0.0
                base_power=_scale(base[2],trend*(anchor-base[0]).total_seconds()/86400)
                base_at=anchor; backcast=True
            else: continue
            recent = [p for p in powers if p[0]>=now-dt.timedelta(days=10)]
            recent = recent[0] if recent else base
            observations.append(dict(scopeId=scope['id'],grade=grade,anchorPower=base_power,
                anchorAt=base_at.strftime('%Y-%m-%d %H:%M:%S'),latestPower=latest[2],
                latestAt=latest[0].strftime('%Y-%m-%d %H:%M:%S'),recentPower=recent[2],
                recentAt=recent[0].strftime('%Y-%m-%d %H:%M:%S'),anchorBackcast=backcast))
    finally: conn.close()
    return observations


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db-path',required=True)
    parser.add_argument('--catalog-path',required=True)
    parser.add_argument('--as-of',required=True)
    parser.add_argument('--query-timeout-seconds', type=int, default=120)
    args=parser.parse_args()
    if not 1 <= args.query_timeout_seconds <= 86400:
        parser.error('query timeout must be between 1 and 86400 seconds')
    now=_as_of(args.as_of)
    scopes=json.loads(Path(args.catalog_path).read_text(encoding='utf-8'))['regions']
    observations=load_observations(args.db_path,scopes,now,query_timeout_seconds=args.query_timeout_seconds)
    scales=load_scope_power_scales(args.db_path,scopes,observations,now)
    result=predict_catalog(scopes,observations,now,power_scales=scales)
    print(json.dumps(result,ensure_ascii=False,separators=(',',':')))


def load_scope_power_scales(db_path,scopes,observations,now):
    """Only unidentifiable-tier targets and their nearest reference need a census.

    Compare observed 95th-percentile member power, not a made-up tier multiplier.
    This is a feature for transfer prediction, never a monthly rating label.
    """
    groups=defaultdict(list)
    for scope in scopes:groups[_key(scope)].append(scope)
    grades=defaultdict(set)
    for row in observations:grades[row['scopeId']].add(row['grade'])
    fitted={key for key,regs in groups.items() if {3,4}.issubset(set().union(*(grades[r['id']] for r in regs)))}
    needed=set()
    for key in groups:
        if any(k[:2]==key[:2] for k in fitted):continue
        candidates=[k for k in fitted if k[0]==key[0]]
        if candidates:
            reference=min(candidates,key=lambda k:(abs(k[2]+k[3]-key[2]-key[3]),k[2]))
            needed.update(r['id'] for k in (key,reference) for r in groups[k])
    conn=sqlite3.connect(Path(db_path).resolve().as_uri()+'?mode=ro',uri=True)
    conn.execute('PRAGMA query_only=ON')
    scales={}
    try:
        for scope in scopes:
            if scope['id'] not in needed:continue
            ids=scope['sourceRegionIds'];marks=','.join('?' for _ in ids)
            raw=conn.execute(f'''select player_id,recorded_day,recorded_at,fight_power from member_daily_history
                where region_id in ({marks}) and server_id between ? and ? and recorded_day<=? and recorded_at<=?
                order by recorded_day desc,recorded_at desc''',
                (*ids,scope['bid'],scope['eid'],now.date().isoformat(),now.strftime('%Y-%m-%d %H:%M:%S')))
            latest_day=None;seen=set();powers=[]
            for player,day,at,power in raw:
                if latest_day is not None and day!=latest_day:break
                value=_exact_power(power)
                if value is None or player in seen:continue
                latest_day=day;seen.add(player);powers.append(value)
            if powers:
                powers.sort();scales[scope['id']]=powers[max(0,math.ceil(.95*len(powers))-1)]
    finally:conn.close()
    return scales


if __name__=='__main__': main()
