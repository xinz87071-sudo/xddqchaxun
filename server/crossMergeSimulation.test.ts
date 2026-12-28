import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import type { OwnedCrossRegion } from '../src/localData/ownedCrossRegions.ts'
import type { SimulationRoster, SimulationValues } from '../shared/mergeSimulation.ts'
import { createMergeSimulation, mergedGrades, simulationRequest, simulationResponse } from './crossMergeSimulation.ts'
import { createMemberPublicId } from './memberPublicId.ts'
import { PersonalPoints } from './personalPoints.ts'

const day = '2026-12-27'
const version = 'b'.repeat(64)
const publicId = (region: number, guild: string, player: string) => createMemberPublicId('fixture', region, guild, player)
function fixture() {
  const rows: OwnedCrossRegion[] = [1, 2].map(id => ({
    id, nextRegionId: 3-id, label: String(id), size: 16, bandLabel: '16合区',
    minSid: null, maxSid: null, sourceRegionIds: [100+id], collectedAt: null,
    alliances: [{ id: String(id), unionId: String(id), name: '盟'+id, totalPower: '100', rank: 1,
      sourceRegionId: 100+id, memberCount: 1, allianceTag: null }],
  }))
  const raw = [1,2,3].map(id => ({regionId:100+id, serverId:310000+id, unionId:String(id), name:'同名',
    playerId:'private-'+id, power:String(100+id), rate:id===1 ? 4 : 0, damageBuff:id===1 ? '0' : '111', weakHeal:null}))
  raw.push({...raw[0], playerId:'outside', serverId:310002})
  const read = vi.fn(async () => ({day, members:raw}))
  const load = createMergeSimulation({
    day: () => day, publicId, regions: async () => ({ rows }), read, serverLabels:async () => new Map(),
    resolve: async (target, asOfDay) => ({
      target, asOfDay, ratingMonth:'2026-12', catalogVersion:'fixture', scopeKey:'test', currentQuota:null, issues:[],
      excludedGuilds:0, physicalBounds:{bid:310001,eid:310002,sequenceKey:'test'}, sourceRegionIds:[101,102],
      merge:{size:32, local:'A', peer:'B', month:'2027-01', offset:1},
      populationEvidence:'known-catalog-only',
      guilds: [1,2].map(id=>({unionId:String(id), disposition:'active' as const, sourceRegionIds:[100+id],
        homeServerId:310000+id, queriedAt:day, expectedMembers:1})),
      guildLabels:new Map([1,2].map(id=>[String(id), {unionName:'盟'+id,regionLabel:String(id),peer:id===2,
        bounds:[310000+id,310000+id] as [number,number]}])),
    }),
  })
  return { rows, raw, load, read, signal:new AbortController().signal }
}

it('requires reciprocal, equal-tier visible planes and excludes hidden or out-of-bounds members', async () => {
  const {load,read,rows,signal} = fixture()
  expect(await load(1,3,signal)).toBeNull()
  rows[1].nextRegionId=3
  expect(await load(1,2,signal)).toBeNull()
  rows[1].nextRegionId=1
  rows[1].size=32
  expect(await load(1,2,signal)).toBeNull()
  expect(read).not.toHaveBeenCalled()
  rows[1].size=16
  const full = (await load(1,2,signal))!
  expect(full.members).toHaveLength(2)
  expect(JSON.stringify(full)).not.toMatch(/private-|outside/)
  expect(full.analysis?.forecast).toBe(true)
  expect(full.analysis?.values[publicId(102,'2','private-2')]).toMatchObject({rate:0, mergedRate:4})
  rows[1].alliances=[]
  const partial = await load(1,2,signal)
  expect(partial?.members.map(m=>m.unionId)).toEqual(['1'])
  expect(partial?.analysis?.forecast).toBe(false)
})

it('keeps the free list separate, binds charges to its version and sends no per-player attributes', async () => {
  const {load,raw,signal} = fixture()
  const spend = vi.fn(() => true)
  const preview = (await load(1,2,signal,false))!
  expect(preview).not.toHaveProperty('analysis')
  raw.reverse()
  const full = (await load(1,2,signal))!
  expect(simulationResponse(full,false,null,spend)).toEqual(preview)
  expect(simulationResponse(full,true,null,spend)).toEqual(full)
  const ids = preview.members.map(m=>m.id)
  const request = {version:preview.version, ids}
  for (const list of [[], ['private-1'], [ids[0],ids[0]], Array.from({length:201},(_,i)=>publicId(1,'a',String(i)))]) {
    expect(simulationRequest({...request,ids:list})).toBeNull()
  }
  expect(simulationResponse(full,false,{...request,version},spend)).toBeNull()
  expect(simulationResponse(full,false,{...request,ids:[publicId(1,'a','missing')]},spend)).toBeNull()
  expect(spend).not.toHaveBeenCalled()
  expect(simulationResponse(full,false,simulationRequest(request),()=>false)).toBe(false)
  const result = simulationResponse(full,false,simulationRequest(request),spend)
  expect(spend).toHaveBeenCalledOnce()
  expect(result).toMatchObject({ averages: expect.arrayContaining([
    {key:'damageBuff',mean:5.55,count:2}, {key:'weakHeal',mean:null,count:0}
  ]) })
  expect(result).toHaveProperty(['values',ids[0],'rate'])
  expect(result).not.toHaveProperty(['values',ids[0],'damageBuff'])
  raw[raw.length-1].power='800'
  expect((await load(1,2,signal))?.version).not.toBe(preview.version)
})

it('uses the five-minute account window independent of selection order, with no fee on empty data', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    let now = Date.parse('2026-12-27T00:00:00Z')
    const points = new PersonalPoints(db,()=>now)
    const account = {identityId:123,bound:true,unlimited:false}
    const {load,signal} = fixture()
    const full = (await load(1,2,signal))!
    const ids = full.members.map(m=>m.id)
    const spend = (activity:string) => points.spend(account,activity,String(now)).kind!=='exhausted'
    const post = (who:string[]) => simulationResponse(full,false,simulationRequest({version:full.version,ids:who}),spend)
    post(ids)
    now+=299_999
    post([...ids].reverse())
    expect(points.status(account).spent).toBe(1)
    now++
    post(ids)
    post([ids[0]])
    expect(points.status(account).spent).toBe(3)
    full.analysis!.values[ids[1]]={rate:null,mergedRate:null}
    expect(post([ids[1]])).toBe('empty')
    expect(points.status(account).spent).toBe(3)
  } finally { db.close() }
})

it('uses full-plane integer order, shared 64-merge threshold and unresolved boundary ties', () => {
  const players: SimulationRoster['members'] = [5,4,3,2,1].map((power,i) => ({
    id:String(i), unionId:'u', name:'同名', serverLabel:'服', power:String(9007199254740992n+BigInt(power)),
  }))
  const values: Record<string,SimulationValues> = {}
  players.forEach((m,i)=>{ values[m.id]={rate:[0,2,3,4,4][i],mergedRate:null} })
  mergedGrades([...players].reverse(),values,'9007199254740997')
  expect(players.map(m=>values[m.id].mergedRate)).toEqual([4,3,3,2,0])
  players[3].power=players[2].power
  mergedGrades(players,values)
  expect(players.map(m=>values[m.id].mergedRate)).toEqual([4,4,null,null,0])
})
