import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { expect, it } from 'vitest'
import type { PlannerScopeEnvelope } from './alliancePlannerScope.ts'
import { createPlannerDataRunner, parseSupremeEstimate } from './alliancePlannerDataRunner.ts'
import { createPlannerReadinessService } from './alliancePlannerReadiness.ts'
import { createPlannerRunner } from './alliancePlannerRunner.ts'
import { mergeSettlementOffset } from '../shared/alliancePlanner.ts'

it('accepts a single confirmed supreme without relaxing the estimate contract', () => {
  const one = {observed:1, low:1, middle:1, high:1, lowerPower:'100', power:'100', upperPower:'100'}
  expect(parseSupremeEstimate(one)).toEqual(one)
  expect(() => parseSupremeEstimate({...one,observed:0})).toThrow()
  expect(() => parseSupremeEstimate({...one,middle:2})).toThrow()
})

it('uses verified powers from both planes for a month-specific simulation, not a fixed population or extra quota', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'planner-future-'))
  const scripts = path.resolve('runtime/scripts')
  try {
    execFileSync('python', ['-B', '-c', `from pathlib import Path
import sys,json,sqlite3
from planner_test_support import PlannerFixture,seed_current_scope,planner_fixture
from test_planner_local_policies import bundle
from history_db import init_db
root=Path(sys.argv[1]); db=root/'history.sqlite3'; evidence=root/'evidence'; evidence.mkdir()
with sqlite3.connect(db) as c: init_db(c)
with planner_fixture() as template:
 f=PlannerFixture(db,evidence,template.scope)
 seed_current_scope(f)
 f.scope.update(sourceRegionIds=[101,102],currentQuota=[2,3,5,5],
                referenceGuilds=[['test-a',310001,310032],['test-b',310033,310064]])
 f.scope['physicalBounds']['eid']=310064
 f.scope['guilds'][1].update(sourceRegionIds=[102],homeServerId=310033)
 with sqlite3.connect(db) as c:
  for table in ('member_union_status','member_daily_history'):
   c.execute(f"UPDATE {table} SET region_id=102,server_id=310033 WHERE union_id='test-b'")
  c.execute("UPDATE member_monthly_ratings SET region_id=102,rate=4 WHERE union_id='test-b'")
  c.execute("UPDATE member_union_collection_runs SET region_id=102 WHERE union_id='test-b'")
 proof=next(evidence.glob('*.json'))
 data=json.loads(proof.read_text(encoding='utf-8'))
 data['members'][2].update(region_id=102,server_id=310033)
 proof.write_text(json.dumps(data),encoding='utf-8')
 (root/'scope.json').write_text(json.dumps(f.scope),encoding='utf-8')
 model=bundle()
 model['rules']['baseQuotas']=f.scope['currentQuota']
 (root/'bundle.json').write_text(json.dumps(model),encoding='utf-8')`,dir],{cwd:scripts,windowsHide:true})
    const scope = JSON.parse(await readFile(path.join(dir,'scope.json'),'utf8')) as PlannerScopeEnvelope
    const bundle = JSON.parse(await readFile(path.join(dir,'bundle.json'),'utf8'))
    const data = createPlannerDataRunner({python:'python',scriptPath:path.join(scripts,'planner_local_data.py'),
      dbPath:path.join(dir,'history.sqlite3'),evidenceRoot:path.join(dir,'evidence'),cwd:process.cwd()})
    const candidates = await data.simulation(scope, undefined, false)
    expect(candidates.members).toHaveLength(3)
    expect(JSON.stringify(candidates)).not.toMatch(/damageBuff|rate|estimate/)
    const team = await data.simulation(scope)
    expect(team.estimate).toMatchObject({observed:2, power:'9007199254740993123'})
    expect(team.members).toContainEqual(expect.objectContaining({regionId:102, unionId:'test-b', rate:4, damageBuff:null}))
    const service = createPlannerReadinessService({
      ...data, currentDay:()=>planningDay,readSourceVersion:async ()=>'fixture',
      models:async ()=>({bundle,sha256:'d'.repeat(64)}),
      publicId:m=>'member_'+m.playerId.slice(-1).repeat(32),
      resolveScope:async target=>({
        ...scope, merge:{local:'A',peer:'B',size:64,month:target.mergeMonth!,date:target.mergeDate,
          offset:mergeSettlementOffset(planningDay,target.mergeMonth!,target.mergeDate)},
        guildLabels:new Map([
          ['test-a',{unionName:'A',regionLabel:'A',peer:false,bounds:[310001,310032] as [number,number]}],
          ['test-b',{unionName:'B',regionLabel:'B',peer:true,bounds:[310033,310064] as [number,number]}],
        ]),
      }),
    })
    let planningDay = scope.asOfDay
    try {
      const target = {...scope.target,mergeMonth:'2027-01'}
      const first = await service.loadRoster({...target,mergeMonth:'2026-12'})
      const preview = await service.loadRoster(target)
      const plan = await service.load(target)
      expect(preview.readiness).toMatchObject({status:'ready',estimate:{observed:2,middle:1,power:'9007199254740993123'}})
      expect(first.readiness.snapshotVersion).not.toBe(preview.readiness.snapshotVersion)
      expect(plan.readiness.snapshotVersion).toBe(preview.readiness.snapshotVersion)
      const peers = preview.roster!.filter(m=>m.peer)
      expect(peers.map(p=>p.unionId)).toEqual(['test-b'])
      expect(plan.snapshot?.currentQuota).toEqual([2,3,5,5])
      const runner = createPlannerRunner({python:'python',scriptPath:path.join(scripts,'local_alliance_planner.py'),cwd:process.cwd()})
      const result = await runner.run({schemaVersion:1,snapshot:plan.snapshot,bundle:plan.bundle,request:{
        snapshotVersion:preview.readiness.snapshotVersion,mode:'named',counts:[0,0,0,0,0],namedIds:[peers[0].id],
        protectedIds:[],capacity:3,currentQuota:plan.snapshot!.currentQuota,holdGrowthPercent:1.5,budgetMs:500,
      }},new AbortController().signal)
      expect(result.merge).toMatchObject({month:'2027-01',prefixes:[1,3,3,3],estimate:{observed:2,middle:1}})
      expect(result.timeline.find(t=>t.events.some(e=>e.type==='arrival' && e.id===peers[0].id))?.date).toBe('2027-01-01')
      planningDay = '2026-11-04'
      const dated = {...target,mergeDate:'2027-01-16'}
      const overnight = await service.loadRoster(dated)
      expect(overnight.readiness).toMatchObject({status:'ready',asOfDay:planningDay,dataDay:'2026-11-03'})
      expect(overnight.roster?.length).toBe(3)
      const daily = await service.load(dated)
      expect(daily.snapshot?.snapshotVersion).toBe(overnight.readiness.snapshotVersion)
      expect(daily.snapshot?.snapshotVersion).not.toBe(plan.snapshot?.snapshotVersion)
      const exact = await runner.run({schemaVersion:1,snapshot:daily.snapshot,bundle:daily.bundle,request:{
        snapshotVersion:daily.readiness.snapshotVersion,mode:'named',counts:[0,0,0,0,0],namedIds:[peers[0].id],
        protectedIds:[],capacity:3,currentQuota:daily.snapshot!.currentQuota,holdGrowthPercent:1.5,budgetMs:500,
      }},new AbortController().signal)
      expect(exact.target).toEqual(dated)
      expect(exact.timeline.map(step=>step.date)).toEqual([planningDay,'2026-12-01','2027-01-01','2027-01-16'])
      scope.guilds[1].expectedMembers = 65
      const partial = await service.loadRoster(target)
      expect(partial.readiness).toMatchObject({status:'ready',counts:{missingMembers:64,reservedOwn:0}})
      expect(partial.roster).toHaveLength(3)
      expect(partial.roster?.filter(m=>m.peer)).toHaveLength(1)
    } finally { await service.close() }
  } finally { await rm(dir,{recursive:true,force:true}) }
}, 30000)

