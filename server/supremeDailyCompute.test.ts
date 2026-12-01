import { describe,it,expect,vi } from 'vitest'
import { runSupremeDailyCompute } from './supremeDailyCompute.ts'
import type { SupremeDailyClaim, SupremeDailyRow } from './supremeDailyStore.ts'
const now=new Date('2026-11-13T02:00:00Z')
const scope={id:405,name:'test',bid:310001,eid:310032,mergeSize:32,sourceRegionIds:[405],sequenceKey:'servers:6:310001'}
const snapshot={regions:[scope],expandedKeys:new Set<string>()}
const line=(targetDate:string)=>({targetDate,status:'estimated',power:'100',range:null,message:'fixed'})
const batch=()=>({byScope:{405:{scope:{id:405,name:'test',mergeSize:32},asOfDay:'2026-11-13',latestPowerAt:'2026-11-13 01:00:00',anchorAt:'2026-11-01 00:00:00',anchorKind:'monthly',sampleCount:2,supremeCount:1,growthSampleCount:1,today:line('2026-11-13'),nextMonth:line('2026-12-01'),assumptions:null,model:{method:'shared_segments_v1',segment:[1,104],flags:[]},privateRows:['never store']}}})
function setup(status:SupremeDailyClaim['status']='claimed'){
 const store={claim:vi.fn(()=>({status,token:'token'})),publish:vi.fn((_day:string,_token:string,_now:Date,_rows:unknown[])=>true),fail:vi.fn(),
  publishRecalculation:vi.fn((_day:string,_token:string,_now:Date,_rows:SupremeDailyRow[])=>true),failRecalculation:vi.fn()}
 return {store,snapshot:vi.fn(async()=>snapshot),calculate:vi.fn(async()=>batch()),now:()=>now}
}
describe('daily background compute',()=>{
 it('skips already published and busy days before reading model inputs',async()=>{
  for(const status of ['complete','busy'] as const){const options=setup(status);expect((await runSupremeDailyCompute(options)).status).toBe(status);expect(options.snapshot).not.toHaveBeenCalled();expect(options.calculate).not.toHaveBeenCalled()}
 })
 it('computes one batch then publishes sanitized rows once',async()=>{
  const options=setup();expect(await runSupremeDailyCompute(options)).toMatchObject({status:'published',day:'2026-11-13',scopeCount:1,numericScopes:1})
  expect(options.calculate).toHaveBeenCalledTimes(1);expect(options.store.publish).toHaveBeenCalledTimes(1)
  const rows=options.store.publish.mock.calls[0]?.[3] as unknown as Array<{payload:unknown}>
  expect(rows[0].payload).not.toHaveProperty('privateRows');expect(options.store.fail).not.toHaveBeenCalled()
 })
 it('leaves no publication after model failure or incomplete output',async()=>{
  for(const broken of ['error','missing']){const options=setup();options.calculate=vi.fn(async()=>{if(broken==='error')throw new Error('model failed');return {byScope:{}} as ReturnType<typeof batch>})
   await expect(runSupremeDailyCompute(options)).rejects.toThrow();expect(options.store.publish).not.toHaveBeenCalled();expect(options.store.fail).toHaveBeenCalledWith('2026-11-13','token')}
 })
 it('refuses to publish across Shanghai midnight',async()=>{
  const options=setup();let calls=0;options.now=()=>calls++===0?now:new Date('2026-11-13T16:00:00Z')
  await expect(runSupremeDailyCompute(options)).rejects.toThrow('day_changed');expect(options.store.publish).not.toHaveBeenCalled();expect(options.store.fail).toHaveBeenCalled()
 })

 const recalculation={day:'2026-11-13',token:'manual-token',startedAt:new Date('2026-11-13T03:00:00Z')}
 it('uses the manual claim timestamp as the data cutoff and does not claim the normal daily slot',async()=>{
  const options=setup('complete')
  const finished=new Date('2026-11-13T03:05:00Z')
  options.now=()=>finished
  await expect(runSupremeDailyCompute({...options,recalculation})).resolves.toMatchObject({
   status:'published',day:'2026-11-13',scopeCount:1,numericScopes:1,
  })
  expect(options.store.claim).not.toHaveBeenCalled()
  expect(options.calculate).toHaveBeenCalledWith(snapshot,recalculation.startedAt)
  expect(options.store.publish).not.toHaveBeenCalled()
  expect(options.store.publishRecalculation).toHaveBeenCalledWith(recalculation.day,recalculation.token,finished,[
   {scope,payload:expect.objectContaining({today:expect.objectContaining({power:'100'}),nextMonth:expect.objectContaining({targetDate:'2026-12-01'})})},
  ])
  expect(options.store.failRecalculation).not.toHaveBeenCalled()
 })

 it('fails only the manual slot after an incomplete recalculation or midnight rollover',async()=>{
  const running=new Date('2026-11-13T03:01:00Z')
  const midnight=new Date('2026-11-13T16:00:00Z')
  const incomplete=setup()
  incomplete.now=()=>running
  incomplete.calculate=vi.fn(async()=>({byScope:{}} as ReturnType<typeof batch>))
  await expect(runSupremeDailyCompute({...incomplete,recalculation})).rejects.toThrow('daily_batch_incomplete')
  expect(incomplete.store.failRecalculation).toHaveBeenCalledWith(recalculation.day,recalculation.token,running)
  expect(incomplete.store.fail).not.toHaveBeenCalled()
  expect(incomplete.store.publishRecalculation).not.toHaveBeenCalled()
  const rollover=setup()
  let calls=0
  rollover.now=()=>calls++===0?running:midnight
  await expect(runSupremeDailyCompute({...rollover,recalculation})).rejects.toThrow('daily_day_changed')
  expect(rollover.store.failRecalculation).toHaveBeenCalledWith(recalculation.day,recalculation.token,midnight)
  expect(rollover.store.fail).not.toHaveBeenCalled()
  expect(rollover.store.publishRecalculation).not.toHaveBeenCalled()
 })
})
