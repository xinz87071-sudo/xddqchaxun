import type {
  CurrentRegionDefinition,
  MergeTier,
  ReferenceUnionIndex,
  RegionMergeObservedEvidence,
  RegionMergeObservedRegion,
} from '../src/localData/types.ts'
import type { RegionMemberEvidenceRow } from './regionMergeInference.ts'

export interface ObservedCrossCatalogInput {
  members: readonly RegionMemberEvidenceRow[]
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>
  /** Reuse the caller's validated mountain normalization for one inference run. */
  preparedMountains?: readonly ObservedMountainRange[]
  previous?: Record<string, RegionMergeObservedRegion>
  observedAt: string
}

export interface ObservedCrossCatalogResult {
  observedRegions: Record<string, RegionMergeObservedRegion>
  bySourceUnion: Map<string, RegionMergeObservedRegion>
}

export interface ObservedMountainRange {
  sid: number
  name: string
  bid: number
  eid: number
  sequenceKey: string
}

const MERGE_TIERS: readonly MergeTier[] = [1, 4, 8, 16, 32]

function unionHomeServerId(value: string): number | null {
  const unionId = text(value)
  if (!/^\d{6,}$/.test(unionId)) return null
  const prefixLength = unionId.length >= 11 ? 7 : 6
  const parsed = Number(unionId.slice(0, prefixLength))
  return Number.isSafeInteger(parsed) ? parsed : null
}

function mergeTierForObservedCount(count: number): MergeTier {
  if (count > 16) return 32
  if (count > 8) return 16
  if (count > 4) return 8
  if (count > 1) return 4
  return 1
}

function bestServerWindowCount(homeServerId: number, serverIds: number[]): { count: number; excluded: number } {
  const unique = [...new Set(serverIds.filter(Number.isSafeInteger))]
  let best = 0
  for (let start = homeServerId - 31; start <= homeServerId; start += 1) {
    const count = unique.filter((serverId) => serverId >= start && serverId <= start + 31).length
    if (count > best) best = count
  }
  return { count: best, excluded: Math.max(0, unique.length - best) }
}

