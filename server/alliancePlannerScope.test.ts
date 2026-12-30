import { describe, expect, it } from 'vitest'
import type { CurrentRegionCatalog, CurrentRegionDefinition, FullUnionPoolArtifact } from '../src/localData/types.ts'
import { buildPlannerScope, previousPlannerDay, resolvePlannerScope } from './alliancePlannerScope.ts'
import { createMergeSimulation } from './crossMergeSimulation.ts'
import { plannerSupremeLine } from './plannerSupremeLine.ts'
import { unavailableSupremeLines } from './supremeLinesService.ts'
import { markFutureMerges } from './futureMerge.ts'

const region: CurrentRegionDefinition = { id: 101, sourceRegionIds: [101], unionIds: ['test-a', 'test-b'],
  name: '合成测试', displayName: '合成测试', sortOrder: 1, bid: 310001, eid: 310016,
  minSid: 1, maxSid: 16, size: 16, bandLabel: '16合区', sequenceKey: 'fixture' }
function catalog(regions = [region]): CurrentRegionCatalog {
  return { regions, currentBySourceId: new Map(regions.map(r => [r.id, r])),
    state: { version: 2, updatedAt: '', regions: {} }, diagnostics: {
      sourceRegionCount: 1, currentRegionCount: 1, tierCounts: { 1: 0, 4: 0, 8: 0, 16: 1, 32: 0 },
      guildEvidenceAccepted: 0, guildsRejectedBySourceRange: 0, serverIdsRejectedByWidth: 0,
      remoteServerIdsExcluded: 0, directlyRaisedRegions: 0, propagatedRaisedRegions: 0, mergeBoundariesRejected: 0,
    } }
}
const pool: FullUnionPoolArtifact = { status: 'partial', total: 2, results: [
  { status: 'success', union_id: 'test-a', source_region_id: 101, server_id: 310001, member_count: 2,
    queried_at: '2026-11-03 10:00:00', grade_list: [4, 3, 2, 1].map(rate => ({ rate, limit: String(rate + 1), current: 99 })) },
  { status: 'failed', union_id: 'test-b', source_region_id: 101, server_id: 310002 },
] }
function build(fullUnionPool = pool, current = catalog()) {
  return buildPlannerScope({ target: { regionId: 101, unionId: 'test-a' }, asOfDay: '2026-11-03',
    catalog: current, catalogVersion: 'synthetic', fullUnionPool })
}
describe('planner scope', () => {
  function indexedPair() {
    const regions: CurrentRegionDefinition[] = [0,1].map(i => ({
      ...region, id:1192+i, sourceRegionIds:[1192+i], unionIds:['guild-'+i],
      displayName:i ? '幻雨山13-瀚海山8' : '辰龙山17服-幻雨山12服',
      bid:3116737+16*i, eid:3116752+16*i, minSid:837+i, maxSid:838+i,
      sequenceKey:undefined, exportBoundarySource:i ? 'reference_range' : 'member_span',
      exportServerSequence:{prefix:'31', origin:1, start:16737+16*i, end:16752+16*i, sequenceKey:'server-order:31:1'},
    }))
    const input = { target:{regionId:1192,unionId:'guild-0',mergeMonth:'2026-12'}, asOfDay:'2026-11-03',
      catalog:catalog(regions), catalogVersion:'fixture',
      fullUnionPool:{results:regions.map(r=>({...pool.results![0],source_region_id:r.id,union_id:r.unionIds![0],
        server_id:r.bid!, member_count:1}))} }
    return {regions,input}
  }
  it('loads both rosters of an indexed 16+16 preview even without legacy sequence keys', async () => {
    const {regions,input} = indexedPair()
    const rows = markFutureMerges(regions.map(r=>({
      id:r.id, sourceRegionIds:r.sourceRegionIds, size:r.size, label:r.displayName, bandLabel:r.bandLabel,
      minSid:r.minSid, maxSid:r.maxSid, collectedAt:null,
      alliances:[{id:String(r.id),unionId:r.unionIds![0],name:r.name,sourceRegionId:r.id,totalPower:'123',
        rank:1,memberCount:1,allianceTag:null}],
    })),regions)
    expect(rows.map(r=>r.nextRegionId)).toEqual([1193,1192])
    const scope = resolvePlannerScope(input)
    expect(scope.issues).toEqual([])
    expect(scope.physicalBounds).toEqual({sequenceKey:'server-order:31:1',bid:3116737,eid:3116768})
    expect(scope.merge?.size).toBe(32)
    const reverse = resolvePlannerScope({...input,target:{...input.target,regionId:1193,unionId:'guild-1'}})
    expect(reverse.scopeKey).toBe(scope.scopeKey)
    expect(reverse.guildLabels.get('guild-0')?.peer).toBe(true)
    const load = createMergeSimulation({
      day:()=>input.asOfDay, regions:async()=>({rows}), serverLabels:async()=>new Map(),
      publicId:(_r,_g,id)=>'member_'+id,
      resolve:async (target,asOfDay,expectedPair)=>resolvePlannerScope({...input,target,asOfDay,expectedPair}),
      read:async scope=>({day:scope.asOfDay,members:regions.map((r,i)=>({regionId:r.id,serverId:r.bid,
        unionId:r.unionIds![0],name:r.name,playerId:String(i),power:String(123+i),rate:2}))}),
    })
    const signal = new AbortController().signal
    const preview = await load(1192,1193,signal,false)
    expect(preview?.members.map(m=>m.unionId)).toEqual(['guild-0','guild-1'])
    expect(preview?.analysis).toBeUndefined()
    const ranked = await load(1192,1193,signal)
    expect(ranked?.version).toBe(preview?.version)
    expect(ranked?.analysis?.forecast).toBe(true)
    rows[1].id = 1200
    rows[0].nextRegionId = 1200
    expect(await load(1192,1200,signal)).toBeNull()
  })
  it('keeps historical source-region aliases observed on paired guilds inside the scope', () => {
    const {input} = indexedPair()
    const aliased = { ...input, fullUnionPool: { ...input.fullUnionPool,
      results: input.fullUnionPool.results!.map((row, i) => i === 1 ? { ...row, source_region_id: 756 } : row) } }
    const scope = resolvePlannerScope(aliased)
    expect(scope.issues).toEqual([])
    expect(scope.guilds.find(g => g.unionId === 'guild-1')?.sourceRegionIds).toEqual([756, 1193])
    expect(scope.sourceRegionIds).toEqual([756, 1192, 1193])
    for (const guild of scope.guilds) {
      expect(guild.sourceRegionIds.every(id => scope.sourceRegionIds.includes(id))).toBe(true)
    }
  })
  it('rejects unverified, overlapping, gapped or unrelated indexed peers and keeps single-plane checks', () => {
    const {regions:[a,b],input} = indexedPair()
    const marker = b.exportServerSequence!
    for (const definitions of [
      [a,{...b,exportServerSequence:undefined}],
      [a,{...b,exportServerSequence:{...marker,start:marker.start+1}}],
      [a,{...b,exportServerSequence:{...marker,origin:17,sequenceKey:'server-order:31:17'}}],
      [a,{...b,bid:b.bid!+1,eid:b.eid!+1,exportServerSequence:{...marker,start:marker.start+1,end:marker.end+1}}],
      [a,b,{...b,id:1210,sourceRegionIds:[1210],unionIds:['unrelated']}],
    ]) expect(resolvePlannerScope({...input,catalog:catalog(definitions)}).physicalBounds).toBeNull()
    expect(resolvePlannerScope({...input,target:{regionId:a.id,unionId:'guild-0'}}).physicalBounds).toBeNull()
  })
  it('does not fall back into an old rating month', () => {
    expect(previousPlannerDay('2026-12-01')).toBeNull()
    expect(previousPlannerDay('2027-01-01')).toBeNull()
    expect(previousPlannerDay('2026-12-28')).toBe('2026-12-27')
  })
  it('includes only the paired plane, never its quota or a third plane in the recruitment pool', () => {
    const regions = ['test-a','peer','other'].map((union,i) => ({...region,id:101+i,sourceRegionIds:[101+i],
      sequenceKey:'servers:6:310001',sequenceBaseServerId:310001,unionIds:[union],bid:310001+32*i,eid:310032+32*i,
      size:32 as const, bandLabel:'32合区' as const,displayName:union,
      exportServerSequence:{sequenceKey:'server-order:31:1',prefix:'31',origin:1,start:1+32*i,end:32+32*i}}))
    const input = { target:{regionId:101,unionId:'test-a',mergeMonth:'2027-01'}, asOfDay:'2026-11-03',
      catalog:catalog(regions),catalogVersion:'fixture', mountains:regions.map((r,i)=>({sid:i+1,bid:r.bid,eid:r.eid})),
      fullUnionPool:{results:regions.map((r,i)=>({...pool.results![0],union_id:r.unionIds[0],
        source_region_id:r.id,server_id:r.bid,grade_list:i ? [] : pool.results![0].grade_list}))} }
    const scope=buildPlannerScope(input)
    expect(scope.issues).toEqual([])
    expect(scope.merge).toEqual({size:64,offset:2,month:'2027-01',local:'test-a',peer:'peer'})
    expect(scope.guilds.map(g=>g.unionId)).toEqual(['peer','test-a'])
    expect(scope.referenceGuilds).toHaveLength(3)
    expect(scope.guildLabels.get('peer')?.peer).toBe(true)
    expect(scope.currentQuota).toEqual([5,4,3,2])
    const mid = {...input,target:{...input.target,mergeDate:'2027-01-16'}}
    expect(buildPlannerScope(mid).merge).toMatchObject({offset:3,date:'2027-01-16'})
    const overnight = resolvePlannerScope({...mid,asOfDay:'2026-11-04'})
    expect(overnight).toMatchObject({asOfDay:'2026-11-03',currentQuota:[5,4,3,2],issues:[]})
    expect(overnight.guildLabels.size).toBe(2)
    for (const day of ['2026-11-05','2026-12-01']) {
      expect(resolvePlannerScope({...mid,asOfDay:day}).issues.length).toBeGreaterThan(0)
    }
    const mixed = structuredClone(mid)
    mixed.fullUnionPool.results[0].queried_at='2026-11-04 02:00:00'
    expect(resolvePlannerScope({...mixed,asOfDay:'2026-11-04'}).issues.length).toBeGreaterThan(0)
    const failed = structuredClone(mid)
    failed.fullUnionPool.results[0].stale=true
    expect(resolvePlannerScope({...failed,asOfDay:'2026-11-04'}).issues.length).toBeGreaterThan(0)
    const current=buildPlannerScope({...input,target:{regionId:101,unionId:'test-a'}})
    expect(current.guilds.map(g=>g.unionId)).toEqual(['test-a'])
    expect(scope.scopeKey).not.toBe(current.scopeKey)
    expect(buildPlannerScope({...input,catalog:catalog([regions[0],regions[2]])}).issues[0]?.code).toBe('scope_unresolved')
  })
  it('labels only active guilds in the target’s current cross-server range, including merged sources', () => {
    const merged = { ...region, sourceRegionIds: [101, 103] }
    const other = { ...region, id: 102, sourceRegionIds: [102], unionIds: ['other'], bid: 310017, eid: 310032 }
    const directory = catalog([merged, other])
    directory.currentBySourceId.set(103, merged)
    const scope = build({ results: [pool.results![0],
      { ...pool.results![0], source_region_id: 103, union_id: 'test-b', alliance_name: '同跨服外盟', server_id: 310008 },
      { ...pool.results![0], source_region_id: 102, union_id: 'other', alliance_name: '另一个跨服', server_id: 310017 },
    ] }, directory)
    expect(scope.guildLabels.get('test-b')).toEqual({ unionName: '同跨服外盟', regionLabel: region.displayName })
    expect(scope.guildLabels.has('other')).toBe(false)
    expect(scope.guilds.map(g => g.unionId)).toEqual(['test-a', 'test-b'])
  })
  it('keeps failed and missing known guilds in denominator', () => {
    const scope = build()
    expect(scope.guilds.map(g => g.unionId)).toEqual(['test-a', 'test-b'])
    expect(scope.guilds[1].disposition).toBe('failed')
    expect(build({ results: [pool.results![0]] }).guilds.map(g => g.unionId)).toEqual(['test-a', 'test-b'])
    expect(scope.populationEvidence).toBe('known-catalog-only')
  })
  it('counts directory-only neighbors of any size without using historical players or accepting them as the target', () => {
    const probe = (size:number, unionId='test-a') => buildPlannerScope({
      target:{regionId:101,unionId},asOfDay:'2026-11-03',catalog:catalog(),catalogVersion:'fixture',
      fullUnionPool:{results:[pool.results![0]]}, displayRows:[{id:101,alliances:[
        {id:'b',unionId:'test-b',name:'旧盟',sourceRegionId:101,totalPower:'10',rank:2,memberCount:size,allianceTag:null},
      ]}],
    })
    const scope = probe(5)
    expect(scope.issues).toEqual([])
    expect(scope.guilds[1]).toMatchObject({expectedMembers:5,disposition:'unavailable',queriedAt:null})
    expect(scope.guildLabels.has('test-b')).toBe(false)
    for (const size of [0,6,65]) {
      const partial = probe(size)
      expect(partial.issues).toEqual([])
      expect(partial.guilds[1]).toMatchObject({expectedMembers:size,disposition:'unavailable'})
    }
    expect(probe(5,'test-b').issues.map(i=>i.code)).toContain('pool_incomplete')
  })
  it('reads limit in 4,3,2,1 order, not current', () => {
    expect(build().currentQuota).toEqual([5, 4, 3, 2])
    expect(build({ results: [{ ...pool.results![0], grade_list: [{ rate: 4, current: 99 }] }] }).currentQuota).toBeNull()
  })
  it.each([undefined, 'reference_range', 'member_span'] as const)('does not guess physical bounds from display (%s)', source => {
    const changed = { ...region, ...(source ? { exportBoundarySource: source } : { bid: null }) }
    expect(build(pool, catalog([changed])).physicalBounds).toBeNull()
  })
  it('binds scopeKey to physical range, not the daily catalog version', () => {
    const first = buildPlannerScope({ target: { regionId: 101, unionId: 'test-a' }, asOfDay: '2026-11-03',
      catalog: catalog(), catalogVersion: 'day-one', fullUnionPool: pool })
    const nextDay = buildPlannerScope({ target: { regionId: 101, unionId: 'test-a' }, asOfDay: '2026-11-04',
      catalog: catalog(), catalogVersion: 'day-two', fullUnionPool: pool })
    expect(first.scopeKey).toBe(nextDay.scopeKey)
    expect(first.catalogVersion).not.toBe(nextDay.catalogVersion)
    const moved = buildPlannerScope({ target: { regionId: 101, unionId: 'test-a' }, asOfDay: '2026-11-03',
      catalog: catalog([{ ...region, sequenceKey: 'another-range' }]), catalogVersion: 'day-one', fullUnionPool: pool })
    expect(moved.scopeKey).not.toBe(first.scopeKey)
  })
  it('does not treat old unavailable as an absent target', () => {
    const scope = build({ results: [{ ...pool.results![0], status: 'unavailable', queried_at: '2026-10-01 10:00:00' }] })
    expect(scope.guilds.find(g => g.unionId === 'test-a')?.disposition).toBe('failed')
    expect(scope.issues.map(i => i.code)).toContain('pool_incomplete')
  })
  it('fails closed when the same union has conflicting alias rows', () => {
    const scope = build({ results: [pool.results![0], { ...pool.results![0], member_count: 9 }] })
    expect(scope.issues.map(i => i.code)).toContain('roster_mismatch')
  })
  it('does not resolve duplicate explicit ownership by map insertion order', () => {
    const other = { ...region, id: 102, bid: 310017, eid: 310032 }
    expect(build(pool, catalog([region, other])).issues.map(i => i.code)).toContain('scope_unresolved')
  })
  it('omits site-excluded guilds from the expected denominator', () => {
    const retired = { ...region, unionIds: ['test-a', 'test-b', 'retired-c'] }
    const scope = buildPlannerScope({ target: { regionId: 101, unionId: 'test-a' }, asOfDay: '2026-11-03',
      catalog: catalog([retired]), catalogVersion: 'synthetic', fullUnionPool: pool,
      excludedUnionIds: new Set(['test-b', 'retired-c']) })
    expect(scope.guilds.map(g => g.unionId)).toEqual(['test-a'])
    expect(scope.excludedGuilds).toBe(2)
    expect(scope.guildLabels.has('test-b')).toBe(false)
    expect(scope.guilds.every(g => g.disposition === 'active')).toBe(true)
    expect(scope.issues.map(i => i.code)).not.toContain('pool_incomplete')
  })
  it('ignores stale pool rows of excluded guilds and rejects an excluded target', () => {
    const retired = { ...region, unionIds: ['test-a', 'test-b'] }
    const scope = buildPlannerScope({ target: { regionId: 101, unionId: 'test-a' }, asOfDay: '2026-11-03',
      catalog: catalog([retired]), catalogVersion: 'synthetic', fullUnionPool: { ...pool, total: 2, results: [
        pool.results![0], { status: 'failed', union_id: 'test-b', source_region_id: 101, server_id: 310002 },
      ] }, excludedUnionIds: new Set(['test-b']) })
    expect(scope.guilds.map(g => g.unionId)).toEqual(['test-a'])
    expect(scope.issues).toEqual([])
    const rejected = buildPlannerScope({ target: { regionId: 101, unionId: 'test-b' }, asOfDay: '2026-11-03',
      catalog: catalog([retired]), catalogVersion: 'synthetic', fullUnionPool: pool,
      excludedUnionIds: new Set(['test-b']) })
    expect(rejected.issues.map(i => i.code)).toContain('pool_incomplete')
  })
})

