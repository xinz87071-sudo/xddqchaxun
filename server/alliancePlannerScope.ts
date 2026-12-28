import { createHash } from 'node:crypto'
import { mergeSettlementOffset, type PlannerIssue, type PlannerReadiness, type PlannerTarget, type PlannerMerge } from '../shared/alliancePlanner.ts'
import type { CurrentRegionCatalog, CurrentRegionDefinition, FullUnionPoolArtifact, ReferenceMountain } from '../src/localData/types.ts'
import type { OwnedCrossRegion } from '../src/localData/ownedCrossRegions.ts'
import { indexedServerRange } from '../src/localData/exportScope.ts'
import { createCurrentRegionGuildResolver } from './regionMergeProjection.ts'
import { futureMergePeer } from './futureMerge.ts'
import { selectSupremeScope } from './supremeLinesService.ts'
import { buildSupremeModelCatalog } from './supremeSegmentLinesService.ts'

export interface PlannerScopeEnvelope {
  /** Only in a 64 simulation. Extra guilds supply anonymous reference powers, not recruits. */
  referenceGuilds?: Array<[string, number, number]>
  target: PlannerTarget
  asOfDay: string
  ratingMonth: string
  catalogVersion: string
  scopeKey: string
  physicalBounds: { sequenceKey: string; bid: number; eid: number } | null
  sourceRegionIds: number[]
  guilds: Array<{ unionId: string; sourceRegionIds: number[]; homeServerId: number | null
    expectedMembers: number | null; disposition: 'active' | 'failed' | 'unavailable'; queriedAt: string | null }>
  currentQuota: [number, number, number, number] | null
  populationEvidence: PlannerReadiness['populationEvidence']
  issues: PlannerIssue[]
}

export type PlannerGuildLabels = Map<string, { unionName: string; regionLabel: string; peer?: boolean; bounds?: [number,number] }>

// Keep the current shared 32-tier segment, not one separate threshold per pair.
// Same origin, physical midpoint and 13*tier/4 windows as supreme_segment_model._key.
export function sharedSupremeRegions(regions: CurrentRegionDefinition[], a: number, b: number, mountains: ReferenceMountain[]) {
  const scopes = regions.flatMap(r => {
    const scope = r.size === 32 ? selectSupremeScope(r) : null
    return scope ? [{...scope, sequenceKey:r.sequenceKey!}] : []
  })
  const input = buildSupremeModelCatalog({regions:scopes, expandedKeys:new Set()}, mountains.map(m=>({
    sid:Number(m.sid), bid:Number(m.bid), eid:Number(m.eid),
  })))
  const keys = new Map(input.regions.map(r => {
    const midpoint = Math.floor((r.firstMountain + r.lastMountain) / 2)
    const bucket = Math.floor((midpoint - r.originMountain) / 104)
    return [r.id, JSON.stringify([r.sequenceKey, r.originMountain, bucket])]
  }))
  const segments = new Set([keys.get(a), keys.get(b)])
  if (segments.has(undefined)) return new Set<number>()
  return new Set([...keys].filter(([,key]) => segments.has(key)).map(([id]) => id))
}

function unsigned(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[0-9]+$/.test(value))) return null
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= 0 ? number : null
}
function stamp(value: string | undefined) {
  if (!value) return null
  const local = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(' ', 'T') + '+08:00' : value
  return Number.isFinite(Date.parse(local)) ? local : null
}
function sameDay(value: string | null, day: string) {
  return value !== null && new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value)) === day
}

export function previousPlannerDay(day: string) {
  if (day.endsWith('-01')) return null // a new rating month needs new game evidence
  return new Date(Date.parse(day) - 86400000).toISOString().slice(0,10)
}

/** Between midnight and collection, verify yesterday as a whole, never per guild.
 * The Python audit still has to match all current rosters, run times and proofs. */
export function resolvePlannerScope(input: Parameters<typeof buildPlannerScope>[0]) {
  const current = buildPlannerScope(input)
  const previous = previousPlannerDay(input.asOfDay)
  if (!previous || !current.guilds.length || !current.issues.length ||
      current.issues.some(i=>i.code !== 'pool_incomplete') ||
      !current.guilds.every(g=>g.disposition === 'unavailable' || sameDay(g.queriedAt, previous))) return current
  const prior = buildPlannerScope({...input, asOfDay:previous})
  return prior.issues.length ? current : prior
}

function observedRange(region: CurrentRegionDefinition) {
  return !region.exportBoundarySource && region.sequenceKey && region.bid != null && region.eid != null
    && Number.isSafeInteger(region.bid) && Number.isSafeInteger(region.eid) && region.bid > 0 && region.eid >= region.bid
}

