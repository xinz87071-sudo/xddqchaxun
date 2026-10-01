import {
  REGION_MERGE_STATE_VERSION,
  type CurrentRegionCatalog,
  type CurrentRegionDefinition,
  type MergeBandLabel,
  type MergeTier,
  type RegionMergeDiagnostics,
  type RegionMergeEvidence,
  type RegionMergeObservedRegion,
  type RegionMergeState,
  type RegionMemberEvidenceRow,
  type ReferenceUnionIndex,
  type RegionRow,
} from '../src/localData/types.ts'
import {
  buildObservedCrossCatalog,
  definitionFromObservedRegion,
  normaliseObservedMountainRanges,
  observedRangeMetadata,
  type ObservedCrossCatalogResult,
} from './observedCrossCatalog.ts'

export type { RegionMemberEvidenceRow }

export interface RegionMergeInferenceInput {
  sourceRegions: RegionRow[]
  members?: RegionMemberEvidenceRow[]
  previousState: RegionMergeState
  observedAt: string
  mountainReference?: Pick<ReferenceUnionIndex, 'mountains'>
}

export interface RegionMergeInferenceResult extends CurrentRegionCatalog {
  nextState: RegionMergeState
}

interface SourceRegionInfo {
  row: RegionRow
  declaredTier: MergeTier
  effectiveTier: MergeTier
  trustedBounds: { bid: number; eid: number } | null
  maintainedAlias: boolean
  /** The mountain sequence containing this known source range, when known. */
  sequenceKey?: string
}

const MERGE_TIERS: readonly MergeTier[] = [1, 4, 8, 16, 32]

