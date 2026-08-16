import type { LocalCrossSnapshot, RegionRow } from '../src/localData/types.ts'

function normalizeUnionId(value: unknown) {
  return String(value ?? '').trim().replace(/^#/, '')
}

/**
 * A Jiuyou guild uses the exact same cross-detail route as the cross-server
 * list. Unknown catalog ranges stay unlinked instead of inventing a new page.
 */
export function createJiuyouGuildPathResolver(
  _regions: readonly RegionRow[],
  snapshots: readonly LocalCrossSnapshot[],
  excludedUnionIds: ReadonlySet<string> = new Set(),
) {
  return (value: unknown) => {
    const unionId = normalizeUnionId(value)
    if (!unionId) return null
    if (excludedUnionIds.has(unionId)) return null
    const matchedSnapshot = snapshots.find((snapshot) => (
      Number.isFinite(snapshot.regionId)
      && (snapshot.output.topUnions || []).some(
        (union) => normalizeUnionId(union.unionId) === unionId,
      )
    ))
    return matchedSnapshot?.regionId != null
      ? `/guild/cross/${matchedSnapshot.regionId}/${encodeURIComponent(unionId)}`
      : null
  }
}
