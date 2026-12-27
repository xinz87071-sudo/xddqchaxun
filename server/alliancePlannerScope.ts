import { createHash } from 'node:crypto'
import type { PlannerIssue, PlannerReadiness, PlannerTarget } from '../shared/alliancePlanner.ts'
import type { CurrentRegionCatalog, FullUnionPoolArtifact } from '../src/localData/types.ts'
import { createCurrentRegionGuildResolver } from './regionMergeProjection.ts'

export interface PlannerScopeEnvelope {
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

export type PlannerGuildLabels = Map<string, { unionName: string; regionLabel: string }>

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

export function buildPlannerScope(input: { target: PlannerTarget; asOfDay: string; catalog: CurrentRegionCatalog
  catalogVersion: string; fullUnionPool: FullUnionPoolArtifact; excludedUnionIds?: ReadonlySet<string> }) {
  const guildLabels: PlannerGuildLabels = new Map()
  const resolver = createCurrentRegionGuildResolver(input.catalog)
  const region = resolver(input.target.regionId, input.target.unionId)
  const valid = region && !region.exportBoundarySource && region.bid != null && region.eid != null
    && region.sequenceKey && Number.isSafeInteger(region.bid) && Number.isSafeInteger(region.eid)
    && region.bid > 0 && region.eid >= region.bid
  const scope: PlannerScopeEnvelope = {
    target: input.target, asOfDay: input.asOfDay, ratingMonth: input.asOfDay.slice(0, 7),
    catalogVersion: input.catalogVersion,
    // A scope key identifies the physical range (sequence/bid/eid), not a
    // daily data version.  Model approvals bind to this stable identity; the
    // catalogVersion stays on the envelope for snapshot/version diagnostics.
    scopeKey: createHash('sha256').update(JSON.stringify(['planner-scope-v1',
      valid ? [region.sequenceKey, region.bid, region.eid] : input.target])).digest('hex'),
    physicalBounds: valid ? { sequenceKey: region.sequenceKey!, bid: region.bid!, eid: region.eid! } : null,
    sourceRegionIds: region?.sourceRegionIds.slice().sort((a, b) => a - b) ?? [],
    guilds: [], currentQuota: null, populationEvidence: valid ? 'known-catalog-only' : 'unresolved', issues: [],
  }
  const block = (code: PlannerIssue['code'], message: string) => {
    if (!scope.issues.some(i => i.code === code)) scope.issues.push({ code, message })
  }
  if (!valid) {
    block('scope_unresolved', '实际服范围尚无法唯一确认')
    return { ...scope, guildLabels, excludedGuilds: 0 }
  }
  // Site-managed exclusions are never collected into the full union pool, so
  // they cannot be part of the expected guild denominator. Keeping them would
  // permanently block every range that still lists a retired alliance.
  const excluded = input.excludedUnionIds
  const skipped = new Set<string>()
  if (excluded?.has(input.target.unionId)) block('pool_incomplete', '目标妖盟已停用，不在当前目录范围内')
  const guilds = new Map<string, PlannerScopeEnvelope['guilds'][number]>()
  for (const unionId of region.unionIds ?? []) {
    if (excluded?.has(unionId)) { skipped.add(unionId); continue }
    guilds.set(unionId, { unionId, sourceRegionIds: scope.sourceRegionIds.slice(), homeServerId: null,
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
      if (owner === region) skipped.add(unionId)
      continue
    }
    if (!owner) {
      if (scope.sourceRegionIds.includes(source)) block('pool_incomplete', '存在范围无法确认的目录目标')
      continue
    }
    if (owner !== region) continue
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
        regionLabel: region.displayName || region.name })
    }
    if (unionId === input.target.unionId && item.disposition === 'active') {
      const grades = row.grade_list ?? []
      const values = [4, 3, 2, 1].map(rate => {
        const matches = grades.filter(g => unsigned(g.rate) === rate)
        return matches.length === 1 ? unsigned(matches[0].limit) : null
      })
      scope.currentQuota = values.every((v): v is number => v !== null)
        ? values as [number, number, number, number] : null
    }
  }
  scope.guilds = [...guilds.values()].sort((a, b) => a.unionId.localeCompare(b.unionId))
  if (!scope.guilds.length || scope.guilds.some(g => g.disposition !== 'active' || g.expectedMembers === null)
      || (input.fullUnionPool.total != null && (input.fullUnionPool.results?.length ?? 0) < input.fullUnionPool.total)) {
    block('pool_incomplete', '已知妖盟目录或成员列表尚不完整')
  }
  return { ...scope, guildLabels, excludedGuilds: skipped.size }
}
