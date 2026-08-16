import { findRegistrationServerForEntityId } from './registrationDiscovery.ts'
import type { LocalCrossSnapshot, RegionRow } from '../src/localData/types.ts'

function normalizeUnionId(value: unknown) {
  return String(value ?? '').trim().replace(/^#/, '')
}

/**
 * All visible Jiuyou guilds open the existing cross-detail page. A zero region
 * is reserved for published activity rows absent from the registration catalog.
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
    const regionId = matched?.region.id || 0
    return `/guild/cross/${regionId}/${encodeURIComponent(unionId)}`
  }
}
