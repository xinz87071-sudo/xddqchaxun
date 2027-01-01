"""Synthetic end-to-end worker tests; none of these are game/model evidence."""
import copy
import importlib
import json
from pathlib import Path
import subprocess
import sys
import unittest
from test_planner_local_policies import bundle


def snapshot():
    return {'asOfDay':'2026-11-03','ratingMonth':'2026-11','scopeKey':'synthetic-scope',
            'snapshotVersion':'b'*64, 'target':{'regionId':101,'unionId':'test-a'},
            'currentQuota':[1,1,1,1], 'members':[
                {'id':'member_'+'a'*32,'name':'合成成员甲','power':'9007199254740993123','rate':4,'own':True},
                {'id':'member_'+'b'*32,'name':'合成成员乙','power':'100','rate':0,'own':True},
                {'id':'member_'+'c'*32,'name':'合成外部丙','power':'50','rate':0,'own':False}]}


def request():
    return {'snapshotVersion':'b'*64,'mode':'counts','counts':[0,0,0,0,1],
            'namedIds':[],'protectedIds':[],'capacity':3,'currentQuota':[1,1,1,1],
            'holdGrowthPercent':1.5,'budgetMs':100}


def staggered_admissions(last_competitor=969):
    """Three protected members, two named recruits and two cross-server peers."""
    s, r, b = snapshot(), request(), bundle()
    powers = [2500, 2200, 2000, 1070, 1050, 1165, last_competitor]
    s['members'] = [
        dict(id='member_'+c*32, name=c, power=str(value), rate=rate, own=i < 3)
        for i, (c, value, rate) in enumerate(zip('abcdefg', powers, [4,3,2,1,2,2,0]))
    ]
    r.update(mode='named', counts=[0]*5, capacity=6, budgetMs=600,
             namedIds=[m['id'] for m in s['members'][4:6]],
             protectedIds=[m['id'] for m in s['members'][:3]])
    b['rating']['prefixes'] = [1,2,4,6]
    return s, r, b


def future_case():
    from planner_local_data import shared_supreme_estimate
    s, r, b = snapshot(), request(), bundle()
    for member, power in zip(s['members'], ('1300','1150','1250')):
        member.update(power=power)
    s['members'][2]['peer'] = True
    s['members'].append(dict(id='member_'+'d'*32, power='1400', own=False, name='peer', peer=True, rate=4))
    s['merge'] = dict(offset=2, month='2027-01', local='A', peer='B', size=64)
    s['estimate'] = shared_supreme_estimate(list(range(1465,1165,-1)), 300)
    # The three non-supremes in this tiny merged pool are all peak members.
    s['currentQuota'] = r['currentQuota'] = b['rules']['baseQuotas'] = [2,3,5,5]
    b['rating']['prefixes'] = [2,2,2,2]
    r.update(mode='named', counts=[0]*5, namedIds=[s['members'][2]['id']], budgetMs=500)
    return s, r, b


