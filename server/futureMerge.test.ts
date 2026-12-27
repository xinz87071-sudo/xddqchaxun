import { expect, it } from 'vitest'
import type { CurrentRegionDefinition as Region } from '../src/localData/types.ts'
import type { OwnedCrossRegion } from '../src/localData/ownedCrossRegions.ts'
import { futureMergePeer, markFutureMerges } from './futureMerge.ts'
import { sharedSupremeRegions } from './alliancePlannerScope.ts'
import { mergeMonthOffset, mergeSettlementOffset } from '../shared/alliancePlanner.ts'

function side(start:number, id:number, size:4|8|16|32 = 32):Region {
  return {id, name:String(id), displayName:String(id), sortOrder:id, size, bandLabel:`${size}合区`,
    sourceRegionIds:[id], bid:310000+start,eid:310000+start+size-1,minSid:1,maxSid:2,
    sequenceKey:'servers:6:310001',sequenceBaseServerId:310001,
    exportServerSequence:{sequenceKey:'server-order:31:1',prefix:'31',origin:1,start,end:start+size-1}}
}
it.each([4,8,16,32] as const)('pairs two verified %i planes regardless of display order and gaps', size => {
  const a=side(1,111,size), b=side(1+size,222,size), c=side(1+2*size,45,size), d=side(1+3*size,893,size)
  const rows=[d,a,b,c].map(r=>({ ...r, label:r.name,collectedAt:null,alliances:[] })) as OwnedCrossRegion[]
  expect(markFutureMerges(rows,[c,b,a,d]).map(r=>r.nextRegionId)).toEqual([45,222,111,893])
  expect(futureMergePeer(b,[b,c,d])).toBeUndefined()
  expect(futureMergePeer(b,[a,b,c,d,side(1,80,size)])).toBeUndefined()
  expect(markFutureMerges(rows.slice(0,2),[a,b,c,d]).every(r=>!r.nextRegionId)).toBe(true)
})
it('uses a common 32-merge segment beyond one pair but not the next segment',()=>{
  const mountains=Array.from({length:120},(_,i)=>({sid: i+1,bid:310001+i*32,eid:310032+i*32}))
  const regions=[side(1,1),side(33,2),side(65,3),side(1+103*32,104),side(1+104*32,105)]
  expect([...sharedSupremeRegions(regions,1,2,mountains)]).toEqual([1,2,3,104])
  expect(sharedSupremeRegions(regions,1,2,[]).size).toBe(0)
})
it('does not treat a past month or an impossible month as a future merge',()=>{
  expect(mergeMonthOffset('2026-12-27','2027-01')).toBe(1)
  expect(mergeMonthOffset('2026-12-27','2027-12')).toBe(12)
  for(const m of ['2026-12','2026-11','2027-00','2028-01','2027-01-01']) expect(mergeMonthOffset('2026-12-27',m)).toBe(0)
})
it('inserts one extra rating only for a future non-first day in the allowed window',()=>{
  const step = (date:string) => mergeSettlementOffset('2026-12-27',date.slice(0,7),date)
  expect(step('2026-12-28')).toBe(1)
  expect(step('2027-01-01')).toBe(1)
  expect(step('2027-01-02')).toBe(2)
  expect(step('2027-12-31')).toBe(13)
  expect(mergeSettlementOffset('2027-12-29','2028-02','2028-02-29')).toBe(3)
  for (const d of ['2026-12-27','2026-12-26','2027-02-29','2028-01-02']) expect(step(d)).toBe(0)
})
