import type {
  CurrentRegionDefinition,
  MergeBandLabel,
  MergeTier,
} from '../src/localData/types.ts'
import type { ObservedMountainRange } from './observedCrossCatalog.ts'

const VALID_TIERS = new Set<number>([1, 4, 8, 16, 32])
// A merge candidate is at most 32 slots. Refuse exceptionally broad mountain
// rows rather than expanding untrusted topology into an unbounded slot map.
const MAX_INDEXED_MOUNTAIN_SLOTS = 256

interface ParsedServerRange {
  bid: number
  eid: number
  size: MergeTier
  width: number
  family: string
  sequenceKey: string
  sequenceBaseServerId: number
  mountains: ObservedMountainRange[]
}

interface PreparedMountain {
  source: ObservedMountainRange
  bid: number
  eid: number
  width: number
  family: string
  sequenceKey: string
  sid: number
  metadataValid: boolean
}

interface MountainTopology {
  byServerId: Map<number, PreparedMountain[]>
  sequenceBaseServerId: Map<string, { serverId: number; width: number; family: string }>
  unindexedIntervals: PreparedMountain[]
}

interface ActiveRegion {
  region: CurrentRegionDefinition
  originalIndex: number
  active: boolean
  range: ParsedServerRange | null
}

interface CandidateRange {
  bid: number
  eid: number
  size: MergeTier
  width: number
  family: string
  sequenceKey: string
  sequenceBaseServerId: number
  mountains: ObservedMountainRange[]
}

