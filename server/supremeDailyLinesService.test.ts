import { describe, it, expect, vi } from 'vitest'
import { createSupremeDailyLinesService } from './supremeDailyLinesService.ts'
import { unavailableSupremeLines } from './supremeLinesService.ts'
const scope={id:405,name:'test',bid:310001,eid:310032,mergeSize:32,sourceRegionIds:[405],sequenceKey:'servers:6:310001'}
const now=new Date('2026-11-13T02:00:00Z')
describe('fixed daily lines request path',()=>{
 it('only reads one fixed day and returns the stored DTO',async()=>{
  const payload=unavailableSupremeLines(now,scope,'fixed');const read=vi.fn(()=>payload)
  const service=createSupremeDailyLinesService({read})
  expect(await service.read(scope,now)).toBe(payload)
  expect(read).toHaveBeenCalledWith('2026-11-13',scope,now)
 })
 it('never computes or creates a result when the day is absent',async()=>{
  const read=vi.fn(()=>null)
  const dto=await createSupremeDailyLinesService({read}).read(scope,now)
  expect(dto.today.power).toBeNull();expect(dto.asOfDay).toBe('2026-11-13')
  expect(read).toHaveBeenCalledTimes(1)
 })
 it('does not query unresolved scopes and safely handles missing/corrupt stores',async()=>{
  const read=vi.fn(()=>{throw new Error('sqlite failure')})
  const service=createSupremeDailyLinesService({read})
  expect((await service.read(null,now)).today.power).toBeNull();expect(read).not.toHaveBeenCalled()
  expect((await service.read(scope,now)).today.power).toBeNull()
 })
})
