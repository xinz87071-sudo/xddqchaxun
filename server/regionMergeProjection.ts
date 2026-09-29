import type {
  CurrentRegionCatalog,
  CurrentRegionDefinition,
  RegionRow,
} from '../src/localData/types.ts'

export interface RegistrationProjectionRow {
  regionId: number
  regionName?: string
  unionId: string
  allianceName: string
}

export interface CurrentRegistrationRegion {
  id: number
  name: string
  allianceCount: number
  sortOrder: number
}

export function currentRegionForSource(
  catalog: CurrentRegionCatalog,
  sourceRegionId: number,
): CurrentRegionDefinition | null {
  return catalog.currentBySourceId.get(sourceRegionId)
    || catalog.regions.find((region) => region.id === sourceRegionId)
    || null
}

export function currentRegionNameBySource(
  catalog: CurrentRegionCatalog,
): Map<number, string> {
  const names = new Map<number, string>()
  for (const region of catalog.regions) {
    for (const sourceRegionId of region.sourceRegionIds) {
      names.set(sourceRegionId, region.displayName || region.name)
    }
  }
  return names
}

export function sourceIdsForCurrent(
  catalog: CurrentRegionCatalog,
  regionId: number,
): number[] {
  return currentRegionForSource(catalog, regionId)?.sourceRegionIds.slice() || []
}

function regionRow(region: CurrentRegionDefinition, id: number): RegionRow {
  return {
    id,
    name: region.name,
    display_name: region.displayName,
    sort_order: region.sortOrder,
    bid: region.bid ?? undefined,
    eid: region.eid ?? undefined,
    min_sid: region.minSid ?? undefined,
    max_sid: region.maxSid ?? undefined,
    size: region.size,
    band_label: region.bandLabel,
  }
}

export function currentRegionRows(catalog: CurrentRegionCatalog): RegionRow[] {
  return catalog.regions.map((region) => regionRow(region, region.id))
}

export function currentSourceRegionRows(catalog: CurrentRegionCatalog): RegionRow[] {
  return catalog.regions.flatMap((region) => (
    region.sourceRegionIds.map((sourceRegionId) => regionRow(region, sourceRegionId))
  ))
}

export function buildCurrentRegistrationRegions<
  T extends RegistrationProjectionRow,
>(
  catalog: CurrentRegionCatalog,
  alliances: readonly T[],
): CurrentRegistrationRegion[] {
  const countByCurrentId = new Map<number, number>()
  const fallbackByRegionId = new Map<number, CurrentRegistrationRegion>()
  for (const alliance of alliances) {
    const current = currentRegionForSource(catalog, alliance.regionId)
    if (current) {
      countByCurrentId.set(current.id, (countByCurrentId.get(current.id) || 0) + 1)
      continue
    }
    const existing = fallbackByRegionId.get(alliance.regionId)
    fallbackByRegionId.set(alliance.regionId, {
      id: alliance.regionId,
      name: alliance.regionName?.trim() || existing?.name || `跨服#${alliance.regionId}`,
      allianceCount: (existing?.allianceCount || 0) + 1,
      sortOrder: alliance.regionId,
    })
  }
  const currentRows = catalog.regions.flatMap((region) => {
    const allianceCount = countByCurrentId.get(region.id) || 0
    return allianceCount
      ? [{
          id: region.id,
          name: region.displayName || region.name,
          allianceCount,
          sortOrder: region.sortOrder,
        }]
      : []
  })
  return [...currentRows, ...fallbackByRegionId.values()]
    .sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id)
}

export function registrationAlliancesForCurrent<
  T extends RegistrationProjectionRow,
>(
  catalog: CurrentRegionCatalog,
  regionId: number,
  alliances: readonly T[],
): T[] {
  const sourceRegionIds = new Set(sourceIdsForCurrent(catalog, regionId))
  if (!sourceRegionIds.size) {
    return alliances.filter((alliance) => alliance.regionId === regionId)
  }
  return alliances.filter((alliance) => sourceRegionIds.has(alliance.regionId))
}

/** Explicit allow-list for the administrator diagnostics response. */
export function regionMergeStatusForAdmin(catalog: CurrentRegionCatalog) {
  const diagnostics = catalog.diagnostics
  return {
    updatedAt: catalog.state.updatedAt,
    sourceRegionCount: diagnostics.sourceRegionCount,
    currentRegionCount: diagnostics.currentRegionCount,
    tierCounts: { ...diagnostics.tierCounts },
    guildEvidenceAccepted: diagnostics.guildEvidenceAccepted,
    guildsRejectedBySourceRange: diagnostics.guildsRejectedBySourceRange,
    serverIdsRejectedByWidth: diagnostics.serverIdsRejectedByWidth,
    remoteServerIdsExcluded: diagnostics.remoteServerIdsExcluded,
    directlyRaisedRegions: diagnostics.directlyRaisedRegions,
    propagatedRaisedRegions: diagnostics.propagatedRaisedRegions,
    mergeBoundariesRejected: diagnostics.mergeBoundariesRejected,
  }
}