it('borrows the nearest existing target tier, never the opposite sequence or a 64 assumption',async()=>{
  const bounds = {bid:310001,eid:310032,sequenceKey:'fixture'}
  const rows = catalog([region,{...region,id:102,bid:310017,eid:310032},
    {...region,id:103,size:32,bid:310033,eid:310064,sequenceKey:'other'},
    {...region,id:104,size:32,bid:310065,eid:310096},
    {...region,id:105,size:32,bid:310097,eid:310128}])
  const day = '2026-11-03'
  const seen:number[]=[]
  const result = await plannerSupremeLine(rows,bounds,32,day,async(_catalog,scope)=>{
    seen.push(scope.id)
    const row=unavailableSupremeLines(new Date(day),scope,'test')
    row.today={...row.today,status:'estimated',power:'12345678901234567890'}
    row.nextMonth={...row.nextMonth,status:'estimated',power:'13345678901234567890'}
    return row
  })
  expect(seen).toEqual([104])
  expect(result).toEqual({size:32,today:'12345678901234567890',next:{date:'2026-12-01',power:'13345678901234567890'}})
  expect(await plannerSupremeLine(rows,bounds,64,day,async()=>{throw Error('wrong tier')})).toBeUndefined()
  expect(await plannerSupremeLine(rows,bounds,32,day,async(_,scope)=>
    unavailableSupremeLines(new Date(day),scope,'unavailable'))).toBeUndefined()
})
