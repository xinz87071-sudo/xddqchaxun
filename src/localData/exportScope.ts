import type { CurrentRegionDefinition } from './types.ts'

export type DynamicExportScope = 'self' | 'current' | 'next'
export type ExportScope = DynamicExportScope | 'region32' | 'region64'

export interface ExportOption {
  scope: DynamicExportScope
  label: string
  size: number | null
}

export interface BuildExportOptionsOptions {
  /** A resolved routing-only guild may still offer its source-local export. */
  allowUnmappedSource?: boolean
}

function findCurrentRegionForSource(
  sourceRegionId: number,
  regions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition | undefined {
  // An exact current definition id is unambiguous even when the same source
  // id is shared by multiple definitions.  Source aliases are accepted only
  // when they identify one definition; callers that have a union-aware
  // current id should use that exact id.
  const exact = regions.find((region) => region.id === sourceRegionId)
  if (exact) return exact
  const matches = regions.filter((region) => region.sourceRegionIds.includes(sourceRegionId))
  return matches.length === 1 ? matches[0] : undefined
}

function targetSizeOf(scope: ExportScope, currentSize: number): number | null {
  if (scope === 'self' || scope === 'current') return null
  if (scope === 'next') return currentSize * 2
  return scope === 'region32' ? 32 : 64
}

function uniqueSourceRegionIds(regions: readonly CurrentRegionDefinition[]): number[] {
  const seen = new Set<number>()
  const result: number[] = []
  for (const region of regions) {
    for (const sourceRegionId of region.sourceRegionIds) {
      if (seen.has(sourceRegionId)) continue
      seen.add(sourceRegionId)
      result.push(sourceRegionId)
    }
  }
  return result
}

function resolveCurrentRegion(
  regionId: number,
  regions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition {
  const current = findCurrentRegionForSource(regionId, regions)
  if (!current) {
    const shared = regions.some((region) => region.sourceRegionIds.includes(regionId))
    throw new Error(shared
      ? `跨区 ${regionId} 对应多个当前范围，必须提供 union 归属`
      : `未找到跨区 ${regionId} 的范围定义`)
  }
  return current
}

type SequenceAwareCurrentRegion = CurrentRegionDefinition & {
  /** Optional canonical sequence identity supplied by the observed catalog. */
  sequenceKey?: string | null
  /** Natural sequence origin; it need not match a historical 32-merge boundary. */
  sequenceBaseServerId?: number | null
}

/**
 * Numbering supplied by the reference/source projection.  This is deliberately
 * kept separate from bid/eid: a source id (or a legacy current id) is not a
 * server number unless the trusted projection has explicitly put it here.
 */
type ExportNumbering = {
  sequenceKey: string
  start: number
  end: number
  unitSize: 1 | 4 | 8 | 16 | 32
}

type NumberingAwareCurrentRegion = CurrentRegionDefinition & {
  exportNumbering?: ExportNumbering | null
}

interface ValidServerRange {
  region: CurrentRegionDefinition
  bid: number
  eid: number
  size: number
  digitWidth: number
  sequenceKey: string | null
  sequenceBaseServerId: number | null
  sequenceMetadataKind: SequenceMetadataKind
}

type SequenceMetadataKind = 'none' | 'partial' | 'complete'

type ExportNumberingKind = 'none' | 'invalid' | 'complete'

interface ValidExportNumbering {
  region: CurrentRegionDefinition
  sequenceKey: string
  start: number
  end: number
  unitSize: 1 | 4 | 8 | 16 | 32
  slotCount: number
}

interface CanonicalNumberingOrigin {
  segmentStart: number
  unitSize: 1 | 4 | 8 | 16 | 32
}

interface IndexedServerRange {
  region: CurrentRegionDefinition
  sequenceKey: string
  prefix: string
  origin: number
  start: number
  end: number
  size: number
}

function serverOrdinal(value: unknown, prefix: string): number | null {
  if (value == null || (typeof value === 'string' && !value.trim())) return null
  const id = Number(value)
  if (!Number.isSafeInteger(id) || id <= 0) return null
  const text = String(id)
  if (![6, 7].includes(text.length) || !text.startsWith(prefix)) return null
  const ordinal = Number(text.slice(2))
  return Number.isSafeInteger(ordinal) && ordinal > 0 ? ordinal : null
}

export function indexedServerRange(region: CurrentRegionDefinition): IndexedServerRange | null {
  const metadata = region.exportServerSequence
  if (!metadata || typeof metadata !== 'object') return null
  const { prefix, origin, start, end, sequenceKey } = metadata
  if (
    typeof prefix !== 'string' || !/^[1-9]\d$/.test(prefix)
    || ![origin, start, end].every((value) => Number.isSafeInteger(value) && value > 0)
    || start < origin || end < start
    || sequenceKey !== `server-order:${prefix}:${origin}`
    || ![1, 4, 8, 16, 32].includes(region.size)
    || end - start + 1 !== region.size
    || serverOrdinal(region.bid, prefix) !== start
    || serverOrdinal(region.eid, prefix) !== end
    || Number(region.eid) < Number(region.bid)
  ) return null
  return { region, sequenceKey, prefix, origin, start, end, size: region.size }
}

function indexedServerKind(region: CurrentRegionDefinition): ExportNumberingKind {
  return region.exportServerSequence == null ? 'none' : indexedServerRange(region) ? 'complete' : 'invalid'
}

function indexedTargetWindow(
  targetSize: number,
  current: IndexedServerRange,
  rows: readonly IndexedServerRange[],
): { start: number; end: number } | null {
  const ordered = rows.filter((row) => row.sequenceKey === current.sequenceKey)
    .sort((left, right) => left.start - right.start || left.end - right.end)
  let anchor = current.origin
  if (targetSize <= 32) {
    const index = ordered.findIndex((row) => row.region === current.region)
    if (index < 0) return null
    let first = index
    let last = index
    while (first > 0 && ordered[first - 1].end + 1 === ordered[first].start) first -= 1
    while (last + 1 < ordered.length && ordered[last].end + 1 === ordered[last + 1].start) last += 1
    const anchors = ordered.slice(first, last + 1)
      .filter((row) => row.size >= targetSize && row.size % targetSize === 0)
    if (new Set(anchors.map((row) => row.start % targetSize)).size > 1) return null
    const previous = ordered.filter((row) => (
      row.start < current.start && row.size >= targetSize && row.size % targetSize === 0
    )).at(-1)
    anchor = anchors[0]?.start ?? previous?.start ?? anchor
  }
  const start = anchor + Math.floor((current.start - anchor) / targetSize) * targetSize
  const end = start + targetSize - 1
  return start >= current.origin && current.start >= start && current.end <= end ? { start, end } : null
}

/** Neither physical nor numbered resolution may hide evidence inside an index window. */
function hasConflictingIndexedWindowPeers(
  current: IndexedServerRange,
  window: { start: number; end: number },
  regions: readonly CurrentRegionDefinition[],
  selected?: ReadonlySet<CurrentRegionDefinition>,
): boolean {
  return regions.some((peer) => {
    const start = serverOrdinal(peer.bid, current.prefix)
    const end = serverOrdinal(peer.eid, current.prefix)
    // A known endpoint (or the declared extent of a one-sided range) is
    // conflict evidence, not permission to manufacture its missing bound.
    const size = [1, 4, 8, 16, 32].includes(peer.size) ? peer.size : 1
    let lower: number, upper: number
    if (start != null && end != null) {
      lower = Math.min(start, end)
      upper = Math.max(start, end)
    } else if (start != null) {
      lower = start
      upper = start + size - 1
    } else if (end != null) {
      lower = end - size + 1
      upper = end
    } else return false
    if (upper < window.start || lower > window.end) return false
    const proof = indexedServerRange(peer)
    return !proof || proof.sequenceKey !== current.sequenceKey || (selected != null && !selected.has(peer))
  })
}

/** Fixed index windows reserve missing slots; a later collected row never shifts the phase. */
function resolveIndexedRangeGroup(
  targetSize: number,
  current: CurrentRegionDefinition,
  regions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition[] | null {
  const currentRange = indexedServerRange(current)
  if (!currentRange) return null
  const rows = regions.map(indexedServerRange).filter((row): row is IndexedServerRange => row != null)
  const window = indexedTargetWindow(targetSize, currentRange, rows)
  if (!window) return null
  // A physical row overlapping this window cannot be borrowed without its
  // own matching index proof, even if its raw ID uses the other digit width.
  if (hasConflictingIndexedWindowPeers(currentRange, window, regions)) return null
  const selected = rows.filter((row) => (
    row.sequenceKey === currentRange.sequenceKey && row.end >= window.start && row.start <= window.end
  )).sort((left, right) => left.start - right.start || left.end - right.end || left.region.id - right.region.id)
  let cursor = window.start
  for (const row of selected) {
    if (row.start !== cursor || row.end > window.end) return null
    cursor = row.end + 1
  }
  if (cursor !== window.end + 1 || !selected.some((row) => row.region === current)) return null
  return selected.map((row) => row.region)
}

function resolvePhysicalExportGroup(
  targetSize: number,
  current: CurrentRegionDefinition,
  regions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition[] | null {
  return indexedServerKind(current) === 'none'
    ? resolveRangeOrderedGroup(targetSize, current, regions)
    : resolveIndexedRangeGroup(targetSize, current, regions)
}

function sequenceMetadata(region: CurrentRegionDefinition): {
  sequenceKey: string | null
  sequenceBaseServerId: number | null
} {
  const aware = region as SequenceAwareCurrentRegion
  const sequenceKey = typeof aware.sequenceKey === 'string' && aware.sequenceKey.trim()
    ? aware.sequenceKey.trim()
    : null
  const rawBase = aware.sequenceBaseServerId
  const sequenceBaseServerId = rawBase == null || String(rawBase).trim() === ''
    ? null
    : Number.isSafeInteger(Number(rawBase)) && Number(rawBase) > 0
      ? Number(rawBase)
      : null
  return { sequenceKey, sequenceBaseServerId }
}

function sequenceMetadataState(region: CurrentRegionDefinition): {
  sequenceKey: string | null
  sequenceBaseServerId: number | null
  kind: SequenceMetadataKind
} {
  const aware = region as SequenceAwareCurrentRegion
  const metadata = sequenceMetadata(region)
  const hasKey = typeof aware.sequenceKey === 'string' && aware.sequenceKey.trim().length > 0
  const hasBase = aware.sequenceBaseServerId != null
    && String(aware.sequenceBaseServerId).trim().length > 0
  const complete = metadata.sequenceKey != null && metadata.sequenceBaseServerId != null
  return {
    ...metadata,
    kind: complete ? 'complete' : hasKey || hasBase ? 'partial' : 'none',
  }
}

function exportNumberingRaw(region: CurrentRegionDefinition): unknown {
  return (region as NumberingAwareCurrentRegion).exportNumbering
}

function canonicalNumberingOrigin(sequenceKey: string): CanonicalNumberingOrigin | null {
  const match = /^reference-cross:(\d+):(1|4|8|16|32)$/.exec(sequenceKey)
  if (!match) return null
  const segmentStart = Number(match[1])
  const unitSize = Number(match[2])
  if (
    !Number.isSafeInteger(segmentStart)
    || segmentStart <= 0
    || !Number.isSafeInteger(unitSize)
  ) return null
  return {
    segmentStart,
    unitSize: unitSize as CanonicalNumberingOrigin['unitSize'],
  }
}

function exportNumberingKind(region: CurrentRegionDefinition): ExportNumberingKind {
  const raw = exportNumberingRaw(region)
  if (raw == null) return 'none'
  return validExportNumbering(region) ? 'complete' : 'invalid'
}

function validExportNumbering(region: CurrentRegionDefinition): ValidExportNumbering | null {
  const raw = exportNumberingRaw(region)
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  const sequenceKey = typeof value.sequenceKey === 'string' ? value.sequenceKey.trim() : ''
  const start = value.start
  const end = value.end
  const unitSize = value.unitSize
  const size = Number(region.size)
  if (
    !sequenceKey
    || typeof start !== 'number'
    || typeof end !== 'number'
    || !Number.isSafeInteger(start)
    || !Number.isSafeInteger(end)
    || start <= 0
    || end < start
    || typeof unitSize !== 'number'
    || !Number.isSafeInteger(unitSize)
    || !([1, 4, 8, 16, 32] as number[]).includes(unitSize)
    || !Number.isSafeInteger(size)
    || size <= 0
    || size > 32
  ) return null
  const canonicalOrigin = canonicalNumberingOrigin(sequenceKey)
  if (sequenceKey.startsWith('reference-cross:') && !canonicalOrigin) return null
  if (
    canonicalOrigin
    && (
      canonicalOrigin.unitSize !== unitSize
      || start < canonicalOrigin.segmentStart
    )
  ) return null
  const slotCount = end - start + 1
  if (
    !Number.isSafeInteger(slotCount)
    || slotCount <= 0
    || size % unitSize !== 0
    || slotCount * unitSize !== size
  ) return null
  return {
    region,
    sequenceKey,
    start,
    end,
    unitSize: unitSize as ValidExportNumbering['unitSize'],
    slotCount,
  }
}

function validServerRange(region: CurrentRegionDefinition): ValidServerRange | null {
  // Validate runtime data before coercion, including legacy string values.
  const rawBid: unknown = region.bid
  const rawEid: unknown = region.eid
  if (
    rawBid == null
    || rawEid == null
    || (typeof rawBid === 'string' && rawBid.trim() === '')
    || (typeof rawEid === 'string' && rawEid.trim() === '')
  ) return null
  const bid = Number(rawBid)
  const eid = Number(rawEid)
  const size = Number(region.size)
  if (
    !Number.isSafeInteger(bid)
    || !Number.isSafeInteger(eid)
    || bid <= 0
    || eid <= 0
    || eid < bid
    || !Number.isSafeInteger(size)
    || size <= 0
    || size > 32
    || eid - bid + 1 !== size
    || String(bid).length !== String(eid).length
  ) return null
  const metadata = sequenceMetadataState(region)
  return {
    region,
    bid,
    eid,
    size,
    digitWidth: String(bid).length,
    sequenceKey: metadata.sequenceKey,
    sequenceBaseServerId: metadata.sequenceBaseServerId,
    sequenceMetadataKind: metadata.kind,
  }
}

function incompleteGroupError(regionId: number, targetSize: number): Error {
  return new Error(`跨区 ${regionId} 所属分组尚未凑齐完整 ${targetSize} 合区`)
}

function hasConflictingCurrentBounds(
  current: CurrentRegionDefinition,
  regions: readonly CurrentRegionDefinition[],
): boolean {
  const currentRange = validServerRange(current)
  if (!currentRange) return false
  return regions.some((region) => {
    if (region === current) return false
    const other = validServerRange(region)
    if (!other || other.digitWidth !== currentRange.digitWidth) return false
    if (
      currentRange.sequenceKey
      && other.sequenceKey
      && currentRange.sequenceKey !== other.sequenceKey
    ) return false
    return currentRange.bid <= other.eid && other.bid <= currentRange.eid
  })
}

function serverRangesOverlap(left: ValidServerRange, right: ValidServerRange): boolean {
  if (left.digitWidth !== right.digitWidth) return false
  if (left.sequenceKey && right.sequenceKey && left.sequenceKey !== right.sequenceKey) return false
  return left.bid <= right.eid && right.bid <= left.eid
}

function hasConflictingServerRanges(ranges: readonly ValidServerRange[]): boolean {
  for (let leftIndex = 0; leftIndex < ranges.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < ranges.length; rightIndex += 1) {
      if (serverRangesOverlap(ranges[leftIndex], ranges[rightIndex])) return true
    }
  }
  return false
}

/**
 * Prefer the real server topology whenever the current definition has a
 * legal range.  Only contiguous ranges in the same server-numbering family
 * participate; rows without bounds are deliberately ignored rather than
 * shifting the cumulative offset.  A missing/gapped neighbour therefore
 * remains an unavailable export instead of being silently bridged.
 */
function resolveRangeOrderedGroup(
  targetSize: number,
  current: CurrentRegionDefinition,
  regions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition[] | null {
  const ranges = regions
    .map(validServerRange)
    .filter((range): range is ValidServerRange => range != null)
    .sort((left, right) => (
      left.bid - right.bid
      || left.eid - right.eid
      || left.region.sortOrder - right.region.sortOrder
      || left.region.id - right.region.id
    ))
  if (hasConflictingServerRanges(ranges)) return null
  const currentRange = ranges.find((range) => range.region === current)
  if (!currentRange) return null

  if (currentRange.sequenceMetadataKind === 'partial') return null
  if (currentRange.sequenceMetadataKind === 'complete') {
    if (!currentRange.sequenceKey || currentRange.sequenceBaseServerId == null) return null
    // Canonical metadata is authoritative for the current row.  Filter to its
    // own sequence before considering numeric adjacency, so two independent
    // sequences that happen to touch at a server-id boundary cannot poison
    // each other's otherwise-complete target group.
    return resolveMetadataOrderedGroup(targetSize, currentRange, ranges, {
      sequenceKey: currentRange.sequenceKey,
      sequenceBaseServerId: currentRange.sequenceBaseServerId,
    })
  }

  // The legacy path is only for an unannotated current row.  Its component
  // ends at a gap, overlap, or sequence-family boundary and is intentionally
  // based on server ranges, not catalog sort_order/min_sid.  Without
  // sequence metadata, numeric continuity is the only safe evidence; in
  // particular, do not split a real sequence at a 3119 -> 3120 boundary.
  const component: ValidServerRange[] = [currentRange]
  let cursor = ranges.indexOf(currentRange) - 1
  while (cursor >= 0) {
    const next = ranges[cursor]
    const first = component[0]
    if (
      next.digitWidth !== first.digitWidth
      || next.eid + 1 !== first.bid
    ) break
    component.unshift(next)
    cursor -= 1
  }
  cursor = ranges.indexOf(currentRange) + 1
  while (cursor < ranges.length) {
    const previous = component.at(-1)!
    const next = ranges[cursor]
    if (
      next.digitWidth !== previous.digitWidth
      || next.bid !== previous.eid + 1
    ) break
    component.push(next)
    cursor += 1
  }

  // An unannotated row must not borrow any canonical or partial metadata from
  // the physical component.  This keeps missing-sequence rows such as 425
  // from silently joining a known sequence while still allowing the existing
  // all-legacy compatibility path below.
  const metadataKinds = new Set(component.map((range) => range.sequenceMetadataKind))
  if (metadataKinds.has('partial') || metadataKinds.has('complete')) return null

  if (targetSize <= 32) {
    const anchors = component.filter((range) => (
      range.size >= targetSize
      && range.size % targetSize === 0
    ))
    if (anchors.length) return resolveAnchoredGroup(targetSize, currentRange, component)
  }

  const spans: Array<{ range: ValidServerRange; start: number; end: number }> = []
  let offset = 0
  for (const range of component) {
    spans.push({ range, start: offset, end: offset + range.size })
    offset += range.size
  }
  const currentSpan = spans.find((span) => span.range.region === current)
  if (!currentSpan) return null
  const groupStart = Math.floor(currentSpan.start / targetSize) * targetSize
  const groupEnd = groupStart + targetSize
  if (currentSpan.end > groupEnd) return null
  const selected = spans.filter((span) => span.start >= groupStart && span.end <= groupEnd)
  if (
    !selected.length
    || selected[0].start !== groupStart
    || selected[selected.length - 1].end !== groupEnd
  ) return null
  return selected.map((span) => span.range.region)
}

function resolveAnchoredGroup(
  targetSize: number,
  current: ValidServerRange,
  ranges: readonly ValidServerRange[],
  minimumGroupStart?: number,
): CurrentRegionDefinition[] | null {
  if (targetSize > 32) return null
  const anchors = ranges.filter((range) => (
    range.size >= targetSize
    && range.size % targetSize === 0
  ))
  if (!anchors.length) return null
  const phases = new Set(anchors.map((range) => range.bid % targetSize))
  if (phases.size !== 1) return null
  const anchor = anchors[0]
  const groupStart = anchor.bid + Math.floor((current.bid - anchor.bid) / targetSize) * targetSize
  if (minimumGroupStart != null && groupStart < minimumGroupStart) return null
  const groupEnd = groupStart + targetSize
  if (current.bid < groupStart || current.eid >= groupEnd) return null
  const selected = ranges.filter((range) => range.bid >= groupStart && range.eid < groupEnd)
  if (!selected.length) return null
  let expected = groupStart
  for (const range of selected) {
    if (range.bid !== expected) return null
    expected = range.eid + 1
  }
  if (expected !== groupEnd) return null
  return selected.map((range) => range.region)
}

function resolveSingleAnchoredRangeGroup(
  targetSize: number,
  current: ValidServerRange,
  ranges: readonly ValidServerRange[],
  anchor: ValidServerRange,
  minimumGroupStart?: number,
): CurrentRegionDefinition[] | null {
  if (targetSize > 32) return null
  const groupStart = anchor.bid + Math.floor((current.bid - anchor.bid) / targetSize) * targetSize
  if (minimumGroupStart != null && groupStart < minimumGroupStart) return null
  const groupEnd = groupStart + targetSize
  if (current.bid < groupStart || current.eid >= groupEnd) return null
  const selected = ranges
    .filter((range) => range.bid >= groupStart && range.eid < groupEnd)
    .sort((left, right) => left.bid - right.bid || left.eid - right.eid || left.region.id - right.region.id)
  if (!selected.length) return null
  let expected = groupStart
  for (const range of selected) {
    if (range.bid !== expected) return null
    expected = range.eid + 1
  }
  if (expected !== groupEnd) return null
  return selected.map((range) => range.region)
}

function contiguousRangeComponent(
  current: ValidServerRange,
  ranges: readonly ValidServerRange[],
): ValidServerRange[] {
  const ordered = [...ranges].sort((left, right) => (
    left.bid - right.bid
    || left.eid - right.eid
    || left.region.sortOrder - right.region.sortOrder
    || left.region.id - right.region.id
  ))
  const currentIndex = ordered.findIndex((range) => range.region === current.region)
  if (currentIndex < 0) return []
  let first = currentIndex
  while (
    first > 0
    && ordered[first - 1].digitWidth === ordered[first].digitWidth
    && ordered[first - 1].eid + 1 === ordered[first].bid
  ) first -= 1
  let last = currentIndex
  while (
    last + 1 < ordered.length
    && ordered[last].digitWidth === ordered[last + 1].digitWidth
    && ordered[last].eid + 1 === ordered[last + 1].bid
  ) last += 1
  return ordered.slice(first, last + 1)
}

function resolveMetadataOrderedGroup(
  targetSize: number,
  current: ValidServerRange,
  ranges: readonly ValidServerRange[],
  metadata: { sequenceKey: string; sequenceBaseServerId: number },
): CurrentRegionDefinition[] | null {
  const sequenceRanges = ranges
    .filter((range) => (
      range.sequenceKey === metadata.sequenceKey
      && range.sequenceBaseServerId === metadata.sequenceBaseServerId
      && range.digitWidth === String(metadata.sequenceBaseServerId).length
    ))
    .sort((left, right) => left.bid - right.bid || left.eid - right.eid || left.region.id - right.region.id)
  if (!sequenceRanges.some((range) => range.region === current.region)) return null

  // Anchor phases are local to the physical contiguous component.  A far-away
  // range in the same metadata sequence may belong to a later epoch; allowing
  // it into the global phase set would reject an otherwise continuous local
  // 4->8/8->16 export (or, worse, re-phase a component after a gap).
  const localComponent = contiguousRangeComponent(current, sequenceRanges)

  const relativeStart = current.bid - metadata.sequenceBaseServerId
  if (relativeStart < 0) return null
  const groupStart = metadata.sequenceBaseServerId
    + Math.floor(relativeStart / targetSize) * targetSize
  if (targetSize <= 32) {
    // A legal existing range at this or a larger tier fixes the phase for a
    // smaller target.  Do not use a 32-range to infer 64 parity: 64 is only a
    // report aggregation and has no current-game tier anchor.
    const anchored = resolveAnchoredGroup(
      targetSize,
      current,
      localComponent,
      metadata.sequenceBaseServerId,
    )
    if (anchored) return anchored
    if (localComponent.some((range) => (
      range.size >= targetSize
      && range.size % targetSize === 0
    ))) return null

    // If the current physical component starts after a gap and has no local
    // target/larger anchor, retain the newest prior anchor's phase.  Do not
    // derive a fresh phase from the first visible row after the gap.
    const priorAnchor = sequenceRanges
      .filter((range) => (
        range.bid < current.bid
        && range.size >= targetSize
        && range.size % targetSize === 0
      ))
      .at(-1)
    if (priorAnchor) {
      return resolveSingleAnchoredRangeGroup(
        targetSize,
        current,
        sequenceRanges,
        priorAnchor,
        metadata.sequenceBaseServerId,
      )
    }
  }
  const groupEnd = groupStart + targetSize
  if (current.bid < groupStart || current.eid >= groupEnd) return null

  const selected = sequenceRanges
    .filter((range) => range.bid >= groupStart && range.eid < groupEnd)
  if (!selected.length) return null
  let cursor = groupStart
  for (const range of selected) {
    if (range.bid !== cursor) return null
    cursor = range.eid + 1
  }
  if (cursor !== groupEnd) return null
  return selected.map((range) => range.region)
}

function hasAnyServerBound(region: CurrentRegionDefinition): boolean {
  const bid: unknown = region.bid
  const eid: unknown = region.eid
  return (
    (bid != null && !(typeof bid === 'string' && bid.trim() === ''))
    || (eid != null && !(typeof eid === 'string' && eid.trim() === ''))
  )
}

function hasPartialServerBounds(region: CurrentRegionDefinition): boolean {
  const bid: unknown = region.bid
  const eid: unknown = region.eid
  const bidPresent = bid != null && !(typeof bid === 'string' && bid.trim() === '')
  const eidPresent = eid != null && !(typeof eid === 'string' && eid.trim() === '')
  return bidPresent !== eidPresent
}

function sameNumberingSlot(left: ValidExportNumbering, right: ValidExportNumbering): boolean {
  return (
    left.sequenceKey === right.sequenceKey
    && left.unitSize === right.unitSize
    && left.end + 1 === right.start
  )
}

function contiguousNumberingComponent(
  current: ValidExportNumbering,
  rows: readonly ValidExportNumbering[],
): ValidExportNumbering[] {
  const ordered = [...rows].sort((left, right) => (
    left.start - right.start
    || left.end - right.end
    || left.region.sortOrder - right.region.sortOrder
    || left.region.id - right.region.id
  ))
  const currentIndex = ordered.findIndex((row) => row.region === current.region)
  if (currentIndex < 0) return []
  let first = currentIndex
  while (first > 0 && sameNumberingSlot(ordered[first - 1], ordered[first])) first -= 1
  let last = currentIndex
  while (last + 1 < ordered.length && sameNumberingSlot(ordered[last], ordered[last + 1])) last += 1
  return ordered.slice(first, last + 1)
}

function numberingAnchorForTarget(
  row: ValidExportNumbering,
  targetSize: number,
  allRows: readonly ValidExportNumbering[],
): { anchor: ValidExportNumbering | null; phaseConflict: boolean; naturalBase: number } {
  const targetSlots = targetSize / row.unitSize
  const sequenceRows = allRows
    .filter((candidate) => (
      candidate.sequenceKey === row.sequenceKey
      && candidate.unitSize === row.unitSize
    ))
    .sort((left, right) => (
      left.start - right.start
      || left.end - right.end
      || left.region.sortOrder - right.region.sortOrder
      || left.region.id - right.region.id
    ))
  const origin = canonicalNumberingOrigin(row.sequenceKey)
  const naturalBase = origin?.segmentStart ?? sequenceRows[0]?.start ?? row.start
  const component = contiguousNumberingComponent(row, sequenceRows)
  const anchors = component.filter((candidate) => (
    targetSize <= 32
    && candidate.region.size >= targetSize
    && candidate.region.size % targetSize === 0
    // Canonical reference numbering is a source projection, not a physical
    // merge history.  A null-bound size-32 row can be a legacy fold inferred
    // from source rows, so it must not establish a new physical phase.
    && (!origin || validServerRange(candidate.region) != null)
  ))
  const phases = new Set(anchors.map((candidate) => candidate.start % targetSlots))
  if (phases.size > 1) return { anchor: null, phaseConflict: true, naturalBase }
  if (anchors.length) {
    const anchor = anchors
      .filter((candidate) => candidate.start <= row.start)
      .at(-1)
      ?? anchors[0]
    return { anchor, phaseConflict: false, naturalBase }
  }

  // A gap starts a new epoch only when a later valid target/larger anchor is
  // present.  Until then, retain the most recent prior phase; in particular,
  // the first row after a missing source slot must not become a new origin.
  const priorAnchors = sequenceRows.filter((candidate) => (
    targetSize <= 32
    && candidate.start < row.start
    && candidate.region.size >= targetSize
    && candidate.region.size % targetSize === 0
    && (!origin || validServerRange(candidate.region) != null)
  ))
  return {
    anchor: priorAnchors.at(-1) ?? null,
    phaseConflict: false,
    naturalBase,
  }
}

function validateNumberedGroupBoundaries(
  selected: readonly ValidExportNumbering[],
  allRegions: readonly CurrentRegionDefinition[],
): boolean {
  if (!selected.some((row) => row.region.bid == null && row.region.eid == null)) return false

  // Numbered fallback never repairs malformed legacy metadata.  A one-sided
  // bound is not equivalent to the explicitly supported (null, null) row.
  for (const row of selected) {
    if (hasPartialServerBounds(row.region)) return false
    if (hasAnyServerBound(row.region) && !validServerRange(row.region)) return false
    if (sequenceMetadataState(row.region).kind === 'partial') return false
  }

  const selectedSet = new Set(selected.map((row) => row.region))
  const sourceOwners = new Map<number, CurrentRegionDefinition>()
  for (const row of selected) {
    if (!row.region.sourceRegionIds.length) return false
    for (const sourceRegionId of row.region.sourceRegionIds) {
      const owner = sourceOwners.get(sourceRegionId)
      if (owner && owner !== row.region) return false
      sourceOwners.set(sourceRegionId, row.region)
    }
  }
  const ordered = [...selected].sort((left, right) => (
    left.start - right.start
    || left.end - right.end
    || left.region.sortOrder - right.region.sortOrder
    || left.region.id - right.region.id
  ))
  const ranges = ordered
    .map((row) => ({ numbered: row, range: validServerRange(row.region) }))
    .filter((row): row is { numbered: ValidExportNumbering; range: ValidServerRange } => row.range != null)

  const explicitSequences = new Set(
    ranges
      .map(({ range }) => range.sequenceKey)
      .filter((key): key is string => key != null),
  )
  if (explicitSequences.size > 1) return false

  // Trusted number slots must not hide a contradictory legal server range.
  // When a null row lies between two legal rows, its declared size is the
  // exact amount of physical span that the missing bounds are allowed to
  // cover; any other gap/overlap remains a hard rejection.
  for (let index = 0; index < ordered.length; index += 1) {
    const previousRange = validServerRange(ordered[index].region)
    if (!previousRange) continue
    let unknownSize = 0
    for (let nextIndex = index + 1; nextIndex < ordered.length; nextIndex += 1) {
      const current = ordered[nextIndex]
      const currentRange = validServerRange(current.region)
      if (!currentRange) {
        unknownSize += current.region.size
        continue
      }
      if (
        previousRange.sequenceKey
        && currentRange.sequenceKey
        && previousRange.sequenceKey !== currentRange.sequenceKey
      ) return false
      if (currentRange.bid - previousRange.eid - 1 !== unknownSize) return false
      break
    }
  }

  // A duplicate/overlapping legal range must remain a hard conflict even if
  // one of its rows is not selected by the numbering interval.
  for (const row of ranges) {
    for (const otherRegion of allRegions) {
      if (otherRegion === row.range.region || selectedSet.has(otherRegion)) continue
      const other = validServerRange(otherRegion)
      if (!other || other.digitWidth !== row.range.digitWidth) continue
      if (
        row.range.sequenceKey
        && other.sequenceKey
        && row.range.sequenceKey !== other.sequenceKey
      ) continue
      if (row.range.bid <= other.eid && other.bid <= row.range.eid) return false
    }
  }
  return true
}

function sameRegionSet(
  left: readonly CurrentRegionDefinition[],
  right: readonly CurrentRegionDefinition[],
): boolean {
  if (left.length !== right.length) return false
  const leftSet = new Set(left)
  const rightSet = new Set(right)
  if (leftSet.size !== rightSet.size) return false
  return [...leftSet].every((region) => rightSet.has(region))
}

function resolveNumberedExportGroup(
  targetSize: number,
  current: CurrentRegionDefinition,
  regions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition[] | null {
  const currentNumbering = validExportNumbering(current)
  if (!currentNumbering || targetSize % currentNumbering.unitSize !== 0) return null
  const numberingRows = regions
    .map(validExportNumbering)
    .filter((row): row is ValidExportNumbering => row != null)
  const sequenceRows = numberingRows.filter((row) => (
    row.sequenceKey === currentNumbering.sequenceKey
    && row.unitSize === currentNumbering.unitSize
  ))
  if (!sequenceRows.some((row) => row.region === current)) return null

  const targetSlots = targetSize / currentNumbering.unitSize
  if (!Number.isSafeInteger(targetSlots) || targetSlots <= 0) return null
  const phase = numberingAnchorForTarget(currentNumbering, targetSize, sequenceRows)
  if (phase.phaseConflict) return null
  const anchorStart = phase.anchor?.start ?? phase.naturalBase
  const groupStart = anchorStart
    + Math.floor((currentNumbering.start - anchorStart) / targetSlots) * targetSlots
  const groupEnd = groupStart + targetSlots - 1
  if (currentNumbering.start < groupStart || currentNumbering.end > groupEnd) return null

  const selected = sequenceRows
    .filter((row) => row.start >= groupStart && row.end <= groupEnd)
    .sort((left, right) => (
      left.start - right.start
      || left.end - right.end
      || left.region.sortOrder - right.region.sortOrder
      || left.region.id - right.region.id
    ))
  if (!selected.length) return null
  let cursor = groupStart
  for (const row of selected) {
    if (row.start !== cursor) return null
    cursor = row.end + 1
  }
  if (cursor !== groupEnd + 1) return null
  if (!validateNumberedGroupBoundaries(selected, regions)) return null
  const proposed = selected.map((row) => row.region)
  const proposedSet = new Set(proposed)
  const allIndexed = regions.map(indexedServerRange).filter((row): row is IndexedServerRange => row != null)
  // Numbering is a fallback only.  Do not let a null-bound edge claim a peer
  // that already has a complete physical range under a different group.  The
  // physical resolver is deliberately called directly (not recursively through
  // resolveOrderedGroup) so this check cannot create a numbering cycle.
  for (const peer of proposed) {
    if (indexedServerKind(peer) === 'invalid') return null
    const indexed = indexedServerRange(peer)
    if (indexed) {
      const window = indexedTargetWindow(targetSize, indexed, allIndexed)
      const peerNumbering = validExportNumbering(peer)
      if (!window || !peerNumbering) return null
      const impliedStart = indexed.start - (peerNumbering.start - selected[0].start) * peerNumbering.unitSize
      if (impliedStart !== window.start || impliedStart + targetSize - 1 !== window.end) return null
      if (hasConflictingIndexedWindowPeers(indexed, window, regions, proposedSet)) return null
    }
    const physical = resolvePhysicalExportGroup(targetSize, peer, regions)
    if (physical && !sameRegionSet(physical, proposed)) return null
  }
  return proposed
}

function resolveOrderedGroup(
  targetSize: number,
  current: CurrentRegionDefinition,
  regions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition[] {
  const hasValidServerRange = regions.some((region) => validServerRange(region) != null)
  const hasExportNumbering = regions.some((region) => exportNumberingKind(region) !== 'none')
  const hasIndexedServerRange = regions.some((region) => indexedServerKind(region) !== 'none')
  if (indexedServerKind(current) === 'invalid') throw incompleteGroupError(current.id, targetSize)
  const rangeSelected = resolvePhysicalExportGroup(targetSize, current, regions)
  if (rangeSelected) return rangeSelected

  // A trusted source/reference numbering is the only permitted bridge for a
  // null-bound current definition.  It is intentionally attempted after the
  // real bid/eid path, so a complete server-range result always wins.
  if (exportNumberingKind(current) !== 'none') {
    const numberedSelected = resolveNumberedExportGroup(targetSize, current, regions)
    if (numberedSelected) return numberedSelected
    throw incompleteGroupError(current.id, targetSize)
  }

  // Do not let an unrelated legal range globally force a null-bound current
  // card into the strict range path, but also do not fall back to compressed
  // sort_order while any real range evidence is present.  The old cumulative
  // behaviour remains available only for the fully legacy all-null catalog.
  if (hasValidServerRange || hasExportNumbering || hasIndexedServerRange) throw incompleteGroupError(current.id, targetSize)

  const ordered = [...regions]
    .sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id)
  const spans: Array<{
    region: CurrentRegionDefinition
    start: number
    end: number
  }> = []
  let offset = 0
  for (const region of ordered) {
    const size = region.size
    if (!Number.isInteger(size) || size <= 0 || size > 32) {
      throw new Error(`跨区 ${region.id} 的合区数无效，无法计算导出范围`)
    }
    spans.push({ region, start: offset, end: offset + size })
    offset += size
  }

  const currentSpan = spans.find((span) => span.region === current)
  if (!currentSpan) throw new Error(`未找到跨区 ${current.id} 的范围定义`)
  const groupStart = Math.floor(currentSpan.start / targetSize) * targetSize
  const groupEnd = groupStart + targetSize
  if (currentSpan.end > groupEnd) {
    throw new Error(`跨区 ${current.id} 跨越了固定 ${targetSize} 合区边界，无法导出`)
  }

  const selected = spans.filter((span) => span.start >= groupStart && span.end <= groupEnd)
  if (
    !selected.length
    || selected[0].start !== groupStart
    || selected[selected.length - 1].end !== groupEnd
  ) {
    throw incompleteGroupError(current.id, targetSize)
  }
  return selected.map((span) => span.region)
}

export function buildExportOptions(
  sourceRegionId: number,
  regions: readonly CurrentRegionDefinition[],
  options: BuildExportOptionsOptions = {},
): ExportOption[] {
  const exportOptions: ExportOption[] = [{ scope: 'self', label: '导出本盟', size: null }]
  const current = findCurrentRegionForSource(sourceRegionId, regions)
  // Routing-only source ids are intentionally absent from the display
  // catalog. The guild detail and self export remain valid, while merged
  // ranges must stay unavailable until the source has an explicit display
  // mapping. Never reinsert collection windows into the display topology.
  if (!current) {
    if (options.allowUnmappedSource) return exportOptions
    throw new Error(`未找到跨区 ${sourceRegionId} 的范围定义`)
  }
  // Conflicting historical/current boundary claims remain available to the
  // catalog audit, but must not be offered as a definite merged export.
  if (current.size <= 1 || hasConflictingCurrentBounds(current, regions)) return exportOptions
  return [
    ...exportOptions,
    { scope: 'current', label: `${current.size} 合区`, size: current.size },
    { scope: 'next', label: `${current.size * 2} 合区`, size: current.size * 2 },
  ]
}

export function exportScopeLabel(
  scope: ExportScope,
  sourceRegionId: number,
  regions: readonly CurrentRegionDefinition[],
): string {
  if (scope === 'self') return '本盟'
  const current = resolveCurrentRegion(sourceRegionId, regions)
  const targetSize = scope === 'current'
    ? current.size
    : targetSizeOf(scope, current.size)
  return `${targetSize} 合区`
}

export function resolveExportRegionIds(
  scope: ExportScope,
  sourceRegionId: number,
  regions: readonly CurrentRegionDefinition[],
): number[] {
  if (scope === 'self') return [sourceRegionId]
  const selected = resolveExportRegions(scope, sourceRegionId, regions)
  return uniqueSourceRegionIds(selected)
}

/**
 * Resolve the actual current definitions selected by an export scope.  This
 * is the non-lossy API for callers that must keep two definitions sharing a
 * legacy source id (for example two real four-merges under source 900)
 * separate.  `self` intentionally returns no current range: self export must
 * continue to load the real source row and crop by unionId in the caller.
 */
export function resolveExportRegions(
  scope: ExportScope,
  regionId: number,
  regions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition[] {
  if (scope === 'self') return []
  const current = resolveCurrentRegion(regionId, regions)
  if (hasConflictingCurrentBounds(current, regions)) {
    throw new Error(`跨区 ${regionId} 的当前范围存在冲突，合区导出暂不可用`)
  }
  if (scope === 'current') return [current]

  const targetSize = targetSizeOf(scope, current.size)
  if (targetSize == null || current.size <= 0 || targetSize > 64) {
    throw new Error(`跨区 ${regionId} 的合区数无效，无法计算导出范围`)
  }
  if (scope === 'next' && current.size <= 1) {
    throw new Error(`跨区 ${regionId} 尚未合区，只能导出本盟`)
  }
  if (targetSize === current.size) return [current]
  return resolveOrderedGroup(targetSize, current, regions)
}
