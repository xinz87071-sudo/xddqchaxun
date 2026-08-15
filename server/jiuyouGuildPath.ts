import { findRegistrationServerForEntityId } from './registrationDiscovery.ts'
import type { LocalCrossSnapshot, RegionRow } from '../src/localData/types.ts'

function normalizeUnionId(value: unknown) {
  return String(value ?? '').trim().replace(/^#/, '')
}

function snapshotUnionIds(snapshot: LocalCrossSnapshot) {
  return (snapshot.output.topUnions || [])
    .map((union) => union.unionId)
    .map(normalizeUnionId)
    .filter(Boolean)
}

/**
 * Build public Jiuyou links only for guilds that the local cross-detail route
 * can actually resolve. The registration catalog contains more regions than
 * the locally collected snapshots, so a prefix match alone is insufficient.
 */
export function createJiuyouGuildPathResolver(
  regions: readonly RegionRow[],
  snapshots: readonly LocalCrossSnapshot[],
  excludedUnionIds: ReadonlySet<string> = new Set(),
) {
  const availableByRegion = new Map<number, Set<string>>()
  for (const snapshot of snapshots) {
    const regionId = Number(snapshot.regionId)
    if (!Number.isSafeInteger(regionId) || regionId <= 0) continue
    availableByRegion.set(regionId, new Set(snapshotUnionIds(snapshot)))
  }

  return (value: unknown) => {
    const unionId = normalizeUnionId(value)
    if (!unionId) return null
    if (excludedUnionIds.has(unionId)) return null
    const matched = findRegistrationServerForEntityId(regions, unionId)
    if (!matched || !availableByRegion.get(matched.region.id)?.has(unionId)) return null
    return `/guild/cross/${matched.region.id}/${encodeURIComponent(unionId)}`
  }
}
