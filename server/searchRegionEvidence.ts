import type { CurrentRegionCatalog, RegionMemberEvidenceRow } from '../src/localData/types.ts'
import type { FullUnionPoolResult } from '../src/localData/types.ts'
import { createCurrentRegionGuildResolver } from './regionMergeProjection.ts'

/** Auth-free metadata, compiled once per immutable projection generation. */
export function buildSearchRegionEvidence(
  catalog: CurrentRegionCatalog,
  members: readonly RegionMemberEvidenceRow[],
  history: readonly FullUnionPoolResult[],
) {
  const resolve = createCurrentRegionGuildResolver(catalog)
  const dates = new Map<number, Map<string, string>>()
  const add = (sourceRegionId: number, unionId: string, at: string) => {
    const current = resolve(sourceRegionId, unionId)
    if (!current) return
    let unions = dates.get(current.id)
    if (!unions) dates.set(current.id, unions = new Map())
    if (!unions.has(unionId) || at > unions.get(unionId)!) unions.set(unionId, at)
  }
  for (const row of history) {
    const sourceId = Number(row.source_region_id)
    if (Number.isFinite(sourceId)) add(sourceId, String(row.union_id ?? ''), row.queried_at || '')
  }
  for (const row of members) add(row.regionId, row.unionId, row.lastSeenAt)
  return dates
}

/** Hidden guilds are checked anew on EVERY request, not frozen in the cache. */
export function visibleSearchRegionDates(dates: ReturnType<typeof buildSearchRegionEvidence>, excluded: ReadonlySet<string>) {
  const visible = new Map<number, string>()
  for (const [regionId, unions] of dates) {
    for (const [unionId, at] of unions) {
      if (!excluded.has(unionId) && (!visible.has(regionId) || at > visible.get(regionId)!)) visible.set(regionId, at)
    }
  }
  return visible
}
