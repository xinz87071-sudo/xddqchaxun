import type { AdminCrossRegionOption, RegionRow } from './types.ts'

function asInteger(value: unknown): number | null {
  const numeric = Number(value)
  return Number.isSafeInteger(numeric) ? numeric : null
}

function mountainRangeFor(region: RegionRow): string {
  const minSid = asInteger(region.min_sid)
  const maxSid = asInteger(region.max_sid)
  if (minSid == null || maxSid == null || minSid <= 0 || maxSid < minSid) return ''
  return minSid === maxSid ? String(minSid) : `${minSid}-${maxSid}`
}

/** Converts the public region directory into credential-import options. */
export function buildAdminCrossRegionOptions(regions: RegionRow[]): AdminCrossRegionOption[] {
  return regions
    .map((region) => {
      const bid = asInteger(region.bid)
      const eid = asInteger(region.eid)
      if (bid == null || eid == null || bid <= 0 || eid < bid) return null
      return {
        id: region.id,
        name: region.display_name || region.name || `跨服 ${region.id}`,
        bid,
        eid,
        serverRange: `${bid}-${eid}`,
        mountainRange: mountainRangeFor(region),
        sortOrder: asInteger(region.sort_order) ?? region.id,
      }
    })
    .filter((region): region is AdminCrossRegionOption => region != null)
    .sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id)
}
