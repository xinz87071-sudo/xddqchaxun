import type {
  CurrentRegionCatalog,
  CurrentRegionDefinition,
  ReferenceMountain,
  MountainReference,
} from '../src/localData/types.ts'
import { getSpecialLinkedRanges } from '../src/localData/specialLinkedRanges.ts'
import { mountainSlices } from '../src/localData/mountainSlices.ts'

const VALID_REGION_SIZES = new Set([1, 4, 8, 16, 32])

interface ParsedServerId {
  prefix: string
  sequence: number
}

interface ServerInterval {
  prefix: string
  start: number
  end: number
}

interface MountainInterval extends ServerInterval { sid: number }

interface ServerSequenceIndex {
  prefix: string
  origin: number
  sequenceKey: string
  intervals: ServerInterval[]
}

function integer(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function positiveInteger(value: unknown): number | null {
  const parsed = integer(value)
  return parsed != null && parsed > 0 ? parsed : null
}

/**
 * A server ID is a two-digit family prefix followed by a four- or five-digit
 * slot.  Keep strings intact while reading the prefix so that raw IDs are
 * interpreted consistently even when a data source serialized them as text.
 */
function serverId(value: unknown): ParsedServerId | null {
  let raw: string
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) return null
    raw = String(value)
  } else if (typeof value === 'string') {
    raw = value
  } else {
    return null
  }

  if (!/^\d{6,7}$/.test(raw)) return null
  const prefix = raw.slice(0, 2)
  if (!/^[1-9]\d$/.test(prefix)) return null
  const sequence = Number(raw.slice(2))
  if (!Number.isSafeInteger(sequence) || sequence <= 0) return null
  return { prefix, sequence }
}

function parseMountain(row: ReferenceMountain): MountainInterval | null {
  const sid = positiveInteger(row.sid)
  const bid = serverId(row.bid)
  const eid = serverId(row.eid)
  if (sid == null || bid == null || eid == null || bid.prefix !== eid.prefix || eid.sequence < bid.sequence) {
    return null
  }

  if (row.serverCount !== undefined) {
    const count = positiveInteger(row.serverCount)
    if (count == null || count !== eid.sequence - bid.sequence + 1) return null
  }

  return { sid, prefix: bid.prefix, start: bid.sequence, end: eid.sequence }
}

/**
 * Build a conservative sequence from the complete reference mountain index.
 * The origin is anchored only to sid=1; gaps are left as gaps in the sequence.
 */
function sequenceIndex(reference: MountainReference): ServerSequenceIndex | null {
  const mountains = reference.mountains
  if (!Array.isArray(mountains) || mountains.length === 0) return null

  const parsedRows: MountainInterval[] = []
  const sidCounts = new Map<number, number>()
  for (const rawRow of mountains) {
    if (!rawRow || typeof rawRow !== 'object' || Array.isArray(rawRow)) return null
    const sid = positiveInteger((rawRow as ReferenceMountain).sid)
    if (sid == null) return null
    sidCounts.set(sid, (sidCounts.get(sid) ?? 0) + 1)

    if (rawRow.unnumbered) continue
    const slices = mountainSlices(rawRow)
    if (!slices.length) return null
    for (const slice of slices) {
      const row = parseMountain(slice)
      if (!row) return null
      parsedRows.push(row)
    }
  }

  if ([...sidCounts.values()].some((count) => count !== 1)) return null
  const orderedRows = parsedRows.sort((left, right) => left.sid - right.sid)
  const first = orderedRows.find((row) => row.sid === 1)
  if (!first) return null

  const intervals: ServerInterval[] = orderedRows.filter((row) => row.prefix === first.prefix)
  let previous: ServerInterval | null = null
  for (const interval of intervals) {
    if (previous && interval.start <= previous.end) return null
    previous = interval
  }

  // Supplemental coverage never participates in SID validation or establishes
  // a new origin. Ordinary mountain order and identities remain unchanged.
  for (const linked of getSpecialLinkedRanges(reference)) {
    const bid = serverId(linked.bid)!, eid = serverId(linked.eid)!
    if (bid.prefix === first.prefix) intervals.push({ prefix: bid.prefix, start: bid.sequence, end: eid.sequence })
  }
  intervals.sort((left, right) => left.start - right.start)

  const origin = first.start
  return {
    prefix: first.prefix,
    origin,
    sequenceKey: `server-order:${first.prefix}:${origin}`,
    intervals,
  }
}

