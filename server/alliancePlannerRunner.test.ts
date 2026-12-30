import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { expect,it } from 'vitest'
import { createPlannerRunner, parsePlannerResult } from './alliancePlannerRunner.ts'

it('enforces the scheduled month on both the real simulation and its returned events', async () => {
  const scripts = path.resolve('runtime/scripts')
  const input = JSON.parse(execFileSync('python', ['-B','-c',`import sys,json
sys.path.insert(0,sys.argv[1])
from test_local_alliance_planner import future_case
s,r,b=future_case()
print(json.dumps(dict(schemaVersion=1,snapshot=s,request=r,bundle=b)))`,scripts],{encoding:'utf8',windowsHide:true}))
  const runner = createPlannerRunner({python:'python',scriptPath:path.join(scripts,'local_alliance_planner.py'),cwd:process.cwd()})
  const result = await runner.run(input,new AbortController().signal)
  expect(result.merge).toMatchObject({month:'2027-01',size:64,estimate:{observed:300,middle:145,power:'1598'},prefixes:[1,4,4,4]})
  expect(result.timeline[2].events[0].id).toBe(input.request.namedIds[0])
  const altered = structuredClone(result)
  altered.merge!.prefixes = [1,2,2,2] // Old cumulative-count calculation must not pass replay.
  expect(() => parsePlannerResult({type:'result',value:altered},input)).toThrow()
  const bad = structuredClone(result)
  bad.timeline[1].events.push(bad.timeline[2].events.pop()!)
  expect(() => parsePlannerResult({type:'result',value:bad},input)).toThrow()
  input.bundle.growth.bands[0].upper = '1500'
  const limited = await runner.run(input,new AbortController().signal)
  expect(limited).toMatchObject({status:'incomplete',complete:false,month:null,timeline:[],finalRoster:[],verification:null})
  expect(limited.reason).toContain('预测范围')
  expect(limited.merge).toBeUndefined()
})
it('executes the actual offline worker, verifies immediate plan and preserves large integers',async () => {
  const scripts=path.resolve('runtime/scripts')
  const input=JSON.parse(execFileSync('python',['-B','-c',
    "import sys,json;sys.path.insert(0,sys.argv[1]);from test_local_alliance_planner import snapshot,request;from test_planner_local_policies import bundle;print(json.dumps(dict(schemaVersion=1,snapshot=snapshot(),request=request(),bundle=bundle())))",scripts],{encoding:'utf8',windowsHide:true}))
  const runner=createPlannerRunner({python:'python',scriptPath:path.join(scripts,'local_alliance_planner.py'),cwd:process.cwd()})
  const result=await runner.run(input,new AbortController().signal)
  expect(result.status).toBe('succeeded')
  expect(result.verification?.admissionsAndSlotsChecked).toBe(true)
  expect(result.finalRoster[0].power).toBe('9007199254740993123')
  expect(result.optimality.globalOptimalityProven).toBe(false)
  expect(result.targetMode).toBe('counts')
  expect(result.hypotheticalTargets).toBe(true)
  expect(result.target).toEqual(input.snapshot.target)
  expect(result.timeline[0].quotaBefore).toEqual([1,1,1,1])
  expect(result.advice).toMatchObject({ referenceCount:3, personalCount:0, near:[], limits:[], prefixes:[1,2,3,4] })
  for (const change of [{prefixes:[1,1,1,1]}, {nearCount:1}, {personalCount:1}, {scenarios:{other:'passed'}}, {limits:[{cap:'5'}]}]) {
    expect(() => parsePlannerResult({type:'result',value:{...result,advice:{...result.advice,...change}}},input)).toThrow()
  }
  expect(() => parsePlannerResult({type:'result',value:{...result,verification:null}},input)).toThrow()
  const bad=structuredClone(result);bad.finalRoster[0].power='9007199254740993000'
  bad.snapshotVersion='c'.repeat(64)
  expect(() => parsePlannerResult({type:'result',value:bad},input)).toThrow()
})