function integer(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function parseServerId(value: unknown): { value: number; width: number; family: string } | null {
  const parsed = integer(value)
  if (parsed == null || parsed <= 0) return null
  const raw = String(parsed)
  if (!/^\d{6,7}$/.test(raw)) return null
  const family = raw.slice(0, 2)
  if (!/^[1-9]\d$/.test(family)) return null
  return { value: parsed, width: raw.length, family }
}

function prepareMountainTopology(mountains: readonly ObservedMountainRange[]): MountainTopology {
  const byServerId = new Map<number, PreparedMountain[]>()
  const sequenceBaseServerId = new Map<string, { serverId: number; width: number; family: string }>()
  const unindexedIntervals: PreparedMountain[] = []

  for (const source of mountains) {
    if (!source || typeof source !== 'object') continue
    const bid = parseServerId(source.bid)
    const eid = parseServerId(source.eid)
    if (
      !bid
      || !eid
      || bid.width !== eid.width
      || bid.family !== eid.family
      || eid.value < bid.value
    ) continue

    const sid = integer(source.sid) ?? 0
    const sequenceKey = typeof source.sequenceKey === 'string' ? source.sequenceKey.trim() : ''
    const metadataValid = sid > 0
      && Boolean(sequenceKey)
      && typeof source.name === 'string'
      && Boolean(source.name.trim())
    const prepared: PreparedMountain = {
      source,
      bid: bid.value,
      eid: eid.value,
      width: bid.width,
      family: bid.family,
      sequenceKey,
      sid,
      metadataValid,
    }

    if (metadataValid) {
      const existingBase = sequenceBaseServerId.get(sequenceKey)
      if (!existingBase || prepared.bid < existingBase.serverId) {
        sequenceBaseServerId.set(sequenceKey, {
          serverId: prepared.bid,
          width: prepared.width,
          family: prepared.family,
        })
      }
    }

    const slotCount = prepared.eid - prepared.bid + 1
    if (slotCount > MAX_INDEXED_MOUNTAIN_SLOTS) {
      unindexedIntervals.push(prepared)
      continue
    }
    for (let serverId = prepared.bid; serverId <= prepared.eid; serverId += 1) {
      const owners = byServerId.get(serverId)
      if (owners) owners.push(prepared)
      else byServerId.set(serverId, [prepared])
    }
  }

  return { byServerId, sequenceBaseServerId, unindexedIntervals }
}

/** Resolve a <=32-slot exact range through the one-per-call topology index. */
function sequenceCoverage(
  bid: number,
  eid: number,
  width: number,
  family: string,
  topology: MountainTopology,
): { sequenceKey: string; sequenceBaseServerId: number; mountains: ObservedMountainRange[] } | null {
  if (topology.unindexedIntervals.some((mountain) => mountain.bid <= eid && mountain.eid >= bid)) {
    return null
  }

  const covered: PreparedMountain[] = []
  const seen = new Set<PreparedMountain>()
  const touchedSids = new Set<number>()
  let sequenceKey: string | null = null

  for (let serverId = bid; serverId <= eid; serverId += 1) {
    const owners = topology.byServerId.get(serverId)
    if (!owners || owners.length !== 1) return null
    const mountain = owners[0]
    if (
      !mountain.metadataValid
      || mountain.width !== width
      || mountain.family !== family
      || touchedSids.has(mountain.sid) && !seen.has(mountain)
    ) return null
    if (sequenceKey != null && sequenceKey !== mountain.sequenceKey) return null
    sequenceKey = mountain.sequenceKey
    if (!seen.has(mountain)) {
      seen.add(mountain)
      touchedSids.add(mountain.sid)
      covered.push(mountain)
    }
  }
  if (!sequenceKey) return null

  const base = topology.sequenceBaseServerId.get(sequenceKey)
  if (!base || base.width !== width || base.family !== family) return null
  return {
    sequenceKey,
    sequenceBaseServerId: base.serverId,
    mountains: covered
      .sort((left, right) => left.bid - right.bid || left.sid - right.sid)
      .map((mountain) => mountain.source),
  }
}

function exactRegionRange(
  region: CurrentRegionDefinition,
  topology: MountainTopology,
): ParsedServerRange | null {
  const bid = parseServerId(region.bid)
  const eid = parseServerId(region.eid)
  const size = integer(region.size)
  if (
    !bid
    || !eid
    || !size
    || !VALID_TIERS.has(size)
    || bid.width !== eid.width
    || bid.family !== eid.family
    || eid.value < bid.value
    || eid.value - bid.value + 1 !== size
  ) return null

  const coverage = sequenceCoverage(bid.value, eid.value, bid.width, bid.family, topology)
  if (!coverage || (region.sequenceKey && region.sequenceKey !== coverage.sequenceKey)) return null
  return {
    bid: bid.value,
    eid: eid.value,
    size: size as MergeTier,
    width: bid.width,
    family: bid.family,
    sequenceKey: coverage.sequenceKey,
    sequenceBaseServerId: coverage.sequenceBaseServerId,
    mountains: coverage.mountains,
  }
}

function candidateRange(
  bidValue: number,
  eidValue: number,
  size: MergeTier,
  anchor: ParsedServerRange,
  topology: MountainTopology,
): CandidateRange | null {
  const bid = parseServerId(bidValue)
  const eid = parseServerId(eidValue)
  if (
    !bid
    || !eid
    || bid.width !== anchor.width
    || eid.width !== anchor.width
    || bid.family !== anchor.family
    || eid.family !== anchor.family
    || eid.value < bid.value
    || eid.value - bid.value + 1 !== size
  ) return null

  const coverage = sequenceCoverage(bid.value, eid.value, bid.width, bid.family, topology)
  if (!coverage || coverage.sequenceKey !== anchor.sequenceKey) return null
  return {
    bid: bid.value,
    eid: eid.value,
    size,
    width: bid.width,
    family: bid.family,
    sequenceKey: coverage.sequenceKey,
    sequenceBaseServerId: coverage.sequenceBaseServerId,
    mountains: coverage.mountains,
  }
}

function rawRangeMayOverlap(region: CurrentRegionDefinition, candidate: CandidateRange): boolean {
  const bid = integer(region.bid)
  const eid = integer(region.eid)
  if (bid != null && eid != null) {
    const start = Math.min(bid, eid)
    const end = Math.max(bid, eid)
    return start <= candidate.eid && end >= candidate.bid
  }
  return (bid != null && bid >= candidate.bid && bid <= candidate.eid)
    || (eid != null && eid >= candidate.bid && eid <= candidate.eid)
}

function unionHomeServerId(value: unknown): { home: number; width: number; family: string } | null {
  if (typeof value !== 'string') return null
  const unionId = value.trim()
  if (!/^\d{6,}$/.test(unionId)) return null
  const prefixLength = unionId.length >= 11 ? 7 : 6
  const server = parseServerId(unionId.slice(0, prefixLength))
  return server ? { home: server.value, width: server.width, family: server.family } : null
}

function homesFor(region: CurrentRegionDefinition): Array<{ home: number; width: number; family: string }> | null {
  if (region.unionIds == null) return []
  if (!Array.isArray(region.unionIds)) return null
  const homes = region.unionIds.map(unionHomeServerId)
  return homes.every((home) => home != null)
    ? homes as Array<{ home: number; width: number; family: string }>
    : null
}

function homesFitRange(
  regions: readonly CurrentRegionDefinition[],
  range: { bid: number; eid: number; width: number; family: string },
): boolean {
  for (const region of regions) {
    const homes = homesFor(region)
    if (!homes) return false
    if (homes.some((home) => (
      home.width !== range.width
      || home.family !== range.family
      || home.home < range.bid
      || home.home > range.eid
    ))) return false
  }
  return true
}

function tierLabel(tier: MergeTier): MergeBandLabel {
  return tier === 1 ? '不合区' : `${tier}合区` as MergeBandLabel
}

function endpointLabel(serverId: number, mountain: ObservedMountainRange): string {
  const mountainName = mountain.name.endsWith('山') ? mountain.name : `${mountain.name}山`
  return `${mountainName}${serverId - mountain.bid + 1}服`
}

function rangeName(bid: number, eid: number, mountains: readonly ObservedMountainRange[]): string | null {
  const first = mountains.find((mountain) => bid >= mountain.bid && bid <= mountain.eid)
  const last = mountains.find((mountain) => eid >= mountain.bid && eid <= mountain.eid)
  if (!first || !last) return null
  const firstLabel = endpointLabel(bid, first)
  const lastLabel = endpointLabel(eid, last)
  return bid === eid ? firstLabel : `${firstLabel}-${lastLabel}`
}

function buildFloorDefinition(
  base: CurrentRegionDefinition,
  consumed: readonly CurrentRegionDefinition[],
  range: CandidateRange,
): CurrentRegionDefinition | null {
  const name = rangeName(range.bid, range.eid, range.mountains)
  if (!name) return null
  const touched = range.mountains.filter((mountain) => mountain.bid <= range.eid && mountain.eid >= range.bid)
  if (!touched.length) return null
  const minSid = Math.min(...touched.map((mountain) => mountain.sid))
  const maxSid = Math.max(...touched.map((mountain) => mountain.sid))
  const withUnknownProof = base as CurrentRegionDefinition & { boundaryEvidence?: unknown }
  const next = { ...withUnknownProof } as CurrentRegionDefinition & { boundaryEvidence?: unknown }
  delete next.boundaryEvidence
  delete next.exportBoundarySource
  delete next.exportServerSequence
  delete next.exportNumbering

  next.sourceRegionIds = [...new Set(consumed.flatMap((region) => region.sourceRegionIds))]
    .sort((left, right) => left - right)
  const unionIds = [...new Set(consumed.flatMap((region) => region.unionIds || []))].sort()
  if (unionIds.length) next.unionIds = unionIds
  else delete next.unionIds
  next.bid = range.bid
  next.eid = range.eid
  next.size = range.size
  next.bandLabel = tierLabel(range.size)
  next.name = name
  next.displayName = name
  next.minSid = minSid
  next.maxSid = maxSid
  next.sequenceKey = range.sequenceKey
  next.sequenceBaseServerId = range.sequenceBaseServerId
  next.sortOrder = Math.min(...consumed.map((region) => region.sortOrder))
  // Retain the earliest display identity among lower peers, unless a correct
  // exact physical row already exists and is being deduplicated.
  next.id = base.id
  return next
}

function anchorHomesAreConsistent(anchor: CurrentRegionDefinition, range: ParsedServerRange): boolean {
  return homesFitRange([anchor], range)
}

function attemptFloor(
  anchorEntry: ActiveRegion,
  activeRegions: readonly ActiveRegion[],
  topology: MountainTopology,
): { region: CurrentRegionDefinition; range: CandidateRange; consumed: ActiveRegion[]; insertionIndex: number } | null {
  const anchor = anchorEntry.range
  if (!anchor || !anchorHomesAreConsistent(anchorEntry.region, anchor)) return null

  const targetTier = anchor.size
  const candidate = candidateRange(
    anchor.bid - targetTier,
    anchor.bid - 1,
    targetTier,
    anchor,
    topology,
  )
  if (!candidate) return null

  const overlapping: ActiveRegion[] = []
  for (const entry of activeRegions) {
    if (!entry.active || entry === anchorEntry || !rawRangeMayOverlap(entry.region, candidate)) continue
    overlapping.push(entry)
  }

  const lowerPeers: ActiveRegion[] = []
  const exactRows: ActiveRegion[] = []
  for (const entry of overlapping) {
    const range = entry.range
    if (!range || range.sequenceKey !== candidate.sequenceKey) return null
    const contained = range.bid >= candidate.bid && range.eid <= candidate.eid
    if (!contained) return null
    if (range.bid === candidate.bid && range.eid === candidate.eid && range.size === targetTier) {
      exactRows.push(entry)
      continue
    }
    if (range.size >= targetTier) return null
    lowerPeers.push(entry)
  }
  if (!lowerPeers.length) return null

  // Equal duplicate lower rows are safe to coalesce; differently overlapping
  // lower rows are not a clean partition and must not be generalized.
  for (let leftIndex = 0; leftIndex < lowerPeers.length; leftIndex += 1) {
    const left = lowerPeers[leftIndex].range!
    for (let rightIndex = leftIndex + 1; rightIndex < lowerPeers.length; rightIndex += 1) {
      const right = lowerPeers[rightIndex].range!
      if (left.bid <= right.eid && left.eid >= right.bid
        && (left.bid !== right.bid || left.eid !== right.eid)) return null
    }
  }

  const consumed = [...lowerPeers, ...exactRows]
  const consumedRegions = consumed.map((entry) => entry.region)
  if (!homesFitRange(consumedRegions, candidate)) return null

  const consumedSet = new Set(consumed)
  const sourceIds = new Set(consumedRegions.flatMap((region) => region.sourceRegionIds))
  const unionIds = new Set(consumedRegions.flatMap((region) => region.unionIds || []))
  for (const entry of activeRegions) {
    if (!entry.active || consumedSet.has(entry) || entry === anchorEntry) continue
    if (entry.region.sourceRegionIds.some((sourceRegionId) => sourceIds.has(sourceRegionId))) return null
    if ((entry.region.unionIds || []).some((unionId) => unionIds.has(unionId))) return null
    if (rawRangeMayOverlap(entry.region, candidate)) continue

    // A boundless card whose home is inside the proposed floor is an unknown
    // conflict, not evidence that may be absorbed into the neighboring range.
    const homes = homesFor(entry.region)
    if (!homes) return null
    if (homes.some((home) => (
      home.width === candidate.width
      && home.family === candidate.family
      && home.home >= candidate.bid
      && home.home <= candidate.eid
    ))) return null
  }

  const exactBase = exactRows
    .slice()
    .sort((left, right) => left.originalIndex - right.originalIndex)[0]
  const base = exactBase?.region || lowerPeers
    .slice()
    .sort((left, right) => {
      const leftRange = left.range!
      const rightRange = right.range!
      return leftRange.bid - rightRange.bid || left.originalIndex - right.originalIndex
    })[0].region
  const combined = buildFloorDefinition(
    base,
    consumed.map((entry) => entry.region),
    candidate,
  )
  if (!combined) return null
  return {
    region: combined,
    range: candidate,
    consumed,
    insertionIndex: Math.min(...consumed.map((entry) => entry.originalIndex)),
  }
}

function compareAnchorsDescending(left: ActiveRegion, right: ActiveRegion): number {
  const leftBid = left.range?.bid ?? Number.NEGATIVE_INFINITY
  const rightBid = right.range?.bid ?? Number.NEGATIVE_INFINITY
  return rightBid - leftBid || right.originalIndex - left.originalIndex
}

function insertPendingAnchor(pending: ActiveRegion[], entry: ActiveRegion): void {
  let low = 0
  let high = pending.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (compareAnchorsDescending(entry, pending[middle]) < 0) high = middle
    else low = middle + 1
  }
  pending.splice(low, 0, entry)
}