// futureMergePeer already verified the fixed window in both directions. Only
// allow completed boundaries when BOTH sides prove the same physical sequence.
// A 64-merge also needs the original shared supreme segment; keep its rules.
function indexedPairKey(region: CurrentRegionDefinition, peer: CurrentRegionDefinition) {
  if (region.size >= 32 || region.size !== peer.size) return
  const a = indexedServerRange(region), b = indexedServerRange(peer)
  if (!a || !b || a.sequenceKey !== b.sequenceKey || (a.end+1 !== b.start && b.end+1 !== a.start)) return
  if (![region.bid,region.eid,peer.bid,peer.eid].every(Number.isSafeInteger)) return
  return a.sequenceKey
}

export function buildPlannerScope(input: { target: PlannerTarget; asOfDay: string; catalog: CurrentRegionCatalog
  expectedPair?: readonly [number, number]
  displayRows?: Pick<OwnedCrossRegion,'id'|'alliances'>[]
  catalogVersion: string; fullUnionPool: FullUnionPoolArtifact; excludedUnionIds?: ReadonlySet<string>; mountains?: ReferenceMountain[] }) {
  const guildLabels: PlannerGuildLabels = new Map()
  const resolver = createCurrentRegionGuildResolver(input.catalog)
  const region = resolver(input.target.regionId, input.target.unionId)
  const offset = mergeSettlementOffset(input.asOfDay, input.target.mergeMonth ?? '', input.target.mergeDate)
  const peer = region && offset ? futureMergePeer(region, input.catalog.regions) : undefined
  const observed = region && observedRange(region) && (!input.target.mergeMonth || (peer && observedRange(peer)))
  const indexedKey = !observed && region && peer ? indexedPairKey(region,peer) : undefined
  const valid = region && (observed || indexedKey) && (!input.expectedPair ||
    (region.id === input.expectedPair[0] && peer?.id === input.expectedPair[1]))
  const merge: PlannerMerge | undefined = valid && peer ? {
    month:input.target.mergeMonth!, offset, size:region.size*2, local:region.displayName || region.name,
    peer:peer.displayName || peer.name, ...(input.target.mergeDate ? {date:input.target.mergeDate} : {}),
  } : undefined
  const pair = region && peer ? [region,peer] : region ? [region] : []
  const reference = merge?.size === 64 ? sharedSupremeRegions(input.catalog.regions, region!.id, peer!.id, input.mountains ?? []) : null
  const references = new Map<string, [string,number,number]>()
  const scope: PlannerScopeEnvelope = {
    target: {regionId:input.target.regionId,unionId:input.target.unionId}, asOfDay: input.asOfDay, ratingMonth: input.asOfDay.slice(0, 7),
    catalogVersion: input.catalogVersion,
    // A scope key identifies the physical range (sequence/bid/eid), not a
    // daily data version.  Model approvals bind to this stable identity; the
    // catalogVersion stays on the envelope for snapshot/version diagnostics.
    scopeKey: createHash('sha256').update(JSON.stringify(['planner-scope-v1',
      valid ? peer ? ['next', ...pair.map(r=>[indexedKey ?? r.sequenceKey,r.bid,r.eid]).sort()] : [region.sequenceKey, region.bid, region.eid] : input.target])).digest('hex'),
    physicalBounds: valid ? { sequenceKey: indexedKey ?? region.sequenceKey!, bid: Math.min(...pair.map(r=>r.bid!)), eid: Math.max(...pair.map(r=>r.eid!)) } : null,
    sourceRegionIds: [...new Set(pair.flatMap(r=>r.sourceRegionIds))].sort((a,b)=>a-b),
    guilds: [], currentQuota: null, populationEvidence: valid ? 'known-catalog-only' : 'unresolved', issues: [],
  }
  const block = (code: PlannerIssue['code'], message: string) => {
    if (!scope.issues.some(i => i.code === code)) scope.issues.push({ code, message })
  }
  if (!valid) {
    block('scope_unresolved', '实际服范围尚无法唯一确认')
    return { ...scope, guildLabels, excludedGuilds: 0, merge }
  }
  // Site-managed exclusions are never collected into the full union pool, so
  // they cannot be part of the expected guild denominator. Keeping them would
  // permanently block every range that still lists a retired alliance.
  const excluded = input.excludedUnionIds
  const skipped = new Set<string>()
  if (excluded?.has(input.target.unionId)) block('pool_incomplete', '目标妖盟已停用，不在当前目录范围内')
  const guilds = new Map<string, PlannerScopeEnvelope['guilds'][number]>()
  for (const side of pair) for (const unionId of side.unionIds ?? []) {
    if (excluded?.has(unionId)) { skipped.add(unionId); continue }
    if (guilds.has(unionId)) block('roster_mismatch', '两边妖盟归属冲突')
    guilds.set(unionId, { unionId, sourceRegionIds: side.sourceRegionIds.slice().sort((a,b)=>a-b), homeServerId: null,
      expectedMembers: null, disposition: 'failed', queriedAt: null })
  }
  const seen = new Map<string, string>()
  for (const row of input.fullUnionPool.results ?? []) {
    const source = unsigned(row.source_region_id)
    const home = unsigned(row.server_id)
    const unionId = String(row.union_id ?? '').trim()
    if (!source || !unionId) continue
    const owner = resolver(source, unionId, home)
    if (excluded?.has(unionId)) {
      if (owner && pair.includes(owner)) skipped.add(unionId)
      continue
    }
    if (!owner) {
      if (scope.sourceRegionIds.includes(source)) block('pool_incomplete', '存在范围无法确认的目录目标')
      continue
    }
    if (reference?.has(owner.id) && owner.bid != null && owner.eid != null) references.set(unionId, [unionId,owner.bid,owner.eid])
    if (!pair.includes(owner)) continue
    const queriedAt = stamp(row.queried_at)
    const item: PlannerScopeEnvelope['guilds'][number] = { unionId,
      sourceRegionIds: [...new Set([...(guilds.get(unionId)?.sourceRegionIds ?? []), source])].sort((a, b) => a - b),
      homeServerId: home, expectedMembers: unsigned(row.member_count),
      disposition: row.status === 'success' && !row.stale && sameDay(queriedAt, input.asOfDay) ? 'active' : 'failed', queriedAt }
    const signature = JSON.stringify([home, item.expectedMembers, item.disposition, queriedAt, row.grade_list])
    if (seen.has(unionId) && seen.get(unionId) !== signature) {
      block('roster_mismatch', '同一妖盟的目录证据存在冲突')
      item.disposition = 'failed'
      item.expectedMembers = null
    }
    seen.set(unionId, signature)
    guilds.set(unionId, item)
    if (item.disposition === 'active') {
      guildLabels.set(unionId, { unionName: row.alliance_name?.trim() || `妖盟 ${unionId}`,
        regionLabel: owner.displayName || owner.name,
        ...(merge ? {peer:owner === peer, bounds:[owner.bid!, owner.eid!] as [number,number]} : {}) })
    }
    if (owner === region && unionId === input.target.unionId && item.disposition === 'active') {
      const grades = row.grade_list ?? []
      const values = [4, 3, 2, 1].map(rate => {
        const matches = grades.filter(g => unsigned(g.rate) === rate)
        return matches.length === 1 ? unsigned(matches[0].limit) : null
      })
      scope.currentQuota = values.every((v): v is number => v !== null)
        ? values as [number, number, number, number] : null
    }
  }
  for (const row of input.displayRows ?? []) {
    const side = pair.find(r => r.id === row.id)
    if (!side) continue
    for (const g of row.alliances) {
      if (seen.has(g.unionId) || excluded?.has(g.unionId) || g.unionId === input.target.unionId
          || !side.sourceRegionIds.includes(g.sourceRegionId)) continue
      const size = unsigned(g.memberCount)
      // A directory-only neighbor counts towards reported gaps, never supplies
      // stale players or a target. Its size is not a readiness criterion.
      if (size !== null) {
        guilds.set(g.unionId, { unionId:g.unionId, sourceRegionIds:side.sourceRegionIds,
          homeServerId:null, expectedMembers:size, disposition:'unavailable', queriedAt:null })
      } else block('pool_incomplete', '外盟缺少当前采集数据')
    }
  }
  scope.guilds = [...guilds.values()].sort((a, b) => a.unionId.localeCompare(b.unionId))
  // A guild may still have rows under an older source-region alias that the
  // current definition no longer lists. Keep those observed aliases inside
  // the frozen scope so workers can find the roster and validate the subset.
  scope.sourceRegionIds = [...new Set([...scope.sourceRegionIds, ...scope.guilds.flatMap(g => g.sourceRegionIds)])]
    .sort((a, b) => a - b)
  if (!scope.guilds.length || scope.guilds.some(g => g.disposition === 'failed' || g.expectedMembers === null)
      || (input.fullUnionPool.total != null && (input.fullUnionPool.results?.length ?? 0) < input.fullUnionPool.total)) {
    block('pool_incomplete', '已知妖盟目录或成员列表尚不完整')
  }
  if (merge && (![...guildLabels.values()].some(g=>g.peer) || guildLabels.get(input.target.unionId)?.peer !== false))
    block('pool_incomplete', '缺少位面名册')
  if (reference) {
    scope.referenceGuilds = [...references.values()].sort(([a],[b]) => a.localeCompare(b))
    if (!reference.size) block('scope_unresolved','无法确认共享至尊线区域')
  }
  return { ...scope, guildLabels, excludedGuilds: skipped.size, merge }
}
