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


class WorkerTests(unittest.TestCase):
    def module(self): return importlib.import_module('local_alliance_planner')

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
