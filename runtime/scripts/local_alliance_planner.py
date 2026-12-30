"""Bounded stdin/stdout-only local planner; no data fetching or activation."""
import copy
from datetime import date
import json
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).with_name('alliance_planner')))
from planner_local_policies import LocalPolicies, power_int
from planner_local_data import strict_pairs, reject_constant
from xddq_planner.planner import prepare, verify_sequential
from xddq_planner.quota import count_grades, quota_plan
from xddq_planner.search import plan_sequential
from xddq_planner.advice import assess
from xddq_planner.reserve import RECOVERY_PERCENT, after, settle, available
from xddq_planner.growth import settlement_date, step_power


def _planner_input(snapshot, request, bundle):
    required = {'snapshotVersion','mode','counts','namedIds','protectedIds','capacity',
                'currentQuota','holdGrowthPercent','budgetMs'}
    if not isinstance(request, dict) or set(request) - {'releaseByDate'} != required:
        raise ValueError('planner_invalid_input')
    if (not re.fullmatch('[a-f0-9]{64}', str(request['snapshotVersion']))
            or request['snapshotVersion'] != snapshot['snapshotVersion']):
        raise ValueError('planner_snapshot_changed')
    day = snapshot['asOfDay']
    date.fromisoformat(day)
    if snapshot['ratingMonth'] != day[:7]:
        raise ValueError('planner_invalid_input')
    policy = LocalPolicies(bundle, day, snapshot['scopeKey'], request['holdGrowthPercent'])
    members, seen = snapshot['members'], set()
    if not isinstance(members, list) or not 1 <= len(members) <= 10000:
        raise ValueError('planner_invalid_input')
    for m in members:
        if (not re.fullmatch(r'member_[A-Za-z0-9_-]{32}', str(m.get('id')))
                or m['id'] in seen or type(m.get('rate')) is not int or not 0 <= m['rate'] <= 4
                or type(m.get('own')) is not bool or not isinstance(m.get('name'), str) or len(m['name']) > 100):
            raise ValueError('planner_invalid_input')
        if 'growthBps' in m and (type(m['growthBps']) is not int or not 0 <= m['growthBps'] <= 10000):
            raise ValueError('planner_invalid_input')
        power_int(m['power']); seen.add(m['id'])
    own = [m for m in members if m['own']]
    reserved = snapshot.get('reservedOwn', 0)
    if not own or type(reserved) is not int or reserved < 0 or len(own) + reserved > 200:
        raise ValueError('planner_invalid_input')
    reserved_tiers = snapshot.get('reservedTiers', [0]*5)
    if (not isinstance(reserved_tiers, list) or len(reserved_tiers) != 5
            or any(type(n) is not int or n < 0 for n in reserved_tiers) or sum(reserved_tiers) > reserved):
        raise ValueError('planner_invalid_input')
    for key in ('namedIds','protectedIds'):
        ids=request[key]
        if (not isinstance(ids,list) or len(ids)>200 or any(not isinstance(x,str) for x in ids)
                or len(ids)!=len(set(ids)) or not set(ids)<=seen):
            raise ValueError('planner_invalid_input')
    own_ids = {m['id'] for m in own}
    if not set(request['protectedIds']) <= own_ids or own_ids.intersection(request['namedIds']):
        raise ValueError('planner_invalid_input')
    counts=request['counts']
    if (not isinstance(counts,list) or len(counts)!=5
            or any(type(x) is not int or not 0<=x<=200 for x in counts)
            or request['mode'] not in ('counts','named')
            or (request['mode']=='counts' and (not 1<=sum(counts)<=200 or request['namedIds']))
            or (request['mode']=='named' and (not request['namedIds'] or any(counts)))
            or type(request['capacity']) is not int or not 1<=request['capacity']<=200
            or type(request['budgetMs']) is not int or not 100<=request['budgetMs']<=10000):
        raise ValueError('planner_invalid_input')
    if not isinstance(request['currentQuota'],list) or request['currentQuota'] != snapshot.get('currentQuota'):
        raise ValueError('planner_invalid_input')
    quota_plan([0]*5,[0]*5,base=policy.base,current=request['currentQuota'])
    rows=[{'id':m['id'],'name':m['name'],'power':m['power'],'rate':m['rate']} for m in members]
    merge = snapshot.get('merge')
    peers = {m['id'] for m in members if m.get('peer') is True}
    if merge is not None:
        if (not isinstance(merge, dict) or type(merge.get('offset')) is not int
                or not 1 <= merge['offset'] <= 13 or merge.get('size') not in (8,16,32,64)
                or not peers or peers & own_ids or request['mode'] != 'named'):
            raise ValueError('planner_invalid_input')
        merge_day = merge.get('date', str(merge.get('month'))+'-01')
        if not isinstance(merge_day,str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}',merge_day):
            raise ValueError('planner_invalid_input')
        start, event = date.fromisoformat(day), date.fromisoformat(merge_day)
        months = (event.year - start.year) * 12 + event.month - start.month
        if (event <= start or months > 12 or merge_day[:7] != merge.get('month')
                or merge['offset'] != months + int(event.day != 1)):
            raise ValueError('planner_invalid_input')
        if merge['size'] != 64 and 'estimate' in snapshot:
            raise ValueError('planner_invalid_input')
        if 'siteLine' in merge:
            line = merge['siteLine']
            if (merge['size'] == 64 or not isinstance(line, dict) or line.get('size') != merge['size']
                    or not power_int(line.get('today'))):
                raise ValueError('planner_invalid_input')
            if 'next' in line:
                if (not isinstance(line['next'], dict) or line['next'].get('date') != settlement_date(day, 1)
                        or not power_int(line['next'].get('power'))):
                    raise ValueError('planner_invalid_input')
        if merge['size'] == 64:
            estimate = snapshot.get('estimate')
            if not isinstance(estimate, dict) or not (0 < power_int(estimate['lowerPower'])
                    <= power_int(estimate['power']) <= power_int(estimate['upperPower'])):
                raise ValueError('planner_rating_unavailable')
    elif peers or 'estimate' in snapshot:
        raise ValueError('planner_invalid_input')
    p={'overview':{'date':day,'days':0,'guild':{'total':len(own)},
                   'members':[{'id':m['id'],'name':m['name'],'power':m['power'],'changes':{}} for m in own]},
       'context':{'day':day,'ratings':{'ready':True,'missing':False,
                  'ratingDate':day[:7]+'-01','members':[{'id':m['id'],'rate':m['rate']} for m in members]}},
       'region':{'catalogDay':day,'ratingDate':day[:7]+'-01','defaultModel':policy.version,'members':rows,
                 'candidateModels':[{'id':policy.version,'_localPolicy':policy,'pool':{
                     'memberCount':len(rows),'topMembers':[{'id':m['id'],'power':m['power']} for m in rows]}}]},
       'cohorts':{'day':day,'_localPolicy':policy,'reserveRecoveryPercent':RECOVERY_PERCENT},
       '_localPolicy':policy,'baseQuotas':policy.base,
       'capacity':request['capacity'],'reservedOwn':reserved,'reservedTiers':reserved_tiers,'current':request['currentQuota'],
       'arrivals':counts,'named':[{'id':mid} for mid in request['namedIds']],
       'lockedIds':request['protectedIds'],'memberGrowth':{},'specialGrowth':[]}
    if policy.personal:
        p['cohorts']['personalBps'] = {m['id']:m['growthBps'] for m in members if 'growthBps' in m}
    if merge:
        p['merge'] = merge
        p['peerIds'] = peers
        p['estimate'] = snapshot.get('estimate')
    schedule = request.get('releaseByDate', {})
    if not isinstance(schedule, dict) or len(schedule) > 38:
        raise ValueError('planner_invalid_input')
    valid_days = {settlement_date(day, i) for i in range(1, 39)}
    if merge and merge.get('date') and not merge['date'].endswith('-01'):
        valid_days.remove(settlement_date(day, 38))
        valid_days.add(merge['date'])
    for when, percent in schedule.items():
        if when not in valid_days or type(percent) is not int or not 0 <= percent <= 100:
            raise ValueError('planner_invalid_input')
    p['releaseByDate'] = schedule
    return p


