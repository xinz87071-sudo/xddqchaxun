import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import type { OwnedCrossRegion } from '../src/localData/ownedCrossRegions.ts'
import { parseSimulationLine, simulationRate, type SimulationRoster, type SimulationValues } from '../shared/mergeSimulation.ts'
import { createMergeSimulation, mergedGrades, simulationRequest, simulationResponse } from './crossMergeSimulation.ts'
import { createMemberPublicId } from './memberPublicId.ts'
import { PersonalPoints } from './personalPoints.ts'

const day = '2026-12-27'
const version = 'b'.repeat(64)
const publicId = (region: number, guild: string, player: string) => createMemberPublicId('fixture', region, guild, player)
function fixture(siteLine?:{size:number;today:string}) {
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
      merge:{size:32, local:'A', peer:'B', month:'2027-01', offset:1,siteLine},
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
  expect(partial?.analysis?.forecast).toBe(true)
  expect(partial?.analysis?.missingMembers).toBeUndefined() // no counts from hidden guilds
})

it('uses even one verified member without projecting missing members into the roster', async () => {
  const {load,rows,raw,signal} = fixture()
  raw.splice(1)
  const partial = (await load(1,2,signal))!
  expect(partial.analysis).toMatchObject({forecast:true,missingMembers:1})
  expect(partial.members).toHaveLength(1)
  expect(partial.analysis?.values[partial.members[0].id]).toMatchObject({rate:4,mergedRate:4})
  delete rows[0].nextRegionId
  expect(await load(1,2,signal)).toBeNull()
})

