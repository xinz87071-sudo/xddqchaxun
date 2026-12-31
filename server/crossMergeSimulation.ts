import { createHash } from 'node:crypto'
import type { OwnedCrossRegion } from '../src/localData/ownedCrossRegions.ts'
import { mergedRankLimits, type PlannerTarget } from '../shared/alliancePlanner.ts'
import { simulationAverages, simulationLimit, type SimulationBands, type SimulationRoster, type SimulationValues } from '../shared/mergeSimulation.ts'
import type { PlannerScopeEnvelope, resolvePlannerScope } from './alliancePlannerScope.ts'
import { parseSupremeEstimate } from './alliancePlannerDataRunner.ts'
import { isMemberPublicId } from './memberPublicId.ts'

type Inputs = {
  day: () => string
  regions: () => Promise<{rows:OwnedCrossRegion[]}>
  resolve: (target:PlannerTarget, day:string, expectedPair:readonly [number,number], includeAnalysis:boolean) => Promise<ReturnType<typeof resolvePlannerScope>>
  read: (scope:PlannerScopeEnvelope, signal:AbortSignal, includeAnalysis:boolean) => Promise<Record<string,unknown>>
  serverLabels: () => Promise<Map<number, string>>
  publicId: (region:number, union:string, player:string) => string
}

