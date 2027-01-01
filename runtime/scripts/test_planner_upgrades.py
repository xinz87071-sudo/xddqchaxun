"""Boundary and end-to-end cases for planning; these fixtures do not validate real prediction quality."""
from copy import deepcopy
from datetime import date
import unittest

from local_alliance_planner import _planner_input, run_plan
from planner_local_data import digest
from planner_growth_backtest import evaluate
from planner_test_support import planner_fixture, seed_current_scope
from test_local_alliance_planner import snapshot, request, bundle, future_case, staggered_admissions
from xddq_planner.planner import prepare, admit, initial_state, verify_sequential
from xddq_planner.quota import count_grades
from xddq_planner import reserve


class PlannerUpgradeTests(unittest.TestCase):
    def test_shrinking_roster_waits_for_vacancies_before_admitting_a_recruit(self):
        s, r, b = snapshot(), request(), bundle()
        s['members'] = [
            dict(id='member_'+c*32, name=c, power=str(power), rate=rate, own=i<3)
            for i, (c, power, rate) in enumerate(zip('abcde', [1300,1200,1190,1180,1170], [4,3,2,0,0]))
        ]
        b['rating']['prefixes'] = [1, 2, 3, 3]
        r.update(mode='named', counts=[0]*5, namedIds=[s['members'][3]['id']],
                 protectedIds=[s['members'][0]['id']], budgetMs=1500)
        for reserved in (0, 1):
            with self.subTest(reserved=reserved):
                s['reservedOwn'] = reserved
                r['capacity'] = 2 + reserved
                result = run_plan(s, r, b)
                self.assertEqual(result['status'], 'succeeded')
                self.assertTrue(all(result['verification'].values()))
                self.assertEqual(result['timeline'][0]['events'], [])
                # An unverified seat may also occupy the recruit's grade,
                # postponing admission beyond the two retirements.
                events = [e for step in result['timeline'] for e in step['events']]
                self.assertEqual([e['type'] for e in events], ['retire', 'retire', 'arrival'])
                self.assertEqual({m['id'] for m in result['finalRoster']},
                                 set(r['protectedIds'] + r['namedIds']))
                self.assertEqual(len(result['finalRoster']) + reserved, r['capacity'])

    def test_replay_rejects_arrival_before_retirement_even_if_final_size_fits(self):
        s, r, b = snapshot(), request(), bundle()
        s['reservedOwn'] = 1
        r.update(mode='named', counts=[0]*5, namedIds=[s['members'][2]['id']], capacity=3)
        env = prepare(_planner_input(s, r, b))
        state = admit(env, initial_state(env), 0, env.currentRates)
        plan = dict(timeline=state['timeline'], finalTeam=state['team'])
        self.assertTrue(verify_sequential(env, plan)['admissionsAndSlotsChecked'])
        plan['timeline'][0]['events'].reverse()
        with self.assertRaisesRegex(ValueError, '入盟的等级、名额或人数'):
            verify_sequential(env, plan)

    def test_member_that_becomes_cloud_in_a_later_month_can_free_a_seat(self):
        s, r, b = snapshot(), request(), bundle()
        s['members'] = [
            dict(id='member_'+'a'*32, name='A', power='1300', rate=4, own=True),
            dict(id='member_'+'b'*32, name='B', power='1200', rate=3, own=True),
            dict(id='member_'+'c'*32, name='C', power='1100', rate=2, own=True),
            dict(id='member_'+'d'*32, name='D', power='1050', rate=0, own=False),
        ]
        b['rating']['prefixes'] = [1, 2, 3, 3]
        r.update(mode='named', counts=[0]*5, namedIds=[s['members'][3]['id']],
                 capacity=3, currentQuota=[1, 1, 1, 1], budgetMs=1500)
        result = run_plan(s, r, b)
        self.assertEqual((result['status'], result['month']), ('succeeded', 1))
        self.assertTrue(all(result['verification'].values()))
        self.assertEqual(result['timeline'][0]['events'], [])
        self.assertEqual([e['type'] for e in result['timeline'][1]['events']], ['retire', 'arrival'])
        self.assertEqual(result['timeline'][1]['events'][0]['id'], s['members'][2]['id'])
        self.assertEqual(result['timeline'][1]['events'][1]['id'], r['namedIds'][0])

    def test_low_supreme_count_does_not_inflate_peak_or_delay_other_tiers(self):
        from xddq_planner.model import merged_rank_limits
        from planner_rank_audit import rank_boundaries
        for supreme, peak_end in [(0,10),(1,11),(2,12),(3,13),(4,13),(7,16)]:
            with self.subTest(supreme=supreme):
                expected = [supreme,peak_end,peak_end+15,peak_end+30]
                self.assertEqual(merged_rank_limits(supreme,65),expected)
                self.assertEqual(rank_boundaries(supreme),expected)
                self.assertEqual(merged_rank_limits(supreme,8),[supreme,8,8,8])

    def test_peer_cloud_can_hold_before_merge_but_cannot_join_early(self):
        s, r, b = future_case()
        s['merge'].update(offset=1, month='2026-12')
        s['estimate'].update(power='1200', lowerPower='1199', upperPower='1201')
        b['rules']['baseQuotas'] = r['currentQuota'] = s['currentQuota'] = [1,3,5,5]
        r['protectedIds'] = [m['id'] for m in s['members'] if m['own']]
        target = r['namedIds'][0]
        result = run_plan(s, r, b)
        self.assertEqual(result['month'], 1)
        self.assertEqual(result['timeline'][0]['events'], [])
        self.assertEqual(result['timeline'][1]['holds'], [target])
        self.assertEqual(result['timeline'][1]['events'][-1]['tier'], 1)
        self.assertTrue(all(result['verification'].values()))

    def test_reserved_grade_counts_only_once_and_rate_zero_is_not_unknown(self):
        s, r, b = snapshot(), request(), bundle()
        s.update(reservedOwn=2, reservedTiers=[1,0,0,0,1])
        r.update(capacity=5, mode='named', counts=[0]*5, namedIds=[s['members'][2]['id']])
        s['members'][2]['rate'] = 3
        env = prepare(_planner_input(s,r,b))
        self.assertEqual(env.quota_counts(env.ownIds,env.currentRates),[2,0,0,0,1])
        self.assertEqual(run_plan(s,r,b)['month'],0)
        s['reservedTiers'][1] = 1
        with self.assertRaises(ValueError):
            _planner_input(s,r,b)

    def test_split_tie_occupies_the_two_real_seats_and_replays(self):
        s, r, b = snapshot(), request(), bundle()
        s['members'][0].update(power='1000')
        s['members'][2].update(power='1000', rate=4)
        b['rating']['prefixes'] = [1,2,2,2]
        r.update(mode='named', counts=[0]*5, namedIds=[s['members'][2]['id']])
        env = prepare(_planner_input(s,r,b))
        rates = env.rates(1,{})
        self.assertEqual(count_grades(env.ownIds,rates),[0,0,0,0,1])
        self.assertEqual(env.quota_counts(env.ownIds | env.targetIds,rates),[1,1,0,0,1])
        joined = admit(env,initial_state(env),1,rates)
        self.assertFalse(joined['remaining'])
        self.assertEqual(joined['timeline'][0]['events'][-1]['tiers'],[0,1])
        self.assertEqual(count_grades(joined['team'],rates),[1,1,0,0,1])
        joined = admit(env,{**initial_state(env),'quota':[0,2,1,1]},1,rates)
        self.assertEqual(joined['quota'],[1,1,1,1])  # only one upward transfer needed
        result = run_plan(s,r,b)
        self.assertEqual(result['month'],1)
        self.assertEqual(result['timeline'][-1]['countsAfter'],[1,1,0,0,1])
        self.assertTrue(all(result['verification'].values()))

    def test_site_line_anchor_interpolation_and_no_64_shrink(self):
        s,r,b = future_case()
        del s['estimate']
        s['merge'].update(size=32,month='2026-12',offset=1,
                          siteLine=dict(size=32,today='1400',next=dict(date='2026-12-01',power='1500')))
        result = run_plan(s,r,b)
        self.assertNotIn('estimate', result['merge'])
        self.assertEqual(result['merge']['sitePower'],'1500')
        self.assertEqual(result['merge']['prefixes'],[1,4,4,4])
        s['merge'].update(date='2026-11-17',month='2026-11')
        env = prepare(_planner_input(s,r,b))
        self.assertEqual([env.supreme_line(i) for i in (1,2,3)], ['1450','1500','1650'])
        s['merge']['size'] = 64
        with self.assertRaises(ValueError):
            _planner_input(s,r,b)

    def test_partial_release_carries_exact_credit_and_keeps_finish_date(self):
        s,r,b = staggered_admissions()
        r['releaseByDate'] = {'2026-12-01':0, '2027-01-01':50, '2027-02-01':50}
        result = run_plan(s,r,b)
        self.assertEqual(result['month'],2)
        last = result['timeline'][-1]
        a, c = result['postRatings']
        self.assertEqual([a['date'],c['date']],['2027-02-01','2027-03-01'])
        self.assertEqual(c['reserveReleases'],{})
        for mid in r['namedIds']:
            credit = int(last['reserveReleases'][mid])+int(last['reserveBalance'][mid])
            self.assertEqual(int(last['reserveReleases'][mid]),credit//2)
            self.assertEqual(int(a['reserveReleases'][mid])+int(c['reserveBalance'][mid]),int(last['reserveBalance'][mid]))
        first = r['namedIds'][0]
        self.assertEqual(result['timeline'][1]['reserveBalance'],{first:'81'})
        bad = deepcopy(result)
        bad['timeline'][1]['reserveReleases'] = {first:'1'}
        with self.assertRaisesRegex(ValueError,'储备释放'):
            verify_sequential(prepare(_planner_input(s,r,b)),{**bad,'finalTeam':[m['id'] for m in bad['finalRoster']]})

    def test_custom_release_can_happen_even_while_continuing_to_hold(self):
        from xddq_planner.planner import replay_schedule, summarize
        s,r,b = staggered_admissions(last_competitor=1000)
        r['releaseByDate'] = {'2026-12-01': 10}
        ids = r['namedIds']
        env = prepare(_planner_input(s,r,b))
        plan = summarize(env, replay_schedule(env, initial_state(env), {1:ids,2:ids}, 2))
        self.assertEqual(plan['timeline'][1]['reserveReleases'],{ids[0]:'8'})
        self.assertEqual(plan['timeline'][1]['reserveBalance'],{ids[0]:'73'})
        self.assertIn(ids[0],plan['timeline'][2]['holds'])
        self.assertTrue(all(verify_sequential(env,plan).values()))
        for release in [{'2026-12-15':20}, {'2026-12-01':-1}, {'2026-12-01':True}]:
            with self.assertRaises(ValueError):
                _planner_input(s,dict(r,releaseByDate=release),b)

    def test_balance_not_discounted_twice_and_never_credited_before_admission(self):
        for gap in (2, 103, 9007199254740993123):
            bank = {'a':gap,'b':gap}
            total = 0
            for pct in (7, 33, 50, 0, 100):
                bank, paid = reserve.settle(bank,{'a'},{'a'},pct)
                self.assertNotIn('b', paid)
                total += int(paid.get('a',0))
                self.assertEqual(total+int(reserve.available(bank,{'a'}).get('a',0)),gap*90//100)
            self.assertEqual(bank,{'b':gap})

    def test_extra_midmonth_event_is_one_of_two_followups(self):
        s,r,b = future_case()
        s['members'][2].pop('peer')
        s['merge'].update(date='2026-12-15',month='2026-12',offset=2)
        result = run_plan(s,r,b)
        self.assertEqual(result['month'],0)
        self.assertEqual([row['date'] for row in result['postRatings']],['2026-12-01','2026-12-15'])
        b['growth']['bands'][0]['factors'].pop('14')
        s.pop('merge')
        s.pop('estimate')
        for m in s['members']:
            m.pop('peer',None)
        b['growth']['bands'][0]['factors'].pop('31')
        result = run_plan(s,r,b)
        self.assertTrue(result['complete'])
        self.assertTrue(result['postLimited'])
        self.assertEqual(len(result['postRatings']),1)

    def test_personal_growth_uses_only_approved_forward_windows_bound_to_bands(self):
        s,r,b = snapshot(),request(),bundle()
        s['members'][1]['growthBps'] = 0
        b['validation'].update(testStart='2026-06-01',trainEnd='2026-05-30',testEnd='2026-06-30')
        windows = [dict(start='2026-07-01',end='2026-08-01',samples=120,personalPpm=9900,baselinePpm=10000),
                   dict(start='2026-08-01',end='2026-09-01',samples=120,personalPpm=9800,baselinePpm=10000)]
        b['personalGrowth'] = dict(kind='personal-half-v1',growthSha256=digest(b['growth']['bands']),
                                   enabled=True,periods=windows)
        def projected():
            env = prepare(_planner_input(s,r,b))
            env.ensure_world(1)
            return env.worlds[1]['members'][1]['power']
        self.assertEqual(projected(),'105')
        windows[1]['personalPpm']=10000
        self.assertEqual(projected(),'110')
        windows[1]['personalPpm']=9800
        b['personalGrowth']['growthSha256']='0'*64
        self.assertEqual(projected(),'110')

    def test_backtest_never_reuses_validation_or_enables_itself(self):
        import sqlite3
        from contextlib import closing
        with planner_fixture() as f:
            seed_current_scope(f)
            with closing(sqlite3.connect(f.db_path)) as db:
                with self.assertRaises(ValueError):
                    evaluate(db,bundle(),date(2026,9,30),date(2026,11,1))
                report = evaluate(db,bundle(),date(2026,11,3),date(2026,11,10),7)
                self.assertNotIn('enabled',report)
                self.assertEqual(report['periods'][0]['samples'],0)