function validRegionSize(value: unknown): number | null {
  const parsed = integer(value)
  return parsed != null && VALID_REGION_SIZES.has(parsed) ? parsed : null
}

function isCovered(start: number, end: number, intervals: readonly ServerInterval[]): boolean {
  let next = start
  for (const interval of intervals) {
    if (interval.end < next) continue
    if (interval.start > next) return false
    next = interval.end + 1
    if (next > end) return true
  }
  return false
}

function markerForRegion(
  region: CurrentRegionDefinition,
  index: ServerSequenceIndex | null,
): CurrentRegionDefinition['exportServerSequence'] | undefined {
  if (!index) return undefined

  const size = validRegionSize(region.size)
  const bid = serverId(region.bid)
  const eid = serverId(region.eid)
  if (
    size == null || bid == null || eid == null || Number(region.eid) < Number(region.bid)
    || bid.prefix !== index.prefix || eid.prefix !== index.prefix
    || eid.sequence < bid.sequence
    || eid.sequence - bid.sequence + 1 !== size
    || !isCovered(bid.sequence, eid.sequence, index.intervals)
  ) return undefined

  return {
    sequenceKey: index.sequenceKey,
    prefix: index.prefix,
    origin: index.origin,
    start: bid.sequence,
    end: eid.sequence,
  }
}

function cloneAndAnnotate(
  region: CurrentRegionDefinition,
  index: ServerSequenceIndex | null,
): CurrentRegionDefinition {
  const clone: CurrentRegionDefinition = {
    ...region,
    sourceRegionIds: [...region.sourceRegionIds],
    ...(region.unionIds ? { unionIds: [...region.unionIds] } : {}),
  }
  // Existing annotations are never trusted: every output is freshly derived
  // from the reference index, and rejected regions have no stale marker.
  delete clone.exportServerSequence
  const marker = markerForRegion(region, index)
  if (marker) clone.exportServerSequence = marker
  return clone
}

function synchroniseMap<Key>(
  source: ReadonlyMap<Key, CurrentRegionDefinition>,
  clonesByIdentity: Map<CurrentRegionDefinition, CurrentRegionDefinition>,
  index: ServerSequenceIndex | null,
): Map<Key, CurrentRegionDefinition> {
  const result = new Map<Key, CurrentRegionDefinition>()
  for (const [key, value] of source) {
    let clone = clonesByIdentity.get(value)
    if (!clone) {
      // Map values may be detached projections.  Clone and annotate their own
      // facts; never redirect them to a catalog region merely because ids match.
      clone = cloneAndAnnotate(value, index)
      clonesByIdentity.set(value, clone)
    }
    result.set(key, clone)
  }
  return result
}

/**
 * Attach trusted complete-index server slot coordinates to current ranges.
 * This is a pure projection: raw IDs remain unchanged, while catalog regions
 * and map values are cloned. State and diagnostics are retained by reference.
 */
export function annotateExportServerSequence(
  catalog: CurrentRegionCatalog,
  reference: MountainReference,
): CurrentRegionCatalog {
  const index = sequenceIndex(reference)
  const clonesByIdentity = new Map<CurrentRegionDefinition, CurrentRegionDefinition>()
  const regions = catalog.regions.map((region) => {
    const clone = cloneAndAnnotate(region, index)
    clonesByIdentity.set(region, clone)
    return clone
  })

  const result: CurrentRegionCatalog = {
    ...catalog,
    regions,
    currentBySourceId: synchroniseMap(catalog.currentBySourceId, clonesByIdentity, index),
  }
  if (catalog.currentByUnionId) {
    result.currentByUnionId = synchroniseMap(catalog.currentByUnionId, clonesByIdentity, index)
  }
  return result
}