it('forecasts a 447/452 pair using the shared line and keeps incomplete ratings out of the grade pool', async () => {
  const {rows,signal} = fixture()
  for (const side of rows) side.size=32
  const sizes = [68,68,64,53,5,68,65,61]
  const directory = sizes.map((memberCount,i) => ({
    ...rows[i<5?0:1].alliances[0], id:'g'+i, unionId:'g'+i, memberCount,
  }))
  rows[0].alliances = directory.slice(0,5)
  rows[1].alliances = directory.slice(5)
  const members = directory.flatMap((g,i)=>Array.from({length:i===4?0:g.memberCount},(_,j)=>({
    unionId:g.unionId, regionId:g.sourceRegionId, serverId:310000+g.sourceRegionId-100,
    playerId:g.id+'-'+j,name:'成员',power:String(2000-i*100-j),rate:(j%5) as number|null,
  })))
  let directoryIncomplete = false
  const estimate = {observed:120,low:56,middle:58,high:60,lowerPower:'1800',power:'1900',upperPower:'2000'}
  let hasEstimate = true
  const load = createMergeSimulation({day:()=>day, regions:async()=>({rows}),publicId,serverLabels:async()=>new Map(),
    resolve:async(target,asOfDay)=>({
      target,asOfDay,ratingMonth:'2026-12',catalogVersion:'fixture',scopeKey:'test',currentQuota:null,
      issues:directoryIncomplete ? [{code:'pool_incomplete',message:'目录不完整'}] : [],
      excludedGuilds:0,physicalBounds:{bid:310001,eid:310002,sequenceKey:'fixture'},sourceRegionIds:[101,102],
      merge:{size:64,local:'A',peer:'B',month:'2027-01',offset:1},populationEvidence:'known-catalog-only',
      referenceGuilds:[['g0',310001,310002]],
      guilds:directory.map((g,i)=>({unionId:g.unionId,disposition:i===4?'unavailable' as const:'active' as const,
        sourceRegionIds:[g.sourceRegionId],homeServerId:null,queriedAt:i===4?null:day,expectedMembers:g.memberCount})),
      guildLabels:new Map(directory.filter(g=>g.id!=='g4').map(g=>[g.unionId,{peer:g.sourceRegionId===102,
        regionLabel:'区',unionName:g.name,bounds:[310001,310002] as [number,number]}])),
    }),
    read:async scope=>({day,members,estimate:scope.referenceGuilds && hasEstimate ? estimate : null}),
  })
  const roster = (await load(1,2,signal))!
  expect(roster.members).toHaveLength(447)
  expect(roster.analysis).toMatchObject({forecast:true,missingMembers:5,supremeLine:'1900'})
  expect(Object.values(roster.analysis!.values).filter(m=>m.mergedRate===4)).toHaveLength(69)
  members[0].rate = null
  const partial = (await load(1,2,signal))!
  expect(partial.analysis).toMatchObject({forecast:true,missingMembers:6})
  expect(partial.analysis!.values[publicId(101,'g0','g0-0')].mergedRate).toBeNull()
  expect(partial.analysis!.allowCustomLine).toBe(true)
  const unknown = partial.members.find(m=>partial.analysis!.values[m.id].rate==null)!
  const below = partial.members.find(m=>m.power==='1950')!
  const spend = vi.fn(()=>true)
  const result = simulationResponse(partial,false,{version:partial.version,ids:[unknown.id,below.id]},spend)
  if (!result || typeof result!=='object' || !('values' in result)) throw new Error('expected a paid analysis')
  expect(Object.keys(result.values)).toEqual([unknown.id,below.id])
  expect(result.values[below.id]).not.toHaveProperty('damageBuff')
  expect(simulationRate(result.values[unknown.id],unknown.power,true,'1000')).toBeNull()
  expect(simulationRate(result.values[below.id],below.power,true,'1950')).toBe(4)
  expect(simulationRate(result.values[below.id],below.power,true,'1951')).toBe(3)
  expect(simulationRate(result.values[below.id],below.power,true,'2001')).toBe(0)
  expect(simulationRate(result.values[below.id],below.power,false,'2001')).toBe(0)
  expect(result.values[below.id].mergedRate).toBe(4)
  expect(spend).toHaveBeenCalledOnce()
  hasEstimate=false
  const manualOnly = (await load(1,2,signal))!.analysis!
  expect(manualOnly).toMatchObject({forecast:false,allowCustomLine:true})
  expect(manualOnly.values[below.id].mergedRate).toBeNull()
  expect(simulationRate(manualOnly.values[below.id],below.power,true,'1950')).toBe(4)
  hasEstimate=true
  members.splice(0,6)
  expect((await load(1,2,signal))?.analysis).toMatchObject({forecast:true,missingMembers:11,supremeLine:'1900'})
  directoryIncomplete = true
  directory[4].memberCount = 65
  members.splice(0,100)
  const sparse = await load(1,2,signal)
  expect(sparse?.analysis).toMatchObject({forecast:true,missingMembers:171,supremeLine:'1900'})
  expect(Object.values(sparse!.analysis!.values).some(v=>v.mergedRate!==null)).toBe(true)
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

it.each([0,1,2,3,4,7])('caps peak at ten on a merged board with %i supreme members', supreme => {
  const players = Array.from({length:65},(_,i)=>({
    id:String(i), unionId:i%2?'a':'b', name:'成员', serverLabel:'服', power:String(1000-i),
  }))
  const values:Record<string,SimulationValues> = {}
  for (const m of players) values[m.id]={rate:0,mergedRate:null}
  mergedGrades(players,values,String(1001-supreme))
  const peak = supreme <= 3 ? 10 : 9
  const rates = players.map(m=>values[m.id].mergedRate)
  expect([4,3,2,1,0].map(n=>rates.filter(x=>x===n).length)).toEqual([supreme,peak,15,15,35-supreme-peak])
  expect(rates.slice(supreme+peak-1,supreme+peak+1)).toEqual([3,2])
})

it('uses one ladder for a merged top 65 instead of keeping 30 peak members from two old planes', () => {
  const players = Array.from({length:65},(_,i)=>({
    id:String(i), unionId:i%2?'a':'b', name:'同名', serverLabel:'服', power:String(1000-i),
  }))
  const values:Record<string,SimulationValues> = {}
  players.forEach((m,i)=>{values[m.id]={rate:i<18?4:i<37?3:2,mergedRate:null}})
  mergedGrades([...players].reverse(),values,'994')
  const grades = () => players.map(m=>values[m.id].mergedRate)
  expect([4,3,2,1,0].map(n=>grades().filter(rate=>rate===n).length)).toEqual([7,9,15,15,19])
  mergedGrades(players,values,'998')
  expect([4,3,2,1,0].map(n=>grades().filter(rate=>rate===n).length)).toEqual([3,10,15,15,22])
  players[16].power = players[15].power
  mergedGrades(players,values,'994')
  expect(grades().slice(14,18)).toEqual([3,null,null,2])
})

it('uses full-plane integer order, shared 64-merge threshold and unresolved boundary ties', () => {
  const players: SimulationRoster['members'] = [5,4,3,2,1].map((power,i) => ({
    id:String(i), unionId:'u', name:'同名', serverLabel:'服', power:String(9007199254740992n+BigInt(power)),
  }))
  const values: Record<string,SimulationValues> = {}
  players.forEach((m,i)=>{ values[m.id]={rate:[0,2,3,4,4][i],mergedRate:null} })
  mergedGrades([...players].reverse(),values,'9007199254740997')
  expect(players.map(m=>values[m.id].mergedRate)).toEqual([4,3,3,3,3])
  players[2].power=players[1].power
  mergedGrades(players,values)
  expect(players.map(m=>values[m.id].mergedRate)).toEqual([4,null,null,3,3])
})

it('regrades 16→32 against the site today line rather than retaining the old supreme headcount', async()=>{
  const {load,signal}=fixture({size:32,today:'103'})
  const analysis=(await load(1,2,signal))!.analysis!
  expect(analysis.supremeLine).toBe('103')
  expect(analysis.allowCustomLine).toBeFalsy()
  expect(Object.values(analysis.values).every(v => !v.lineBands)).toBe(true)
  expect(Object.values(analysis.values).map(v=>v.mergedRate)).toEqual([3,3])
})

it('reproduces full-board grades for every custom line, including ties at rank boundaries', () => {
  const base=9007199254740993n
  const players=Array.from({length:82},(_,i)=>({id:String(i),power:String(base-BigInt(i-i%3)),
    unionId:i%2?'a':'b',name:'同名',serverLabel:'服'}))
  const makeValues=():Record<string,SimulationValues>=>Object.fromEntries(players.map(m=>[m.id,{rate:0,mergedRate:null}]))
  const actual=makeValues()
  mergedGrades([...players].reverse(),actual,String(base),true)
  for (let i=-1;i<=83;i++) {
    const line=String(base-BigInt(i))
    const expected=makeValues()
    mergedGrades(players,expected,line)
    expect(players.map(m=>simulationRate(actual[m.id],m.power,true,line)))
      .toEqual(players.map(m=>expected[m.id].mergedRate))
  }
})

it('accepts positive decimal 万亿 without floating-point rounding or silent truncation', () => {
  expect(parseSimulationLine(' 8.67 ')).toBe('8670000000000')
  expect(parseSimulationLine('0.01')).toBe('10000000000')
  expect(parseSimulationLine('9007.21')).toBe('9007210000000000')
  for(const raw of ['','0','0.00','-1','1e2','8.676','1.2.3','abc']) expect(parseSimulationLine(raw)).toBeUndefined()
})
