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
  /** First server id of the real sequence, used for fixed export alignment. */
  sequenceBaseServerId?: number | null
}

interface ValidServerRange {
  region: CurrentRegionDefinition
  bid: number
  eid: number
  size: number
  digitWidth: number
  sequenceKey: string | null
  sequenceBaseServerId: number | null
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

function validServerRange(region: CurrentRegionDefinition): ValidServerRange | null {
  const bid = Number(region.bid)
  const eid = Number(region.eid)
  const size = Number(region.size)
  if (
    !Number.isSafeInteger(bid)
    || !Number.isSafeInteger(eid)
    || eid < bid
    || !Number.isSafeInteger(size)
    || size <= 0
    || size > 32
    || eid - bid + 1 !== size
    || String(bid).length !== String(eid).length
  ) return null
  const metadata = sequenceMetadata(region)
  return {
    region,
    bid,
    eid,
    size,
    digitWidth: String(bid).length,
    sequenceKey: metadata.sequenceKey,
    sequenceBaseServerId: metadata.sequenceBaseServerId,
  }
}

function incompleteGroupError(regionId: number, targetSize: number): Error {
  return new Error(`跨区 ${regionId} 所属分组尚未凑齐完整 ${targetSize} 合区`)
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
  const currentRange = ranges.find((range) => range.region === current)
  if (!currentRange) return null

  const currentMetadata = sequenceMetadata(current)
  const currentSequenceKey = currentMetadata.sequenceKey
  const currentSequenceBaseServerId = currentMetadata.sequenceBaseServerId
  if (currentSequenceKey && currentSequenceBaseServerId != null) {
    return resolveMetadataOrderedGroup(targetSize, currentRange, ranges, {
      sequenceKey: currentSequenceKey,
      sequenceBaseServerId: currentSequenceBaseServerId,
    })
  }

  // A component ends at a gap, overlap, or sequence-family boundary.  This
  // legacy path is intentionally based on server ranges, not catalog
  // sort_order/min_sid.  Without sequence metadata, numeric continuity is
  // the only safe evidence; in particular, do not split a real sequence at a
  // 3119 -> 3120 numeric-prefix boundary.
  const component: ValidServerRange[] = [currentRange]
  let cursor = ranges.indexOf(currentRange) - 1
  while (cursor >= 0) {
    const next = ranges[cursor]
    const first = component[0]
    if (next.digitWidth !== first.digitWidth || next.eid + 1 !== first.bid) break
    component.unshift(next)
    cursor -= 1
  }
  cursor = ranges.indexOf(currentRange) + 1
  while (cursor < ranges.length) {
    const previous = component.at(-1)!
    const next = ranges[cursor]
    if (next.digitWidth !== previous.digitWidth || next.bid !== previous.eid + 1) break
    component.push(next)
    cursor += 1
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

  const relativeStart = current.bid - metadata.sequenceBaseServerId
  if (relativeStart < 0) return null
  const groupStart = metadata.sequenceBaseServerId
    + Math.floor(relativeStart / targetSize) * targetSize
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

function resolveOrderedGroup(
  targetSize: number,
  current: CurrentRegionDefinition,
  regions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition[] {
  const hasValidServerRange = regions.some((region) => validServerRange(region) != null)
  if (hasValidServerRange) {
    const rangeSelected = resolveRangeOrderedGroup(targetSize, current, regions)
    if (!rangeSelected) throw incompleteGroupError(current.id, targetSize)
    return rangeSelected
  }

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
  if (current.size <= 1) return exportOptions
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
