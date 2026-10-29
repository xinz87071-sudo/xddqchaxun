import type { AdminCrossRegionOption, MountainReference, RegionRow } from './types.ts'
import { buildMountainBounds } from './ownedCrossRegions.ts'
import { buildPhysicalServerIndex } from './physicalServerIndex.ts'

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

function formatMountainRange(range: { minSid: number | null; maxSid: number | null } | null): string {
  if (!range || range.minSid == null || range.maxSid == null) return ''
  return range.minSid === range.maxSid ? String(range.minSid) : `${range.minSid}-${range.maxSid}`
}

/** Converts the public region directory into credential-import options. */
export function buildAdminCrossRegionOptions(
  regions: RegionRow[],
  reference?: MountainReference,
): AdminCrossRegionOption[] {
  const physicalServers = reference === undefined ? null : buildPhysicalServerIndex(reference)
  const derivedMountainBounds = physicalServers == null ? buildMountainBounds(regions) : null
  return regions
    .map((region) => {
      const bid = asInteger(region.bid)
      const eid = asInteger(region.eid)
      if (bid == null || eid == null || bid <= 0 || eid < bid) return null
      let mountainRange: CrossRegionMountainRange | null
      if (physicalServers) {
        let minSid: number | null = null
        let maxSid: number | null = null
        for (let serverId = bid; serverId <= eid; serverId += 1) {
          const physical = physicalServers.get(serverId)
          if (physical?.kind !== 'mountain' || physical.mountainSid == null) continue
          minSid = minSid == null ? physical.mountainSid : Math.min(minSid, physical.mountainSid)
          maxSid = maxSid == null ? physical.mountainSid : Math.max(maxSid, physical.mountainSid)
        }
        mountainRange = minSid == null || maxSid == null ? null : { minSid, maxSid }
      } else {
        const legacyBounds = mountainBoundsForRegion(region)
          || derivedMountainBounds?.get(region.id)
          || null
        mountainRange = legacyBounds?.minSid != null && legacyBounds.maxSid != null
          ? { minSid: legacyBounds.minSid, maxSid: legacyBounds.maxSid }
          : null
      }
      return {
        id: region.id,
        name: region.display_name || region.name || `跨服 ${region.id}`,
        bid,
        eid,
        serverRange: `${bid}-${eid}`,
        mountainRange: formatMountainRange(mountainRange),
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
