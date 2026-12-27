import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { expect,it } from 'vitest'
import { createPlannerRunner, parsePlannerResult } from './alliancePlannerRunner.ts'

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
  const bad = structuredClone(result)
  bad.advice!.near[0].high = 500
  expect(() => parsePlannerResult({type:'result',value:bad},input)).toThrow()
  bad.advice!.near = result.advice!.near
  bad.advice!.limits[0].startPower = '11'
  expect(() => parsePlannerResult({type:'result',value:bad},input)).toThrow()
})
