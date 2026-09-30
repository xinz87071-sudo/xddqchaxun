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
  return regions.find((region) => (
    region.id === sourceRegionId || region.sourceRegionIds.includes(sourceRegionId)
  ))
}

function currentRegionForSource(
  sourceRegionId: number,
  regions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition {
  const current = findCurrentRegionForSource(sourceRegionId, regions)
  if (!current) throw new Error(`未找到跨区 ${sourceRegionId} 的范围定义`)
  return current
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

function resolveOrderedGroup(
  targetSize: number,
  current: CurrentRegionDefinition,
  regions: readonly CurrentRegionDefinition[],
): CurrentRegionDefinition[] {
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
    throw new Error(`跨区 ${current.id} 所属分组尚未凑齐完整 ${targetSize} 合区`)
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
  const current = currentRegionForSource(sourceRegionId, regions)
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
  const current = currentRegionForSource(sourceRegionId, regions)
  if (scope === 'current') return current.sourceRegionIds.slice()

  const targetSize = targetSizeOf(scope, current.size)
  if (targetSize == null || current.size <= 0 || targetSize > 64) {
    throw new Error(`跨区 ${sourceRegionId} 的合区数无效，无法计算导出范围`)
  }
  if (scope === 'next' && current.size <= 1) {
    throw new Error(`跨区 ${sourceRegionId} 尚未合区，只能导出本盟`)
  }
  if (targetSize === current.size) return current.sourceRegionIds.slice()
  return uniqueSourceRegionIds(resolveOrderedGroup(targetSize, current, regions))
}
