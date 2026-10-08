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
  canonicalObservedRegionKey,
  definitionFromObservedRegion,
  normaliseObservedMountainRanges,
  observedMergeGridBase,
  observedRangeIsCovered,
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

interface MemberServerIndex {
  bySourceUnion: ReadonlyMap<string, readonly number[]>
}

interface MemberSupportedObservedRange {
  bid: number
  eid: number
  size: MergeTier
  /** True only when one current guild independently covers every server. */
  exact: boolean
}

type ObservedDisplayDefinition = CurrentRegionDefinition & {
  boundaryEvidence?: RegionMergeObservedRegion['boundaryEvidence']
}

type NormalisedMountainRanges = ReturnType<typeof normaliseObservedMountainRanges>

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

function memberServerIndex(members: readonly RegionMemberEvidenceRow[]): MemberServerIndex {
  const bySourceUnion = new Map<string, Set<number>>()
  for (const member of members) {
    const sourceRegionId = finiteInteger(member.regionId)
    const unionId = text(member.unionId)
    const serverId = finiteInteger(member.serverId)
    if (sourceRegionId == null || !unionId || serverId == null) continue
    const key = `${sourceRegionId}:${unionId}`
    const serverIds = bySourceUnion.get(key) || new Set<number>()
    serverIds.add(serverId)
    bySourceUnion.set(key, serverIds)
  }
  return {
    bySourceUnion: new Map([...bySourceUnion.entries()].map(([key, serverIds]) => (
      [key, [...serverIds].sort((left, right) => left - right)] as const
    ))),
  }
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
  // `current` is the retained canonical range.  A weaker/stale overlapping
  // card may carry a home outside that range; merging it would persist an
  // invalid observation and make the next empty refresh choose a different
  // source alias.  Keep only observations legal for the retained endpoints.
  for (const observation of [...current.observations, ...next.observations]
    .filter((observation) => (
      observation.homeServerId >= current.bid
      && observation.homeServerId <= current.eid
    ))) {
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
  // A member-span marker belongs to the range that was actually retained.
  // Same-range merges may inherit it from either side; a different-range
  // merge may keep only the retained `current` marker and must not promote a
  // marker from the discarded/derived `next` range.
  const boundaryEvidence = current.bid === next.bid
    && current.eid === next.eid
    && current.size === next.size
    && (current.boundaryEvidence === 'member_span' || next.boundaryEvidence === 'member_span')
    ? 'member_span' as const
    : current.boundaryEvidence === 'member_span'
      ? 'member_span' as const
      : undefined
  return {
    ...current,
    sourceRegionIds: [...new Set(normalizedObservations.map((observation) => observation.sourceRegionId))]
      .sort((left, right) => left - right),
    unionIds: [...new Set(normalizedObservations.map((observation) => observation.unionId))].sort(),
    observations: normalizedObservations,
    ...(boundaryEvidence ? { boundaryEvidence } : {}),
    name: current.name || next.name,
    displayName: current.displayName || next.displayName,
    minSid: current.minSid ?? next.minSid,
    maxSid: current.maxSid ?? next.maxSid,
    sortOrder: Math.min(current.sortOrder, next.sortOrder),
  }
}

function boundaryEvidenceForRange(
  region: RegionMergeObservedRegion,
  bid: number,
  eid: number,
  size: MergeTier,
): RegionMergeObservedRegion['boundaryEvidence'] {
  return region.boundaryEvidence === 'member_span'
    && region.bid === bid
    && region.eid === eid
    && region.size === size
    ? 'member_span'
    : undefined
}

function memberSupportedObservedRange(
  region: RegionMergeObservedRegion,
  memberIndex: MemberServerIndex,
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
  mountains: NormalisedMountainRanges = normaliseObservedMountainRanges(mountainReference),
): MemberSupportedObservedRange | null {
  if (!region.unionIds.length || !region.sourceRegionIds.length || !region.observations.length) return null
  // A persisted card may contain observations from several refreshes.  Only
  // observations represented in the current member snapshot may determine a
  // new canonical span; otherwise an old narrow/offset observation can pull a
  // fresh member range away from its real endpoints.  We still retain older
  // observations that remain inside the resulting span below, so an empty
  // reread keeps their routing history without letting stale homes widen it.
  const activeObservations = region.observations.filter((observation) => (
    (memberIndex.bySourceUnion.get(`${observation.sourceRegionId}:${observation.unionId}`) || []).length > 0
  ))
  if (!activeObservations.length) return null
  const homeServerIds = activeObservations.map((observation) => observation.homeServerId)
  const width = String(homeServerIds[0]).length
  if (homeServerIds.some((serverId) => String(serverId).length !== width)) return null
  const evidenceKeys = new Set(
    activeObservations.map((observation) => `${observation.sourceRegionId}:${observation.unionId}`),
  )
  const serverIds = [...new Set([...evidenceKeys]
    .flatMap((key) => memberIndex.bySourceUnion.get(key) || [])
    .filter((serverId) => String(serverId).length === width))]
  for (const homeServerId of homeServerIds) {
    if (!serverIds.includes(homeServerId)) serverIds.push(homeServerId)
  }
  serverIds.sort((left, right) => left - right)
  if (!serverIds.length) return null
  const bid = Math.min(...serverIds)
  const eid = Math.max(...serverIds)
  const size = eid - bid + 1
  // The observed-catalog builder aligns from the first mountain's server id
  // and may reduce a complete member-supported block to a smaller local tier
  // when the sampled rows straddle that global-origin floor.  Recover only a
  // legal contiguous span, and only when one direct guild independently
  // supports that span; never manufacture a tier by combining weak guilds.
  if (!isMergeTier(size) || size < region.size) return null
  const directSupport = activeObservations.some((observation) => {
    const ids = [...new Set([
      observation.homeServerId,
      ...(memberIndex.bySourceUnion.get(`${observation.sourceRegionId}:${observation.unionId}`) || []),
    ])]
      .filter((serverId) => String(serverId).length === width)
    const count = ids.filter((serverId) => serverId >= bid && serverId <= eid).length
    return mergeTierForObservedCount(count) >= size
  })
  if (!directSupport) return null
  const firstMountain = mountains.find((mountain) => bid >= mountain.bid && bid <= mountain.eid)
  const lastMountain = mountains.find((mountain) => eid >= mountain.bid && eid <= mountain.eid)
  if (
    !firstMountain
    || !lastMountain
    || firstMountain.sequenceKey !== region.sequenceKey
    || lastMountain.sequenceKey !== region.sequenceKey
  ) return null
  const metadata = observedRangeMetadata(mountainReference, bid, eid, mountains)
  if (!metadata) return null
  const exact = size > 1 && activeObservations.some((observation) => {
    const ids = new Set([
      observation.homeServerId,
      ...(memberIndex.bySourceUnion.get(`${observation.sourceRegionId}:${observation.unionId}`) || []),
    ].filter((serverId) => String(serverId).length === width))
    if (
      observation.homeServerId < bid
      || observation.homeServerId > eid
      || ids.size !== size
      || size !== eid - bid + 1
    ) return false
    for (let serverId = bid; serverId <= eid; serverId += 1) {
      if (!ids.has(serverId)) return false
      const mountain = mountains.find((candidate) => (
        serverId >= candidate.bid
        && serverId <= candidate.eid
      ))
      if (!mountain || mountain.sequenceKey !== region.sequenceKey) return false
    }
    return true
  })
  return { bid, eid, size, exact }
}

function observationsForMemberSupportedRange(
  observations: RegionMergeObservedRegion['observations'],
  memberIndex: MemberServerIndex,
  bid: number,
  eid: number,
): RegionMergeObservedRegion['observations'] {
  return observations.flatMap((observation) => {
    if (observation.homeServerId < bid || observation.homeServerId > eid) return []
    const currentMembers = memberIndex.bySourceUnion.get(`${observation.sourceRegionId}:${observation.unionId}`)
    if (!currentMembers?.length) {
      return observation.observedServerCount <= eid - bid + 1 ? [observation] : []
    }
    // The home server is evidence in candidateForGuild and in the span
    // support check, even when no sampled member comes from it. Persist the
    // same distinct-server count so a supported tier survives disk validation.
    const currentServers = new Set([observation.homeServerId, ...currentMembers])
    const observedServerCount = [...currentServers].filter((serverId) => (
      String(serverId).length === String(observation.homeServerId).length
      && serverId >= bid && serverId <= eid
    )).length
    return [{ ...observation, observedServerCount }]
  })
}

/**
 * Join adjacent persisted cards only when the current member snapshot proves
 * one legal canonical block.  This repairs a stale narrow card next to a
 * fresh range (for example 8 + 32 observations) without joining two separate
 * groups merely because they share a source id: one direct guild must support
 * the resulting tier and the endpoints must stay in one sequence.
 */
function canonicalObservedRegionFromMemberGroup(
  regions: readonly RegionMergeObservedRegion[],
  memberIndex: MemberServerIndex,
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
  mountains: NormalisedMountainRanges,
): RegionMergeObservedRegion | null {
  if (!regions.length) return null
  const sequenceKey = regions[0].sequenceKey
  if (regions.some((region) => region.sequenceKey !== sequenceKey)) return null
  const observationsByKey = new Map<string, RegionMergeObservedRegion['observations'][number]>()
  for (const region of regions) {
    for (const observation of region.observations) {
      const key = `${observation.sourceRegionId}:${observation.unionId}`
      const previous = observationsByKey.get(key)
      if (
        !previous
        || observation.observedServerCount > previous.observedServerCount
        || (
          observation.observedServerCount === previous.observedServerCount
          && observation.observedAt > previous.observedAt
        )
      ) observationsByKey.set(key, observation)
    }
  }
  const observations = [...observationsByKey.values()]
  const activeObservations = observations.filter((observation) => (
    (memberIndex.bySourceUnion.get(`${observation.sourceRegionId}:${observation.unionId}`) || []).length > 0
  ))
  if (!activeObservations.length) return null
  const width = String(activeObservations[0].homeServerId).length
  if (activeObservations.some((observation) => String(observation.homeServerId).length !== width)) return null
  const serverIds = [...new Set(activeObservations.flatMap((observation) => [
    observation.homeServerId,
    ...(memberIndex.bySourceUnion.get(`${observation.sourceRegionId}:${observation.unionId}`) || []),
  ]).filter((serverId) => String(serverId).length === width))].sort((left, right) => left - right)
  if (!serverIds.length) return null
  const bid = serverIds[0]
  const eid = serverIds.at(-1)!
  const size = eid - bid + 1
  if (!isMergeTier(size)) return null
  const directSupport = activeObservations.some((observation) => {
    const ids = [...new Set([
      observation.homeServerId,
      ...(memberIndex.bySourceUnion.get(`${observation.sourceRegionId}:${observation.unionId}`) || []),
    ])].filter((serverId) => String(serverId).length === width)
    return mergeTierForObservedCount(ids.filter((serverId) => serverId >= bid && serverId <= eid).length) >= size
  })
  if (!directSupport) return null
  const exact = size > 1 && activeObservations.some((observation) => {
    const ids = new Set([
      observation.homeServerId,
      ...(memberIndex.bySourceUnion.get(`${observation.sourceRegionId}:${observation.unionId}`) || []),
    ].filter((serverId) => String(serverId).length === width))
    if (
      observation.homeServerId < bid
      || observation.homeServerId > eid
      || ids.size !== size
      || size !== eid - bid + 1
    ) return false
    for (let serverId = bid; serverId <= eid; serverId += 1) {
      if (!ids.has(serverId)) return false
      const mountain = mountains.find((candidate) => (
        serverId >= candidate.bid
        && serverId <= candidate.eid
      ))
      if (!mountain || mountain.sequenceKey !== sequenceKey) return false
    }
    return true
  })
  const firstMountain = mountains.find((mountain) => bid >= mountain.bid && bid <= mountain.eid)
  const lastMountain = mountains.find((mountain) => eid >= mountain.bid && eid <= mountain.eid)
  if (!firstMountain || !lastMountain || firstMountain.sequenceKey !== sequenceKey || lastMountain.sequenceKey !== sequenceKey) return null
  const metadata = observedRangeMetadata(mountainReference, bid, eid, mountains)
  if (!metadata) return null
  const retainedObservations = observationsForMemberSupportedRange(observations, memberIndex, bid, eid)
  if (!retainedObservations.length) return null
  return {
    ...regions[0],
    sequenceKey,
    bid,
    eid,
    size: size as MergeTier,
    ...(exact ? { boundaryEvidence: 'member_span' as const } : {}),
    name: metadata.name,
    displayName: metadata.displayName,
    minSid: metadata.minSid,
    maxSid: metadata.maxSid,
    sortOrder: Math.min(...regions.map((region) => region.sortOrder)),
    sourceRegionIds: [...new Set(retainedObservations.map((observation) => observation.sourceRegionId))]
      .sort((left, right) => left - right),
    unionIds: [...new Set(retainedObservations.map((observation) => observation.unionId))].sort(),
    observations: retainedObservations,
  }
}

function canonicalObservedRegionFromMembers(
  region: RegionMergeObservedRegion,
  memberIndex: MemberServerIndex,
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
  mountains: NormalisedMountainRanges = normaliseObservedMountainRanges(mountainReference),
): RegionMergeObservedRegion {
  const supported = memberSupportedObservedRange(region, memberIndex, mountainReference, mountains)
  if (!supported) return region
  const metadata = observedRangeMetadata(mountainReference, supported.bid, supported.eid, mountains)
  const observations = observationsForMemberSupportedRange(
    region.observations, memberIndex, supported.bid, supported.eid,
  )
  const sourceRegionIds = [...new Set(observations.map((observation) => observation.sourceRegionId))]
  const unionIds = [...new Set(observations.map((observation) => observation.unionId))]
  const { boundaryEvidence: _previousBoundaryEvidence, ...regionWithoutBoundaryEvidence } = region
  return {
    ...regionWithoutBoundaryEvidence,
    bid: supported.bid,
    eid: supported.eid,
    size: supported.size,
    sourceRegionIds,
    unionIds,
    observations,
    ...(supported.exact ? { boundaryEvidence: 'member_span' as const } : {}),
    ...(metadata ? {
      name: metadata.name,
      displayName: metadata.displayName,
      minSid: metadata.minSid,
      maxSid: metadata.maxSid,
    } : {}),
  }
}

/**
 * Keep a member-supported canonical range as the durable observed-region
 * anchor.  This is deliberately narrower than display floor promotion: only
 * a range whose own observed tier exactly matches the member-supported span
 * is rewritten.  A later 32-tier floor must remain derived display state and
 * must not become a fabricated direct observation on an empty reread.
 */
function persistMemberSupportedObservedRanges(
  observedCatalog: ObservedCrossCatalogResult,
  memberIndex: MemberServerIndex,
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
  mountains: NormalisedMountainRanges = normaliseObservedMountainRanges(mountainReference),
): ObservedCrossCatalogResult {
  const byKey = new Map<string, RegionMergeObservedRegion>()
  const rawRegions = Object.values(observedCatalog.observedRegions)
  const preparedRegions: RegionMergeObservedRegion[] = []
  const consumed = new Set<RegionMergeObservedRegion>()
  const adjacentWithSharedSource = (
    left: RegionMergeObservedRegion,
    right: RegionMergeObservedRegion,
  ): boolean => (
    left.sequenceKey === right.sequenceKey
    && left.sourceRegionIds.some((sourceRegionId) => right.sourceRegionIds.includes(sourceRegionId))
    && left.eid + 1 >= right.bid
    && right.eid + 1 >= left.bid
  )
  for (const region of rawRegions) {
    if (consumed.has(region)) continue
    const component = [region]
    let expanded = true
    while (expanded) {
      expanded = false
      for (const candidate of rawRegions) {
        if (consumed.has(candidate) || component.includes(candidate)) continue
        if (!component.some((member) => adjacentWithSharedSource(member, candidate))) continue
        component.push(candidate)
        expanded = true
      }
    }
    if (component.length > 1) {
      const grouped = canonicalObservedRegionFromMemberGroup(
        component,
        memberIndex,
        mountainReference,
        mountains,
      )
      if (grouped) {
        component.forEach((member) => consumed.add(member))
        preparedRegions.push(grouped)
        continue
      }
    }
    consumed.add(region)
    preparedRegions.push(region)
  }
  for (const region of preparedRegions) {
    const canonical = canonicalObservedRegionFromMembers(region, memberIndex, mountainReference, mountains)
    let merged: RegionMergeObservedRegion | null = canonical
    for (const [key, previous] of [...byKey.entries()]) {
      if (!merged) break
      if (
        previous.sequenceKey !== merged.sequenceKey
        || previous.bid > merged.eid
        || merged.bid > previous.eid
        || !observedRegionsShareEvidence(previous, merged)
      ) continue
      const mergedContainsPrevious = merged.bid <= previous.bid && merged.eid >= previous.eid
      const previousContainsMerged = previous.bid <= merged.bid && previous.eid >= merged.eid
      if (mergedContainsPrevious && merged.size >= previous.size) {
        byKey.delete(key)
        merged = mergeObservedDisplayRegions(merged, previous)
        continue
      }
      if (previousContainsMerged && previous.size >= merged.size) {
        byKey.set(key, mergeObservedDisplayRegions(previous, merged))
        merged = null
        break
      }
      // A partial overlap from the same source is malformed for a legal
      // canonical block.  Retain the stronger direct span and its evidence.
      if (merged.size >= previous.size) {
        byKey.delete(key)
        merged = mergeObservedDisplayRegions(merged, previous)
      } else {
        byKey.set(key, mergeObservedDisplayRegions(previous, merged))
        merged = null
        break
      }
    }
    if (merged) {
      const key = canonicalObservedRegionKey(merged.sequenceKey, merged.bid, merged.eid)
      const previous = byKey.get(key)
      byKey.set(key, previous ? mergeObservedDisplayRegions(previous, merged) : merged)
    }
  }
  const observedRegions = Object.fromEntries([...byKey.entries()].sort(([left], [right]) => left.localeCompare(right)))
  const bySourceUnion = new Map<string, RegionMergeObservedRegion>()
  for (const region of Object.values(observedRegions)) {
    for (const observation of region.observations) {
      bySourceUnion.set(`${observation.sourceRegionId}:${observation.unionId}`, region)
    }
  }
  return { observedRegions, bySourceUnion }
}

/**
 * A marker is a boundary claim, not merely a tier claim.  Older state files
 * used the marker for sparse observations (for example 18 members in a 32
 * range).  Keep the observations and their tier useful, but remove that
 * strong claim on every read unless one independent observation really has
 * at least the whole target width.  This also makes an empty refresh safe:
 * it cannot resurrect an old sparse marker as a canonical endpoint.
 */
function normalisePersistedMemberSpanMarkers(
  observedCatalog: ObservedCrossCatalogResult,
): ObservedCrossCatalogResult {
  const observedRegions = Object.fromEntries(Object.entries(observedCatalog.observedRegions).map(([key, region]) => {
    if (
      region.boundaryEvidence !== 'member_span'
      || region.observations.some((observation) => observation.observedServerCount >= region.size)
    ) return [key, region] as const
    const { boundaryEvidence: _boundaryEvidence, ...withoutBoundaryEvidence } = region
    return [key, withoutBoundaryEvidence] as const
  }))
  const bySourceUnion = new Map<string, RegionMergeObservedRegion>()
  for (const region of Object.values(observedRegions)) {
    for (const observation of region.observations) {
      bySourceUnion.set(`${observation.sourceRegionId}:${observation.unionId}`, region)
    }
  }
  return { observedRegions, bySourceUnion }
}

function promoteObservedRegionsForDisplay(
  observedCatalog: ObservedCrossCatalogResult,
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
  lowerBoundDefinitions: readonly CurrentRegionDefinition[] = [],
  memberIndex: MemberServerIndex = { bySourceUnion: new Map() },
  mountains: NormalisedMountainRanges = normaliseObservedMountainRanges(mountainReference),
): ObservedCrossCatalogResult {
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
  // These lookups used to rescan every lower-bound definition and then scan
  // the mountain list again for every observed range.  The public baseline has
  // hundreds of source/observed rows, so prepare the same data once per
  // promotion pass without changing the candidate ordering rules below.
  const lowerBoundsBySequence = new Map<string, Array<{
    definition: CurrentRegionDefinition
    bid: number
    eid: number
    size: MergeTier
  }>>()
  const sourceSortOrderBySource = new Map<number, number>()
  for (const definition of lowerBoundDefinitions) {
    const sequenceKey = sequenceKeyForDefinition(definition)
    const bounds = validDefinitionBounds(definition)
    if (sequenceKey && bounds) {
      const sequenceBounds = lowerBoundsBySequence.get(sequenceKey) || []
      sequenceBounds.push({ definition, ...bounds, size: definition.size })
      lowerBoundsBySequence.set(sequenceKey, sequenceBounds)
    }
    const sortOrder = finiteInteger(definition.sortOrder)
    if (sortOrder == null) continue
    for (const sourceRegionId of definition.sourceRegionIds) {
      const previous = sourceSortOrderBySource.get(sourceRegionId)
      if (previous == null || sortOrder < previous) sourceSortOrderBySource.set(sourceRegionId, sortOrder)
    }
  }
  for (const sequenceBounds of lowerBoundsBySequence.values()) {
    sequenceBounds.sort((left, right) => right.bid - left.bid)
  }
  const bySequence = new Map<string, RegionMergeObservedRegion[]>()
  for (const region of Object.values(observedCatalog.observedRegions)) {
    const rows = bySequence.get(region.sequenceKey) || []
    rows.push(region)
    bySequence.set(region.sequenceKey, rows)
  }

  const promoted: RegionMergeObservedRegion[] = []
  for (const [sequenceKey, sequenceRegions] of bySequence) {
    const canonicalSequenceRegions = sequenceRegions.map((region) => {
      return canonicalObservedRegionFromMembers(region, memberIndex, mountainReference, mountains)
    })
    let running: MergeTier = 1
    const lowerBounds = lowerBoundsBySequence.get(sequenceKey) || []
    let lowerIndex = 0
    for (const region of [...canonicalSequenceRegions].sort((left, right) => right.bid - left.bid)) {
      while (lowerIndex < lowerBounds.length && lowerBounds[lowerIndex].bid > region.bid) {
        running = maxTier(running, lowerBounds[lowerIndex].size)
        lowerIndex += 1
      }
      const target = maxTier(region.size, running)
      running = target
      const sourceSortOrders = region.sourceRegionIds
        .map((sourceRegionId) => sourceSortOrderBySource.get(sourceRegionId))
        .filter((value): value is number => value != null)
      const anchoredSortOrder = sourceSortOrders.length ? Math.min(...sourceSortOrders) : null
      const memberSupportedRange = memberSupportedObservedRange(region, memberIndex, mountainReference, mountains)
      const isMemberSupportedCanonical = Boolean(
        memberSupportedRange
        && memberSupportedRange.exact
        && memberSupportedRange.bid === region.bid
        && memberSupportedRange.eid === region.eid
        && memberSupportedRange.size === region.size,
      )
      // Observation counts can establish a tier, but not the exact min/max
      // boundary.  Only the explicit member-span marker is strong enough to
      // survive an empty reread ahead of raw floor/known anchors.
      const isPersistedObservedCanonical = region.boundaryEvidence === 'member_span'
      // A complete current member-supported range is stronger than any
      // same-tier persisted/legacy anchor.  Do not let a neighbouring sparse
      // source or a floor-expanded base shift it by one or more servers.
      // This is intentionally before followingKnownAnchor and
      // overlappingKnownAnchor: those candidates are useful only for sparse
      // rows that lack a canonical full-range member proof.
      if (
        target === region.size
        && (isMemberSupportedCanonical || isPersistedObservedCanonical)
      ) {
        promoted.push({
          ...region,
          ...(anchoredSortOrder != null ? { sortOrder: anchoredSortOrder } : {}),
        })
        continue
      }
      // A one-server observation can fall inside a stronger canonical range
      // even when the rolling floor has not reached it yet (for example a
      // source row that only reported server 3120078 while a neighbouring
      // source proved 3120077..80).  Canonicalize that sparse row before the
      // size-equal fast path; otherwise it remains a one-server child and the
      // later base upgrade starts from 3120078 instead of the legal 3120077
      // boundary.
      const containingObservedAnchor = canonicalSequenceRegions
        .filter((candidate) => (
          candidate !== region
          && candidate.size > region.size
          && candidate.bid <= region.bid
          && candidate.eid >= region.bid
        ))
        .sort((left, right) => (
          right.size - left.size
          || left.bid - right.bid
          || left.eid - right.eid
        ))[0]
      const followingObservedAnchor = canonicalSequenceRegions
        .filter((candidate) => (
          candidate !== region
          && candidate.size === target
          && candidate.bid > region.bid
          // The raw row may be a singleton even though its rolling floor is
          // already four/eight/etc.  Compare the next anchor with the
          // potential upgraded block end, not the singleton's stale eid.
          && candidate.bid <= region.bid + target - 1
        ))
        .sort((left, right) => left.bid - right.bid)[0]
      const followingKnownAnchor = lowerBounds
        .filter((entry) => (
          entry.size === target
          && entry.bid > region.bid
          && entry.bid <= region.bid + target - 1
        ))
        .map((entry) => ({ bid: entry.bid, eid: entry.eid }))
        .sort((left, right) => left.bid - right.bid)[0]
      const followingAnchor = followingObservedAnchor
        ? { bid: followingObservedAnchor.bid, eid: followingObservedAnchor.eid }
        : followingKnownAnchor
      if (followingAnchor) {
        const bid = followingAnchor.bid - target
        const metadata = observedRangeMetadata(mountainReference, bid, bid + target - 1, mountains)
        if (metadata) {
          promoted.push({
            ...region,
            bid,
            eid: bid + target - 1,
            size: target,
            boundaryEvidence: boundaryEvidenceForRange(region, bid, bid + target - 1, target),
            name: metadata.name,
            displayName: metadata.displayName,
            minSid: metadata.minSid,
            maxSid: metadata.maxSid,
          })
          continue
        }
      }
      // Persisted observed ranges are display supplements, not a second
      // source of truth for an already known canonical card.  A prior sparse
      // refresh may have stored a same-tier range starting from a member's
      // home server (for example 3113805..3836), while the trusted source
      // definition still owns 3113793..3824.  Reuse the trusted range when
      // the two cards overlap and carry the same source provenance; this
      // keeps an empty reread stable without writing the derived correction
      // back as direct evidence.
      const overlappingKnownAnchor = lowerBounds
        .flatMap((entry) => {
          const { definition, bid, eid } = entry
          if (definition.size !== target) return []
          const overlaps = bid <= region.eid && region.bid <= eid
          if (!overlaps) return []
          const homes = region.unionIds.map(unionHomeServerId)
            .filter((value): value is number => value != null)
          if (homes.some((homeServerId) => homeServerId < bid || homeServerId > eid)) return []
          const sameSources = definition.sourceRegionIds.length === region.sourceRegionIds.length
            && definition.sourceRegionIds.every((sourceRegionId) => (
              region.sourceRegionIds.includes(sourceRegionId)
            ))
          const sharesSource = definition.sourceRegionIds.some((sourceRegionId) => (
            region.sourceRegionIds.includes(sourceRegionId)
          ))
          if (!sameSources && !sharesSource) return []
          const overlap = Math.min(eid, region.eid) - Math.max(bid, region.bid) + 1
          return [{ definition, bounds: { bid, eid }, overlap, sameSources }]
        })
        .sort((left, right) => (
          Number(right.sameSources) - Number(left.sameSources)
          || right.overlap - left.overlap
          || left.bounds.bid - right.bounds.bid
          || left.definition.id - right.definition.id
        ))[0]
      if (target === region.size && overlappingKnownAnchor) {
        const { definition, bounds } = overlappingKnownAnchor
        const metadata = observedRangeMetadata(mountainReference, bounds.bid, bounds.eid, mountains)
        promoted.push({
          ...region,
          bid: bounds.bid,
          eid: bounds.eid,
          boundaryEvidence: boundaryEvidenceForRange(region, bounds.bid, bounds.eid, region.size),
          ...(metadata ? {
            name: metadata.name,
            displayName: metadata.displayName,
            minSid: metadata.minSid,
            maxSid: metadata.maxSid,
          } : {}),
          sortOrder: anchoredSortOrder ?? definition.sortOrder,
        })
        continue
      }
      if (target === region.size && containingObservedAnchor) {
        const metadata = observedRangeMetadata(
          mountainReference,
          containingObservedAnchor.bid,
          containingObservedAnchor.eid,
          mountains,
        )
        promoted.push({
          ...region,
          bid: containingObservedAnchor.bid,
          eid: containingObservedAnchor.eid,
          size: containingObservedAnchor.size,
          boundaryEvidence: boundaryEvidenceForRange(
            region,
            containingObservedAnchor.bid,
            containingObservedAnchor.eid,
            containingObservedAnchor.size,
          ),
          ...(metadata ? {
            name: metadata.name,
            displayName: metadata.displayName,
            minSid: metadata.minSid,
            maxSid: metadata.maxSid,
          } : {}),
          sortOrder: anchoredSortOrder ?? containingObservedAnchor.sortOrder,
        })
        continue
      }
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
      // A sparse source row can sit on the edge of a stronger observed
      // canonical range.  When the rolling floor raises that row, anchor it
      // to the already observed range instead of extending from the sparse
      // row's own home server.  The latter is what produced 3120076..79 and
      // 3120078..81 for the 73..76 / 77..80 production groups.
      const observedAnchor = canonicalSequenceRegions
        .filter((candidate) => (
          candidate !== region
          && candidate.size >= target
          && candidate.bid <= region.bid
          && candidate.eid >= region.bid
        ))
        .sort((left, right) => (
          right.size - left.size
          || left.bid - right.bid
          || left.eid - right.eid
        ))[0]
      const knownBounds = observedAnchor
        ? { bid: observedAnchor.bid, eid: observedAnchor.eid }
        : containedKnownRange(region, lowerBoundDefinitions, target)
          || alignedKnownRange(region, lowerBoundDefinitions, target)
      const bid = knownBounds?.bid ?? region.bid
      const metadata = observedRangeMetadata(mountainReference, bid, bid + target - 1, mountains)
      promoted.push({
        ...region,
        bid,
        eid: bid + target - 1,
        size: target,
        boundaryEvidence: boundaryEvidenceForRange(region, bid, bid + target - 1, target),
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

/**
 * Re-anchor only definitions whose effective tier is genuinely above their
 * declared source tier.  A source row with no trustworthy bid/eid can still
 * be the display identity for a canonical observed range, but an already
 * trusted 8/16/32 row must remain the legacy base and must not be shifted by
 * a sparse observation from a neighbouring source.
 */
function reanchorUpgradedDefinitions(
  definitions: readonly CurrentRegionDefinition[],
  infos: readonly SourceRegionInfo[],
  observedCatalog: ObservedCrossCatalogResult,
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
  mountains: NormalisedMountainRanges = normaliseObservedMountainRanges(mountainReference),
  recoveredPhysicalRanges: ReadonlySet<string> = new Set(),
): CurrentRegionDefinition[] {
  const infoBySourceId = new Map(infos.map((info) => [info.row.id, info]))
  const observed = Object.values(observedCatalog.observedRegions)
  return definitions.map((definition) => {
    if (recoveredPhysicalRanges.has(canonicalRangeKey(definition))) return definition
    const sourceInfos = definition.sourceRegionIds
      .map((sourceRegionId) => infoBySourceId.get(sourceRegionId))
      .filter((value): value is SourceRegionInfo => Boolean(value))
    if (!sourceInfos.length) return definition
    const declared = Math.max(...sourceInfos.map((info) => info.declaredTier)) as MergeTier
    const sequenceKeys = new Set(sourceInfos.map((info) => info.sequenceKey).filter(Boolean))
    const candidates = observed
      .filter((region) => (
        region.size > declared
        && region.sourceRegionIds.some((sourceRegionId) => definition.sourceRegionIds.includes(sourceRegionId))
        && (!sequenceKeys.size || sequenceKeys.has(region.sequenceKey))
      ))
      .sort((left, right) => (
        right.size - left.size
        || left.bid - right.bid
        || left.eid - right.eid
      ))
    const uniqueCandidates = [...new Map(candidates.map((candidate) => [
      `${candidate.sequenceKey}:${candidate.bid}:${candidate.eid}`,
      candidate,
    ])).values()]
    const effectiveUpgrade = sourceInfos.some((info) => info.effectiveTier > info.declaredTier)
    // If one source maps to several actual ranges, there is no safe single
    // base range to re-anchor.  The observed cards remain separately
    // addressable by union/source provenance instead of inventing a choice.
    if (!uniqueCandidates.length) return definition
    // Legacy folding can put several sparse source rows under one unbounded
    // display definition.  When the definition's own source id appears in a
    // canonical observed range, that range is the stable identity anchor;
    // choosing it lets the neighbouring observed range map to its own
    // existing base definition instead of letting the unbounded row swallow
    // both physical groups.
    const identityCandidates = uniqueCandidates.filter((candidate) => (
      candidate.sourceRegionIds.includes(definition.id)
    ))
    const completeProvenanceCandidates = uniqueCandidates.filter((candidate) => (
      candidate.sourceRegionIds.length === definition.sourceRegionIds.length
      &&
      definition.sourceRegionIds.every((sourceRegionId) => (
        candidate.sourceRegionIds.includes(sourceRegionId)
      ))
    ))
    // A multi-source legacy fold is already a trusted display identity.  A
    // neighbouring observed range that merely shares one source must not
    // rewrite that baseline (for example a 1020/1021 fold).  Re-anchor only a
    // single-source upgrade or an observed range carrying the fold's full
    // provenance; ambiguous partial provenance remains on the legacy base.
    if (
      definition.sourceRegionIds.length > 1
      && completeProvenanceCandidates.length !== 1
    ) return definition
    // A single source can legitimately be represented by several observed
    // unions/ranges.  `find()` used to select the first range by bid and
    // arbitrarily move the source's legacy card onto it.  Leave the base in
    // place when identity provenance is ambiguous; combineCurrentDefinitions
    // can then retain the union-aware observed cards separately.
    if (definition.sourceRegionIds.length === 1 && identityCandidates.length !== 1) return definition
    const completeProvenance = completeProvenanceCandidates[0]
    const identityCandidate = identityCandidates[0]
    const candidate = completeProvenance || identityCandidate || uniqueCandidates[0]
    const hasValidBounds = Boolean(validDefinitionBounds(definition))
    // A bounded definition is normally a trusted legacy anchor.  A floor
    // promotion from a declared singleton/sparse source is different: it
    // carries legal-looking bounds, but those bounds were derived from the
    // raw source start.  Once effectiveTier has genuinely risen, the direct
    // canonical observed candidate must be allowed to re-anchor it.
    if (candidate.size <= definition.size && hasValidBounds && !effectiveUpgrade) return definition
    if (
      !effectiveUpgrade
      && candidate.size <= definition.size
      && (validDefinitionBounds(definition) || !completeProvenance)
    ) return definition
    if (candidate.size < definition.size) return definition
    const metadata = observedRangeMetadata(mountainReference, candidate.bid, candidate.eid, mountains)
    return {
      ...definition,
      sequenceKey: candidate.sequenceKey,
      sequenceBaseServerId: finiteInteger(candidate.sequenceKey.split(':').at(-1)) ?? undefined,
      bid: candidate.bid,
      eid: candidate.eid,
      size: candidate.size,
      bandLabel: tierLabel(candidate.size),
      ...(metadata ? {
        name: metadata.name,
        displayName: metadata.displayName,
        minSid: metadata.minSid,
        maxSid: metadata.maxSid,
      } : {
        name: candidate.name,
        displayName: candidate.displayName,
        minSid: candidate.minSid,
        maxSid: candidate.maxSid,
      }),
    }
  })
}

function orphanPersistedTrustedDefinition(
  sourceRegionId: number,
  evidence: RegionMergeEvidence,
  previousState: RegionMergeState,
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
  mountains: NormalisedMountainRanges = normaliseObservedMountainRanges(mountainReference),
): CurrentRegionDefinition | null {
  if (
    !validPersistedEvidence(evidence)
    || evidence.minimumSize <= 1
    || mountainReference.mountains == null
    || invalidated(previousState, sourceRegionId, evidence.unionId, evidence)
  ) return null
  const width = String(evidence.homeServerId).length
  const homeMountain = mountains.find((mountain) => (
    String(mountain.bid).length === width
    && evidence.homeServerId >= mountain.bid
    && evidence.homeServerId <= mountain.eid
  ))
  if (!homeMountain) return null
  const sequenceMountains = mountains.filter((mountain) => mountain.sequenceKey === homeMountain.sequenceKey)
  const base = observedMergeGridBase(homeMountain, mountains)
  if (base == null) return null
  const bid = base + Math.floor((evidence.homeServerId - base) / evidence.minimumSize) * evidence.minimumSize
  const eid = bid + evidence.minimumSize - 1
  if (!observedRangeIsCovered(homeMountain.sequenceKey, bid, eid, sequenceMountains)) return null
  const last = sequenceMountains.find((mountain) => eid >= mountain.bid && eid <= mountain.eid)
  if (!last) return null
  const metadata = observedRangeMetadata(mountainReference, bid, eid, mountains)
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

interface ExactMemberSpanReconciliation {
  baseDefinitions: CurrentRegionDefinition[]
  observedDefinitions: ObservedDisplayDefinition[]
  unsafeObservedKeys: ReadonlySet<string>
}

function trustedSourceDefinition(
  info: SourceRegionInfo,
  unionIds: readonly string[],
): CurrentRegionDefinition {
  const bounds = info.trustedBounds!
  const row = info.row
  const sequenceBaseServerId = info.sequenceKey
    ? finiteInteger(info.sequenceKey.split(':').at(-1)) ?? undefined
    : undefined
  return {
    id: row.id,
    sourceRegionIds: [row.id],
    ...(unionIds.length ? { unionIds: [...new Set(unionIds)].sort() } : {}),
    ...(info.sequenceKey ? { sequenceKey: info.sequenceKey } : {}),
    ...(sequenceBaseServerId != null ? { sequenceBaseServerId } : {}),
    name: text(row.name) || `跨服#${row.id}`,
    displayName: text(row.display_name) || text(row.name) || `跨服#${row.id}`,
    sortOrder: finiteInteger(row.sort_order) ?? row.id,
    bid: bounds.bid,
    eid: bounds.eid,
    minSid: finiteInteger(row.min_sid),
    maxSid: finiteInteger(row.max_sid),
    size: info.declaredTier,
    bandLabel: tierLabel(info.declaredTier),
  }
}

function rangesOverlap(
  left: { bid: number; eid: number },
  right: { bid: number; eid: number },
): boolean {
  return left.bid <= right.eid && right.bid <= left.eid
}

/**
 * Reconcile a newly proven exact member span with the old folded definitions.
 * A trusted fold may contain both sides of the new span (the 16+16 -> 32
 * failure), so simply merging evidence by home server keeps the wrong base.
 * When every physical source subrange is known and partitions cleanly, split
 * the old fold into its uncovered source pieces and let the exact span own the
 * covered pieces.  Ambiguous/partial provenance is deliberately left alone
 * and is reported to the caller as unsafe rather than guessed through.
 */
function reconcileExactMemberSpanDefinitions(
  baseDefinitions: readonly CurrentRegionDefinition[],
  observedDefinitions: readonly ObservedDisplayDefinition[],
  infos: readonly SourceRegionInfo[],
): ExactMemberSpanReconciliation {
  if (!infos.length) {
    return {
      baseDefinitions: [...baseDefinitions],
      observedDefinitions: [...observedDefinitions],
      unsafeObservedKeys: new Set(),
    }
  }
  const infoById = new Map(infos.map((info) => [info.row.id, info]))
  const observed = [...observedDefinitions]
  const unsafeObservedKeys = new Set<string>()
  const exactIndexes = observed.flatMap((definition, index) => (
    definition.boundaryEvidence === 'member_span' && validDefinitionBounds(definition)
      ? [{ index, definition, bounds: validDefinitionBounds(definition)! }]
      : []
  ))

  // Two different exact claims over one sequence are not identity-equivalent.
  // Do not use one claim to split the other through an arbitrary source order.
  for (let leftIndex = 0; leftIndex < exactIndexes.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < exactIndexes.length; rightIndex += 1) {
      const left = exactIndexes[leftIndex]
      const right = exactIndexes[rightIndex]
      if (
        left.definition.sequenceKey === right.definition.sequenceKey
        && rangesOverlap(left.bounds, right.bounds)
        && (
          left.bounds.bid !== right.bounds.bid
          || left.bounds.eid !== right.bounds.eid
        )
      ) {
        unsafeObservedKeys.add(canonicalRangeKey(left.definition))
        unsafeObservedKeys.add(canonicalRangeKey(right.definition))
      }
    }
  }

  let reconciledBase = [...baseDefinitions]
  for (const exactEntry of exactIndexes) {
    const exact = observed[exactEntry.index]
    const exactKey = canonicalRangeKey(exact)
    if (unsafeObservedKeys.has(exactKey)) continue
    const exactBounds = exactEntry.bounds
    const exactSequence = exact.sequenceKey
    // A complete local member span is not evidence that an already trusted,
    // higher-tier source row should be downgraded.  This is the normal
    // trusted-baseline case: the observed span is fully contained by the
    // source row's own physical bounds, and the source row itself is the
    // authoritative higher-tier identity.  Do not treat a floor-derived
    // definition as trusted here: the source row must have matching trusted
    // bounds and a strictly higher declared tier on the same sequence.
    const trustedContainingHigherBase = reconciledBase.find((definition) => {
      const definitionBounds = validDefinitionBounds(definition)
      if (!definitionBounds) return false
      return definition.sourceRegionIds.some((sourceRegionId) => {
        const info = infoById.get(sourceRegionId)
        return Boolean(
          info?.trustedBounds
          && info.sequenceKey === exactSequence
          && info.declaredTier > exact.size
          && info.trustedBounds.bid === definitionBounds.bid
          && info.trustedBounds.eid === definitionBounds.eid
          && info.trustedBounds.bid <= exactBounds.bid
          && info.trustedBounds.eid >= exactBounds.eid
        )
      })
    })
    if (trustedContainingHigherBase) continue
    const fullyCoveredInfos = infos
      .filter((info) => (
        Boolean(info.trustedBounds)
        && info.sequenceKey === exactSequence
        && info.trustedBounds!.bid >= exactBounds.bid
        && info.trustedBounds!.eid <= exactBounds.eid
      ))
      .sort((left, right) => left.trustedBounds!.bid - right.trustedBounds!.bid)
    let cursor = exactBounds.bid
    const hasCompleteSourcePartition = fullyCoveredInfos.length > 0
      && fullyCoveredInfos.every((info) => {
        const bounds = info.trustedBounds!
        if (bounds.bid !== cursor) return false
        cursor = bounds.eid + 1
        return true
      })
      && cursor === exactBounds.eid + 1
    // A complete observed span can also bridge sparse collection aliases.
    // It may split a folded base when every intersecting trusted source is
    // wholly inside the span and the observation carries those source ids.
    // Missing bounds on the other aliases are not a contradictory physical
    // boundary. Partial overlap with any trusted source remains unsafe.
    const hasCoveredAliasPartition = fullyCoveredInfos.length > 0
      && fullyCoveredInfos.every((info) => exact.sourceRegionIds.includes(info.row.id))
      && infos.filter((info) => (
        info.trustedBounds
        && info.sequenceKey === exactSequence
        && rangesOverlap(info.trustedBounds, exactBounds)
      )).every((info) => (
        info.trustedBounds!.bid >= exactBounds.bid
        && info.trustedBounds!.eid <= exactBounds.eid
      ))
    // A same-tier complete span may be a legitimate re-anchor of one source
    // row (for example 1002..1005 replacing 1001..1004).  It is safe only for
    // a source with one physical identity; shared-source folds stay ambiguous.
    const singleSourceInfo = exact.sourceRegionIds.length === 1
      ? infoById.get(exact.sourceRegionIds[0])
      : undefined
    const singleSourceReanchor = !hasCompleteSourcePartition
      && Boolean(
        singleSourceInfo
        && singleSourceInfo.trustedBounds
        && singleSourceInfo.sequenceKey === exactSequence
        && singleSourceInfo.declaredTier === exact.size
      )
    const physicalInfos = hasCompleteSourcePartition || hasCoveredAliasPartition
      ? fullyCoveredInfos
      : singleSourceReanchor
        ? [singleSourceInfo!]
        : []
    if (!physicalInfos.length) {
      unsafeObservedKeys.add(exactKey)
      continue
    }
    const physicalSourceIds = new Set(physicalInfos.map((info) => info.row.id))
    const observedUnionIds = new Set(exact.unionIds || [])
    const nextBase: CurrentRegionDefinition[] = []
    let changed = false
    let unsafe = false

    for (const definition of reconciledBase) {
      const definitionBounds = validDefinitionBounds(definition)
      if (
        !definitionBounds
        || !rangesOverlap(definitionBounds, exactBounds)
        || (definition.sequenceKey && exactSequence && definition.sequenceKey !== exactSequence)
      ) {
        nextBase.push(definition)
        continue
      }
      const sourceIds = definition.sourceRegionIds
      const sourceInfos = sourceIds.map((sourceRegionId) => infoById.get(sourceRegionId))
      const hasPhysicalSource = sourceIds.some((sourceRegionId) => physicalSourceIds.has(sourceRegionId))
      if (!hasPhysicalSource || sourceInfos.some((info) => !info || !info.trustedBounds)) {
        unsafe = true
        nextBase.push(definition)
        continue
      }
      if (
        physicalInfos.length === 1
        && sourceIds.length === 1
        && sourceIds[0] === physicalInfos[0].row.id
      ) {
        for (const unionId of definition.unionIds || []) {
          const homeServerId = unionHomeServerId(unionId)
          if (homeServerId == null) {
            unsafe = true
            break
          }
          if (homeServerId < exactBounds.bid || homeServerId > exactBounds.eid) {
            unsafe = true
            break
          }
          observedUnionIds.add(unionId)
        }
        if (unsafe) {
          nextBase.push(definition)
          continue
        }
        changed = true
        nextBase.push({
          ...definition,
          bid: exactBounds.bid,
          eid: exactBounds.eid,
          size: exact.size,
          bandLabel: tierLabel(exact.size),
          name: exact.name,
          displayName: exact.displayName,
          minSid: exact.minSid,
          maxSid: exact.maxSid,
        })
        continue
      }
      const outsideInfos: SourceRegionInfo[] = []
      for (const info of sourceInfos) {
        const bounds = info!.trustedBounds!
        if (bounds.bid >= exactBounds.bid && bounds.eid <= exactBounds.eid) {
          if (!physicalSourceIds.has(info!.row.id)) unsafe = true
          continue
        }
        const partiallyOverlaps = rangesOverlap(bounds, exactBounds)
        if (partiallyOverlaps) {
          // Only the one-source offset path above may re-anchor a partial
          // physical source.  A folded multi-source definition cannot be
          // partitioned without inventing a boundary.
          if (!singleSourceReanchor || sourceIds.length !== 1) unsafe = true
          else if (physicalSourceIds.has(info!.row.id)) continue
        }
        if (info!.sequenceKey !== exactSequence) unsafe = true
        outsideInfos.push(info!)
      }
      for (const unionId of definition.unionIds || []) {
        const homeServerId = unionHomeServerId(unionId)
        if (homeServerId == null) {
          unsafe = true
          continue
        }
        if (homeServerId >= exactBounds.bid && homeServerId <= exactBounds.eid) {
          observedUnionIds.add(unionId)
          continue
        }
        const retainedInfo = outsideInfos.find((info) => (
          Boolean(info.trustedBounds)
          && homeServerId >= info.trustedBounds!.bid
          && homeServerId <= info.trustedBounds!.eid
        ))
        if (!retainedInfo) unsafe = true
      }
      if (unsafe) {
        nextBase.push(definition)
        continue
      }
      changed = true
      for (const info of outsideInfos) {
        const retainedUnionIds = (definition.unionIds || []).filter((unionId) => {
          const homeServerId = unionHomeServerId(unionId)
          return homeServerId != null
            && info.trustedBounds!
            && homeServerId >= info.trustedBounds.bid
            && homeServerId <= info.trustedBounds.eid
        })
        nextBase.push(trustedSourceDefinition(info, retainedUnionIds))
      }
    }

    if (unsafe) {
      unsafeObservedKeys.add(exactKey)
      continue
    }
    if (changed) reconciledBase = nextBase
    const enrichedSourceRegionIds = [...new Set([
      ...(exact.sourceRegionIds || []),
      ...physicalInfos.map((info) => info.row.id),
    ])].sort((left, right) => left - right)
    observed[exactEntry.index] = {
      ...exact,
      sourceRegionIds: enrichedSourceRegionIds,
      unionIds: [...observedUnionIds].sort(),
    }
  }

  return {
    baseDefinitions: reconciledBase,
    observedDefinitions: observed,
    unsafeObservedKeys,
  }
}

function combineCurrentDefinitions(
  baseDefinitions: CurrentRegionDefinition[],
  observedCatalog: ObservedCrossCatalogResult | null,
  maintainedSourceIds: ReadonlySet<number>,
  preservedBaseRanges: ReadonlySet<string> = new Set(),
  preservedSourceIds: ReadonlySet<number> = new Set(),
  invalidatedSourceIds: ReadonlySet<number> = new Set(),
  knownUnionIdsBySource: ReadonlyMap<number, ReadonlySet<string>> = new Map(),
  sourceInfos: readonly SourceRegionInfo[] = [],
): CurrentRegionDefinition[] {
  if (!observedCatalog) return baseDefinitions
  const seededBaseDefinitions = baseDefinitions.map((definition) => {
    if (!validDefinitionBounds(definition)) return definition
    const knownUnionIds = definition.sourceRegionIds.flatMap((sourceRegionId) => [
      ...(knownUnionIdsBySource.get(sourceRegionId) || []),
    ])
    if (!knownUnionIds.length) return definition
    return {
      ...definition,
      unionIds: [...new Set([...(definition.unionIds || []), ...knownUnionIds])].sort(),
    }
  })
  const rawObservedDefinitions: ObservedDisplayDefinition[] = Object.values(observedCatalog.observedRegions)
    .map((region) => ({
      ...definitionFromObservedRegion(region),
      ...(region.boundaryEvidence ? { boundaryEvidence: region.boundaryEvidence } : {}),
    }))
    .map((definition) => {
      const bounds = validDefinitionBounds(definition)
      if (!bounds || definition.boundaryEvidence !== 'member_span') return definition
      const knownHomes = [...knownUnionIdsBySource.values()]
        .flatMap((unionIds) => [...unionIds])
        .filter((unionId) => {
          const homeServerId = unionHomeServerId(unionId)
          return homeServerId != null && homeServerId >= bounds.bid && homeServerId <= bounds.eid
        })
      if (!knownHomes.length) return definition
      return {
        ...definition,
        unionIds: [...new Set([...(definition.unionIds || []), ...knownHomes])].sort(),
      }
    })
  const exactReconciliation = reconcileExactMemberSpanDefinitions(
    seededBaseDefinitions,
    rawObservedDefinitions,
    sourceInfos,
  )
  let reconciledBaseDefinitions = exactReconciliation.baseDefinitions
  let observedDefinitions = exactReconciliation.observedDefinitions
  // Floor promotion is display-only.  When an exact span splits a trusted
  // folded base, that promotion can leave a weak larger card over the
  // uncovered source fragment (for example 1..32 beside the exact 17..48).
  // Return its union identities to the recovered fragment and suppress only
  // this derived overlap; direct observed state remains unchanged.
  const derivedToDrop = new Set<ObservedDisplayDefinition>()
  for (const candidate of observedDefinitions) {
    if (candidate.boundaryEvidence === 'member_span') continue
    const candidateBounds = validDefinitionBounds(candidate)
    if (!candidateBounds) continue
    const exact = observedDefinitions.find((region) => {
      const exactBounds = validDefinitionBounds(region)
      return region.boundaryEvidence === 'member_span'
        && exactBounds
        && !exactReconciliation.unsafeObservedKeys.has(canonicalRangeKey(region))
        && sameSequence(candidate, region)
        && rangesOverlap(candidateBounds, exactBounds)
    })
    if (!exact) continue
    const exactBounds = validDefinitionBounds(exact)!
    const homes = (candidate.unionIds || [])
      .map(unionHomeServerId)
      .filter((value): value is number => value != null)
    const owners = reconciledBaseDefinitions.filter((base) => {
      const baseBounds = validDefinitionBounds(base)
      return Boolean(
        baseBounds
        && sameSequence(base, candidate)
        && base.sourceRegionIds.some((sourceRegionId) => candidate.sourceRegionIds.includes(sourceRegionId))
        && candidate.size > base.size
        && homes.every((homeServerId) => homeServerId >= baseBounds.bid && homeServerId <= baseBounds.eid)
        && (
          baseBounds.eid < exactBounds.bid
          || baseBounds.bid > exactBounds.eid
        ),
      )
    })
    if (owners.length !== 1) continue
    const owner = owners[0]
    const unionIds = [...new Set([...(owner.unionIds || []), ...(candidate.unionIds || [])])].sort()
    reconciledBaseDefinitions = reconciledBaseDefinitions.map((base) => (
      base === owner ? { ...base, ...(unionIds.length ? { unionIds } : {}) } : base
    ))
    derivedToDrop.add(candidate)
  }
  if (derivedToDrop.size) {
    observedDefinitions = observedDefinitions.filter((candidate) => !derivedToDrop.has(candidate))
  }
  const memberCanonicalObservedKeys = new Set(Object.values(observedCatalog.observedRegions)
    .filter((region) => region.boundaryEvidence === 'member_span')
    .map((region) => canonicalObservedRegionKey(region.sequenceKey, region.bid, region.eid)))
  const observedUnionIds = new Set(observedDefinitions.flatMap((definition) => definition.unionIds || []))
  const attachUnclaimedUnionIds = (definition: CurrentRegionDefinition): CurrentRegionDefinition => {
    const originalUnionIds = new Set(definition.unionIds || [])
    const unionIds = [...new Set([
      ...originalUnionIds,
      ...definition.sourceRegionIds.flatMap((sourceRegionId) => [
        ...(knownUnionIdsBySource.get(sourceRegionId) || []),
      ]),
    ])].filter((unionId) => originalUnionIds.has(unionId) || !observedUnionIds.has(unionId))
    return { ...definition, ...(unionIds.length ? { unionIds } : {}) }
  }
  const baseByRange = new Map<string, CurrentRegionDefinition>()
  for (const definition of reconciledBaseDefinitions) {
    const key = canonicalDefinitionKey(definition)
    const existing = baseByRange.get(key)
    if (!existing || definition.size > existing.size) baseByRange.set(key, definition)
    else if (existing) baseByRange.set(key, mergeDefinitionEvidence(existing, definition))
  }
  const mappedBaseRanges = new Set<string>()
  const unboundedObservedCoverage = new Map<string, boolean>()
  const contradictoryUnboundedFolds = new Set<string>()
  for (const [key, definition] of baseByRange) {
    if (validDefinitionBounds(definition)) continue
    const related = observedDefinitions.filter((observed) => (
      (!definition.sequenceKey || sameSequence(observed, definition))
      && sharesDefinitionEvidence(definition, observed)
    ))
    const covered = definition.sourceRegionIds.every((sourceRegionId) => (
      related.some((observed) => observed.sourceRegionIds.includes(sourceRegionId))
    ))
    if (covered) unboundedObservedCoverage.set(key, true)
    // Historical source rows are collection aliases, not physical slots.
    // In particular, two old 4-tier rows can now describe two separate 8-tier
    // ranges. Keeping their old 4+4 fold would swallow both observed groups
    // into one impossible 8-tier card. Only supersede a fold when every source
    // is represented by the observed partitions; never drop an uncovered
    // source merely because another partition contradicts the legacy tier.
    if (!covered || new Set(related.map(canonicalRangeKey)).size < 2) continue
    const homes = [...new Set([
      ...(definition.unionIds || []),
      ...definition.sourceRegionIds.flatMap((sourceRegionId) => [
        ...(knownUnionIdsBySource.get(sourceRegionId) || []),
      ]),
      ...related.flatMap((observed) => observed.unionIds || []),
    ])].map(unionHomeServerId).filter((value): value is number => value != null)
    // Homes near a boundary may fit the old tier even though a complete
    // member span on each side proves two physical groups. Include those
    // independently supported endpoints, not just the guild home numbers.
    const requiredServers = [
      ...homes,
      ...related.flatMap((observed) => {
        const bounds = validDefinitionBounds(observed)
        return observed.boundaryEvidence === 'member_span' && bounds
          ? [bounds.bid, bounds.eid]
          : []
      }),
    ]
    const families = new Set(requiredServers.map((serverId) => String(serverId).slice(0, 2)))
    // Six- and seven-digit server ids share a family and ordinal sequence.
    // Raw subtraction across that formatting transition is not a server gap.
    const ordinals = requiredServers.map((serverId) => Number(String(serverId).slice(2)))
    if (families.size > 1 || Math.max(...ordinals) - Math.min(...ordinals) + 1 > definition.size) {
      contradictoryUnboundedFolds.add(key)
    }
  }
  const definitions: CurrentRegionDefinition[] = []
  for (const observed of observedDefinitions) {
    const observedKey = canonicalRangeKey(observed)
    const unsafeExactBoundary = observed.boundaryEvidence === 'member_span'
      && exactReconciliation.unsafeObservedKeys.has(observedKey)
    const candidates = [...baseByRange.entries()]
      .filter(([key, definition]) => {
        const hasMaintainedSource = definition.sourceRegionIds.some((id) => maintainedSourceIds.has(id))
        const hasInvalidatedSource = definition.sourceRegionIds.some((id) => invalidatedSourceIds.has(id))
        const isPreservedTrustedRange = preservedBaseRanges.has(key)
        const trustedHomes = isPreservedTrustedRange
          ? (definition.unionIds || []).map(unionHomeServerId).filter((value): value is number => value != null)
          : []
        const observedHomes = (observed.unionIds || []).map(unionHomeServerId).filter((value): value is number => value != null)
        const baseBounds = validDefinitionBounds(definition)
        const observedHomesFitBase = !baseBounds || observedHomes.every((homeServerId) => (
          homeServerId >= baseBounds.bid && homeServerId <= baseBounds.eid
        ))
        const trustedUnionMatch = !isPreservedTrustedRange
          || !trustedHomes.length
          || observedHomes.some((homeServerId) => trustedHomes.includes(homeServerId))
        const knownBaseHomes = definition.sourceRegionIds.flatMap((sourceRegionId) => [
          ...(knownUnionIdsBySource.get(sourceRegionId) || []),
        ]).map(unionHomeServerId).filter((value): value is number => value != null)
        const observedMemberCanonicalHomeMatch = !validDefinitionBounds(definition)
          && !(
            observed.boundaryEvidence === 'member_span'
            && observed.sourceRegionIds.some((sourceRegionId) => (
              sourceInfos.some((info) => info.row.id === sourceRegionId && info.trustedBounds != null)
            ))
          )
          && memberCanonicalObservedKeys.has(canonicalObservedRegionKey(observed.sequenceKey!, observed.bid!, observed.eid!))
          && validDefinitionBounds(observed) != null
          && knownBaseHomes.some((homeServerId) => {
            const observedBounds = validDefinitionBounds(observed)!
            return homeServerId >= observedBounds.bid && homeServerId <= observedBounds.eid
          })
        const baseCoversObservedHome = observedHomeInsideDefinition(observed, definition)
        const sharedEvidenceWithoutTrustedBounds = sharesDefinitionEvidence(definition, observed)
          && !validDefinitionBounds(definition)
          && (
            definition.sourceRegionIds.length === 1
            || (
              definition.sourceRegionIds.length === observed.sourceRegionIds.length
              && definition.sourceRegionIds.every((sourceRegionId) => (
                observed.sourceRegionIds.includes(sourceRegionId)
              ))
            )
          )
        const sharedCoveredUnboundedEvidence = !validDefinitionBounds(definition)
          && definition.sourceRegionIds.length <= 2
          && unboundedObservedCoverage.get(key) === true
          && sharesDefinitionEvidence(definition, observed)
        return (
          !contradictoryUnboundedFolds.has(key)
          && observedHomesFitBase
          && (!unsafeExactBoundary || key === observedKey || !validDefinitionBounds(definition))
          && (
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
            // A multi-source null-bound fold may be partitioned by observed
            // ranges that mention neighbouring source ids.  If the full
            // folded source provenance is covered collectively, retain the
            // trusted fold rather than materialising those partitions as new
            // cards.
            || sharedCoveredUnboundedEvidence
            // A persisted direct union may have been observed under a
            // neighbouring source alias.  When a member-span card proves the
            // same home identity, fold its evidence into the existing
            // null-bound display definition instead of creating a second
            // equal physical card.  This is intentionally limited to an
            // unbounded base; trusted bounded baseline rows remain anchors.
            || observedMemberCanonicalHomeMatch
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
    const matchingObservedRanges = new Set(observedDefinitions
      .filter((observed) => (
        (!definition.sequenceKey || sameSequence(observed, definition))
        && observed.sourceRegionIds.some((sourceRegionId) => (
          definition.sourceRegionIds.includes(sourceRegionId)
        ))
      ))
      .map(canonicalRangeKey))
    const observedPartitionSupersedesUnbounded = !validDefinitionBounds(definition)
      && matchingObservedRanges.size > 1
      && definition.sourceRegionIds.every((sourceRegionId) => (
        observedDefinitions.some((observed) => observed.sourceRegionIds.includes(sourceRegionId))
      ))
      && !mappedBaseRanges.has(key)
    if (supersededByTrustedRange) continue
    if (allSourcesInvalidated) continue
    if (hasMaintainedSource && !preservedBaseRanges.has(key)) continue
    if (supersededByObservedUpgrade) continue
    if (observedPartitionSupersedesUnbounded) continue
    if (!mappedBaseRanges.has(key) || !definitions.some((entry) => canonicalRangeKey(entry) === key)) {
      definitions.push(attachUnclaimedUnionIds(definition))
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

/**
 * A persisted union id is useful as an alias, but it is not a stronger
 * physical boundary than a unique legal home range. During a sparse refresh
 * the id can first be attached to an unbounded legacy fold and then appear in
 * a member-supported bounded card for the same physical servers. Keeping the
 * bookmark on the fold makes the projection's explicit-id lookup win before
 * the home-range lookup, so the guild is routed to the wrong card. When one
 * and only one bounded definition contains the parsed home server, make that
 * range the sole display owner. Ambiguous or overlapping ranges are left
 * alone; this helper must not invent ownership where topology is inconclusive.
 */
function reconcileUniqueBoundedUnionOwnership(
  definitions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition[] {
  const unionIds = new Set(definitions.flatMap((definition) => definition.unionIds || []))
  const uniqueOwners = new Map<string, CurrentRegionDefinition>()
  for (const unionId of unionIds) {
    const homeServerId = unionHomeServerId(unionId)
    if (homeServerId == null) continue
    const owners = definitions.filter((definition) => {
      const bounds = validDefinitionBounds(definition)
      return Boolean(
        bounds
        && homeServerId >= bounds.bid
        && homeServerId <= bounds.eid,
      )
    })
    if (owners.length === 1) uniqueOwners.set(unionId, owners[0])
  }
  if (!uniqueOwners.size) return [...definitions]

  return definitions.map((definition) => {
    const unionIdsForDefinition = new Set(definition.unionIds || [])
    for (const [unionId, owner] of uniqueOwners) {
      if (owner === definition) unionIdsForDefinition.add(unionId)
      else unionIdsForDefinition.delete(unionId)
    }
    const unionIds = [...unionIdsForDefinition].sort()
    return unionIds.length || definition.unionIds
      ? { ...definition, unionIds }
      : definition
  })
}

/** Keep collection aliases addressable after their obsolete fold is removed. */
function restoreUnrepresentedSourceAliases(
  definitions: readonly CurrentRegionDefinition[],
  knownUnionIdsBySource: ReadonlyMap<number, ReadonlySet<string>>,
  knownSourceIds: ReadonlySet<number>,
): CurrentRegionDefinition[] {
  const represented = new Set(definitions.flatMap((definition) => definition.sourceRegionIds))
  const ownersByUnion = new Map<string, CurrentRegionDefinition[]>()
  for (const definition of definitions) {
    for (const unionId of definition.unionIds || []) {
      const owners = ownersByUnion.get(unionId) || []
      owners.push(definition)
      ownersByUnion.set(unionId, owners)
    }
  }
  const aliasesByOwner = new Map<CurrentRegionDefinition, Set<number>>()
  for (const [sourceRegionId, unionIds] of knownUnionIdsBySource) {
    if (represented.has(sourceRegionId) || !knownSourceIds.has(sourceRegionId) || !unionIds.size) continue
    const owners = [...unionIds].map((unionId) => ownersByUnion.get(unionId) || [])
    // An unresolved/duplicated guild cannot establish a source alias. If one
    // source has uniquely owned guilds in several physical ranges, retain the
    // alias on each range; currentBySourceId will intentionally omit it.
    if (owners.some((matches) => matches.length !== 1)) continue
    for (const [owner] of owners) {
      const aliases = aliasesByOwner.get(owner) || new Set<number>()
      aliases.add(sourceRegionId)
      aliasesByOwner.set(owner, aliases)
    }
  }
  return definitions.map((definition) => {
    const aliases = aliasesByOwner.get(definition)
    return aliases ? {
      ...definition,
      sourceRegionIds: [...new Set([...definition.sourceRegionIds, ...aliases])].sort((left, right) => left - right),
    } : definition
  })
}

interface TopologySortKey {
  sequenceIndex: number
  bid: number
  eid: number
  id: number
}

function topologyBoundsForDefinition(
  definition: CurrentRegionDefinition,
  mountains: ReturnType<typeof normaliseObservedMountainRanges>,
): { bid: number; eid: number } | null {
  const direct = validDefinitionBounds(definition)
  if (direct) return direct
  const minSid = finiteInteger(definition.minSid)
  const maxSid = finiteInteger(definition.maxSid)
  if (minSid == null && maxSid == null) return null
  const lowSid = Math.min(minSid ?? maxSid!, maxSid ?? minSid!)
  const highSid = Math.max(minSid ?? maxSid!, maxSid ?? minSid!)
  const first = mountains.find((mountain) => mountain.sid >= lowSid && mountain.sid <= highSid)
  const last = [...mountains]
    .reverse()
    .find((mountain) => mountain.sid >= lowSid && mountain.sid <= highSid)
  // This is a sorting-only projection of a trusted null-bound card.  Do not
  // infer across a sequence boundary, and do not copy the projected bounds
  // back onto the display definition itself.
  if (!first || !last || first.sequenceKey !== last.sequenceKey) return null
  return { bid: first.bid, eid: last.eid }
}

function topologySortKey(
  definition: CurrentRegionDefinition,
  mountains: ReturnType<typeof normaliseObservedMountainRanges>,
  sequenceKeys: readonly string[] = [...new Set(mountains.map((mountain) => mountain.sequenceKey))],
): TopologySortKey {
  const bounds = topologyBoundsForDefinition(definition, mountains)
  const minSid = finiteInteger(definition.minSid)
  const maxSid = finiteInteger(definition.maxSid)
  const lowSid = minSid == null && maxSid == null
    ? null
    : Math.min(minSid ?? maxSid!, maxSid ?? minSid!)
  const highSid = minSid == null && maxSid == null
    ? null
    : Math.max(minSid ?? maxSid!, maxSid ?? minSid!)
  // A trusted legacy row can span a reference boundary and consequently lack
  // a derived sequenceKey.  Its first mountain still gives a stable insertion
  // side; treating it as an unknown tail anchor is what put a new 3120...
  // card before an old 3105... card with sortOrder 157.
  const metadataSequenceKey = lowSid == null || highSid == null
    ? undefined
    : mountains.find((mountain) => mountain.sid >= lowSid && mountain.sid <= highSid)?.sequenceKey
  const sequenceKey = definition.sequenceKey
    || metadataSequenceKey
    || sequenceKeyForBounds(bounds, undefined, mountains)
  const sequenceIndex = sequenceKey ? sequenceKeys.indexOf(sequenceKey) : -1
  return {
    sequenceIndex: sequenceIndex < 0 ? sequenceKeys.length : sequenceIndex,
    bid: bounds?.bid ?? Number.MAX_SAFE_INTEGER,
    eid: bounds?.eid ?? Number.MAX_SAFE_INTEGER,
    id: definition.id,
  }
}

function compareTopologySortKey(left: TopologySortKey, right: TopologySortKey): number {
  return left.sequenceIndex - right.sequenceIndex
    || left.bid - right.bid
    || left.eid - right.eid
    || left.id - right.id
}

function definitionIdentity(definition: CurrentRegionDefinition): string {
  return [
    definition.id,
    canonicalRangeKey(definition),
    definition.sourceRegionIds.join(','),
  ].join(':')
}

/**
 * Give only newly materialized observed/orphan cards an insertion point in
 * the trusted catalog order.  Mountain `sid` values are topology metadata,
 * not the display catalog's `sortOrder` unit; retaining them directly puts a
 * source from mountain 829 after an existing catalog row at sort 780 even
 * when its server range belongs before that row.  Existing base definitions
 * keep their exact IDs and sort orders.
 */
function assignTopologySortOrders(
  definitions: readonly CurrentRegionDefinition[],
  trustedAnchors: readonly CurrentRegionDefinition[],
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
  mountains: NormalisedMountainRanges = normaliseObservedMountainRanges(mountainReference),
): CurrentRegionDefinition[] {
  const result = [...definitions]
  const sequenceKeys = [...new Set(mountains.map((mountain) => mountain.sequenceKey))]
  const anchorIdentities = new Set(trustedAnchors.map(definitionIdentity))
  const anchors = trustedAnchors
    .filter((definition) => finiteInteger(definition.sortOrder) != null)
    .map((definition) => ({
      definition,
      key: topologySortKey(definition, mountains, sequenceKeys),
      sortOrder: definition.sortOrder,
    }))
    .filter((entry) => entry.key.bid !== Number.MAX_SAFE_INTEGER)
    .sort((left, right) => compareTopologySortKey(left.key, right.key))

  const inserted = result
    .map((definition, index) => ({ definition, index }))
    .filter(({ definition }) => !anchorIdentities.has(definitionIdentity(definition)))
    .map((entry) => ({
      ...entry,
      key: topologySortKey(entry.definition, mountains, sequenceKeys),
    }))
    .sort((left, right) => compareTopologySortKey(left.key, right.key))

  if (!inserted.length || !anchors.length) return [...definitions]

  const groups = new Map<string, typeof inserted>()
  for (const entry of inserted) {
    let previousIndex = -1
    let nextIndex = anchors.length
    for (let index = 0; index < anchors.length; index += 1) {
      const comparison = compareTopologySortKey(anchors[index].key, entry.key)
      if (comparison <= 0) previousIndex = index
      if (comparison > 0) {
        nextIndex = index
        break
      }
    }
    const groupKey = `${previousIndex}:${nextIndex}`
    const group = groups.get(groupKey) || []
    group.push(entry)
    groups.set(groupKey, group)
  }

  for (const [groupKey, group] of groups) {
    const [previousIndexText, nextIndexText] = groupKey.split(':')
    const previousIndex = Number(previousIndexText)
    const nextIndex = Number(nextIndexText)
    const previous = previousIndex >= 0 ? anchors[previousIndex] : null
    const next = nextIndex < anchors.length ? anchors[nextIndex] : null
    group.sort((left, right) => compareTopologySortKey(left.key, right.key))
    for (const [offset, entry] of group.entries()) {
      let sortOrder = entry.definition.sortOrder
      if (previous && next && next.sortOrder > previous.sortOrder) {
        sortOrder = previous.sortOrder
          + ((next.sortOrder - previous.sortOrder) * (offset + 1)) / (group.length + 1)
      } else if (previous && next) {
        // Existing anchors can have a legacy order inversion.  Never use the
        // next (smaller) order as a negative interval; place the supplement
        // after the preceding trusted anchor so it cannot create a new
        // fractional value before that anchor.
        sortOrder = previous.sortOrder + (offset + 1) / (group.length + 1)
      } else if (next) {
        sortOrder = next.sortOrder - (group.length - offset) / (group.length + 1)
      } else if (previous) {
        sortOrder = previous.sortOrder + (offset + 1) / (group.length + 1)
      }
      result[entry.index] = { ...result[entry.index], sortOrder }
    }
  }

  return result.sort((left, right) => (
    left.sortOrder - right.sortOrder
    || compareTopologySortKey(
      topologySortKey(left, mountains, sequenceKeys),
      topologySortKey(right, mountains, sequenceKeys),
    )
  ))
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
  mountains: NormalisedMountainRanges = normaliseObservedMountainRanges(mountainReference),
): CurrentRegionDefinition[] {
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
  preparedMountains?: NormalisedMountainRanges,
): string | undefined {
  if (!bounds || (!mountainReference && !preparedMountains)) return undefined
  const mountains = preparedMountains || normaliseObservedMountainRanges(mountainReference!)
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
  preparedMountains?: NormalisedMountainRanges,
): string | undefined {
  const mountains = preparedMountains
    || (mountainReference ? normaliseObservedMountainRanges(mountainReference) : undefined)
  const fromBounds = sequenceKeyForBounds(bounds, mountainReference, mountains)
  if (fromBounds || !mountainReference) return fromBounds
  const minSid = finiteInteger(row.min_sid)
  const maxSid = finiteInteger(row.max_sid)
  if (minSid == null && maxSid == null) return undefined
  if (!mountains) return undefined
  const low = minSid ?? maxSid!
  const high = maxSid ?? minSid!
  return mountains.find((mountain) => mountain.sid >= low && mountain.sid <= high)?.sequenceKey
}

function sourceTopologyPosition(
  info: SourceRegionInfo,
  mountainReference?: Pick<ReferenceUnionIndex, 'mountains'>,
  preparedMountains?: NormalisedMountainRanges,
): number {
  if (info.trustedBounds) return info.trustedBounds.bid
  const rawBid = finiteInteger(info.row.bid)
  if (rawBid != null && rawBid >= 100_000) return rawBid
  if (mountainReference) {
    const mountains = preparedMountains || normaliseObservedMountainRanges(mountainReference)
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
  mountains: NormalisedMountainRanges = normaliseObservedMountainRanges(mountainReference),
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
    const metadata = observedRangeMetadata(mountainReference, bid, eid, mountains)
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
  const memberIndex = memberServerIndex(members)
  // Normalize the authoritative mountain topology once for this inference
  // pass.  The catalog has several display/reanchor phases; passing this
  // immutable view through them avoids rebuilding the same sequence metadata
  // for every observed range and sort-key comparison.
  const mountains = input.mountainReference
    ? normaliseObservedMountainRanges(input.mountainReference)
    : undefined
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
      sequenceKey: sequenceKeyForSourceRow(row, bounds, input.mountainReference, mountains),
    }
  })

  const rawObservedCatalog = input.mountainReference
    ? buildObservedCrossCatalog({
      members,
      mountainReference: input.mountainReference,
      preparedMountains: mountains,
      previous: input.previousState.observedRegions,
      observedAt: input.observedAt,
    })
    : null
  const observedCatalog = rawObservedCatalog && input.mountainReference
    ? normalisePersistedMemberSpanMarkers(
      persistMemberSupportedObservedRanges(
        rawObservedCatalog,
        memberIndex,
        input.mountainReference,
        mountains,
      ),
    )
    : rawObservedCatalog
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
          mountains,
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
        position: sourceTopologyPosition(info, input.mountainReference, mountains),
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
      mountains,
    )
    : folded
  const foldedDefinitions = input.mountainReference
    ? annotateSequenceMetadata(foldedWithObservedFloor, input.mountainReference, mountains)
    : foldedWithObservedFloor
  const preservedForDisplay = input.mountainReference
    ? removeCoveredPreservedDefinitions(foldedDefinitions, preservedTrustedDefinitions)
    : preservedTrustedDefinitions
  const baseDefinitions = [...foldedDefinitions, ...preservedForDisplay]
  const preservedTrustedRanges = new Set(preservedForDisplay.map(canonicalRangeKey))
  // Split a legacy fold against direct complete spans before using it as a
  // display-floor anchor. Otherwise that wrong fold can shift a neighbouring
  // sparse observation first, hiding the very evidence needed to split it.
  const physicalBaseDefinitions = observedCatalog
    ? reconcileExactMemberSpanDefinitions(baseDefinitions, Object.values(observedCatalog.observedRegions)
      .map((region) => ({
        ...definitionFromObservedRegion(region),
        ...(region.boundaryEvidence ? { boundaryEvidence: region.boundaryEvidence } : {}),
      })), infos).baseDefinitions
    : baseDefinitions
  const lowerBoundDefinitions = physicalBaseDefinitions.filter((definition) => {
    const hasMaintainedSource = definition.sourceRegionIds.some((id) => maintainedSourceIds.has(id))
    const allSourcesInvalidated = definition.sourceRegionIds.length > 0
      && definition.sourceRegionIds.every((id) => invalidatedSourceIds.has(id))
    return !allSourcesInvalidated
      && (!hasMaintainedSource || preservedTrustedRanges.has(canonicalRangeKey(definition)))
  })
  const recoveredPhysicalRanges = new Set(physicalBaseDefinitions.filter((definition) => (
    validDefinitionBounds(definition)
    && baseDefinitions.some((base) => (
      base.size > definition.size
      && rangeContains(base, definition)
      && definition.sourceRegionIds.every((id) => base.sourceRegionIds.includes(id))
    ))
  )).map(canonicalRangeKey))
  const directDisplayCatalog = observedCatalog && input.mountainReference
    ? promoteObservedRegionsForDisplay(
      observedCatalog,
      input.mountainReference,
      lowerBoundDefinitions,
      memberIndex,
      mountains,
    )
    : null
  const canonicalBaseDefinitions = directDisplayCatalog && input.mountainReference
    ? reanchorUpgradedDefinitions(
      physicalBaseDefinitions,
      infos,
      directDisplayCatalog,
      input.mountainReference,
      mountains,
      recoveredPhysicalRanges,
    )
    : physicalBaseDefinitions
  const knownUnionIdsBySource = new Map<number, Set<string>>()
  // Source-level persisted evidence stores only one guild. All direct
  // observation identities are needed to validate a fold's own home span;
  // a neighbouring alias in a shared observed range must not be counted as
  // if it belonged to every source of that range.
  for (const region of Object.values(observedCatalog?.observedRegions || {})) {
    for (const observation of region.observations) {
      const unionIds = knownUnionIdsBySource.get(observation.sourceRegionId) || new Set<string>()
      unionIds.add(observation.unionId)
      knownUnionIdsBySource.set(observation.sourceRegionId, unionIds)
    }
  }
  for (const [key, evidence] of [
    ...Object.entries(input.previousState.regions || {}),
    ...Object.entries(nextState.regions || {}),
  ]) {
    const sourceRegionId = finiteInteger(key)
    const unionId = text(evidence.unionId)
    if (
      sourceRegionId == null
      || !unionId
      || !validPersistedEvidence(evidence)
      || invalidated(input.previousState, sourceRegionId, unionId, evidence)
    ) continue
    const unionIds = knownUnionIdsBySource.get(sourceRegionId) || new Set<string>()
    unionIds.add(unionId)
    knownUnionIdsBySource.set(sourceRegionId, unionIds)
  }
  const combinedRegions = combineCurrentDefinitions(
    canonicalBaseDefinitions,
    directDisplayCatalog,
    maintainedSourceIds,
    preservedTrustedRanges,
    preservedTrustedSourceIds,
    invalidatedSourceIds,
    knownUnionIdsBySource,
    infos,
  )
  const reconciledRegions = restoreUnrepresentedSourceAliases(
    reconcileUniqueBoundedUnionOwnership(combinedRegions), knownUnionIdsBySource, knownSourceIds,
  )
  const regions = input.mountainReference
    ? assignTopologySortOrders(reconciledRegions, baseDefinitions, input.mountainReference, mountains)
    : reconciledRegions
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