class WorkerTests(unittest.TestCase):
    def module(self): return importlib.import_module('local_alliance_planner')

    def test_outside_leader_does_not_stop_verified_merge_when_ranks_are_certain(self):
        s, r, b = future_case()
        outsider = s['members'][3]
        outsider['power'] = '1980'
        expected = self.module().run_plan(s, r, b)
        # Month 1 is supported (1980 -> 2178). Month 2 only needs the
        # outsider's rank, not a forecast of their power beyond the last band.
        b['growth']['bands'][0]['upper'] = '2000'
        result = self.module().run_plan(s, r, b)
        self.assertEqual((result['status'], result['month']), ('succeeded', 2))
        self.assertTrue(all(result['verification'].values()))
        self.assertEqual(result['merge'], expected['merge'])
        self.assertEqual(result['timeline'], expected['timeline'])
        self.assertEqual(result['finalRoster'], expected['finalRoster'])
        self.assertNotIn(outsider['id'], result['timeline'][-1]['powers'])

    def test_rank_only_leader_requires_strict_separation_and_a_supported_first_step(self):
        worker = self.module()
        s, r, b = future_case()
        s['members'][3]['power'] = '1980'
        b['growth']['bands'][0]['upper'] = '2000'
        env = worker.prepare(worker._planner_input(s, r, b))
        for rival in ('2178', '2179'):
            with self.subTest(rival=rival), self.assertRaisesRegex(ValueError, 'outside_validated_support'):
                env.rates(2, {s['members'][0]['id']:rival})
        s['members'][3]['power'] = '2000'
        with self.assertRaisesRegex(ValueError, 'outside_validated_support'):
            worker.prepare(worker._planner_input(s, r, b)).rates(1, {})
        s['members'][3]['power'] = '1980'
        r['namedIds'] = [s['members'][3]['id']]
        self.assertFalse(worker.run_plan(s, r, b)['complete'])

    def test_rank_floor_is_rechecked_for_each_pool_and_shared_line(self):
        worker = self.module()
        s, r, b = future_case()
        # 1400 -> 1540 clears the first shared line, but the next one is
        # above 1540. The other members are strictly below the outsider.
        for member in s['members'][:3]:
            member['power'] = '1000'
        b['growth']['bands'][0]['upper'] = '1500'
        env = worker.prepare(worker._planner_input(s, r, b))
        with self.assertRaisesRegex(ValueError, 'outside_validated_support'):
            env.rates(2, {})

        # Before the merge (and in a single plane), the fixed rank prefix
        # must cover the entire uncertain block, not just its current leader.
        s['members'].append(dict(s['members'][3], id='member_'+'e'*32, rate=3, power='1390'))
        s['merge'].update(month='2027-02', offset=3)
        for single in (False, True):
            if single:
                del s['merge'], s['estimate']
                for m in s['members']:
                    m.pop('peer', None)
                b['rating']['prefixes'] = [1,2,2,2]
            with self.subTest(single=single), self.assertRaisesRegex(ValueError, 'outside_validated_support'):
                worker.prepare(worker._planner_input(s, r, b)).rates(2, {})

    def test_unsupported_long_branch_does_not_discard_verified_shorter_plan(self):
        worker = self.module()
        s, r, b = staggered_admissions()
        # The natural-growth branch hits 3025 before month 3; a two-month
        # schedule holding both recruits still fits entirely inside the model.
        b['growth']['bands'][0]['upper'] = '2800'
        result = worker.run_plan(s, r, b)
        self.assertEqual((result['status'], result['month']), ('succeeded', 2))
        self.assertTrue(all(result['verification'].values()))
        self.assertTrue(set(r['namedIds']) <= {m['id'] for m in result['finalRoster']})

    def test_limited_search_reports_progress_without_returning_unverified_placements(self):
        s, r, b = staggered_admissions()
        b['growth']['bands'][0]['upper'] = '2700'
        result = self.module().run_plan(s, r, b)
        self.assertIn('1/2', result['reason'])
        self.assertFalse(result['complete'])
        self.assertEqual(result['finalRoster'], [])
        self.assertEqual(result['timeline'], [])

    def test_other_growth_errors_are_not_mistaken_for_model_limits(self):
        from unittest.mock import patch
        worker = self.module()
        with patch.object(worker.LocalPolicies, 'grow', side_effect=ValueError('planner_invalid_input')):
            with self.assertRaisesRegex(ValueError, 'planner_invalid_input'):
                worker.run_plan(*future_case())

    def test_unsupported_merge_returns_no_partial_plan_even_if_local_recruit_arrived(self):
        for peer in (True, False):
            with self.subTest(peer=peer):
                s, r, b = future_case()
                s['members'][2]['peer'] = peer
                b['growth']['bands'][0]['upper'] = '1500'
                result = self.module().run_plan(s, r, b)
                self.assertEqual(result['status'], 'incomplete')
                self.assertIn('预测范围', result['reason'])
                self.assertFalse(result['complete'])
                self.assertIsNone(result['month'])
                self.assertIsNone(result['verification'])
                self.assertNotIn('merge', result)
                self.assertEqual(result['timeline'], [])
                self.assertEqual(result['finalRoster'], [])

    def test_shortage_is_exact_before_search_and_accounts_for_protected_members(self):
        s, r, b = snapshot(), request(), bundle()
        s['members'] = [dict(id='member_'+str(i).zfill(32), name=str(i), power=str(5000-i),
                             own=i<5, rate=0 if i in (0, 1, 5, 6, 7) else 2) for i in range(8)]
        r.update(mode='named', counts=[0]*5, capacity=6, namedIds=[m['id'] for m in s['members'][5:]])
        own_ids = [m['id'] for m in s['members'] if m['own']]
        r['protectedIds'] = own_ids
        result = self.module().run_plan(s, r, b)
        self.assertEqual(result['checked'], 0)
        self.assertIn('还差 2 个位置', result['reason'])
        self.assertIn('最多招募 1 人', result['reason'])
        self.assertIn('8', result['reason'])
        r['protectedIds'] = own_ids[:4]
        guarded = self.module().run_plan(s, r, b)
        self.assertIn('还差 1 个位置', guarded['reason'])
        self.assertIn('最多招募 2 人', guarded['reason'])
        self.assertIn('7', guarded['reason'])
        r['namedIds'] = r['namedIds'][:2]
        self.assertEqual(self.module().run_plan(s, r, b)['status'], 'succeeded')

    def test_unconfirmed_occupants_cannot_be_retired_or_supply_a_quota_slot(self):
        worker = self.module()
        s, r, b = snapshot(), request(), bundle()
        s['reservedOwn'] = 1
        r.update(mode='named', counts=[0]*5, namedIds=[s['members'][2]['id']])
        r['protectedIds'] = [s['members'][0]['id'], s['members'][1]['id']]
        self.assertIn('还差 1 个位置', worker.run_plan(s, r, b)['reason'])
        r['protectedIds'] = []
        plan = worker.run_plan(s, r, b)
        self.assertTrue(all(plan['verification'].values()))
        self.assertEqual([e['type'] for e in plan['timeline'][0]['events']], ['retire', 'arrival'])
        self.assertEqual(len(plan['finalRoster']), 2)
        from xddq_planner.planner import admit, initial_state
        r['capacity'] = 4
        s['members'][2]['rate'] = 3
        env = worker.prepare(worker._planner_input(s, r, b))
        self.assertEqual(admit(env, initial_state(env), 0, env.currentRates)['remaining'], r['namedIds'])

    def test_more_than_five_unverified_occupants_keep_their_seats(self):
        worker = self.module()
        s, r, b = snapshot(), request(), bundle()
        s['reservedOwn'] = 12
        r.update(mode='named', counts=[0]*5, namedIds=[s['members'][2]['id']], capacity=14,
                 protectedIds=[s['members'][0]['id'], s['members'][1]['id']])
        self.assertIn('还差 1 个位置', worker.run_plan(s, r, b)['reason'])

    def test_merge_day_is_an_extra_rating_before_peer_admission(self):
        worker = self.module()
        from xddq_planner.planner import prepare, verify_sequential
        s, r, b = future_case()
        s['merge'].update(date='2027-01-16', offset=3)
        env = prepare(worker._planner_input(s,r,b))
        result = worker.run_plan(s,r,b)
        self.assertEqual([step['date'] for step in result['timeline']],
                         ['2026-11-03','2026-12-01','2027-01-01','2027-01-16'])
        self.assertEqual(env.period_date(4),'2027-02-01')
        first = s['members'][0]['id']
        self.assertEqual(env.rates(2,{})[first], 0)
        self.assertEqual(env.rates(3,{})[first], 1)
        self.assertEqual(result['timeline'][3]['events'][0]['id'], r['namedIds'][0])
        self.assertGreater(int(result['merge']['estimate']['power']),1598)
        result['timeline'][3]['date'] = '2027-01-01'
        with self.assertRaisesRegex(ValueError, '评级结算时间'):
            verify_sequential(env,result)

    def test_future_dates_support_this_month_and_validate_day_and_step(self):
        s, r, b = future_case()
        s['merge'].update(month='2026-11', date='2026-11-21', offset=1)
        result = self.module().run_plan(s,r,b)
        self.assertEqual(result['timeline'][-1]['date'], '2026-11-21')
        for date, offset in [('2026-11-03',1),('2026-11-31',1),('2027-01-16',1),('2026-11-21',2)]:
            with self.subTest(date=date,offset=offset), self.assertRaises(ValueError):
                s['merge'].update(date=date,offset=offset)
                self.module().run_plan(s,r,b)

    def test_future_peer_waits_for_calendar_merge_and_shared_line_is_not_a_pair_quota(self):
        worker = self.module()
        from xddq_planner.planner import prepare, verify_sequential
        from xddq_planner.search import plan_sequential
        s, r, b = future_case()
        result = worker.run_plan(s, r, b)
        self.assertEqual(result['month'], 2)
        self.assertEqual(result['merge']['prefixes'], [1,4,4,4])
        self.assertEqual(result['merge']['estimate']['power'], '1598')
        self.assertEqual(result['merge']['estimate']['middle'], 145)
        self.assertEqual(result['timeline'][2]['events'][0]['id'], r['namedIds'][0])
        p = worker._planner_input(s, r, b)
        env = prepare(copy.deepcopy(p))
        first = s['members'][0]['id']
        self.assertEqual(env.rates(1,{})[first], 0)  # Still supreme on the home plane.
        self.assertEqual(env.rates(2,{})[first], 1)  # Falls to peak in the combined ranking.
        plan = plan_sequential(p, budget_ms=500)
        plan['timeline'][1]['events'].append(plan['timeline'][2]['events'].pop())
        with self.assertRaisesRegex(ValueError, '合区前'):
            verify_sequential(env, plan)
        s['merge'].update(month='2026-12',offset=1)
        self.assertEqual(worker.run_plan(s,r,b)['month'], 1)
        del s['estimate']
        with self.assertRaisesRegex(ValueError, 'rating_unavailable'):
            worker.run_plan(s,r,b)

    def test_future_local_target_can_finish_early_and_still_show_the_later_estimate(self):
        s, r, b = future_case()
        s['members'][2].pop('peer')
        result = self.module().run_plan(s, r, b)
        self.assertEqual(result['month'], 0)
        self.assertEqual(result['merge']['month'], '2027-01')
        self.assertEqual(result['merge']['estimate']['power'], '1598')
        self.assertEqual(result['merge']['prefixes'], [1,4,4,4])

    def test_last_selectable_month_keeps_the_foreign_member_out_until_settlement(self):
        s, r, b = future_case()
        s['merge'].update(month='2027-11', offset=12)
        plan = self.module().run_plan(s, r, b)
        self.assertEqual(plan['month'], 12)
        self.assertEqual(plan['timeline'][-1]['date'], '2027-11-01')
        self.assertTrue(all(not step['events'] for step in plan['timeline'][:-1]))
        s['merge'].update(date='2027-11-30',offset=13)
        later = self.module().run_plan(s,r,b)
        self.assertEqual(later['timeline'][-1]['date'],'2027-11-30')
        self.assertEqual(later['timeline'][-2]['date'],'2027-11-01')
        self.assertTrue(all(not step['events'] for step in later['timeline'][:-1]))

    def test_merge_replaces_both_old_ladders_on_the_event_and_not_before(self):
        worker = self.module()
        from xddq_planner.planner import prepare
        s, r, b = future_case()
        del s['estimate']
        s['merge']['size'] = 32
        for i, rate in enumerate([3,2,1,3,2,1]):
            s['members'].append(dict(id='member_'+chr(101+i)*32, power=str(1100-i*100), own=False,
                                     name='ref', peer=i>=3, rate=rate))
        b['rating']['prefixes'] = [2,4,6,8]
        env = prepare(worker._planner_input(s, r, b))
        self.assertEqual([ranks for _,ranks in env.rank_groups(1,{})], [[1,2,3,4],[1,2,3,4]])
        ordered = sorted(s['members'], key=lambda m:int(m['power']), reverse=True)
        self.assertEqual([env.rates(2,{})[m['id']] for m in ordered], [0,0]+[1]*8)

    def test_64_merge_seven_supremes_gets_one_rank_ladder_even_after_more_settlements(self):
        worker = self.module()
        s, r, b = future_case()
        s['members'] = [dict(id='member_'+str(i).zfill(32),name=str(i),power=str(2000-i*10),
                             own=i<2,peer=i>=32,rate=4 if i<17 else 3 if i<37 else 2) for i in range(65)]
        r['namedIds'] = [s['members'][-1]['id']]
        b['rating']['prefixes'] = [17,37,65,65]
        s['estimate'].update(lowerPower='1939',power='1940',upperPower='1941')
        env = worker.prepare(worker._planner_input(s, r, b))
        for month in [2,3]:
            self.assertEqual(env.rank_groups(month,{})[0][1], [7,16,31,46])
            rates = env.rates(month,{})
            self.assertEqual([rates[m['id']] for m in s['members']], [0]*7+[1]*9+[2]*15+[3]*15+[4]*19)
        from xddq_planner.model import merged_rank_limits
        from planner_rank_audit import rank_boundaries
        for supreme in [0,1,3,4,7,15,45,65]:
            self.assertEqual(merged_rank_limits(supreme,65), [min(n,65) for n in rank_boundaries(supreme)])

    def test_immediate_count_plan_is_normalized_and_verified(self):
        result=self.module().run_plan(snapshot(),request(),bundle())
        self.assertEqual(result['status'],'succeeded')
        self.assertEqual(result['month'],0)
        self.assertTrue(result['verification']['allTargetsPresent'])
        self.assertEqual(result['assumptions']['holdGrowthPercentPer30Days'],1.5)
        self.assertEqual(result['optimality']['globalOptimalityProven'],False)
        self.assertIn('9007199254740993123',json.dumps(result))

    def test_candidate_model_cannot_even_use_cloud_only_fast_path(self):
        b=bundle(); b['status']='candidate'
        with self.assertRaises(ValueError): self.module().run_plan(snapshot(),request(),b)

    def test_monthly_retirement_waits_for_arrival_only_if_member_stays_cloud(self):
        s = snapshot()
        s['members'][0].update(power='1300', rate=4, growthBps=1000)
        s['members'][1].update(power='1200', rate=3, growthBps=1000)
        s['members'][2].update(power='1190', rate=4, growthBps=1000)
        s['members'].append(dict(id='member_'+'d'*32, power='1170', name='outside', rate=3, own=False))
        s['members'].append(dict(id='member_'+'e'*32, power='10', name='cloud', rate=0, own=True))
        r = request()
        entrant = s['members'][2]['id']
        r.update(mode='named', counts=[0]*5, namedIds=[entrant], budgetMs=600)
        b = bundle()
        b['rating']['prefixes'] = [3,4,4,4]
        plan = self.module().run_plan(s, r, b)
        self.assertTrue(all(plan['verification'].values()))
        self.assertEqual(plan['timeline'][0]['events'], [])
        self.assertEqual([e['type'] for e in plan['timeline'][1]['events']], ['retire', 'arrival'])
        # Normal 1309, visible at settlement 1206. Only the missing 103
        # contribute to the release, once the arrival has been validated.
        self.assertEqual(plan['assumptions']['reserveRecoveryPercent'], 90)
        self.assertTrue(plan['assumptions']['unusedGrowthIsAutomaticReserve'])
        self.assertEqual(plan['timeline'][1]['powers'][entrant], '1206')
        self.assertEqual(plan['timeline'][1]['reserveReleases'], {entrant: '92'})
        self.assertEqual(next(m['power'] for m in plan['finalRoster'] if m['id']==entrant), '1298')
        advice = plan['advice']
        self.assertEqual(advice['limits'], [dict(id=entrant, month=1, date='2026-12-01',
            startPower='1190', plannedPower='1206', cap='1246', personalPower='1305')])
        self.assertEqual(advice['scenarios'], dict(faster='passed', personal='passed', slip='passed'))
        self.assertEqual((advice['personalCount'], advice['nearCount']), (3, 3))
        self.assertIn(dict(id=entrant, month=1, low=4, high=4), advice['near'])
        # A slower competitor still allows the baseline but rules out the
        # wider ceiling; lowering their power further breaks both scenarios.
        slower = copy.deepcopy(s)
        slower['members'][3].update(growthBps=0)
        guarded = self.module().run_plan(slower, r, b)['advice']
        self.assertEqual(guarded['scenarios']['personal'], 'passed')
        self.assertEqual(guarded['limits'][0]['cap'], '1206')
        slower['members'][3].update(power='1100')
        risky = self.module().run_plan(slower, r, b)['advice']
        self.assertEqual(risky['scenarios']['personal'], 'changed')
        self.assertEqual(risky['scenarios']['slip'], 'changed')
        self.assertEqual(risky['limits'][0]['cap'], '1206')
        b['rating']['prefixes'] = [2,3,4,5]
        early = self.module().run_plan(s, r, b)
        self.assertEqual(early['timeline'][0]['events'][0]['type'], 'retire')
        self.assertTrue(all(early['verification'].values()))

    def test_solver_keeps_a_new_cloud_member_held_when_release_would_block_next_arrival(self):
        worker = self.module()
        from xddq_planner.planner import prepare, initial_state, replay_schedule
        s, r, b = staggered_admissions()
        first, second = ids = r['namedIds']
        env = prepare(worker._planner_input(s, r, b))
        # If the first arrival releases now, both need the same last slot next month.
        early = {1: ids, 2: {'holds': ids, 'releaseJoined': True}}
        self.assertIsNone(replay_schedule(env, initial_state(env), early, 2))
        result = worker.run_plan(s, r, b)
        self.assertEqual(result['month'], 2)
        _, dec, jan = result['timeline']
        self.assertEqual([(e['id'], e['tier']) for e in dec['events']], [(first, 4)])
        self.assertEqual([(e['id'], e['tier']) for e in jan['events']], [(second, 3)])
        self.assertEqual(set(dec['holds']), set(ids))
        self.assertEqual(set(jan['holds']), set(ids))
        self.assertFalse(dec.get('reserveReleases'))
        # 1050 -> 1155 -> 1270 normally, 1064 -> 1080 held. Recover 90% of 190 once.
        self.assertEqual(jan['powers'][first], '1080')
        self.assertEqual(jan['reserveReleases'], {first: '171', second: '189'})
        self.assertEqual({m['id']: m['power'] for m in result['finalRoster'] if m['id'] in ids},
                         {first: '1251', second: '1388'})
        self.assertTrue(all(result['verification'].values()))
        self.assertEqual(result['advice']['scenarios'], {'faster':'passed', 'slip':'changed'})

    def test_release_after_rating_and_admission_is_not_repeated_or_leaked_to_sibling_plan(self):
        worker = self.module()
        from xddq_planner import advice
        from xddq_planner.planner import (prepare, initial_state, admit, action_sets, advance_state,
                                          summarize, verify_sequential)
        s, r, b = staggered_admissions(last_competitor=1000)
        p = worker._planner_input(s, r, b)
        env = prepare(copy.deepcopy(p))
        first, second = ids = r['namedIds']
        def advance(parent, month, held):
            actions = action_sets(env, parent, env.rates(month-1, parent['powers']), month)
            choice = next(action for action in actions['sets'] if action == set(held))
            return advance_state(env, parent, choice, actions['advance'], month)
        shared = advance(admit(env, initial_state(env), 0, env.currentRates), 1, ids)
        early = summarize(env, advance(shared, 2, [second]))
        later = summarize(env, advance(shared, 2, ids))
        self.assertFalse(shared['timeline'][1].get('reserveReleases'))
        self.assertFalse(later['timeline'][1].get('reserveReleases'))
        self.assertEqual(early['timeline'][1]['powers'][first], '1064')
        self.assertEqual(early['timeline'][1]['reserveReleases'], {first:'81'})
        self.assertEqual(early['timeline'][2]['powers'][first], '1259')  # (1064 + 81) * 1.10
        self.assertEqual(early['timeline'][2]['reserveReleases'], {second:'189'})
        for plan in (early, later):
            self.assertTrue(all(verify_sequential(env, plan).values()))
            advice.replay(p, plan)
        for month, payments in [(1, {first:'81'}), (1, {second:'81'}), (2, {}), (2, {first:'342', second:'189'})]:
            bad = copy.deepcopy(later)
            bad['timeline'][month]['reserveReleases'] = payments
            with self.subTest(month=month, payments=payments), self.assertRaisesRegex(ValueError, '储备释放'):
                verify_sequential(env, bad)

    def test_reserve_is_nonnegative_exact_and_only_available_after_joining(self):
        worker = self.module()
        from xddq_planner import reserve
        cohorts = worker._planner_input(*staggered_admissions())['cohorts']
        power = 9007199254740993123
        gap = power // 10
        bank = reserve.accrue(cohorts, {}, {'a':str(power), 'b':'1000'},
                              {'a':str(power), 'b':'1101'}, {'a','b'}, 30)
        self.assertEqual(bank, {'a':gap})
        self.assertEqual(reserve.settle(bank, set(), set()), (bank, {}))
        self.assertEqual(reserve.settle(bank, {'a'}, {'a'}), (bank, {}))
        self.assertEqual(reserve.settle(bank, {'a'}, set()), ({}, {'a':str(gap * 90 // 100)}))

    def test_untrusted_growth_inputs_do_not_reach_calculation(self):
        for field in (-1, '150', True, 10001):
            s = snapshot()
            s['members'][0]['growthBps'] = field
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, 'planner_invalid_input'):
                self.module().run_plan(s, request(), bundle())

    def test_forged_snapshot_version_and_foreign_name_are_rejected(self):
        for change in ('version','target'):
            r=request()
            if change=='version': r['snapshotVersion']='c'*64
            else: r.update(mode='named', counts=[0,0,0,0,0],namedIds=['member_'+'z'*32])
            with self.subTest(change=change),self.assertRaises(ValueError): self.module().run_plan(snapshot(),r,bundle())

    def test_cannot_recruit_a_member_of_the_target_guild(self):
        s = snapshot()
        r = request()
        r.update(mode='named', counts=[0]*5, namedIds=[s['members'][1]['id']])
        with self.assertRaisesRegex(ValueError, 'planner_invalid_input'):
            self.module().run_plan(s, r, bundle())

    def test_protected_cloud_member_is_not_retired(self):
        r=request(); r.update(capacity=2,protectedIds=['member_'+'b'*32])
        result=self.module().run_plan(snapshot(),r,bundle())
        self.assertNotEqual(result['status'],'succeeded')

    def test_unknown_special_growth_field_is_not_silently_ignored(self):
        r=request(); r['specialGrowth']=[]
        with self.assertRaises(ValueError): self.module().run_plan(snapshot(),r,bundle())

    def test_worker_cli_is_bounded_json_only_and_rejects_duplicate_keys(self):
        p=Path(__file__).with_name('local_alliance_planner.py')
        run=subprocess.run([sys.executable,'-B',str(p)],input='{"schemaVersion":1,"schemaVersion":1}',
                           text=True,capture_output=True,encoding='utf-8')
        self.assertEqual(run.returncode,2)
        self.assertEqual(json.loads(run.stdout),{'type':'error','code':'planner_invalid_input'})
        self.assertEqual(run.stderr,'')

    def test_named_plan_crosses_real_calendar_and_has_independent_replay(self):
        s=snapshot(); s['members'][0]['power']='1000'; s['members'][2].update(power='1300',rate=4)
        r=request(); r.update(mode='named',counts=[0]*5,namedIds=[s['members'][2]['id']],budgetMs=500)
        result=self.module().run_plan(s,r,bundle())
        self.assertEqual(result['month'],1)
        self.assertEqual([x['date'] for x in result['timeline']],['2026-11-03','2026-12-01'])
        self.assertEqual(result['timeline'][1]['powers'][s['members'][2]['id']],'1430')
        self.assertTrue(all(result['verification'].values()))

    def test_default_control_is_nonzero_and_search_does_not_force_unneeded_holds(self):
        s=snapshot(); s['members'][0]['power']='1300'; s['members'][2].update(power='1200',rate=4)
        r=request(); r.update(mode='named',counts=[0]*5,namedIds=[s['members'][2]['id']],budgetMs=1000)
        result=self.module().run_plan(s,r,bundle())
        self.assertEqual(result['month'],1)
        self.assertEqual(result['holderCount'],0)
        from planner_local_policies import LocalPolicies
        from xddq_planner.growth import step_power
        policy=LocalPolicies(bundle(),s['asOfDay'],s['scopeKey'],r['holdGrowthPercent'])
        # The actual injected core branch uses 28/30 of the user's 1.5%, not zero.
        self.assertEqual(step_power('1300',28,hold=True,cohorts={'_localPolicy':policy}),'1318')
        self.assertTrue(all(result['verification'].values()))

    def test_worker_requires_snapshot_bound_quota_not_a_rule_default(self):
        for quota in (None,[2,2,2,2]):
            r=request();r['currentQuota']=quota
            with self.subTest(quota=quota),self.assertRaises(ValueError): self.module().run_plan(snapshot(),r,bundle())

    def test_cli_network_lookup_is_denied_not_used_as_a_data_source(self):
        script=Path(__file__).with_name('local_alliance_planner.py')
        code="import socket,local_alliance_planner as p;p.run_plan=lambda *a: socket.getaddrinfo('localhost',80);raise SystemExit(p.main())"
        data={'schemaVersion':1,'snapshot':snapshot(),'request':request(),'bundle':bundle()}
        run=subprocess.run([sys.executable,'-B','-c',code],input=json.dumps(data),cwd=script.parent,
                           text=True,capture_output=True,encoding='utf-8')
        self.assertEqual(run.returncode,1)
        self.assertEqual(json.loads(run.stdout),{'type':'error','code':'planner_unavailable'})

    def test_cli_succeeds_with_one_json_envelope_and_no_stderr(self):
        script=Path(__file__).with_name('local_alliance_planner.py')
        data={'schemaVersion':1,'snapshot':snapshot(),'request':request(),'bundle':bundle()}
        run=subprocess.run([sys.executable,'-B',str(script)],input=json.dumps(data),
                           text=True,capture_output=True,encoding='utf-8')
        self.assertEqual(run.returncode,0)
        self.assertEqual(len(run.stdout.splitlines()),1)
        self.assertEqual(json.loads(run.stdout)['value']['status'],'succeeded')
        self.assertEqual(run.stderr,'')