function finiteInteger(value: unknown): number | null {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function text(value: unknown): string {
  return value == null ? '' : String(value).trim()
}

function tierLabel(tier: MergeTier): MergeBandLabel {
  return tier === 1 ? '不合区' : `${tier}合区`
}

function isMergeTier(value: unknown): value is MergeTier {
  return MERGE_TIERS.includes(Number(value) as MergeTier)
}

function maxTier(...tiers: MergeTier[]): MergeTier {
  return Math.max(...tiers) as MergeTier
}

function declaredTier(region: RegionRow): MergeTier {
  const size = finiteInteger(region.size)
  if (isMergeTier(size)) return size
  const label = text(region.band_label)
  if (label === '不合区') return 1
  const match = label.match(/^(4|8|16|32)合区$/)
  if (match) return Number(match[1]) as MergeTier
  const bid = finiteInteger(region.bid)
  const eid = finiteInteger(region.eid)
  const span = bid != null && eid != null && eid >= bid ? eid - bid + 1 : null
  return isMergeTier(span) ? span : 1
}

function trustedBounds(region: RegionRow, tier: MergeTier) {
  const bid = finiteInteger(region.bid)
  const eid = finiteInteger(region.eid)
  if (bid == null || eid == null || bid < 100_000 || eid < bid || eid > 9_999_999) return null
  if (String(bid).length !== String(eid).length) return null
  if (eid - bid + 1 !== tier) return null
  return { bid, eid }
}

export function unionHomeServerId(value: string): number | null {
  const unionId = text(value)
  if (!/^\d{6,}$/.test(unionId)) return null
  const prefixLength = unionId.length >= 11 ? 7 : 6
  return finiteInteger(unionId.slice(0, prefixLength))
}

export function mergeTierForObservedCount(count: number): MergeTier {
  if (count > 16) return 32
  if (count > 8) return 16
  if (count > 4) return 8
  if (count > 1) return 4
  return 1
}

export function bestServerWindowCount(
  homeServerId: number,
  serverIds: number[],
): { count: number; excluded: number } {
  const unique = [...new Set(serverIds.filter(Number.isSafeInteger))]
  let best = 0
  for (let start = homeServerId - 31; start <= homeServerId; start += 1) {
    const end = start + 31
    let count = 0
    for (const serverId of unique) {
      if (serverId >= start && serverId <= end) count += 1
    }
    if (count > best) best = count
  }
  return { count: best, excluded: Math.max(0, unique.length - best) }
}

function newestTimestamp(rows: RegionMemberEvidenceRow[], fallback: string): string {
  return rows.map((row) => text(row.lastSeenAt)).filter(Boolean).sort().at(-1) || fallback
}

function directEvidenceByRegion(
  infos: SourceRegionInfo[],
  rows: RegionMemberEvidenceRow[],
  observedAt: string,
  diagnostics: RegionMergeDiagnostics,
): Map<number, RegionMergeEvidence> {
  const infoById = new Map(infos.map((info) => [info.row.id, info]))
  const rowsByGuild = new Map<string, RegionMemberEvidenceRow[]>()
  for (const row of rows) {
    const regionId = finiteInteger(row.regionId)
    const unionId = text(row.unionId)
    const serverId = finiteInteger(row.serverId)
    if (regionId == null || !unionId || serverId == null || !infoById.has(regionId)) continue
    const key = `${regionId}:${unionId}`
    const guildRows = rowsByGuild.get(key) || []
    guildRows.push({ ...row, regionId, unionId, serverId })
    rowsByGuild.set(key, guildRows)
  }

  const direct = new Map<number, RegionMergeEvidence>()
  for (const guildRows of rowsByGuild.values()) {
    const { regionId, unionId } = guildRows[0]
    const info = infoById.get(regionId)
    const homeServerId = unionHomeServerId(unionId)
    if (!info || homeServerId == null) continue
    if (
      info.trustedBounds
      && (homeServerId < info.trustedBounds.bid || homeServerId > info.trustedBounds.eid)
    ) {
      diagnostics.guildsRejectedBySourceRange += 1
      continue
    }

    const expectedWidth = String(homeServerId).length
    const sameWidth = guildRows
      .map((row) => row.serverId)
      .filter((serverId) => {
        const accepted = String(serverId).length === expectedWidth
        if (!accepted) diagnostics.serverIdsRejectedByWidth += 1
        return accepted
      })
    const window = bestServerWindowCount(homeServerId, sameWidth)
    diagnostics.remoteServerIdsExcluded += window.excluded
    diagnostics.guildEvidenceAccepted += 1
    const candidate: RegionMergeEvidence = {
      minimumSize: mergeTierForObservedCount(window.count),
      unionId,
      homeServerId,
      observedServerCount: window.count,
      observedAt: newestTimestamp(guildRows, observedAt),
    }
    if (candidate.minimumSize === 1) continue
    const current = direct.get(regionId)
    if (
      !current
      || candidate.minimumSize > current.minimumSize
      || (
        candidate.minimumSize === current.minimumSize
        && candidate.observedServerCount > current.observedServerCount
      )
      || (
        candidate.minimumSize === current.minimumSize
        && candidate.observedServerCount === current.observedServerCount
        && candidate.observedAt > current.observedAt
      )
    ) direct.set(regionId, candidate)
  }
  return direct
}

function mergeDefinitionEvidence(
  definition: CurrentRegionDefinition,
  observed: CurrentRegionDefinition,
  options: { preserveSourceRegionIds?: boolean } = {},
): CurrentRegionDefinition {
  return {
    ...definition,
    unionIds: [...new Set([
      ...(definition.unionIds || []),
      ...(observed.unionIds || []),
    ])].sort(),
    sourceRegionIds: options.preserveSourceRegionIds
      ? [...definition.sourceRegionIds]
      : [...new Set([
        ...definition.sourceRegionIds,
        ...observed.sourceRegionIds,
      ])].sort((left, right) => left - right),
  }
}

function canonicalRangeKey(definition: CurrentRegionDefinition): string {
  return `${definition.bid ?? ''}:${definition.eid ?? ''}`
}

function canonicalDefinitionKey(definition: CurrentRegionDefinition): string {
  const range = canonicalRangeKey(definition)
  return range === ':' ? `id:${definition.id}` : range
}

function validDefinitionBounds(
  definition: CurrentRegionDefinition,
): { bid: number; eid: number } | null {
  const bid = finiteInteger(definition.bid)
  const eid = finiteInteger(definition.eid)
  return bid != null
    && eid != null
    && bid >= 100_000
    && eid >= bid
    && eid <= 9_999_999
    && String(bid).length === String(eid).length
    ? { bid, eid }
    : null
}

function rangeContains(
  outer: CurrentRegionDefinition,
  inner: CurrentRegionDefinition,
): boolean {
  const outerBounds = validDefinitionBounds(outer)
  const innerBounds = validDefinitionBounds(inner)
  return Boolean(
    outerBounds
    && innerBounds
    && outerBounds.bid <= innerBounds.bid
    && outerBounds.eid >= innerBounds.eid,
  )
}

function sameSequence(
  left: CurrentRegionDefinition,
  right: CurrentRegionDefinition,
): boolean {
  return Boolean(left.sequenceKey && right.sequenceKey && left.sequenceKey === right.sequenceKey)
}

function sharesDefinitionEvidence(
  left: CurrentRegionDefinition,
  right: CurrentRegionDefinition,
): boolean {
  return left.sourceRegionIds.some((sourceRegionId) => right.sourceRegionIds.includes(sourceRegionId))
    || (left.unionIds || []).some((unionId) => (right.unionIds || []).includes(unionId))
}

function observedRegionsShareEvidence(
  left: RegionMergeObservedRegion,
  right: RegionMergeObservedRegion,
): boolean {
  const leftSources = new Set(left.sourceRegionIds)
  if (right.sourceRegionIds.some((sourceRegionId) => leftSources.has(sourceRegionId))) return true
  const leftUnions = new Set(left.unionIds)
  return right.unionIds.some((unionId) => leftUnions.has(unionId))
}

function containedKnownRange(
  region: RegionMergeObservedRegion,
  definitions: readonly CurrentRegionDefinition[],
  target: MergeTier,
): { bid: number; eid: number } | null {
  const candidates = definitions
    .filter((definition) => {
      const bounds = validDefinitionBounds(definition)
      return Boolean(
        bounds
        && sameSequence(definition, {
          sequenceKey: region.sequenceKey,
          bid: region.bid,
          eid: region.eid,
          size: region.size,
        } as CurrentRegionDefinition)
        && definition.size >= target
        && bounds.bid <= region.bid
        && bounds.eid >= region.eid,
      )
    })
    .map((definition) => validDefinitionBounds(definition)!)
    .sort((left, right) => (
      (left.eid - left.bid) - (right.eid - right.bid)
      || left.bid - right.bid
    ))
  return candidates[0] || null
}

function alignedKnownRange(
  region: RegionMergeObservedRegion,
  definitions: readonly CurrentRegionDefinition[],
  target: MergeTier,
): { bid: number; eid: number } | null {
  const anchors = definitions
    .filter((definition) => {
      const bounds = validDefinitionBounds(definition)
      return Boolean(
        bounds
        && sameSequence(definition, {
          sequenceKey: region.sequenceKey,
          bid: region.bid,
          eid: region.eid,
          size: region.size,
        } as CurrentRegionDefinition)
        && definition.size >= target,
      )
    })
    .map((definition) => ({
      bounds: validDefinitionBounds(definition)!,
      size: definition.size,
    }))
    .sort((left, right) => (
      Math.abs(left.bounds.bid - region.bid) - Math.abs(right.bounds.bid - region.bid)
      || right.size - left.size
    ))
  const anchor = anchors[0]
  if (!anchor) return null
  const bid = anchor.bounds.bid + Math.floor((region.bid - anchor.bounds.bid) / target) * target
  return { bid, eid: bid + target - 1 }
}

function observedHomeInsideDefinition(
  observed: CurrentRegionDefinition,
  definition: CurrentRegionDefinition,
): boolean {
  const bounds = validDefinitionBounds(definition)
  if (!bounds) return false
  return (observed.unionIds || [])
    .map(unionHomeServerId)
    .some((homeServerId) => (
      homeServerId != null
      && homeServerId >= bounds.bid
      && homeServerId <= bounds.eid
    ))
}

function mergeObservedDisplayRegions(
  current: RegionMergeObservedRegion,
  next: RegionMergeObservedRegion,
): RegionMergeObservedRegion {
  const observations = new Map<string, RegionMergeObservedRegion['observations'][number]>()
  for (const observation of [...current.observations, ...next.observations]) {
    const key = `${observation.sourceRegionId}:${observation.unionId}`
    const previous = observations.get(key)
    if (
      !previous
      || observation.observedServerCount > previous.observedServerCount
      || (
        observation.observedServerCount === previous.observedServerCount
        && observation.observedAt > previous.observedAt
      )
    ) observations.set(key, observation)
  }
  const normalizedObservations = [...observations.values()].sort((left, right) => (
    left.sourceRegionId - right.sourceRegionId || left.unionId.localeCompare(right.unionId)
  ))
  return {
    ...current,
    sourceRegionIds: [...new Set([
      ...current.sourceRegionIds,
      ...next.sourceRegionIds,
      ...normalizedObservations.map((observation) => observation.sourceRegionId),
    ])].sort((left, right) => left - right),
    unionIds: [...new Set([
      ...current.unionIds,
      ...next.unionIds,
      ...normalizedObservations.map((observation) => observation.unionId),
    ])].sort(),
    observations: normalizedObservations,
    name: current.name || next.name,
    displayName: current.displayName || next.displayName,
    minSid: current.minSid ?? next.minSid,
    maxSid: current.maxSid ?? next.maxSid,
    sortOrder: Math.min(current.sortOrder, next.sortOrder),
  }
}

function promoteObservedRegionsForDisplay(
  observedCatalog: ObservedCrossCatalogResult,
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
  lowerBoundDefinitions: readonly CurrentRegionDefinition[] = [],
): ObservedCrossCatalogResult {
  const mountains = normaliseObservedMountainRanges(mountainReference)
  const sequenceKeyForDefinition = (definition: CurrentRegionDefinition): string | null => {
    const bounds = validDefinitionBounds(definition)
    if (!bounds) return null
    const width = String(bounds.bid).length
    return mountains.find((mountain) => (
      String(mountain.bid).length === width
      && bounds.bid >= mountain.bid
      && bounds.bid <= mountain.eid
    ))?.sequenceKey || null
  }
  const bySequence = new Map<string, RegionMergeObservedRegion[]>()
  for (const region of Object.values(observedCatalog.observedRegions)) {
    const rows = bySequence.get(region.sequenceKey) || []
    rows.push(region)
    bySequence.set(region.sequenceKey, rows)
  }

  const promoted: RegionMergeObservedRegion[] = []
  for (const [sequenceKey, sequenceRegions] of bySequence) {
    let running: MergeTier = 1
    const lowerBounds = lowerBoundDefinitions
      .flatMap((definition) => {
        if (sequenceKeyForDefinition(definition) !== sequenceKey) return []
        const bounds = validDefinitionBounds(definition)
        return bounds ? [{ bid: bounds.bid, eid: bounds.eid, size: definition.size }] : []
      })
      .sort((left, right) => right.bid - left.bid)
    let lowerIndex = 0
    for (const region of [...sequenceRegions].sort((left, right) => right.bid - left.bid)) {
      while (lowerIndex < lowerBounds.length && lowerBounds[lowerIndex].bid > region.bid) {
        running = maxTier(running, lowerBounds[lowerIndex].size)
        lowerIndex += 1
      }
      const target = maxTier(region.size, running)
      running = target
      const sourceSortOrders = lowerBoundDefinitions
        .filter((definition) => definition.sourceRegionIds.some((sourceRegionId) => (
          region.sourceRegionIds.includes(sourceRegionId)
        )))
        .map((definition) => finiteInteger(definition.sortOrder))
        .filter((value): value is number => value != null)
      const anchoredSortOrder = sourceSortOrders.length ? Math.min(...sourceSortOrders) : null
      if (target === region.size) {
        promoted.push({
          ...region,
          ...(anchoredSortOrder != null ? { sortOrder: anchoredSortOrder } : {}),
        })
        continue
      }
      // Known catalog boundaries are authoritative.  The first mountain in a
      // reference artifact is only a display/topology anchor, not necessarily
      // the origin of the game's merge grid.  Re-aligning a known later range
      // from that first mountain is what previously moved 3112001-based cards
      // by 8/16/32 servers.  Prefer an enclosing or nearby known definition;
      // otherwise keep the observed start rather than inventing a global shift.
      const knownBounds = containedKnownRange(region, lowerBoundDefinitions, target)
        || alignedKnownRange(region, lowerBoundDefinitions, target)
      const bid = knownBounds?.bid ?? region.bid
      const metadata = observedRangeMetadata(mountainReference, bid, bid + target - 1)
      promoted.push({
        ...region,
        bid,
        eid: bid + target - 1,
        size: target,
        ...(metadata ? {
          name: metadata.name,
          displayName: metadata.displayName,
          minSid: metadata.minSid,
          maxSid: metadata.maxSid,
          sortOrder: anchoredSortOrder ?? Math.min(...mountains
            .filter((mountain) => mountain.eid >= bid && mountain.bid <= bid + target - 1)
            .map((mountain) => mountain.sid)),
        } : {}),
      })
    }
  }

  // Promotion is display-only.  Fold any newly expanded overlap so a union
  // remains addressable through one current definition; the direct records in
  // observedCatalog (and therefore state persistence) are untouched.
  const folded: RegionMergeObservedRegion[] = []
  for (const candidate of promoted.sort((left, right) => (
    left.sequenceKey.localeCompare(right.sequenceKey)
    || left.bid - right.bid
    || left.eid - right.eid
  ))) {
    const index = folded.findIndex((existing) => (
      existing.sequenceKey === candidate.sequenceKey
      && existing.bid <= candidate.eid
      && candidate.bid <= existing.eid
    ))
    if (index < 0) {
      folded.push(candidate)
      continue
    }
    const existing = folded[index]
    const exactRange = existing.bid === candidate.bid && existing.eid === candidate.eid
    const candidateContains = candidate.bid <= existing.bid && candidate.eid >= existing.eid
    const existingContains = existing.bid <= candidate.bid && existing.eid >= candidate.eid
    if (
      !exactRange
      && !candidateContains
      && !existingContains
    ) {
      // A partial overlap is not an identity relation.  Public topology may
      // contain adjacent/overlapping source windows, and a sparse refresh
      // must not collapse those windows simply because they share a source
      // id.  Reconciliation keeps the direct observations separate until a
      // legal containing range is actually observed.
      folded.push(candidate)
      continue
    }
    if (
      !exactRange
      && !observedRegionsShareEvidence(existing, candidate)
      && !candidateContains
      && !existingContains
    ) {
      // Two source rows may legitimately overlap in the reference artifact
      // while representing different unions/ranges.  Do not collapse them
      // merely because the display promotion loop saw a partial interval
      // overlap; reconciliation already has the stricter provenance rule.
      // A containing canonical range is different: it is the physical group
      // that must own a sparse source's union even when that source id was not
      // present on the stronger direct observation.
      folded.push(candidate)
      continue
    }
    if (candidate.size >= existing.size) folded[index] = mergeObservedDisplayRegions(candidate, existing)
    else folded[index] = mergeObservedDisplayRegions(existing, candidate)
  }

  const observedRegions = Object.fromEntries(folded.map((region) => [
    `${region.sequenceKey}:${region.bid}:${region.eid}`,
    region,
  ]))
  const bySourceUnion = new Map<string, RegionMergeObservedRegion>()
  for (const region of folded) {
    for (const observation of region.observations) {
      bySourceUnion.set(`${observation.sourceRegionId}:${observation.unionId}`, region)
    }
  }
  return { observedRegions, bySourceUnion }
}

function orphanPersistedTrustedDefinition(
  sourceRegionId: number,
  evidence: RegionMergeEvidence,
  previousState: RegionMergeState,
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
): CurrentRegionDefinition | null {
  if (
    !validPersistedEvidence(evidence)
    || evidence.minimumSize <= 1
    || mountainReference.mountains == null
    || invalidated(previousState, sourceRegionId, evidence.unionId, evidence)
  ) return null
  const mountains = normaliseObservedMountainRanges(mountainReference)
  const width = String(evidence.homeServerId).length
  const homeMountain = mountains.find((mountain) => (
    String(mountain.bid).length === width
    && evidence.homeServerId >= mountain.bid
    && evidence.homeServerId <= mountain.eid
  ))
  if (!homeMountain) return null
  const sequenceMountains = mountains.filter((mountain) => mountain.sequenceKey === homeMountain.sequenceKey)
  const base = sequenceMountains[0]?.bid
  if (base == null) return null
  const bid = base + Math.floor((evidence.homeServerId - base) / evidence.minimumSize) * evidence.minimumSize
  const eid = bid + evidence.minimumSize - 1
  const last = sequenceMountains.find((mountain) => eid >= mountain.bid && eid <= mountain.eid)
  if (!last) return null
  const metadata = observedRangeMetadata(mountainReference, bid, eid)
  return {
    id: sourceRegionId,
    sourceRegionIds: [sourceRegionId],
    unionIds: [evidence.unionId],
    name: metadata?.name || `跨服#${sourceRegionId}`,
    displayName: metadata?.displayName || `跨服#${sourceRegionId}`,
    sortOrder: metadata
      ? Math.min(...sequenceMountains
        .filter((mountain) => mountain.eid >= bid && mountain.bid <= eid)
        .map((mountain) => mountain.sid))
      : homeMountain.sid,
    bid,
    eid,
    minSid: metadata?.minSid ?? homeMountain.sid,
    maxSid: metadata?.maxSid ?? last.sid,
    size: evidence.minimumSize,
    bandLabel: tierLabel(evidence.minimumSize),
  }
}

/**
 * Persisted source evidence is still useful for state/history, but it must not
 * become a second current card when the trusted fold already produced a
 * larger canonical range containing it.  In particular, a propagated 32
 * range may contain the source-level 8 marker that caused the propagation.
 */
function removeCoveredPreservedDefinitions(
  foldedDefinitions: readonly CurrentRegionDefinition[],
  preservedDefinitions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition[] {
  return preservedDefinitions.filter((definition) => !foldedDefinitions.some((parent) => {
    const parentBounds = validDefinitionBounds(parent)
    const definitionBounds = validDefinitionBounds(definition)
    const sharedSource = parent.sourceRegionIds.some((sourceRegionId) => (
      definition.sourceRegionIds.includes(sourceRegionId)
    ))
    // A source row that is still present in the trusted legacy fold already
    // owns its display card, even when its row has no exact server endpoints.
    // Persisted 4/8/32 evidence is routing history in that case, not a second
    // bounded card to append beside the fold.
    if (sharedSource && parent.size >= definition.size) return true
    return Boolean(
      parent.size > definition.size
      && parentBounds
      && definitionBounds
      && sameSequence(parent, definition)
      && parentBounds.bid <= definitionBounds.bid
      && parentBounds.eid >= definitionBounds.eid
      && sharesDefinitionEvidence(parent, definition),
    )
  }))
}

function combineCurrentDefinitions(
  baseDefinitions: CurrentRegionDefinition[],
  observedCatalog: ObservedCrossCatalogResult | null,
  maintainedSourceIds: ReadonlySet<number>,
  preservedBaseRanges: ReadonlySet<string> = new Set(),
  preservedSourceIds: ReadonlySet<number> = new Set(),
  invalidatedSourceIds: ReadonlySet<number> = new Set(),
): CurrentRegionDefinition[] {
  if (!observedCatalog) return baseDefinitions
  const observedDefinitions = Object.values(observedCatalog.observedRegions).map(definitionFromObservedRegion)
  const baseByRange = new Map<string, CurrentRegionDefinition>()
  for (const definition of baseDefinitions) {
    const key = canonicalDefinitionKey(definition)
    const existing = baseByRange.get(key)
    if (!existing || definition.size > existing.size) baseByRange.set(key, definition)
    else if (existing) baseByRange.set(key, mergeDefinitionEvidence(existing, definition))
  }
  const mappedBaseRanges = new Set<string>()
  const definitions: CurrentRegionDefinition[] = []
  for (const observed of observedDefinitions) {
    const candidates = [...baseByRange.entries()]
      .filter(([key, definition]) => {
        const hasMaintainedSource = definition.sourceRegionIds.some((id) => maintainedSourceIds.has(id))
        const hasInvalidatedSource = definition.sourceRegionIds.some((id) => invalidatedSourceIds.has(id))
        const isPreservedTrustedRange = preservedBaseRanges.has(key)
        const trustedHomes = isPreservedTrustedRange
          ? (definition.unionIds || []).map(unionHomeServerId).filter((value): value is number => value != null)
          : []
        const observedHomes = (observed.unionIds || []).map(unionHomeServerId).filter((value): value is number => value != null)
        const trustedUnionMatch = !isPreservedTrustedRange
          || !trustedHomes.length
          || observedHomes.some((homeServerId) => trustedHomes.includes(homeServerId))
        const baseCoversObservedHome = observedHomeInsideDefinition(observed, definition)
        const sharedEvidenceWithoutTrustedBounds = sharesDefinitionEvidence(definition, observed)
          && !validDefinitionBounds(definition)
        return (
          (
            key === canonicalRangeKey(observed)
            || rangeContains(definition, observed)
            // Older observed state can contain a stale/generated range that
            // extends past the trusted base.  If its stable union/home still
            // belongs to the base, map it back instead of resurrecting the
            // stale child as a second current card.
            || (sharesDefinitionEvidence(definition, observed) && baseCoversObservedHome)
            // A trusted source row may deliberately have no exact server
            // bounds (for example, a folded 16+16 display row whose source
            // rows expose only mountain endpoints).  Source/union provenance
            // is still sufficient to map its observed supplement back to that
            // existing display definition; inventing a bounded observed card
            // here would rename/reorder the trusted catalog.
            || sharedEvidenceWithoutTrustedBounds
          )
          && definition.size >= observed.size
          && !hasInvalidatedSource
          && (!hasMaintainedSource || preservedBaseRanges.has(key))
          && trustedUnionMatch
        )
      })
      .sort(([, left], [, right]) => (
        (validDefinitionBounds(left)?.eid ?? 0) - (validDefinitionBounds(left)?.bid ?? 0)
        - ((validDefinitionBounds(right)?.eid ?? 0) - (validDefinitionBounds(right)?.bid ?? 0))
        || left.id - right.id
      ))
    const base = candidates[0]?.[1]
    if (base) {
      const key = canonicalDefinitionKey(base)
      // Existing source rows own the display provenance.  An observed range
      // may mention a neighbouring source while proving the same physical
      // group, but attaching that row here would rewrite source membership and
      // make a trusted 32+32 baseline appear to have moved boundaries.
      baseByRange.set(key, mergeDefinitionEvidence(base, observed, { preserveSourceRegionIds: true }))
      mappedBaseRanges.add(key)
    } else {
      definitions.push(observed)
    }
  }
  for (const [key, definition] of baseByRange) {
    const hasMaintainedSource = definition.sourceRegionIds.some((id) => maintainedSourceIds.has(id))
    const allSourcesInvalidated = definition.sourceRegionIds.length > 0
      && definition.sourceRegionIds.every((id) => invalidatedSourceIds.has(id))
    const supersededByTrustedRange = definition.sourceRegionIds.some((id) => preservedSourceIds.has(id))
      && !preservedBaseRanges.has(key)
    const supersededByObservedUpgrade = observedDefinitions.some((observed) => (
      observed.size > definition.size
      && sameSequence(observed, definition)
      && rangeContains(observed, definition)
      && sharesDefinitionEvidence(observed, definition)
    ))
    if (supersededByTrustedRange) continue
    if (allSourcesInvalidated) continue
    if (hasMaintainedSource && !preservedBaseRanges.has(key)) continue
    if (supersededByObservedUpgrade) continue
    if (!mappedBaseRanges.has(key) || !definitions.some((entry) => canonicalRangeKey(entry) === key)) {
      definitions.push(definition)
    }
  }
  const uniqueDefinitions = [...new Map(definitions.map((definition) => [
    `${canonicalDefinitionKey(definition)}:${definition.id}`,
    definition,
  ])).values()]
  // A propagated/observed parent is the one current physical definition.  Do
  // not leave a persisted source-level child card underneath it; the child
  // evidence remains in state and is merged into the parent's provenance.
  return uniqueDefinitions.filter((definition) => !uniqueDefinitions.some((parent) => {
    const parentBounds = validDefinitionBounds(parent)
    const definitionBounds = validDefinitionBounds(definition)
    return Boolean(
      parent.size > definition.size
      && parentBounds
      && definitionBounds
      && sameSequence(parent, definition)
      && parentBounds.bid <= definitionBounds.bid
      && parentBounds.eid >= definitionBounds.eid
      && sharesDefinitionEvidence(parent, definition),
    )
  })).sort((left, right) => (
    // Existing source rows already carry the display catalog's order.  Do not
    // renumber/reorder the whole catalog merely because observed supplements
    // are present; new observed rows carry a mountain-derived sortOrder.
    (left.sortOrder - right.sortOrder)
    || ((left.bid ?? Number.MAX_SAFE_INTEGER) - (right.bid ?? Number.MAX_SAFE_INTEGER))
    || left.id - right.id
  ))
}

function assignTopologySortOrders(
  definitions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition[] {
  // `sortOrder` is part of the trusted display definition.  Topology metadata
  // is used for newly materialized observed rows, but must not rewrite every
  // existing id/name/order on each refresh.
  return [...definitions]
}

function validPersistedEvidence(value: RegionMergeEvidence | undefined): boolean {
  const observedServerCount = value ? finiteInteger(value.observedServerCount) : null
  return Boolean(
    value
    && isMergeTier(value.minimumSize)
    && text(value.unionId)
    && finiteInteger(value.homeServerId) != null
    && observedServerCount != null
    && observedServerCount >= 0
    && value.correctionRequired !== true
    // A persisted tier that its own observation could not support is an
    // obvious stale/format error, not a normal coverage decrease.  It may be
    // revoked and recomputed; stronger, internally consistent evidence keeps
    // the normal monotonic behaviour.
    && mergeTierForObservedCount(observedServerCount) >= value.minimumSize,
  )
}

function evidenceInvalidationKey(sourceRegionId: number, unionId: string): string {
  return `${sourceRegionId}:${text(unionId)}`
}

function invalidated(
  previousState: RegionMergeState,
  sourceRegionId: number,
  unionId: string,
  evidence?: RegionMergeEvidence,
): boolean {
  const key = evidenceInvalidationKey(sourceRegionId, unionId)
  const marker = previousState.invalidatedEvidence?.[key]
  if (!marker) return false
  // A later direct observation is a replacement for the revoked record.  The
  // audit marker remains durable, but it must not resurrect the old block or
  // make the newly observed replacement disappear on an empty refresh.
  return !(marker.replacementKey && marker.replacementKey === evidence?.observedAt)
}

function mergedEvidence(
  infos: SourceRegionInfo[],
  direct: Map<number, RegionMergeEvidence>,
  previousState: RegionMergeState,
  observedAt: string,
  diagnostics: RegionMergeDiagnostics,
  preservedSourceIds: ReadonlySet<number> = new Set(),
): RegionMergeState {
  const regions: RegionMergeState['regions'] = {}
  const invalidatedEvidence = { ...(previousState.invalidatedEvidence || {}) }
  for (const info of infos) {
    const key = String(info.row.id)
    const rawPrevious: RegionMergeEvidence | undefined = previousState.version === REGION_MERGE_STATE_VERSION
      ? previousState.regions?.[key]
      : undefined
    const rawPreviousUnionId = text(rawPrevious?.unionId)
    if (rawPrevious && !validPersistedEvidence(rawPrevious)) {
      invalidatedEvidence[evidenceInvalidationKey(info.row.id, rawPreviousUnionId)] = {
        sourceRegionId: info.row.id,
        unionId: rawPreviousUnionId || undefined,
        reason: rawPrevious.correctionRequired === true
          ? 'explicit-correction-required'
          : 'persisted-observation-count-does-not-support-tier',
        invalidatedAt: observedAt,
      }
    }
    const previous = previousState.version === REGION_MERGE_STATE_VERSION
      && validPersistedEvidence(rawPrevious)
      && !invalidated(previousState, info.row.id, rawPreviousUnionId, rawPrevious)
      ? rawPrevious
      : null
    const candidate = direct.get(info.row.id) || null
    let selected: RegionMergeEvidence | null = null
    const previousNeedsRevocation = Boolean(
      rawPrevious
      && (
        !validPersistedEvidence(rawPrevious)
        || invalidated(previousState, info.row.id, rawPreviousUnionId, rawPrevious)
      ),
    )
    const candidateRevokesPrevious = Boolean(candidate && previousNeedsRevocation)
    if (candidateRevokesPrevious) {
      selected = candidate
      const marker = invalidatedEvidence[evidenceInvalidationKey(info.row.id, rawPreviousUnionId)]
      if (marker) marker.replacementKey = candidate!.observedAt
    } else if (previous && candidate) {
      selected = candidate.minimumSize > previous.minimumSize ? candidate : previous
    } else {
      selected = previous || candidate
    }
    if (selected) regions[key] = { ...selected }
    if (candidate && candidate.minimumSize > info.declaredTier) diagnostics.directlyRaisedRegions += 1
  }
  // A source can disappear from the current display/reference rows while a
  // validated historical upgrade is still needed to route a live union.  Keep
  // that evidence only when the caller has reconstructed a legal mountain
  // range; the old no-reference path intentionally continues to prune it.
  for (const [key, evidence] of Object.entries(previousState.regions || {})) {
    const sourceRegionId = finiteInteger(key)
    if (sourceRegionId == null || !preservedSourceIds.has(sourceRegionId) || regions[key]) continue
    if (validPersistedEvidence(evidence)) regions[key] = { ...evidence }
  }
  return {
    version: REGION_MERGE_STATE_VERSION,
    updatedAt: observedAt,
    regions,
    ...(Object.keys(invalidatedEvidence).length ? { invalidatedEvidence } : {}),
  }
}

function currentName(rows: SourceRegionInfo[]): string {
  const segments = rows.flatMap(({ row }) => {
    const label = text(row.display_name) || text(row.name) || `跨服#${row.id}`
    return label.split('-').map((part) => part.trim()).filter(Boolean)
  })
  if (!segments.length) return `跨服#${rows[0].row.id}`

  const mountainNames: string[] = []
  for (const segment of segments) {
    const mountainName = segment.replace(/\d+(?:服)?$/, '').trim() || segment
    if (mountainNames.at(-1) !== mountainName) mountainNames.push(mountainName)
  }
  const first = segments[0]
  const last = segments.at(-1)!
  if (mountainNames.length === 1) return first === last ? first : `${first}-${last}`
  return [first, ...mountainNames.slice(1, -1), last].join('-')
}

function canJoin(previous: SourceRegionInfo, next: SourceRegionInfo): boolean {
  if (!previous.trustedBounds || !next.trustedBounds) return true
  return previous.trustedBounds.eid + 1 === next.trustedBounds.bid
}

function makeDefinition(rows: SourceRegionInfo[], size: MergeTier): CurrentRegionDefinition {
  const first = rows[0]
  const last = rows.at(-1)!
  const allTrusted = rows.every((info) => info.trustedBounds != null)
  const name = currentName(rows)
  const minSids = rows.map((info) => finiteInteger(info.row.min_sid)).filter((value): value is number => value != null)
  const maxSids = rows.map((info) => finiteInteger(info.row.max_sid)).filter((value): value is number => value != null)
  return {
    id: first.row.id,
    sourceRegionIds: rows.map((info) => info.row.id),
    name,
    displayName: name,
    sortOrder: finiteInteger(first.row.sort_order) ?? first.row.id,
    bid: allTrusted ? first.trustedBounds!.bid : null,
    eid: allTrusted ? last.trustedBounds!.eid : null,
    minSid: minSids.length ? Math.min(...minSids) : null,
    maxSid: maxSids.length ? Math.max(...maxSids) : null,
    size,
    bandLabel: tierLabel(size),
  }
}

function annotateSequenceMetadata(
  definitions: readonly CurrentRegionDefinition[],
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
): CurrentRegionDefinition[] {
  const mountains = normaliseObservedMountainRanges(mountainReference)
  return definitions.map((definition) => {
    if (definition.sequenceKey && definition.sequenceBaseServerId != null) return definition
    const bounds = validDefinitionBounds(definition)
    if (!bounds) return definition
    const width = String(bounds.bid).length
    const homeMountain = mountains.find((mountain) => (
      String(mountain.bid).length === width
      && bounds.bid >= mountain.bid
      && bounds.bid <= mountain.eid
    ))
    if (!homeMountain) return definition
    const sequenceBaseServerId = mountains.find((mountain) => (
      mountain.sequenceKey === homeMountain.sequenceKey
    ))?.bid
    if (sequenceBaseServerId == null) return definition
    return {
      ...definition,
      sequenceKey: homeMountain.sequenceKey,
      sequenceBaseServerId,
    }
  })
}

function sequenceKeyForBounds(
  bounds: { bid: number; eid: number } | null,
  mountainReference?: Pick<ReferenceUnionIndex, 'mountains'>,
): string | undefined {
  if (!bounds || !mountainReference) return undefined
  const mountains = normaliseObservedMountainRanges(mountainReference)
  const width = String(bounds.bid).length
  return mountains.find((mountain) => (
    String(mountain.bid).length === width
    && bounds.bid >= mountain.bid
    && bounds.bid <= mountain.eid
  ))?.sequenceKey || undefined
}

function sequenceKeyForSourceRow(
  row: RegionRow,
  bounds: { bid: number; eid: number } | null,
  mountainReference?: Pick<ReferenceUnionIndex, 'mountains'>,
): string | undefined {
  const fromBounds = sequenceKeyForBounds(bounds, mountainReference)
  if (fromBounds || !mountainReference) return fromBounds
  const mountains = normaliseObservedMountainRanges(mountainReference)
  const minSid = finiteInteger(row.min_sid)
  const maxSid = finiteInteger(row.max_sid)
  if (minSid == null && maxSid == null) return undefined
  const low = minSid ?? maxSid!
  const high = maxSid ?? minSid!
  return mountains.find((mountain) => mountain.sid >= low && mountain.sid <= high)?.sequenceKey
}

function sourceTopologyPosition(
  info: SourceRegionInfo,
  mountainReference?: Pick<ReferenceUnionIndex, 'mountains'>,
): number {
  if (info.trustedBounds) return info.trustedBounds.bid
  const rawBid = finiteInteger(info.row.bid)
  if (rawBid != null && rawBid >= 100_000) return rawBid
  if (mountainReference) {
    const mountains = normaliseObservedMountainRanges(mountainReference)
    const minSid = finiteInteger(info.row.min_sid)
    const maxSid = finiteInteger(info.row.max_sid)
    const low = minSid ?? maxSid
    const high = maxSid ?? minSid
    if (low != null && high != null) {
      const mountain = mountains.find((entry) => entry.sid >= low && entry.sid <= high)
      if (mountain) return mountain.bid
    }
  }
  return finiteInteger(info.row.sort_order) ?? info.row.id
}

interface MergeFloorEvent {
  sequenceKey: string
  position: number
  kind: 'observed' | 'source'
  size: MergeTier
  info?: SourceRegionInfo
}

function promoteObservedFloorDefinitions(
  definitions: readonly CurrentRegionDefinition[],
  infos: readonly SourceRegionInfo[],
  observedFloorBySourceId: ReadonlyMap<number, MergeTier>,
  observedRegions: readonly RegionMergeObservedRegion[],
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
): CurrentRegionDefinition[] {
  if (!observedFloorBySourceId.size) return [...definitions]
  const infoBySourceId = new Map(infos.map((info) => [info.row.id, info]))
  return definitions.map((definition) => {
    const floor = Math.max(...definition.sourceRegionIds.map((sourceRegionId) => (
      observedFloorBySourceId.get(sourceRegionId) || 1
    ))) as MergeTier
    if (floor <= definition.size) return definition
    const bounds = validDefinitionBounds(definition)
    if (!bounds) return definition
    const sequenceKey = definition.sourceRegionIds
      .map((sourceRegionId) => infoBySourceId.get(sourceRegionId)?.sequenceKey)
      .find((value): value is string => Boolean(value))
    if (!sequenceKey) return definition

    let bid = bounds.bid
    const initialEid = bid + floor - 1
    // If a later observed canonical range would overlap an expansion from the
    // raw source start, use that known later boundary as the preceding legal
    // anchor.  This handles a source row such as 25..32 followed by an
    // observed 33..64 without shifting the latter to 25..56.
    const blockingLaterRange = observedRegions
      .filter((region) => (
        region.sequenceKey === sequenceKey
        && region.size >= floor
        && region.bid > bounds.bid
        && region.bid <= initialEid
      ))
      .sort((left, right) => left.bid - right.bid)[0]
    if (blockingLaterRange) bid = blockingLaterRange.bid - floor
    const eid = bid + floor - 1
    const metadata = observedRangeMetadata(mountainReference, bid, eid)
    const mountains = normaliseObservedMountainRanges(mountainReference)
    const firstMountain = mountains.find((mountain) => bid >= mountain.bid && bid <= mountain.eid)
    const lastMountain = mountains.find((mountain) => eid >= mountain.bid && eid <= mountain.eid)
    // A floor cannot manufacture a range across an explicit sequence gap.
    // Leave the trusted source definition untouched until a legal same-
    // sequence boundary is available.
    if (
      !metadata
      || !firstMountain
      || !lastMountain
      || firstMountain.sequenceKey !== lastMountain.sequenceKey
    ) return definition
    return {
      ...definition,
      bid,
      eid,
      size: floor,
      bandLabel: tierLabel(floor),
      name: metadata.name,
      displayName: metadata.displayName,
      minSid: metadata.minSid,
      maxSid: metadata.maxSid,
    }
  })
}

function foldCurrentRegions(
  infos: SourceRegionInfo[],
  diagnostics: RegionMergeDiagnostics,
): CurrentRegionDefinition[] {
  const definitions: CurrentRegionDefinition[] = []
  let index = 0
  while (index < infos.length) {
    const first = infos[index]
    const target = first.effectiveTier
    let total = first.declaredTier
    const selected = [first]
    let cursor = index + 1
    let rejected = false
    while (total < target && cursor < infos.length) {
      const next = infos[cursor]
      if (!canJoin(selected.at(-1)!, next) || total + next.declaredTier > target) {
        rejected = true
        break
      }
      selected.push(next)
      total += next.declaredTier
      cursor += 1
    }
    if (total === target) {
      definitions.push(makeDefinition(selected, target))
      index = cursor
      continue
    }
    if (target > first.declaredTier || rejected) diagnostics.mergeBoundariesRejected += 1
    definitions.push(makeDefinition([first], first.declaredTier))
    index += 1
  }
  return definitions
}

export function inferCurrentRegionCatalog(
  input: RegionMergeInferenceInput,
): RegionMergeInferenceResult {
  const members = input.members || []
  const sourceRegions = [...input.sourceRegions]
    .filter((region) => Number.isSafeInteger(region.id))
    .sort((left, right) => (
      (finiteInteger(left.sort_order) ?? left.id) - (finiteInteger(right.sort_order) ?? right.id)
      || left.id - right.id
    ))
  const diagnostics: RegionMergeDiagnostics = {
    sourceRegionCount: sourceRegions.length,
    currentRegionCount: 0,
    tierCounts: { 1: 0, 4: 0, 8: 0, 16: 0, 32: 0 },
    guildEvidenceAccepted: 0,
    guildsRejectedBySourceRange: 0,
    serverIdsRejectedByWidth: 0,
    remoteServerIdsExcluded: 0,
    directlyRaisedRegions: 0,
    propagatedRaisedRegions: 0,
    mergeBoundariesRejected: 0,
  }
  const infos: SourceRegionInfo[] = sourceRegions.map((row) => {
    const tier = declaredTier(row)
    const bounds = trustedBounds(row, tier)
    return {
      row,
      declaredTier: tier,
      effectiveTier: tier,
      trustedBounds: bounds,
      maintainedAlias: false,
      sequenceKey: sequenceKeyForSourceRow(row, bounds, input.mountainReference),
    }
  })

  const observedCatalog = input.mountainReference
    ? buildObservedCrossCatalog({
      members,
      mountainReference: input.mountainReference,
      previous: input.previousState.observedRegions,
      observedAt: input.observedAt,
    })
    : null
  if (observedCatalog && members.length) {
    const currentGuildKeys = new Set(members.map((row) => `${row.regionId}:${text(row.unionId)}`))
    diagnostics.guildEvidenceAccepted += [...currentGuildKeys]
      .filter((key) => observedCatalog.bySourceUnion.has(key)).length
  }
  // `sourceRegions` is the current display catalog.  A sparse member sample
  // is evidence about an existing source/union, not proof that the source row
  // is merely a routing window.  Keep the legacy fold's declared tiers as the
  // trusted base; observed-only ranges are added below only when no base can
  // resolve them.
  const maintainedSourceIds = new Set<number>()

  const knownSourceIds = new Set(infos.map((info) => info.row.id))
  // An explicit correction marker or an internally inconsistent persisted
  // tier is the one case where the source row must not remain a trusted base
  // card for this refresh.  Keep the marker in state, but let the newly
  // observed canonical range materialize instead of letting the declared
  // source tier promote it back to the stale card.
  const invalidatedSourceIds = new Set(
    Object.entries(input.previousState.regions || {}).flatMap(([key, evidence]) => {
      const sourceRegionId = finiteInteger(key)
      return sourceRegionId != null && !validPersistedEvidence(evidence) ? [sourceRegionId] : []
    }),
  )
  const preservedTrustedDefinitions = input.mountainReference && observedCatalog
    ? [
      // A source row that is still present belongs to the trusted legacy
      // fold.  Reconstruct only genuinely orphaned persisted evidence here;
      // rebuilding every known source from its historical home creates a
      // bounded duplicate beside the source row's existing display card.
      ...Object.entries(input.previousState.regions || {}).flatMap(([key, evidence]) => {
        const sourceRegionId = finiteInteger(key)
        if (sourceRegionId == null || knownSourceIds.has(sourceRegionId)) return []
        const definition = orphanPersistedTrustedDefinition(
          sourceRegionId,
          evidence,
          input.previousState,
          input.mountainReference!,
        )
        return definition ? [definition] : []
      }),
    ]
    : []
  const legacyDirect = directEvidenceByRegion(infos, members, input.observedAt, diagnostics)
  const direct = legacyDirect
  // A persisted record for a source that is still present in the current
  // display catalog is corroborating history, not an instruction to hide the
  // legacy folded definition.  Only truly orphaned source ids may suppress a
  // generated base range here.
  const preservedTrustedSourceIds = new Set(
    preservedTrustedDefinitions
      .filter((definition) => definition.sourceRegionIds.every((id) => !knownSourceIds.has(id)))
      .flatMap((definition) => definition.sourceRegionIds),
  )
  const nextState = mergedEvidence(
    infos,
    direct,
    input.previousState,
    input.observedAt,
    diagnostics,
    preservedTrustedSourceIds,
  )
  if (observedCatalog) nextState.observedRegions = observedCatalog.observedRegions
  else if (input.previousState.observedRegions) nextState.observedRegions = input.previousState.observedRegions

  const observedFloorBySourceId = new Map<number, MergeTier>()
  const observedFloorRegions = Object.values(observedCatalog?.observedRegions || {})
    .filter((region) => region.sourceRegionIds.some((sourceRegionId) => !knownSourceIds.has(sourceRegionId)))
  if (!input.mountainReference) {
    let running: MergeTier = 1
    for (let index = infos.length - 1; index >= 0; index -= 1) {
      const info = infos[index]
      const persisted = nextState.regions[String(info.row.id)]?.minimumSize ?? 1
      const observed = direct.get(info.row.id)?.minimumSize ?? 1
      const local = maxTier(info.declaredTier, persisted, observed)
      running = maxTier(running, local)
      info.effectiveTier = running
      if (running > local) diagnostics.propagatedRaisedRegions += 1
    }
  } else {
    // Run the normal fold floor over both known source rows and observed-only
    // canonical ranges.  An orphan observed range is a valid topology signal
    // for earlier rows in the same sequence, but it is not source-level direct
    // evidence and is therefore kept out of `nextState.regions`.
    const events: MergeFloorEvent[] = [
      ...infos.map((info) => ({
        sequenceKey: info.sequenceKey || `unknown:${info.row.id}`,
        position: sourceTopologyPosition(info, input.mountainReference),
        kind: 'source' as const,
        size: info.declaredTier,
        info,
      })),
      ...observedFloorRegions.map((region) => ({
        sequenceKey: region.sequenceKey,
        position: region.bid,
        kind: 'observed' as const,
        size: region.size,
      })),
    ].sort((left, right) => (
      left.sequenceKey.localeCompare(right.sequenceKey)
      || right.position - left.position
      // At one topology position, observed evidence must raise the source
      // floor before the source event is folded.
      || (left.kind === 'observed' ? -1 : 1) - (right.kind === 'observed' ? -1 : 1)
    ))
    let running: MergeTier = 1
    let sequenceMarker = ''
    let observedFloorActive = false
    for (const event of events) {
      if (event.sequenceKey !== sequenceMarker) {
        running = 1
        sequenceMarker = event.sequenceKey
        observedFloorActive = false
      }
      if (event.kind === 'observed') {
        running = maxTier(running, event.size)
        observedFloorActive = true
        continue
      }
      const info = event.info!
      const persisted = nextState.regions[String(info.row.id)]?.minimumSize ?? 1
      const observed = direct.get(info.row.id)?.minimumSize ?? 1
      const local = maxTier(info.declaredTier, persisted, observed)
      running = maxTier(running, local)
      info.effectiveTier = running
      if (observedFloorActive && running > local) {
        observedFloorBySourceId.set(info.row.id, running)
      }
      if (running > local) diagnostics.propagatedRaisedRegions += 1
    }
  }

  const folded = foldCurrentRegions(infos, diagnostics)
  const foldedWithObservedFloor = input.mountainReference
    ? promoteObservedFloorDefinitions(
      folded,
      infos,
      observedFloorBySourceId,
      observedFloorRegions,
      input.mountainReference,
    )
    : folded
  const foldedDefinitions = input.mountainReference
    ? annotateSequenceMetadata(foldedWithObservedFloor, input.mountainReference)
    : foldedWithObservedFloor
  const preservedForDisplay = input.mountainReference
    ? removeCoveredPreservedDefinitions(foldedDefinitions, preservedTrustedDefinitions)
    : preservedTrustedDefinitions
  const baseDefinitions = [...foldedDefinitions, ...preservedForDisplay]
  const preservedTrustedRanges = new Set(preservedForDisplay.map(canonicalRangeKey))
  const lowerBoundDefinitions = baseDefinitions.filter((definition) => {
    const hasMaintainedSource = definition.sourceRegionIds.some((id) => maintainedSourceIds.has(id))
    const allSourcesInvalidated = definition.sourceRegionIds.length > 0
      && definition.sourceRegionIds.every((id) => invalidatedSourceIds.has(id))
    return !allSourcesInvalidated
      && (!hasMaintainedSource || preservedTrustedRanges.has(canonicalRangeKey(definition)))
  })
  const directDisplayCatalog = observedCatalog && input.mountainReference
    ? promoteObservedRegionsForDisplay(observedCatalog, input.mountainReference, lowerBoundDefinitions)
    : null
  const combinedRegions = combineCurrentDefinitions(
    baseDefinitions,
    directDisplayCatalog,
    maintainedSourceIds,
    preservedTrustedRanges,
    preservedTrustedSourceIds,
    invalidatedSourceIds,
  )
  const regions = input.mountainReference
    ? assignTopologySortOrders(combinedRegions)
    : combinedRegions
  const currentBySourceId = new Map<number, CurrentRegionDefinition>()
  const sourceDefinitions = new Map<number, Set<CurrentRegionDefinition>>()
  const currentByUnionId = new Map<string, CurrentRegionDefinition>()
  for (const region of regions) {
    diagnostics.tierCounts[region.size] += 1
    for (const sourceRegionId of region.sourceRegionIds) {
      const definitions = sourceDefinitions.get(sourceRegionId) || new Set<CurrentRegionDefinition>()
      definitions.add(region)
      sourceDefinitions.set(sourceRegionId, definitions)
    }
    for (const unionId of region.unionIds || []) currentByUnionId.set(unionId, region)
  }
  for (const [sourceRegionId, definitions] of sourceDefinitions) {
    // A maintained source row may back multiple actual ranges.  Never let
    // insertion order choose one of them as a global source alias.
    if (definitions.size === 1 && !maintainedSourceIds.has(sourceRegionId)) {
      currentBySourceId.set(sourceRegionId, [...definitions][0])
    }
  }
  diagnostics.currentRegionCount = regions.length
  const state = nextState
  return {
    regions,
    currentBySourceId,
    ...(currentByUnionId.size ? { currentByUnionId } : {}),
    state,
    nextState,
    diagnostics,
  }
}
