import type { RegionRow } from './types.ts'

export type DynamicExportScope = 'self' | 'current' | 'next'
export type ExportScope = DynamicExportScope | 'region32' | 'region64'

export interface ExportOption {
  scope: DynamicExportScope
  label: string
  size: number | null
}

function readBoundary(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function rangeOf(region: RegionRow) {
  const bid = readBoundary(region.bid ?? region.min_sid)
  const eid = readBoundary(region.eid ?? region.max_sid)
  const declaredSize = readBoundary(region.size)
  return {
    bid,
    eid,
    size: declaredSize ?? (bid != null && eid != null ? eid - bid + 1 : 0),
  }
}

function orderOf(region: RegionRow): number | null {
  return readBoundary(region.sort_order)
}

function resolveOrderedGroup(
  targetSize: number,
  current: RegionRow,
  regions: RegionRow[],
): number[] | null {
  if (orderOf(current) == null) return null

  const ordered = regions
    .filter((region) => orderOf(region) != null)
    .sort((left, right) => (orderOf(left) || 0) - (orderOf(right) || 0))
  const spans: Array<{ region: RegionRow; start: number; end: number }> = []
  let offset = 0
  for (const region of ordered) {
    const size = rangeOf(region).size
    if (!Number.isInteger(size) || size <= 0) {
      throw new Error(`跨区 ${region.id} 的合区数无效，无法计算导出范围`)
    }
    spans.push({ region, start: offset, end: offset + size })
    offset += size
  }

  const currentSpan = spans.find((span) => span.region.id === current.id)
  if (!currentSpan) return null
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
    throw new Error(`跨区 ${current.id} 所属分组尚未凑齐完整 ${targetSize} 合区`)
  }
  return selected.map((span) => span.region.id)
}

function targetSizeOf(scope: ExportScope, currentSize: number): number | null {
  if (scope === 'self' || scope === 'current') return null
  if (scope === 'next') return currentSize * 2
  return scope === 'region32' ? 32 : 64
}

export function buildExportOptions(
  currentRegionId: number,
  regions: RegionRow[],
): ExportOption[] {
  const current = regions.find((region) => region.id === currentRegionId)
  const currentSize = current ? rangeOf(current).size : 0
  const options: ExportOption[] = [{ scope: 'self', label: '导出本盟', size: null }]
  if (!Number.isInteger(currentSize) || currentSize <= 1) return options
  return [
    ...options,
    { scope: 'current', label: `${currentSize} 合区`, size: currentSize },
    { scope: 'next', label: `${currentSize * 2} 合区`, size: currentSize * 2 },
  ]
}

export function exportScopeLabel(scope: ExportScope, current: RegionRow): string {
  if (scope === 'self') return '本盟'
  const currentSize = rangeOf(current).size
  const targetSize = scope === 'current' ? currentSize : targetSizeOf(scope, currentSize)
  return `${targetSize} 合区`
}

export function resolveExportRegionIds(
  scope: ExportScope,
  currentRegionId: number,
  regions: RegionRow[],
): number[] {
  const current = regions.find((region) => region.id === currentRegionId)
  if (!current) throw new Error(`未找到跨区 ${currentRegionId} 的范围定义`)
  if (scope === 'self') return [current.id]

  const currentRange = rangeOf(current)
  if (scope === 'current') {
    if (currentRange.size <= 1) throw new Error(`跨区 ${currentRegionId} 尚未合区，只能导出本盟`)
    return [current.id]
  }

  const targetSize = targetSizeOf(scope, currentRange.size)
  if (targetSize == null || currentRange.size <= 0) {
    throw new Error(`跨区 ${currentRegionId} 的合区数无效，无法计算导出范围`)
  }
  if (scope === 'next' && currentRange.size <= 1) {
    throw new Error(`跨区 ${currentRegionId} 尚未合区，只能导出本盟`)
  }

  const orderedGroup = resolveOrderedGroup(targetSize, current, regions)
  if (orderedGroup) return orderedGroup

  if (targetSize === currentRange.size) return [current.id]
  if (targetSize !== 64 || currentRange.size !== 32) {
    throw new Error(`跨区 ${currentRegionId} 所属分组尚未凑齐完整 ${targetSize} 合区`)
  }

  if (currentRange.bid == null || currentRange.eid == null) {
    throw new Error(`跨区 ${currentRegionId} 缺少山头范围，无法组成连续 64 合区`)
  }
  const currentBid = currentRange.bid
  const currentEid = currentRange.eid

  const adjacent = regions
    .filter((region) => region.id !== current.id)
    .filter((region) => {
      const range = rangeOf(region)
      return range.size === 32
        && range.bid != null
        && range.eid != null
        && (range.eid + 1 === currentBid || currentEid + 1 === range.bid)
    })
    .sort((left, right) => (rangeOf(left).bid || 0) - (rangeOf(right).bid || 0))

  if (adjacent.length !== 1) {
    throw new Error(`跨区 ${currentRegionId} 无法组成连续 64 合区：缺少相邻完整 32 合区`)
  }

  return [current, adjacent[0]]
    .sort((left, right) => (rangeOf(left).bid || 0) - (rangeOf(right).bid || 0))
    .map((region) => region.id)
}