function integer(value: unknown): number | null {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function text(value: unknown): string {
  return value == null ? '' : String(value).trim()
}

function isTier(value: unknown): value is MergeTier {
  return MERGE_TIERS.includes(Number(value) as MergeTier)
}

export function canonicalObservedRegionKey(
  sequenceKey: string,
  bid: number,
  eid: number,
): string {
  return `${sequenceKey}:${bid}:${eid}`
}

export function observedEvidenceKey(sourceRegionId: number, unionId: string): string {
  return `${sourceRegionId}:${text(unionId)}`
}

export function normaliseObservedMountainRanges(
  reference: Pick<ReferenceUnionIndex, 'mountains'>,
): ObservedMountainRange[] {
  const ranges = (reference.mountains || []).flatMap((mountain) => {
    const sid = integer(mountain.sid)
    const bid = integer(mountain.bid)
    const eid = integer(mountain.eid)
    const name = text(mountain.name)
    if (
      sid == null
      || sid <= 0
      || bid == null
      || eid == null
      || bid < 100_000
      || eid < bid
      || String(bid).length !== String(eid).length
      || !name
    ) return []
    return [{ sid, bid, eid, name, sequenceKey: '' }]
  }).sort((left, right) => left.bid - right.bid || left.eid - right.eid || left.sid - right.sid)
  let runStart = 0
  for (let index = 0; index < ranges.length; index += 1) {
    const previous = ranges[index - 1]
    const current = ranges[index]
    if (
      index > 0
      && (
        String(previous.bid).length !== String(current.bid).length
        // A short missing slice in a partial reference artifact remains in
        // the same server sequence.  A wider gap is treated as a separate
        // channel so reverse propagation cannot cross an independent range.
        || current.bid - previous.eid - 1 > 32
      )
    ) runStart = index
    current.sequenceKey = `servers:${String(current.bid).length}:${ranges[runStart].bid}`
  }
  return ranges
}

function serverLabel(serverId: number, mountain: ObservedMountainRange): string {
  const zone = serverId - mountain.bid + 1
  const name = mountain.name.endsWith('山') ? mountain.name : `${mountain.name}山`
  return `${name}${zone}服`
}

function observedName(
  bid: number,
  eid: number,
  mountains: readonly ObservedMountainRange[],
): { name: string; minSid: number | null; maxSid: number | null } | null {
  const first = mountains.find((mountain) => bid >= mountain.bid && bid <= mountain.eid)
  const last = mountains.find((mountain) => eid >= mountain.bid && eid <= mountain.eid)
  if (!first || !last) return null
  const firstLabel = serverLabel(bid, first)
  const lastLabel = serverLabel(eid, last)
  return {
    name: bid === eid ? firstLabel : `${firstLabel}-${lastLabel}`,
    minSid: Math.min(first.sid, last.sid),
    maxSid: Math.max(first.sid, last.sid),
  }
}

/** Resolve display metadata from the authoritative mountain endpoints. */
export function observedRangeMetadata(
  reference: Pick<ReferenceUnionIndex, 'mountains'>,
  bid: number,
  eid: number,
  preparedMountains?: readonly ObservedMountainRange[],
): { name: string; displayName: string; minSid: number | null; maxSid: number | null } | null {
  const mountains = preparedMountains || normaliseObservedMountainRanges(reference)
  const range = observedName(bid, eid, mountains)
  if (!range) return null
  return { ...range, displayName: range.name }
}

function cloneObservedRegion(region: RegionMergeObservedRegion): RegionMergeObservedRegion | null {
  const sequenceKey = text(region.sequenceKey)
  const bid = integer(region.bid)
  const eid = integer(region.eid)
  const size = integer(region.size)
  if (!sequenceKey || bid == null || eid == null || eid < bid || !isTier(size) || eid - bid + 1 !== size) return null
  // A learned member span may not cross a server-id width boundary.  Keep
  // legacy unmarked state on its conservative path, but never let an old
  // malformed marker become an authoritative reread anchor.
  if (region.boundaryEvidence === 'member_span' && String(bid).length !== String(eid).length) return null
  const observations = (Array.isArray(region.observations) ? region.observations : []).flatMap((observation) => {
    const sourceRegionId = integer(observation.sourceRegionId)
    const unionId = text(observation.unionId)
    const homeServerId = integer(observation.homeServerId)
    const observedServerCount = integer(observation.observedServerCount)
    const observedAt = text(observation.observedAt)
    if (
      sourceRegionId == null
      || !unionId
      || homeServerId == null
      || observedServerCount == null
      || observedServerCount < 0
      || !observedAt
    ) return []
    return [{ sourceRegionId, unionId, homeServerId, observedServerCount, observedAt }]
  })
  const sourceRegionIds = [...new Set((Array.isArray(region.sourceRegionIds) ? region.sourceRegionIds : [])
    .map(integer).filter((value): value is number => value != null))].sort((left, right) => left - right)
  const unionIds = [...new Set((Array.isArray(region.unionIds) ? region.unionIds : [])
    .map(text).filter(Boolean))].sort()
  for (const observation of observations) {
    if (
      observation.homeServerId < bid
      || observation.homeServerId > eid
      || observation.observedServerCount < 1
      || observation.observedServerCount > size
    ) return null
    if (!sourceRegionIds.includes(observation.sourceRegionId)) sourceRegionIds.push(observation.sourceRegionId)
    if (!unionIds.includes(observation.unionId)) unionIds.push(observation.unionId)
  }
  if (!observations.some((observation) => mergeTierForObservedCount(observation.observedServerCount) >= size)) {
    return null
  }
  const hasBoundaryEvidence = region.boundaryEvidence === 'member_span'
    && observations.some((observation) => mergeTierForObservedCount(observation.observedServerCount) >= size)
  const name = text(region.name) || text(region.displayName)
  if (!name) return null
  return {
    sequenceKey,
    bid,
    eid,
    size,
    ...(hasBoundaryEvidence ? { boundaryEvidence: 'member_span' as const } : {}),
    name,
    displayName: text(region.displayName) || name,
    sortOrder: integer(region.sortOrder) ?? bid,
    minSid: integer(region.minSid),
    maxSid: integer(region.maxSid),
    sourceRegionIds: sourceRegionIds.sort((left, right) => left - right),
    unionIds: unionIds.sort(),
    observations,
  }
}

function mergeObservation(
  current: RegionMergeObservedEvidence | undefined,
  next: RegionMergeObservedEvidence,
): RegionMergeObservedEvidence {
  if (!current) return { ...next }
  if (next.observedServerCount > current.observedServerCount) return { ...next }
  if (next.observedServerCount < current.observedServerCount) return { ...current }
  return next.observedAt >= current.observedAt ? { ...next } : { ...current }
}

function mergeObservedRegion(
  current: RegionMergeObservedRegion,
  next: RegionMergeObservedRegion,
): RegionMergeObservedRegion {
  const byEvidence = new Map<string, RegionMergeObservedEvidence>()
  // `current` is the range retained by reconciliation (the stronger or
  // containing candidate).  Do not carry a weaker range's home into it: a
  // stale observation outside the retained endpoints makes the persisted
  // card internally invalid and can later shift ownership on an empty read.
  for (const observation of [...current.observations, ...next.observations]
    .filter((observation) => (
      observation.homeServerId >= current.bid
      && observation.homeServerId <= current.eid
    ))) {
    byEvidence.set(
      observedEvidenceKey(observation.sourceRegionId, observation.unionId),
      mergeObservation(byEvidence.get(observedEvidenceKey(observation.sourceRegionId, observation.unionId)), observation),
    )
  }
  const observations = [...byEvidence.values()].sort((left, right) => (
    left.sourceRegionId - right.sourceRegionId || left.unionId.localeCompare(right.unionId)
  ))
  const sourceRegionIds = [...new Set(observations.map((observation) => observation.sourceRegionId))]
    .sort((left, right) => left - right)
  const unionIds = [...new Set(observations.map((observation) => observation.unionId))].sort()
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
    // Keep the canonical range immutable once directly observed.  A weaker
    // refresh must not turn a known range into a smaller range.
    sourceRegionIds,
    unionIds,
    observations,
    ...(boundaryEvidence ? { boundaryEvidence } : {}),
    name: current.name || next.name,
    displayName: current.displayName || next.displayName,
    minSid: current.minSid ?? next.minSid,
    maxSid: current.maxSid ?? next.maxSid,
    sortOrder: Math.min(current.sortOrder, next.sortOrder),
  }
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

function rangesOverlap(
  left: RegionMergeObservedRegion,
  right: RegionMergeObservedRegion,
): boolean {
  return left.sequenceKey === right.sequenceKey
    && left.bid <= right.eid
    && right.bid <= left.eid
}

/**
 * Add one direct observation without retaining a weaker overlapping card.
 * The server sequence and a shared source/union identity are the conservative
 * identity boundary: a refresh may grow a range or become sparse, but it may
 * not create two current definitions for one observed union.  A canonical
 * overlap from two source rows is also folded, because the physical range is
 * the display identity while source ids remain provenance only.
 */
function reconcileObservedRegion(
  byKey: Map<string, RegionMergeObservedRegion>,
  candidate: RegionMergeObservedRegion,
): void {
  const candidateKey = canonicalObservedRegionKey(candidate.sequenceKey, candidate.bid, candidate.eid)
  const exact = byKey.get(candidateKey)
  if (exact) {
    byKey.set(candidateKey, mergeObservedRegion(exact, candidate))
    return
  }

  const overlaps = [...byKey.entries()].filter(([, existing]) => rangesOverlap(existing, candidate))
  for (const [key, existing] of overlaps) {
    // Distinct sequences are never considered, and unrelated evidence may
    // coexist only when it does not claim an overlapping physical range.
    if (!observedRegionsShareEvidence(existing, candidate)) continue

    const candidateContains = candidate.bid <= existing.bid && candidate.eid >= existing.eid
    const existingContains = existing.bid <= candidate.bid && existing.eid >= candidate.eid
    if (candidateContains && candidate.size >= existing.size) {
      byKey.delete(key)
      candidate = mergeObservedRegion(candidate, existing)
      continue
    }
    if (existingContains && existing.size >= candidate.size) {
      byKey.set(key, mergeObservedRegion(existing, candidate))
      return
    }

    // A partial overlap is malformed for a legal power-of-two range.  Keep
    // the stronger direct tier and merge its provenance instead of allowing
    // two cards to overlap in the display topology.
    if (candidate.size > existing.size) {
      byKey.delete(key)
      candidate = mergeObservedRegion(candidate, existing)
    } else {
      byKey.set(key, mergeObservedRegion(existing, candidate))
      return
    }
  }
  byKey.set(canonicalObservedRegionKey(candidate.sequenceKey, candidate.bid, candidate.eid), candidate)
}

function candidateForGuild(
  rows: readonly RegionMemberEvidenceRow[],
  mountains: readonly ObservedMountainRange[],
  observedAt: string,
): RegionMergeObservedRegion | null {
  if (!rows.length) return null
  const first = rows[0]
  const homeServerId = unionHomeServerId(first.unionId)
  if (homeServerId == null) return null
  const width = String(homeServerId).length
  const homeMountain = mountains.find((mountain) => (
    String(mountain.bid).length === width
    && homeServerId >= mountain.bid
    && homeServerId <= mountain.eid
  ))
  if (!homeMountain) return null
  const sequenceMountains = mountains.filter((mountain) => mountain.sequenceKey === homeMountain.sequenceKey)
  const baseServerId = sequenceMountains[0]?.bid
  if (baseServerId == null) return null
  const serverIds = [...new Set([
    homeServerId,
    ...rows.map((row) => integer(row.serverId)).filter((value): value is number => (
      value != null && String(value).length === width
    )),
  ])].sort((left, right) => left - right)
  if (!serverIds.length) return null
  const window = bestServerWindowCount(homeServerId, serverIds)
  let size = mergeTierForObservedCount(window.count)
  let bid = baseServerId + Math.floor((homeServerId - baseServerId) / size) * size
  while (size > 1) {
    const alignedCount = serverIds.filter((serverId) => serverId >= bid && serverId < bid + size).length
    const alignedSize = mergeTierForObservedCount(alignedCount)
    if (alignedSize >= size) break
    size = alignedSize
    bid = baseServerId + Math.floor((homeServerId - baseServerId) / size) * size
  }
  const eid = bid + size - 1
  const lastMountain = sequenceMountains.find((mountain) => eid >= mountain.bid && eid <= mountain.eid)
  if (!lastMountain) return null
  const range = observedName(bid, eid, sequenceMountains)
  if (!range) return null
  const observedServerCount = serverIds.filter((serverId) => serverId >= bid && serverId <= eid).length
  const evidence: RegionMergeObservedEvidence = {
    sourceRegionId: first.regionId,
    unionId: text(first.unionId),
    homeServerId,
    observedServerCount,
    observedAt: rows.map((row) => text(row.lastSeenAt)).filter(Boolean).sort().at(-1) || observedAt,
  }
  return {
    sequenceKey: homeMountain.sequenceKey,
    bid,
    eid,
    size,
    name: range.name,
    displayName: range.name,
    sortOrder: Math.min(...sequenceMountains
      .filter((mountain) => mountain.eid >= bid && mountain.bid <= eid)
      .map((mountain) => mountain.sid)),
    minSid: range.minSid,
    maxSid: range.maxSid,
    sourceRegionIds: [first.regionId],
    unionIds: [evidence.unionId],
    observations: [evidence],
  }
}

export function buildObservedCrossCatalog(
  input: ObservedCrossCatalogInput,
): ObservedCrossCatalogResult {
  const mountains = input.preparedMountains || normaliseObservedMountainRanges(input.mountainReference)
  const byKey = new Map<string, RegionMergeObservedRegion>()
  for (const [key, value] of Object.entries(input.previous || {})) {
    const clone = cloneObservedRegion(value)
    if (clone) byKey.set(key, clone)
  }

  const rowsByGuild = new Map<string, RegionMemberEvidenceRow[]>()
  for (const row of input.members) {
    const regionId = integer(row.regionId)
    const unionId = text(row.unionId)
    const serverId = integer(row.serverId)
    if (regionId == null || !unionId || serverId == null) continue
    const key = observedEvidenceKey(regionId, unionId)
    const rows = rowsByGuild.get(key) || []
    rows.push({ ...row, regionId, unionId, serverId })
    rowsByGuild.set(key, rows)
  }
  for (const rows of rowsByGuild.values()) {
    const candidate = candidateForGuild(rows, mountains, input.observedAt)
    if (!candidate) continue
    reconcileObservedRegion(byKey, candidate)
  }

  const observedRegions = Object.fromEntries([...byKey.entries()].sort(([left], [right]) => left.localeCompare(right)))
  const bySourceUnion = new Map<string, RegionMergeObservedRegion>()
  for (const region of Object.values(observedRegions)) {
    for (const observation of region.observations) {
      bySourceUnion.set(observedEvidenceKey(observation.sourceRegionId, observation.unionId), region)
    }
  }
  return { observedRegions, bySourceUnion }
}

/** Build the in-memory display definition for one persisted canonical range. */
export function definitionFromObservedRegion(
  region: RegionMergeObservedRegion,
): CurrentRegionDefinition {
  const id = region.bid * 100 + region.size
  const sequenceBaseServerId = integer(region.sequenceKey.split(':').at(-1))
  return {
    id,
    sourceRegionIds: [...region.sourceRegionIds],
    unionIds: [...region.unionIds],
    sequenceKey: region.sequenceKey,
    ...(sequenceBaseServerId != null ? { sequenceBaseServerId } : {}),
    name: region.name,
    displayName: region.displayName,
    sortOrder: region.sortOrder,
    bid: region.bid,
    eid: region.eid,
    minSid: region.minSid,
    maxSid: region.maxSid,
    size: region.size,
    bandLabel: region.size === 1 ? '不合区' : `${region.size}合区`,
  }
}
