import type {
  CurrentRegionCatalog,
  CurrentRegionDefinition,
  RegionRow,
} from '../src/localData/types.ts'
import {
  createCurrentRegionOwnershipResolver,
  explicitOwnershipUnionIds,
  normalizedOwnershipUnionId,
  resolveCurrentRegionOwnership,
  sourceBelongsToCurrentRegion,
} from '../src/localData/currentRegionOwnership.ts'

export interface RegistrationProjectionRow {
  regionId: number
  regionName?: string
  unionId: string
  allianceName: string
}

/**
 * The merge catalog is intentionally source-compatible with older persisted
 * rows.  Newer catalogs may also carry a durable union-to-definition index and
 * an explicit list of union ids on each definition.  Keep the optional shape
 * local to this projection module so old fixtures and old snapshots can still
 * be read while the catalog is upgraded independently.
 */
type UnionAwareCatalog = CurrentRegionCatalog & {
  currentByUnionId?: ReadonlyMap<string, CurrentRegionDefinition>
}

export interface CurrentRegistrationRegion {
  id: number
  name: string
  allianceCount: number
  sortOrder: number
}

/**
 * Resolve a guild's current display definition without changing its source
 * storage identity.  Explicit ids and home ranges are resolved against the
 * complete catalog, so an equal-width overlap is intentionally unresolved.
 * A source-only fallback is accepted only when that source has one definition.
 * This prevents a shared routing source such as 900 from selecting whichever
 * definition happened to be written last in currentBySourceId.
 */
export function currentRegionForGuild(
  catalog: UnionAwareCatalog,
  sourceRegionId: number,
  unionIdValue: string | number,
  homeServerIdValue?: number | null,
): CurrentRegionDefinition | null {
  const definitions = catalog.regions
  const unionId = normalizedOwnershipUnionId(unionIdValue)
  const resolved = resolveCurrentRegionOwnership(definitions, sourceRegionId, {
    unionId,
    serverId: homeServerIdValue,
  })
  if (resolved) return resolved

  // Older persisted catalogs can have a union index without copying the
  // optional unionIds onto each row.  Use that index only when the catalog has
  // no competing explicit owner and the mapped row still belongs to the
  // requested source.  Never let a stale map override duplicate ownership.
  if (unionId) {
    const explicitMatches = definitions.filter((region) => (
      explicitOwnershipUnionIds(region).has(unionId)
    ))
    const indexed = catalog.currentByUnionId?.get(unionId)
    if (!explicitMatches.length && indexed && sourceBelongsToCurrentRegion(indexed, sourceRegionId)) {
      return indexed
    }
  }
  return null
}

/** Reuse a compiled, complete catalog for a bulk projection without changing ownership rules. */
export function createCurrentRegionGuildResolver(catalog: UnionAwareCatalog) {
  const resolveOwnership = createCurrentRegionOwnershipResolver(catalog.regions)
  const explicitlyScopedIds = new Set(catalog.regions.flatMap((region) => (
    [...explicitOwnershipUnionIds(region)]
  )))
  return (
    sourceRegionId: number,
    unionIdValue: string | number,
    homeServerIdValue?: number | null,
  ): CurrentRegionDefinition | null => {
    const unionId = normalizedOwnershipUnionId(unionIdValue)
    const resolved = resolveOwnership(sourceRegionId, { unionId, serverId: homeServerIdValue })
    if (resolved) return resolved
    const indexed = unionId && !explicitlyScopedIds.has(unionId)
      ? catalog.currentByUnionId?.get(unionId)
      : undefined
    return indexed && sourceBelongsToCurrentRegion(indexed, sourceRegionId) ? indexed : null
  }
}

export function currentRegionForSource(
  catalog: CurrentRegionCatalog,
  sourceRegionId: number,
): CurrentRegionDefinition | null {
  const matches = catalog.regions.filter((region) => (
    sourceBelongsToCurrentRegion(region, sourceRegionId)
  ))
  if (matches.length !== 1) return null
  return matches[0]
}

export function currentRegionNameBySource(
  catalog: CurrentRegionCatalog,
): Map<number, string> {
  const names = new Map<number, string>()
  const ambiguous = new Set<number>()
  for (const region of catalog.regions) {
    for (const sourceRegionId of region.sourceRegionIds) {
      if (ambiguous.has(sourceRegionId)) continue
      const existing = names.get(sourceRegionId)
      if (existing && existing !== (region.displayName || region.name)) {
        // A shared source id is intentionally not resolvable without a union.
        names.delete(sourceRegionId)
        ambiguous.add(sourceRegionId)
        continue
      }
      if (!names.has(sourceRegionId)) names.set(sourceRegionId, region.displayName || region.name)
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
  catalog: UnionAwareCatalog,
  alliances: readonly T[],
): CurrentRegistrationRegion[] {
  const countByCurrentId = new Map<number, number>()
  const fallbackByRegionId = new Map<number, CurrentRegistrationRegion>()
  for (const alliance of alliances) {
    const current = currentRegionForGuild(catalog, alliance.regionId, alliance.unionId)
    if (current) {
      countByCurrentId.set(current.id, (countByCurrentId.get(current.id) || 0) + 1)
      continue
    }
    // A source that is already represented by the current catalog must not be
    // recreated as a raw fallback card when its union is ambiguous, explicitly
    // duplicated, or a short id under an explicit union scope.  The resolver
    // has already made the safe ownership decision (null); only genuinely
    // unrepresented source history may use the legacy fallback row below.
    const sourceMatches = catalog.regions.filter((region) => (
      sourceBelongsToCurrentRegion(region, alliance.regionId)
    ))
    if (sourceMatches.length) continue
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
  catalog: UnionAwareCatalog,
  regionId: number,
  alliances: readonly T[],
): T[] {
  const exactCurrent = catalog.regions.find((region) => region.id === regionId) || null
  const current = exactCurrent || currentRegionForSource(catalog, regionId)
  if (!current) {
    // A represented but ambiguous source id is not a legacy raw region.  Do
    // not let a caller that still passes the source id recreate a card which
    // the global resolver deliberately left unresolved.
    const sourceRepresented = catalog.regions.some((region) => (
      sourceBelongsToCurrentRegion(region, regionId)
    ))
    return sourceRepresented
      ? []
      : alliances.filter((alliance) => alliance.regionId === regionId)
  }
  return alliances.filter((alliance) => {
    const resolved = currentRegionForGuild(catalog, alliance.regionId, alliance.unionId)
    if (resolved) return resolved.id === current.id
    // The shared resolver already owns the sole-source legacy fallback.  A
    // null result here means ambiguity/duplicate explicit ownership or an
    // unknown short id under an explicit scope, so do not re-add it by source.
    return false
  })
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