it('executes the real read-only Python protocol on an isolated fixture', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'planner-runner-'))
  try {
    execFileSync('python', ['-B', '-c', `from pathlib import Path
import sys,json
from planner_test_support import PlannerFixture,seed_current_scope,planner_fixture
from history_db import init_db
import sqlite3
root=Path(sys.argv[1]); db=root/'history.sqlite3'; evidence=root/'evidence'; evidence.mkdir()
with sqlite3.connect(db) as c: init_db(c)
with planner_fixture() as template:
 f=PlannerFixture(db,evidence,template.scope)
 seed_current_scope(f)
 (root/'scope.json').write_text(json.dumps(f.scope),encoding='utf-8')`, dir], { cwd: path.resolve('runtime/scripts'), windowsHide: true })
    const scope = JSON.parse(await readFile(path.join(dir, 'scope.json'), 'utf8')) as PlannerScopeEnvelope
    const config = { python: 'python', scriptPath: path.resolve('runtime/scripts/planner_local_data.py'),
      dbPath: path.join(dir, 'history.sqlite3'), evidenceRoot: path.join(dir, 'evidence'), cwd: process.cwd() }
    const report = await createPlannerDataRunner(config).audit(scope)
    expect(report.dataState).toBe('ready')
    expect(report.counts).toMatchObject({ activeMembers: 3, ratedMembers: 3, ownMembers: 2 })
    expect(JSON.stringify(report)).not.toContain('synthetic-1')
    const loaded = await createPlannerDataRunner(config).snapshot(scope)
    expect(loaded.audit).toEqual(report)
    expect(loaded.snapshot?.members).toHaveLength(3)
    expect(loaded.snapshot?.snapshotVersion).toBe(report.snapshotVersion)
    expect(loaded.snapshot?.members.filter(m => m.own)).toHaveLength(2)
    const incomplete = structuredClone(scope)
    const own = incomplete.guilds.find(g => g.unionId === incomplete.target.unionId)!
    own.expectedMembers = 15
    own.queriedAt = incomplete.asOfDay + ' 20:00:00'
    const partial = await createPlannerDataRunner(config).snapshot(incomplete)
    expect(partial.audit.dataState).toBe('ready')
    expect(partial.snapshot?.reservedOwn).toBe(13)
    expect(partial.snapshot?.members).toHaveLength(3)
    await expect(createPlannerDataRunner({ ...config, dbPath: path.join(dir, 'missing.sqlite3') }).audit(scope))
      .rejects.toMatchObject({ code: 'planner_unavailable' })
    const wrong = path.join(dir, 'wrong.py')
    await writeFile(wrong, `print('{"type":"result","value":{"dataState":"ready"}}')`)
    await expect(createPlannerDataRunner({ ...config, scriptPath: wrong }).audit(scope))
      .rejects.toMatchObject({ code: 'planner_invalid_result' })
  } finally { await rm(dir, { recursive: true, force: true }) }
})