def _project_after(env, result, powers, until):
    # Continue the whole pool on the same calendar. Grade first, then release.
    team, pending = set(result['finalTeam']), result.get('pendingGrowth', {})
    for month in range(result['month'] + 1, until + 1):
        powers = {mid: step_power(power, env.period_days(month), cohorts=env.p['cohorts'], member_id=mid)
                  for mid, power in powers.items()}
        rates = env.rates(month, powers)
        pending, paid = settle(pending, team, set(), env.release_percent(month))
        yield month, powers, dict(date=env.period_date(month), counts=count_grades(team, rates),
                                  totalPower=str(sum(int(powers[mid]) for mid in team) + sum(map(int, paid.values()))),
                                  reserveReleases=paid, reserveBalance=available(pending, team))
        powers = after(powers, paid)


def _merge_projection(env, result, powers):
    merge = env.p['merge']
    month = merge['offset']
    at = next((s for s in result['timeline'] if s['month'] == month), None)
    if at:
        projected = at['powers']
    else:
        # All named local members arrived before the assumed merge.
        for _, projected, _ in _project_after(env, result, powers, month):
            pass
    _, prefixes = env.rank_groups(month, projected)[0]
    report = {**merge, 'prefixes':prefixes}
    if env.p.get('estimate'):
        report['estimate'] = env.projected_estimate(month)
    elif merge.get('siteLine'):
        report['sitePower'] = env.supreme_line(month)
    return report


