import type { MountainCatalog } from '../src/localData/ownedCrossRegions.ts'

export interface RankingMountainRange {
  minSid: number
  maxSid: number
}

export interface RankingAllianceIdentity {
  regionId: number
  unionId: string
}

export interface RankingAllianceFilter {
  mode: 'include' | 'exclude'
  keys: readonly string[]
}

export type RankingGuildBounds = Pick<RankingMountainRange, 'minSid' | 'maxSid'>
  | { minSid: number | null; maxSid: number | null }
  | null

function catalogRange(catalog: Pick<MountainCatalog, 'minSid' | 'maxSid'>): RankingMountainRange {
  const minSid = Number.isSafeInteger(catalog.minSid) && catalog.minSid > 0 ? catalog.minSid : 0
  const maxSid = Number.isSafeInteger(catalog.maxSid) && catalog.maxSid >= minSid ? catalog.maxSid : minSid
  return { minSid, maxSid }
}

function parseSid(value: unknown): number | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^\d+$/.test(trimmed)) return null
    value = Number(trimmed)
  }
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

/** Resolve a user range against the complete published mountain directory. */
export function normalizeRankingMountainRange(
  minValue: unknown,
  maxValue: unknown,
  catalog: Pick<MountainCatalog, 'minSid' | 'maxSid'>,
): RankingMountainRange {
  const bounds = catalogRange(catalog)
  if (bounds.maxSid === 0) return bounds
  const minSid = Math.max(bounds.minSid, Math.min(bounds.maxSid, parseSid(minValue) ?? bounds.minSid))
  const maxSid = Math.max(bounds.minSid, Math.min(bounds.maxSid, parseSid(maxValue) ?? bounds.maxSid))
  return minSid <= maxSid ? { minSid, maxSid } : { minSid: maxSid, maxSid: minSid }
}

export function isFullRankingMountainRange(
  range: RankingMountainRange,
  catalog: Pick<MountainCatalog, 'minSid' | 'maxSid'>,
): boolean {
  const bounds = catalogRange(catalog)
  return range.minSid === bounds.minSid && range.maxSid === bounds.maxSid
}

/**
 * Resolve complete historical source identities through current ownership and
 * select any guild whose resolved mountain span intersects the requested span.
 * Unknown ownership/bounds are deliberately omitted for partial ranges.
 */
export function buildRankingMountainRangeFilter(
  identities: readonly RankingAllianceIdentity[],
  catalog: Pick<MountainCatalog, 'minSid' | 'maxSid'>,
  range: RankingMountainRange,
  resolveGuild: (sourceRegionId: number, unionId: string) => RankingGuildBounds,
): { mode: 'include'; keys: string[] } | undefined {
  if (isFullRankingMountainRange(range, catalog)) return undefined
  const keys = new Set<string>()
  for (const identity of identities) {
    const bounds = resolveGuild(identity.regionId, identity.unionId)
    if (!bounds || bounds.minSid == null || bounds.maxSid == null) continue
    if (bounds.maxSid < range.minSid || bounds.minSid > range.maxSid) continue
    keys.add(`${identity.regionId}:${identity.unionId}`)
  }
  return { mode: 'include', keys: [...keys].sort() }
}

/** Intersect a resolved mountain include-set with alliance-tag/hidden rules. */
export function intersectRankingAllianceFilters(
  baseFilter: RankingAllianceFilter | undefined,
  mountainFilter: { mode: 'include'; keys: readonly string[] } | undefined,
): { mode: 'include' | 'exclude'; keys: string[] } | undefined {
  if (!mountainFilter) {
    return baseFilter ? { mode: baseFilter.mode, keys: [...baseFilter.keys] } : undefined
  }
  const keys = new Set(mountainFilter.keys)
  if (baseFilter) {
    const baseKeys = new Set(baseFilter.keys)
    for (const key of [...keys]) {
      const included = baseKeys.has(key)
      if (baseFilter.mode === 'include' ? !included : included) keys.delete(key)
    }
  }
  return { mode: 'include', keys: [...keys].sort() }
}
