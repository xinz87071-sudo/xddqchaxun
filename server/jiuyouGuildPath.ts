import type { LocalCrossSnapshot, RegionRow } from '../src/localData/types.ts'

function normalizeUnionId(value: unknown) {
  return String(value ?? '').trim().replace(/^#/, '')
}

/**
 * A Jiuyou guild uses the exact same cross-detail route as the cross-server
 * list. Unknown catalog ranges stay unlinked instead of inventing a new page.
 */
const snapshotUnionRegionCache = new WeakMap<readonly LocalCrossSnapshot[], Map<string, number>>()

function snapshotUnionRegions(snapshots: readonly LocalCrossSnapshot[]) {
  let byUnion = snapshotUnionRegionCache.get(snapshots)
  if (byUnion) return byUnion
  byUnion = new Map<string, number>()
  for (const snapshot of snapshots) {
    const regionId = snapshot.regionId
    if (regionId == null || !Number.isFinite(regionId)) continue
    for (const union of snapshot.output.topUnions || []) {
      const unionId = normalizeUnionId(union.unionId)
      if (unionId && !byUnion.has(unionId)) byUnion.set(unionId, regionId)
    }
  }
  snapshotUnionRegionCache.set(snapshots, byUnion)
  return byUnion
}

export function createJiuyouGuildPathResolver(
  _regions: readonly RegionRow[],
  snapshots: readonly LocalCrossSnapshot[],
  excludedUnionIds: ReadonlySet<string> = new Set(),
) {
  // The monthly board resolves every alliance on each request; scanning all
  // snapshots for each lookup made the public page seconds slow. Build one
  // union -> region index per snapshots generation instead.
  const byUnion = snapshotUnionRegions(snapshots)
  return (value: unknown) => {
    const unionId = normalizeUnionId(value)
    if (!unionId) return null
    if (excludedUnionIds.has(unionId)) return null
    const regionId = byUnion.get(unionId)
    return regionId != null
      ? `/guild/cross/${regionId}/${encodeURIComponent(unionId)}`
      : null
  }
}
