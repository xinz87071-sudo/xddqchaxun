import type { RegionRow } from './types.ts'

export type ExportScope = 'self' | 'region32' | 'region64'

function readBoundary(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function rangeOf(region: RegionRow) {
  const bid = readBoundary(region.bid ?? region.min_sid)
  const eid = readBoundary(region.eid ?? region.max_sid)
  return { bid, eid, size: bid != null && eid != null ? eid - bid + 1 : 0 }
}

export function resolveExportRegionIds(
  scope: ExportScope,
  currentRegionId: number,
  regions: RegionRow[],
): number[] {
  const current = regions.find((region) => region.id === currentRegionId)
  if (!current) throw new Error(`未找到跨区 ${currentRegionId} 的范围定义`)
  if (scope === 'self' || scope === 'region32') return [current.id]

  const currentRange = rangeOf(current)
  if (currentRange.bid == null || currentRange.eid == null || currentRange.size !== 32) {
    throw new Error(`跨区 ${currentRegionId} 不是完整 32 合区，无法组成连续 64 合区`)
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
