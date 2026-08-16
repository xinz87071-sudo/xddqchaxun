import { findRegistrationServerForEntityId } from './registrationDiscovery.ts'
import type { LocalCrossSnapshot, RegionRow } from '../src/localData/types.ts'

function normalizeUnionId(value: unknown) {
  return String(value ?? '').trim().replace(/^#/, '')
}

/**
 * A Jiuyou guild uses the exact same cross-detail route as the cross-server
 * list. Unknown catalog ranges stay unlinked instead of inventing a new page.
 */
export function createJiuyouGuildPathResolver(
  regions: readonly RegionRow[],
  _snapshots: readonly LocalCrossSnapshot[],
  excludedUnionIds: ReadonlySet<string> = new Set(),
) {
  return (value: unknown) => {
    const unionId = normalizeUnionId(value)
    if (!unionId) return null
    if (excludedUnionIds.has(unionId)) return null
    const matched = findRegistrationServerForEntityId(regions, unionId)
    return matched
      ? `/guild/cross/${matched.region.id}/${encodeURIComponent(unionId)}`
      : null
  }
}