/**
 * Apply a one-way current-display tier floor from a later exact higher-tier
 * range. This fills only the immediately preceding aligned range and never
 * edits persisted state, member-span evidence, or source-region definitions.
 */
export function applyCurrentRegionTierFloor(
  regions: readonly CurrentRegionDefinition[],
  mountains: readonly ObservedMountainRange[],
): CurrentRegionDefinition[] {
  const topology = prepareMountainTopology(mountains)
  const active: ActiveRegion[] = regions.map((region, originalIndex) => ({
    region,
    originalIndex,
    active: true,
    range: exactRegionRange(region, topology),
  }))
  const pendingAnchors = active
    .filter((entry) => entry.range != null)
    .sort(compareAnchorsDescending)

  while (pendingAnchors.length) {
    const nextAnchor = pendingAnchors.shift()!
    if (!nextAnchor.active) continue

    const floor = attemptFloor(nextAnchor, active, topology)
    if (!floor) continue
    for (const consumed of floor.consumed) consumed.active = false
    const promoted: ActiveRegion = {
      region: floor.region,
      originalIndex: floor.insertionIndex,
      active: true,
      range: floor.range,
    }
    active.push(promoted)
    insertPendingAnchor(pendingAnchors, promoted)
  }

  return active
    .filter((entry) => entry.active)
    .sort((left, right) => left.originalIndex - right.originalIndex)
    .map((entry) => entry.region)
}