const digest = (data:unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const attr = (n: unknown) => (typeof n === 'string' || typeof n === 'number') && /^-?\d+(\.\d+)?$/.test(String(n))
  && Number.isFinite(Number(n)) ? Number(n) : null

// Invert the existing rank limits once for the entire rated board. As the line
// falls, each rank enters each band at most once. Clients can then change the
// line locally without another charge or downloading other players' ratings.
function customLineBands(ranked: SimulationRoster['members']) {
  const bands: SimulationBands[] = ranked.map(() => [null, null, null])
  const reached = [0, 0, 0]
  for (let n = 0; n <= ranked.length; n++) {
    const limits = mergedRankLimits(n, ranked.length)
    for (let tier = 0; tier < 3; tier++) {
      while (reached[tier] < limits[tier + 1]) {
        bands[reached[tier]][tier] = n ? ranked[n - 1].power : null
        reached[tier]++
      }
    }
  }
  return bands
}

/** Rank against the full pair, never the 65 people picked for the hypothetical guild. */
export function mergedGrades(members: SimulationRoster['members'], values:Record<string, SimulationValues>, supremeLine?:string, allowCustomLine = false) {
  const ranked = [...members].sort((a,b) => BigInt(a.power) === BigInt(b.power) ? 0 : BigInt(a.power)>BigInt(b.power) ? -1 : 1)
  const bands = allowCustomLine ? customLineBands(ranked) : undefined
  const supreme = supremeLine ? ranked.filter(m => BigInt(m.power) >= BigInt(supremeLine)).length
    : ranked.filter(m => values[m.id].rate === 4).length
  const limits = mergedRankLimits(supreme, ranked.length)
  const grade = (rank:number) => limits.filter(limit => rank <= limit).length
  for (let i=0; i<ranked.length;) {
    let end=i+1
    while (end < ranked.length && ranked[end].power === ranked[i].power) end++
    // A tie across a rank boundary cannot be broken using names or IDs.
    const rate = grade(i+1) === grade(end) ? grade(end) : null
    const start = i
    while (i<end) {
      const value = values[ranked[i++].id]
      value.mergedRate = allowCustomLine && !supremeLine ? null : rate
      if (bands) value.lineBands = {first:bands[start], ...(end-start>1 ? {last:bands[end-1]} : {})}
    }
  }
}

export function createMergeSimulation(inputs:Inputs) {
  return async (left:number, right:number, signal:AbortSignal, includeAnalysis=true): Promise<SimulationRoster | null> => {
    const {rows} = await inputs.regions()
    const a = rows.find(r=>r.id===left), b = rows.find(r=>r.id===right)
    if (!a || !b || a===b || a.nextRegionId!==b.id || b.nextRegionId!==a.id || !a.size || a.size!==b.size) return null
    const anchor = a.alliances[0]
    if (!anchor) return null
    const day = inputs.day()
    const [year,month] = day.split('-').map(Number)
    // The next month selects the same pair and shared segment as planning.
    // This preview uses current powers only, not a projected growth curve.
    const target = {regionId:anchor.sourceRegionId, unionId:anchor.unionId,
      mergeMonth:new Date(Date.UTC(year,month,1)).toISOString().slice(0,7)}
    const {guildLabels, merge, excludedGuilds: _excluded, ...scope} = await inputs.resolve(target,day,[left,right],includeAnalysis)
    if (!merge || !scope.physicalBounds || merge.size !== a.size*2 || scope.issues.some(i=>i.code==='roster_mismatch')) return null
    const visible = new Map([a,b].flatMap((side,i)=>side.alliances.map(g=>[g.unionId,i===1] as const)))
    if (visible.size!==a.alliances.length+b.alliances.length) return null
    // Coverage is descriptive. A missing neighbor must not discard the shared
    // 64-merge reference. Only rank current members of verified, visible guilds.
    const canRank = scope.issues.every(issue => issue.code === 'pool_incomplete')
    const sizes = new Map(scope.guilds.map(g => [g.unionId,g.expectedMembers]))
    const directory = [...a.alliances,...b.alliances]
    scope.guilds = scope.guilds.filter(g=>g.disposition==='active' && visible.has(g.unionId)
      && guildLabels.get(g.unionId)?.peer === visible.get(g.unionId))
    if (!scope.guilds.length) {
      // The pair still exists, but neither side has a current collection.
      return {day:scope.asOfDay, version:digest([scope.asOfDay,left,right,[]]), members:[]}
    }
    if (!includeAnalysis || !canRank) delete scope.referenceGuilds
    const [data,labels] = await Promise.all([inputs.read(scope,signal,includeAnalysis), inputs.serverLabels()])
    if (data.day!==scope.asOfDay || !Array.isArray(data.members) || data.members.length>10000 || inputs.day()!==day) return null
    const allowed = new Map(scope.guilds.map(g=>[g.unionId,g]))
    const members: SimulationRoster['members'] = []
    const values: Record<string,SimulationValues> = {}
    const counts = new Map<string,number>()
    const players = new Set<string>()
    for (const row of data.members) {
      const guild = allowed.get(row?.unionId)
      const bounds = guild && guildLabels.get(guild.unionId)?.bounds
      if (!guild || !bounds || !guild.sourceRegionIds.includes(row.regionId) ||
          !Number.isSafeInteger(row.serverId) || row.serverId<bounds[0] || row.serverId>bounds[1] ||
          typeof row.playerId!=='string' || !row.playerId || players.has(row.playerId) ||
          typeof row.power!=='string' || !/^[1-9]\d{0,79}$/.test(row.power) || typeof row.name!=='string' ||
          (includeAnalysis && row.rate!==null && (!Number.isInteger(row.rate) || row.rate<0 || row.rate>4))) continue
      players.add(row.playerId)
      const id = inputs.publicId(row.regionId,guild.unionId,row.playerId)
      members.push({id, unionId:guild.unionId, name:row.name.slice(0,100), power:row.power,
        serverLabel:labels.get(row.serverId) || '区服 ' + row.serverId})
      if (!includeAnalysis) continue
      if (row.rate != null) counts.set(guild.unionId,(counts.get(guild.unionId) ?? 0)+1)
      values[id] = {rate:row.rate, mergedRate:null, damageBuff:attr(row.damageBuff), damageReduction:attr(row.damageReduction),
        strongHeal:attr(row.strongHeal), weakHeal:attr(row.weakHeal)}
    }
    // A different query plan for a lightweight preview must not invalidate the same roster.
    members.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    const version = digest([scope.asOfDay,left,right,members])
    if (!includeAnalysis) return {day:scope.asOfDay, version, members}
    const supremeLine = merge.size === 64
      ? (data.estimate ? parseSupremeEstimate(data.estimate).power : undefined)
      : (merge.siteLine?.size === merge.size ? merge.siteLine.today : undefined)
    // Never treat an unknown grade as cloud, or rank an unrated player using
    // a selection-specific pool. The power list remains usable for comparison.
    const rated = members.filter(m => values[m.id].rate != null)
    const actual = new Map<string,number>()
    for (const m of members) actual.set(m.unionId,(actual.get(m.unionId) ?? 0)+1)
    const missingMembers = directory.reduce((sum,g) => {
      const expected = sizes.get(g.unionId) ?? g.memberCount
      return sum + Math.max(expected,actual.get(g.unionId) ?? 0) - (counts.get(g.unionId) ?? 0)
    },0)
    const canRegrade = canRank && rated.length > 0
    const allowCustomLine = canRegrade && merge.size === 64
    const forecast = canRegrade && (merge.size !== 64 || Boolean(supremeLine))
    if (canRegrade) mergedGrades(rated,values,supremeLine,allowCustomLine)
    return {day:scope.asOfDay, version, members, analysis:{values,forecast,
      ...(allowCustomLine ? {allowCustomLine} : {}),
      ...(canRegrade && missingMembers ? {missingMembers} : {}), ...(forecast && supremeLine ? {supremeLine} : {})}}
  }
}

export function simulationRequest(input:Record<string,unknown>) {
  const {version, ids} = input
  if (typeof version!=='string' || !/^[0-9a-f]{64}$/.test(version) || !Array.isArray(ids) ||
      ids.length<1 || ids.length>simulationLimit || !ids.every(isMemberPublicId) || new Set(ids).size!==ids.length) return null
  return {version,ids:[...ids].sort() as string[]}
}

export function simulationResponse(roster:SimulationRoster, premium:boolean,
  selection:ReturnType<typeof simulationRequest>, spend:(activity:string)=>boolean) {
  if (!selection) {
    const {members,version,day} = roster
    return premium ? roster : {members,version,day}
  }
  const {ids,version} = selection
  const analysis = roster.analysis
  if (!analysis || version!==roster.version || ids.some(id=>!Object.hasOwn(analysis.values,id))) return null
  const selected = ids.map(id => analysis.values[id])
  const averages = simulationAverages(selected)
  if (!averages.some(a => a.count) && selected.every(m => m.rate == null)) return 'empty'
  const values = Object.fromEntries(ids.map(id => {
    const {rate, mergedRate, lineBands} = analysis.values[id]
    return [id, {rate, mergedRate, ...(lineBands ? {lineBands} : {})}]
  }))
  if (!premium && !spend('compare:simulation:'+digest(ids))) return false
  return {...analysis, values, averages}
}
