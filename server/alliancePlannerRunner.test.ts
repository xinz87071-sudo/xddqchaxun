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
  expect(() => parsePlannerResult({type:'result',value:{...result,verification:null}},input)).toThrow()
  const bad=structuredClone(result);bad.finalRoster[0].power='9007199254740993000'
  bad.snapshotVersion='c'.repeat(64)
  expect(() => parsePlannerResult({type:'result',value:bad},input)).toThrow()
})
