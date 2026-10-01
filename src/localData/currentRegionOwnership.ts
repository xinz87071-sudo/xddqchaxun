/**
 * Shared current-region ownership rules.
 *
 * The catalog can contain more than one current definition for one historical
 * source id.  A union must therefore be resolved against the complete set of
 * definitions, not against the card currently being rendered.  Explicit
 * union ids are positive ownership evidence, while a new union is still
 * admitted by its home-server range when that range has one unambiguous owner.
 */
export interface CurrentRegionOwnershipDefinition {
  id: number
  sourceRegionIds?: readonly number[]
  unionIds?: readonly unknown[]
  bid?: unknown
  eid?: unknown
}

export interface UnionOwnershipInput {
  unionId?: unknown
  serverId?: unknown
}

export type CurrentRegionOwnershipResolver<
  T extends CurrentRegionOwnershipDefinition,
> = (sourceRegionId: number | null, input: UnionOwnershipInput) => T | null

export interface CurrentRegionBounds {
  bid: number
  eid: number
}

export function normalizedOwnershipUnionId(value: unknown): string {
  return String(value ?? '').trim()
}

export function ownershipHomeServerId(value: unknown): number | null {
  const text = normalizedOwnershipUnionId(value)
  if (!/^\d{6,}$/.test(text)) return null
  // Existing game ids use a 6/7 digit home-server prefix followed by the
  // union suffix.  Keep this parser deliberately identical at every caller;
  // serverId remains a fallback for short/non-standard ids.
  const prefixLength = text.length >= 11 ? 7 : 6
  const parsed = Number(text.slice(0, prefixLength))
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

export function ownershipNumber(value: unknown): number | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

export function ownershipBounds(
  region: CurrentRegionOwnershipDefinition,
): CurrentRegionBounds | null {
  const bid = ownershipNumber(region.bid)
  const eid = ownershipNumber(region.eid)
  if (bid == null || eid == null || bid > eid) return null
  return { bid, eid }
}

export function sourceBelongsToCurrentRegion(
  region: CurrentRegionOwnershipDefinition,
  sourceRegionId: number | null,
): boolean {
  return sourceRegionId != null
    && (region.id === sourceRegionId || Boolean(region.sourceRegionIds?.includes(sourceRegionId)))
}

export function explicitOwnershipUnionIds(
  region: CurrentRegionOwnershipDefinition,
): ReadonlySet<string> {
  return new Set((region.unionIds || [])
    .map(normalizedOwnershipUnionId)
    .filter(Boolean))
}

function chooseNarrowest<T extends CurrentRegionOwnershipDefinition>(
  candidates: readonly T[],
): T | null {
  if (candidates.length === 0) return null
  if (candidates.length === 1) return candidates[0]

  const widths = candidates.map((candidate) => {
    const bounds = ownershipBounds(candidate)
    return bounds ? bounds.eid - bounds.bid : Number.MAX_SAFE_INTEGER
  })
  const narrowestWidth = Math.min(...widths)
  const narrowest = candidates.filter((_, index) => widths[index] === narrowestWidth)
  // A unique narrower definition is a real specificity signal.  Equal-width
  // overlap is intentionally unresolved: copying the union to every card is
  // worse than leaving one ambiguous union out of both cards.
  return narrowest.length === 1 ? narrowest[0] : null
}

/**
 * Resolve one union to at most one current definition.
 *
 * `regions` must be the complete ownership universe for the operation.  A
 * selected/rendered subset is not sufficient: treating that subset as the
 * sole owner would turn an unresolved shared-source union into an accidental
 * permission expansion.
 */
export function resolveCurrentRegionOwnership<
  T extends CurrentRegionOwnershipDefinition,
>(
  regions: readonly T[],
  sourceRegionId: number | null,
  input: UnionOwnershipInput,
): T | null {
  const unionId = normalizedOwnershipUnionId(input.unionId)
  const sourceCandidates = sourceRegionId == null
    ? [...regions]
    : regions.filter((region) => sourceBelongsToCurrentRegion(region, sourceRegionId))

  if (unionId) {
    const explicitMatches = regions.filter((region) => (
      explicitOwnershipUnionIds(region).has(unionId)
    ))
    if (explicitMatches.length === 1) {
      // The source id is a physical/historical observation hint, not an
      // ownership boundary.  A globally unique explicit union identity wins
      // even when the observed source alias is a neighboring historical id.
      return explicitMatches[0]
    }
    // Duplicate explicit ownership is not unique ownership.  A source hint
    // cannot silently turn that duplicate into a different global owner.
    if (explicitMatches.length > 1) return null
  }

  const homeServerId = ownershipHomeServerId(unionId)
    ?? ownershipNumber(input.serverId)
  if (homeServerId != null) {
    // Home-range ownership is global.  The physical source id is only an
    // observation alias; using it to select one side of a cross-source
    // overlap would assign the same unlisted union differently per snapshot.
    const homeMatches = regions.filter((region) => {
      const bounds = ownershipBounds(region)
      return Boolean(bounds && homeServerId >= bounds.bid && homeServerId <= bounds.eid)
    })
    const owner = chooseNarrowest(homeMatches)
    if (owner) return owner
    if (homeMatches.length > 1) return null

    // A folded current definition may intentionally have no legal exact
    // server bounds while retaining observed union identities.  A standard
    // numeric/home identity can still use the sole source owner in that case;
    // bounded definitions never get this fallback for an out-of-range home.
    if (
      sourceRegionId != null
      && sourceCandidates.length === 1
      && ownershipBounds(sourceCandidates[0]) == null
    ) return sourceCandidates[0]

    // A numeric/home identity is not a legacy short id.  Once the sole
    // source has a legal bounded interval, an out-of-range home must remain
    // unresolved even when the row carries no explicit union allow-list.
    return null
  }

  // Legacy, non-numeric ids can remain source-scoped only when the complete
  // catalog has one source owner and that owner has no observed union scope.
  // Once a definition carries explicit observed ids, an unlocated short id is
  // intentionally unresolved; otherwise a selected/rendered subset could
  // turn an unknown sibling union into a false owner.  Numeric ids with a
  // legal home range already returned above and remain open-world admissions.
  if (sourceRegionId == null || sourceCandidates.length !== 1) return null
  return explicitOwnershipUnionIds(sourceCandidates[0]).size === 0
    ? sourceCandidates[0]
    : null
}

/**
 * Compile a complete ownership universe once per operation.  Explicit ids,
 * source aliases and bounds are indexed before any lookups; repeated/new
 * identities must not rebuild every definition's union-id Set.  Treat the
 * definitions as an immutable snapshot for the lifetime of this resolver.
 */
export function createCurrentRegionOwnershipResolver<
  T extends CurrentRegionOwnershipDefinition,
>(
  regions: readonly T[],
): CurrentRegionOwnershipResolver<T> {
  const explicitOwners = new Map<string, T[]>()
  const sourceOwners = new Map<number, T[]>()
  const explicitIds = new Map<T, ReadonlySet<string>>()
  const boundsByRegion = new Map<T, CurrentRegionBounds | null>()
  const boundedRegions: Array<{ region: T; bounds: CurrentRegionBounds }> = []
  for (const region of regions) {
    const ids = explicitOwnershipUnionIds(region)
    explicitIds.set(region, ids)
    for (const unionId of ids) {
      const owners = explicitOwners.get(unionId) || []
      owners.push(region)
      explicitOwners.set(unionId, owners)
    }
    for (const sourceId of new Set([region.id, ...(region.sourceRegionIds || [])])) {
      const owners = sourceOwners.get(sourceId) || []
      owners.push(region)
      sourceOwners.set(sourceId, owners)
    }
    const bounds = ownershipBounds(region)
    boundsByRegion.set(region, bounds)
    if (bounds) boundedRegions.push({ region, bounds })
  }
  const cache = new Map<string, T | null>()
  return (sourceRegionId, input) => {
    const unionId = normalizedOwnershipUnionId(input.unionId)
    const serverId = normalizedOwnershipUnionId(input.serverId)
    const key = JSON.stringify([sourceRegionId, unionId, serverId])
    if (cache.has(key)) return cache.get(key) || null
    const resolve = (): T | null => {
      const explicitMatches = unionId ? explicitOwners.get(unionId) || [] : []
      if (explicitMatches.length === 1) return explicitMatches[0]
      if (explicitMatches.length > 1) return null

      const sourceCandidates = sourceRegionId == null ? [] : sourceOwners.get(sourceRegionId) || []
      const homeServerId = ownershipHomeServerId(unionId) ?? ownershipNumber(input.serverId)
      if (homeServerId != null) {
        let owner: T | null = null
        let narrowestWidth = Number.POSITIVE_INFINITY
        let narrowestCount = 0
        let matchCount = 0
        for (const { region, bounds } of boundedRegions) {
          if (homeServerId < bounds.bid || homeServerId > bounds.eid) continue
          matchCount += 1
          const width = bounds.eid - bounds.bid
          if (width < narrowestWidth) {
            owner = region
            narrowestWidth = width
            narrowestCount = 1
          } else if (width === narrowestWidth) {
            narrowestCount += 1
          }
        }
        if (narrowestCount === 1) return owner
        if (matchCount > 1) return null
        if (
          sourceRegionId != null
          && sourceCandidates.length === 1
          && boundsByRegion.get(sourceCandidates[0]) == null
        ) return sourceCandidates[0]
        return null
      }
      if (sourceRegionId == null || sourceCandidates.length !== 1) return null
      const source = sourceCandidates[0]
      return explicitIds.get(source)?.size === 0 ? source : null
    }
    const resolved = resolve()
    cache.set(key, resolved)
    return resolved
  }
}
