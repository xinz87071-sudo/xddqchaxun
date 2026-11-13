import { describe, it, expect, vi } from 'vitest'
import { createSupremeDailyLinesService } from './supremeDailyLinesService.ts'
import { unavailableSupremeLines } from './supremeLinesService.ts'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSupremeDailyStore } from './supremeDailyStore.ts'
const scope={id:405,name:'test',bid:310001,eid:310032,mergeSize:32,sourceRegionIds:[405],sequenceKey:'servers:6:310001'}
const now=new Date('2026-11-13T02:00:00Z')
describe('fixed daily lines request path',()=>{
 it('only reads one fixed day and returns the stored DTO',async()=>{
  const payload=unavailableSupremeLines(now,scope,'fixed');const read=vi.fn(()=>payload)
  const readPreviousDay=vi.fn(()=>null)
  const service=createSupremeDailyLinesService({read,readPreviousDay})
  expect(await service.read(scope,now)).toBe(payload)
  expect(read).toHaveBeenCalledWith('2026-11-13',scope,now)
  expect(readPreviousDay).not.toHaveBeenCalled()
 })
 it('never computes or creates a result when the day is absent',async()=>{
  const read=vi.fn(()=>null)
  const dto=await createSupremeDailyLinesService({read,readPreviousDay:()=>null}).read(scope,now)
  expect(dto.today.power).toBeNull();expect(dto.asOfDay).toBe('2026-11-13')
  expect(read).toHaveBeenCalledTimes(1)
 })
 it('does not query unresolved scopes and safely handles missing/corrupt stores',async()=>{
  const read=vi.fn(()=>{throw new Error('sqlite failure')})
  const service=createSupremeDailyLinesService({read,readPreviousDay:()=>null})
  expect((await service.read(null,now)).today.power).toBeNull();expect(read).not.toHaveBeenCalled()
  expect((await service.read(scope,now)).today.power).toBeNull()
 })
 it('keeps yesterday visible during a pending or failed run, then switches to today without changing either batch',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'supreme-fallback-'))
  try {
   const file=path.join(root,'daily.sqlite3');const store=createSupremeDailyStore({file})
   const service=createSupremeDailyLinesService({read:store.read,readPreviousDay:store.readPreviousDay})
   const yesterday=unavailableSupremeLines(now,scope,'yesterday fixture')
   const first=store.claim('2026-11-13',now)
   if(first.status!=='claimed')throw new Error('claim failed')
   expect(store.publish('2026-11-13',first.token,now,[{scope,payload:yesterday}])).toBe(true)
   const tomorrow=new Date('2026-11-13T16:00:00Z')
   const previousBytes=readFileSync(file)
   expect(await service.read(scope,tomorrow)).toEqual({...yesterday,dailyFallback:{requestedDay:'2026-11-14'}})
   expect(readFileSync(file)).toEqual(previousBytes)
   const pending=store.claim('2026-11-14',tomorrow)
   if(pending.status!=='claimed')throw new Error('claim failed')
   expect(await service.read(scope,tomorrow)).toEqual({...yesterday,dailyFallback:{requestedDay:'2026-11-14'}})
   store.fail('2026-11-14',pending.token)
   expect(await service.read(scope,tomorrow)).toEqual({...yesterday,dailyFallback:{requestedDay:'2026-11-14'}})
   const retry=store.claim('2026-11-14',tomorrow)
   if(retry.status!=='claimed')throw new Error('claim failed')
   const today=unavailableSupremeLines(tomorrow,scope,'today fixture')
   expect(store.publish('2026-11-14',retry.token,tomorrow,[{scope,payload:today}])).toBe(true)
   const completedBytes=readFileSync(file)
   expect(await service.read(scope,tomorrow)).toEqual(today)
   expect(readFileSync(file)).toEqual(completedBytes)
   expect(store.readPreviousDay(scope,tomorrow)).toEqual(yesterday)
  } finally {rmSync(root,{recursive:true,force:true})}
 })
})