def run_plan(snapshot, request, bundle):
    p = _planner_input(snapshot, request, bundle)
    day, policy, members = p['overview']['date'], p['_localPolicy'], snapshot['members']
    result=plan_sequential(copy.deepcopy(p),budget_ms=request['budgetMs'])
    if result.get('complete'):
        # Fresh environment and full independent event replay, including month 0.
        result['verification']=verify_sequential(prepare(copy.deepcopy(p)),result)
        for alternative in result.get('alternativePlans',[]):
            alternative['verification']=verify_sequential(prepare(copy.deepcopy(p)),alternative)
    env=prepare(copy.deepcopy(p))
    labels={m['id']:m['name'] for m in env.actors}
    powers={m['id']:m['power'] for m in env.actors}
    if result.get('timeline'):
        last = result['timeline'][-1]
        powers.update(after(last['powers'], last.get('reserveReleases', {})))
    projection = {}
    if p.get('merge') and result.get('complete'):
        try:
            projection['merge'] = _merge_projection(env, result, powers)
        except ValueError as error:
            if str(error) != 'planner_growth_outside_validated_support':
                raise
            result = {'complete': False, 'checked': result.get('checked', 0), 'runtimeMs': result.get('runtimeMs', 0),
                      'reason': '合区日的战力超出模型的预测范围，无法核实合区评级。请尝试更早的合区日期。'}
    if result.get('complete'):
        projection['postRatings'] = []
        try:
            for _, _, summary in _project_after(env, result, powers, result['month'] + 2):
                projection['postRatings'].append(summary)
        except ValueError as error:
            if str(error) != 'planner_growth_outside_validated_support':
                raise
            # Later growth coverage never invalidates an independently verified admission.
            projection['postLimited'] = True
    status='succeeded' if result.get('complete') else ('limited' if result.get('status')=='limited' else 'incomplete')
    final=[{'id':mid,'name':labels.get(mid,''),'power':powers[mid]} for mid in result.get('finalTeam',[])]
    return {'status':status,'complete':bool(result.get('complete')),'month':result.get('month'),
            **projection,
            'target':snapshot['target'],'targetMode':request['mode'],'hypotheticalTargets':request['mode']=='counts',
            'quotaSource':snapshot.get('quotaSource','site'),
            'timeline':result.get('timeline',[]),'finalRoster':final,
            'advice':assess(p, result, members, env) if result.get('complete') else None,
            'verification':result.get('verification'),
            'holderCount':result.get('holderCount',0),'holdPersonDays':result.get('holdPersonDays',0),
            'runtimeMs':result.get('runtimeMs',0),'checked':result.get('checked',0),
            'alternatives':[{k:a.get(k) for k in ('month','holderCount','choiceLabel','verification','timeline')}
                            for a in result.get('alternativePlans',[])],
            'optimality':{'bestFound':bool(result.get('complete')),'globalOptimalityProven':False},
            'snapshotVersion':snapshot['snapshotVersion'],'asOfDay':day,'modelVersion':policy.version,
            'ruleVersion':bundle['rules']['version'],
            'assumptions':{'personalGrowth':policy.personal,'holdGrowthPercentPer30Days':request['holdGrowthPercent'],
                           'controlledGrowthIsUserScenario':True,'unusedGrowthIsAutomaticReserve':True,
                           'reserveRecoveryPercent':RECOVERY_PERCENT},
            'reason':result.get('reason')}


def main():
    def emit(kind,value):
        print(json.dumps({'type':kind,'value' if kind=='result' else 'code':value},
                         ensure_ascii=True,allow_nan=False,separators=(',',':')),flush=True)
    def deny_network(event,args):
        if event in ('socket.connect','socket.getaddrinfo','socket.bind'):
            raise RuntimeError('planner_network_disabled')
    sys.addaudithook(deny_network)
    try:
        raw=sys.stdin.buffer.read(4*1024*1024+1)
        if len(raw)>4*1024*1024: raise ValueError('planner_invalid_input')
        data=json.loads(raw,object_pairs_hook=strict_pairs,parse_constant=reject_constant)
        if not isinstance(data,dict) or set(data)!={'schemaVersion','snapshot','request','bundle'} or type(data['schemaVersion']) is not int or data['schemaVersion']!=1:
            raise ValueError('planner_invalid_input')
        result=run_plan(data['snapshot'],data['request'],data['bundle'])
        encoded=json.dumps({'type':'result','value':result},ensure_ascii=True,allow_nan=False,separators=(',',':'))
        if len(encoded.encode())>2*1024*1024: raise ValueError('planner_invalid_input')
        print(encoded,flush=True)
        return 0
    except (ValueError,TypeError,KeyError,UnicodeError,OverflowError):
        emit('error','planner_invalid_input'); return 2
    except Exception:
        emit('error','planner_unavailable'); return 1


if __name__=='__main__': raise SystemExit(main())
