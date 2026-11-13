import { describe, expect, it, vi } from 'vitest'
import { createSupremeSegmentLinesService, buildSupremeModelCatalog } from './supremeSegmentLinesService.ts'
import type { SupremeTierSnapshot } from './supremeTierState.ts'

const now = new Date('2026-11-12T12:00:00Z')
const scope = { id:405, name:'测试', bid:310001, eid:310032, mergeSize:32,
  sourceRegionIds:[405], sequenceKey:'servers:6:310001' }
const snapshot: SupremeTierSnapshot = { regions:[scope], expandedKeys:new Set() }
function output() {
  const line = (date:string) => ({ targetDate:date, status:'estimated', power:'110', range:null, message:'模型预测' })
  return { byScope:{405:{scope:{id:405,name:'测试',mergeSize:32},asOfDay:'2026-11-12',
    latestPowerAt:'2026-11-11 00:00:00',anchorAt:'2026-11-01 00:00:00',anchorKind:'monthly',
    sampleCount:2,supremeCount:1,growthSampleCount:0,today:line('2026-11-12'),nextMonth:line('2026-12-01'),
    assumptions:'共享预测',model:{method:'shared_segments_v1',segment:[1,104],flags:['older_observations_extrapolated']},
    privateRows:['must-not-leak']}} }
}

describe('shared segment predictions without local count gates',()=>{
  it('serves sparse-model estimates and coalesces batch work across requests',async()=>{
    const calculate=vi.fn(async()=>output())
    const service=createSupremeSegmentLinesService({version:()=> 'v1',calculate})
    const results=await Promise.all([service.read(snapshot,scope,now),service.read(snapshot,scope,now)])
    expect(results[0].today.power).toBe('110')
    expect(results[0].nextMonth.power).toBe('110')
    expect(results[0].latestPowerAt).toBe('2026-11-11 00:00:00')
    expect(results[0]).not.toHaveProperty('privateRows')
    expect(calculate).toHaveBeenCalledTimes(1)
  })
  it('recalculates when the database version changes',async()=>{
    let version='v1';const calculate=vi.fn(async()=>output())
    const service=createSupremeSegmentLinesService({version:()=>version,calculate})
    await service.read(snapshot,scope,now);version='v2';await service.read(snapshot,scope,now)
    expect(calculate).toHaveBeenCalledTimes(2)
  })
  it('does not reapply label-count gates to model estimates',async()=>{
    for (const counts of [[0,0],[1,0],[1,1]]) {
      const data=output()
      data.byScope[405].sampleCount=counts[0]
      data.byScope[405].supremeCount=counts[1]
      const service=createSupremeSegmentLinesService({version:()=>counts.join(':'),calculate:async()=>data})
      const result=await service.read(snapshot,scope,now)
      expect(result.today.power).toBe('110')
      expect(result.nextMonth.power).toBe('110')
    }
  })
  it('does not hide estimates because segment coverage is non-contiguous or an audit flags uncertainty',async()=>{
    const data=output()
    data.byScope[405].model.flags.push('physical_gap','today_range_too_wide')
    const service=createSupremeSegmentLinesService({version:()=> 'gap',calculate:async()=>data})
    const result=await service.read(snapshot,scope,now)
    expect(result.today.power).toBe('110')
    expect(result.nextMonth.power).toBe('110')
    expect(result.model?.flags).toContain('physical_gap')
  })
  it('still rejects mismatched scope, future observations and malformed numbers',async()=>{
    for (const kind of ['scope','future','number']) {
      const data=output()
      if(kind==='scope')data.byScope[405].scope.id=999
      if(kind==='future')data.byScope[405].latestPowerAt='2026-11-13 00:00:00'
      if(kind==='number')data.byScope[405].today.power='NaN'
      const service=createSupremeSegmentLinesService({version:()=>kind,calculate:async()=>data})
      expect((await service.read(snapshot,scope,now)).today.power).toBeNull()
    }
  })
  it('builds real physical mountain segments and preserves expansion markers',()=>{
    const catalog=buildSupremeModelCatalog(snapshot,[{sid:1,bid:310001,eid:310020},{sid:2,bid:310021,eid:310040}])
    expect(catalog.regions[0]).toMatchObject({id:405,firstMountain:1,lastMountain:2,originMountain:1,expanded:false})
  })
})