it('accepts a real cross-month named plan but rejects altered reference ranks and starting power', async () => {
  const scripts = path.resolve('runtime/scripts')
  const input = JSON.parse(execFileSync('python', ['-B','-c',`import sys,json
sys.path.insert(0,sys.argv[1])
from test_local_alliance_planner import snapshot,request,bundle
s,r,b=snapshot(),request(),bundle()
for m,power,rate in zip(s['members'], ('1300','1200','1190'),(4,3,4)):
 m.update(power=power,rate=rate,growthBps=1000)
s['members'].append(dict(id='member_'+'d'*32,power='1170',name='outside',rate=3,own=False))
s['members'].append(dict(id='member_'+'e'*32,power='10',name='cloud',rate=0,own=True))
r.update(mode='named',counts=[0]*5,namedIds=[s['members'][2]['id']],budgetMs=600)
b['rating']['prefixes']=[3,4,4,4]
print(json.dumps(dict(schemaVersion=1,snapshot=s,request=r,bundle=b)))`,scripts],{encoding:'utf8',windowsHide:true}))
  const runner = createPlannerRunner({python:'python',scriptPath:path.join(scripts,'local_alliance_planner.py'),cwd:process.cwd()})
  const result = await runner.run(input,new AbortController().signal)
  expect(result.advice?.limits[0]).toMatchObject({cap:'1246',personalPower:'1305',startPower:'1190'})
  expect(result.advice?.near).toHaveLength(3)
  const entrant: string = input.request.namedIds[0]
  expect(result.assumptions).toMatchObject({unusedGrowthIsAutomaticReserve:true,reserveRecoveryPercent:90})
  expect(result.timeline[1].reserveReleases).toEqual({[entrant]:'92'})
  expect(result.finalRoster.find(m=>m.id===entrant)?.power).toBe('1298')
  const invalidReleases: Record<string, string>[] = [{[entrant]:'-1'},{[entrant]:'93'},{unknown:'1'},{}]
  for (const invalid of invalidReleases) {
    const corrupted = structuredClone(result)
    corrupted.timeline[1].reserveReleases = invalid
    expect(() => parsePlannerResult({type:'result',value:corrupted},input)).toThrow()
  }
  const bad = structuredClone(result)
  bad.advice!.near[0].high = 500
  expect(() => parsePlannerResult({type:'result',value:bad},input)).toThrow()
  bad.advice!.near = result.advice!.near
  bad.advice!.limits[0].startPower = '11'
  expect(() => parsePlannerResult({type:'result',value:bad},input)).toThrow()
})

it('accepts a real two-month continuation but rejects a payout before joining or while still holding', async () => {
  const scripts = path.resolve('runtime/scripts')
  const input = JSON.parse(execFileSync('python', ['-B','-c',`import sys,json
sys.path.insert(0,sys.argv[1])
from test_local_alliance_planner import staggered_admissions
s,r,b=staggered_admissions()
print(json.dumps(dict(schemaVersion=1,snapshot=s,request=r,bundle=b)))`,scripts],{encoding:'utf8',windowsHide:true}))
  const runner = createPlannerRunner({python:'python',scriptPath:path.join(scripts,'local_alliance_planner.py'),cwd:process.cwd()})
  const result = await runner.run(input,new AbortController().signal)
  const [first, second]: string[] = input.request.namedIds
  expect(result.timeline[1].reserveReleases).toBeUndefined()
  expect(result.timeline[2].reserveReleases).toEqual({[first]:'171',[second]:'189'})
  expect(result.finalRoster.find(m=>m.id===first)?.power).toBe('1251')
  for (const id of [first, second]) {
    const bad = structuredClone(result)
    bad.timeline[1].reserveReleases = {[id]:'1'}
    expect(() => parsePlannerResult({type:'result',value:bad},input)).toThrow()
  }
})

it('round trips partial releases, two post-admission ratings and rejects a second discount',async()=>{
  const scripts = path.resolve('runtime/scripts')
  const input=JSON.parse(execFileSync('python',['-B','-c',
    "import sys,json;sys.path.insert(0,sys.argv[1]);from test_local_alliance_planner import staggered_admissions;s,r,b=staggered_admissions();print(json.dumps(dict(schemaVersion=1,snapshot=s,request=r,bundle=b)))",scripts],{encoding:'utf8',windowsHide:true}))
  const runner=createPlannerRunner({python:'python',scriptPath:path.join(scripts,'local_alliance_planner.py'),cwd:process.cwd()})
  input.request.releaseByDate={'2026-12-01':0,'2027-01-01':50,'2027-02-01':50}
  const result=await runner.run(input,new AbortController().signal)
  expect(result.postRatings?.map(r=>r.date)).toEqual(['2027-02-01','2027-03-01'])
  const [first] = input.request.namedIds
  const post=result.postRatings!
  expect(post[0].reserveBalance[first]).toBe(post[1].reserveBalance[first])
  post[1].reserveBalance[first]='1'
  expect(()=>parsePlannerResult({type:'result',value:result},input)).toThrow()
})
