import type { AdminCrossRegionOption, RegionRow } from './types.ts'

function asInteger(value: unknown): number | null {
  const numeric = Number(value)
  return Number.isSafeInteger(numeric) ? numeric : null
}

export interface CrossRegionMountainRange {
  minSid: number
  maxSid: number
}

export function mountainBoundsForRegion(
  region: Pick<RegionRow, 'min_sid' | 'max_sid'>,
): CrossRegionMountainRange | null {
  const minSid = asInteger(region.min_sid)
  const maxSid = asInteger(region.max_sid)
  if (minSid == null || maxSid == null || minSid <= 0 || maxSid < minSid) return null
  return { minSid, maxSid }
}

function mountainRangeFor(region: RegionRow): string {
  const range = mountainBoundsForRegion(region)
  if (!range) return ''
  return range.minSid === range.maxSid ? String(range.minSid) : `${range.minSid}-${range.maxSid}`
}

/** Converts the public region directory into credential-import options. */
export function buildAdminCrossRegionOptions(regions: RegionRow[]): AdminCrossRegionOption[] {
  return regions
    .map((region) => {
      const bid = asInteger(region.bid)
      const eid = asInteger(region.eid)
      if (bid == null || eid == null || bid <= 0 || eid < bid) return null
      const mountainRange = mountainBoundsForRegion(region)
      return {
        id: region.id,
        name: region.display_name || region.name || `跨服 ${region.id}`,
        bid,
        eid,
        serverRange: `${bid}-${eid}`,
        mountainRange: mountainRangeFor(region),
        mountainMinSid: mountainRange?.minSid ?? null,
        mountainMaxSid: mountainRange?.maxSid ?? null,
        sortOrder: asInteger(region.sort_order) ?? region.id,
      }
    })
    .filter((region): region is AdminCrossRegionOption => region != null)
    .sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id)
}

export function findAdminCrossRegionMountainRange(
  options: readonly AdminCrossRegionOption[],
  regionId: number | null | undefined,
): CrossRegionMountainRange | null {
  if (!Number.isSafeInteger(regionId)) return null
  const option = options.find((row) => row.id === regionId)
  if (!option || option.mountainMinSid == null || option.mountainMaxSid == null) return null
  return { minSid: option.mountainMinSid, maxSid: option.mountainMaxSid }
}
