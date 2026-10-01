import { describe, expect, it } from 'vitest'
import type { CurrentRegionDefinition } from './types'
import {
  buildExportOptions,
  exportScopeLabel,
  resolveExportRegions,
  resolveExportRegionIds,
} from './exportScope'

function currentRegion(
  id: number,
  sourceRegionIds: number[],
  size: 1 | 4 | 8 | 16 | 32,
  sortOrder: number,
): CurrentRegionDefinition {
  return {
    id,
    sourceRegionIds,
    name: `当前跨服 ${id}`,
    displayName: `当前跨服 ${id}`,
    sortOrder,
    bid: null,
    eid: null,
    minSid: null,
    maxSid: null,
    size,
    bandLabel: size === 1 ? '不合区' : `${size}合区`,
  }
}

const pairedRegions = [
  currentRegion(371, [371], 32, 1),
  currentRegion(372, [372], 32, 2),
]

describe('resolveExportRegionIds', () => {
  it('returns selected definitions and rejects an ambiguous shared source alias', () => {
    const first = {
      ...currentRegion(312013732, [900], 32, 1),
      bid: 3120137,
      eid: 3120168,
    }
    const second = {
      ...currentRegion(312016932, [900], 32, 2),
      bid: 3120169,
      eid: 3120200,
    }
    const regions = [first, second]

    expect(resolveExportRegions('current', first.id, regions)).toEqual([first])
    expect(resolveExportRegions('self', 900, regions)).toEqual([])
    expect(() => resolveExportRegions('current', 900, regions))
      .toThrow('对应多个当前范围')
    expect(() => resolveExportRegionIds('current', 900, regions))
      .toThrow('对应多个当前范围')
  })

  it('uses contiguous legal server ranges before sort order for next groups', () => {
    const first = {
      ...currentRegion(312013704, [900], 4, 1007),
      bid: 3120137,
      eid: 3120140,
      minSid: 1007,
      maxSid: 1007,
      sequenceKey: 'servers:7:3120',
      sequenceBaseServerId: 3120121,
    }
    const second = {
      ...currentRegion(312014104, [900], 4, 1008),
      bid: 3120141,
      eid: 3120144,
      minSid: 1008,
      maxSid: 1008,
      sequenceKey: 'servers:7:3120',
      sequenceBaseServerId: 3120121,
    }
    // This reference-only row appears first by sort_order but has no legal
    // current server range. It must not consume one unit of next's offset.
    const referenceOnly = currentRegion(2252, [2252], 1, 1)
    expect(resolveExportRegions('next', first.id, [referenceOnly, first, second]))
      .toEqual([first, second])
    expect(resolveExportRegions('next', second.id, [referenceOnly, first, second]))
      .toEqual([first, second])
  })

  it('rejects missing, gapped, or cross-sequence range neighbours', () => {
    const first = {
      ...currentRegion(1, [1], 4, 1),
      bid: 3120137,
      eid: 3120140,
    }
    const missing = {
      ...currentRegion(2, [2], 4, 2),
      bid: 3120142,
      eid: 3120145,
    }
    expect(() => resolveExportRegions('next', first.id, [first]))
      .toThrow('尚未凑齐完整 8 合区')
    expect(() => resolveExportRegions('next', first.id, [first, missing]))
      .toThrow('尚未凑齐完整 8 合区')

    const missingEarlyFirst = {
      ...currentRegion(5, [5], 4, 1),
      bid: 3120141,
      eid: 3120144,
      sequenceKey: 'servers:7:3120',
      sequenceBaseServerId: 3120137,
    }
    const missingEarlySecond = {
      ...currentRegion(6, [6], 4, 2),
      bid: 3120145,
      eid: 3120148,
      sequenceKey: 'servers:7:3120',
      sequenceBaseServerId: 3120137,
    }
    expect(() => resolveExportRegions('next', missingEarlyFirst.id, [missingEarlyFirst, missingEarlySecond]))
      .toThrow('尚未凑齐完整 8 合区')

    const sequenceEnd = {
      ...currentRegion(3, [3], 4, 1),
      bid: 3120996,
      eid: 3120999,
      sequenceKey: 'sequence-a',
      sequenceBaseServerId: 3120996,
    }
    const otherSequence = {
      ...currentRegion(4, [4], 4, 2),
      bid: 3121000,
      eid: 3121003,
      sequenceKey: 'sequence-b',
      sequenceBaseServerId: 3121000,
    }
    expect(() => resolveExportRegions('next', sequenceEnd.id, [sequenceEnd, otherSequence]))
      .toThrow('尚未凑齐完整 8 合区')

    const sameSequenceEnd = { ...sequenceEnd, sequenceKey: 'same-run', sequenceBaseServerId: 3120996 }
    const sameSequenceNext = { ...otherSequence, sequenceKey: 'same-run', sequenceBaseServerId: 3120996 }
    expect(resolveExportRegions('next', sameSequenceEnd.id, [sameSequenceEnd, sameSequenceNext]))
      .toEqual([sameSequenceEnd, sameSequenceNext])
  })

  it('keeps self on the requested source id and expands current to every merged source id', () => {
    const regions = [
      currentRegion(976, [976, 977], 32, 1),
      currentRegion(978, [978, 979], 32, 2),
    ]

    expect(resolveExportRegionIds('self', 977, regions)).toEqual([977])
    expect(resolveExportRegionIds('current', 977, regions)).toEqual([976, 977])
    expect(resolveExportRegionIds('region32', 977, regions)).toEqual([976, 977])
  })

  it('keeps 64 as report-only aggregation across two adjacent current 32 cards', () => {
    const regions = [
      currentRegion(976, [976, 977], 32, 1),
      currentRegion(978, [978, 979], 32, 2),
    ]

    expect(exportScopeLabel('current', 977, regions)).toBe('32 合区')
    expect(exportScopeLabel('region64', 977, regions)).toBe('64 合区')
    expect(resolveExportRegionIds('region64', 977, regions)).toEqual([976, 977, 978, 979])
    expect(regions.every((region) => region.size <= 32)).toBe(true)
  })

  it('keeps the current region for self and 32-region exports', () => {
    expect(resolveExportRegionIds('self', 371, pairedRegions)).toEqual([371])
    expect(resolveExportRegionIds('region32', 371, pairedRegions)).toEqual([371])
  })

  it('resolves either member of an adjacent 32+32 pair to the same 64-region range', () => {
    expect(resolveExportRegionIds('region64', 371, pairedRegions)).toEqual([371, 372])
    expect(resolveExportRegionIds('region64', 372, pairedRegions)).toEqual([371, 372])
  })

  it('uses the fixed sort-order pair when both neighbouring 32-region ranges exist', () => {
    const prefix = Array.from({ length: 35 }, (_, index) => (
      currentRegion(index + 1, [index + 1], 32, index + 1)
    ))
    const regions = [
      ...prefix,
      currentRegion(406, [406], 32, 36),
      currentRegion(407, [407], 32, 37),
      currentRegion(408, [408], 32, 38),
    ]

    expect(resolveExportRegionIds('region64', 407, regions)).toEqual([407, 408])
    expect(resolveExportRegionIds('region64', 408, regions)).toEqual([407, 408])
  })

  it('combines 16, 8 and 4-region rows into fixed 32 and 64-region groups', () => {
    const regions = [
      currentRegion(1, [1], 16, 1),
      currentRegion(2, [2], 16, 2),
      currentRegion(3, [3], 8, 3),
      currentRegion(4, [4], 8, 4),
      currentRegion(5, [5], 4, 5),
      currentRegion(6, [6], 4, 6),
      currentRegion(7, [7], 4, 7),
      currentRegion(8, [8], 4, 8),
    ]

    expect(resolveExportRegionIds('region32', 1, regions)).toEqual([1, 2])
    expect(resolveExportRegionIds('region32', 4, regions)).toEqual([3, 4, 5, 6, 7, 8])
    expect(resolveExportRegionIds('region32', 7, regions)).toEqual([3, 4, 5, 6, 7, 8])
    expect(resolveExportRegionIds('region64', 5, regions)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(resolveExportRegionIds('current', 1, regions)).toEqual([1])
    expect(resolveExportRegionIds('next', 1, regions)).toEqual([1, 2])
    expect(resolveExportRegionIds('current', 4, regions)).toEqual([4])
    expect(resolveExportRegionIds('next', 4, regions)).toEqual([3, 4])
  })

  it('builds export buttons from the current merge size', () => {
    for (const [size, expected] of [
      [32, ['导出本盟', '32 合区', '64 合区']],
      [16, ['导出本盟', '16 合区', '32 合区']],
      [8, ['导出本盟', '8 合区', '16 合区']],
      [4, ['导出本盟', '4 合区', '8 合区']],
    ] as const) {
      expect(buildExportOptions(99, [currentRegion(99, [99], size, 1)]).map((row) => row.label))
        .toEqual(expected)
    }
    expect(buildExportOptions(100, [currentRegion(100, [100], 1, 1)])).toEqual([
      { scope: 'self', label: '导出本盟', size: null },
    ])
  })

  it('keeps routing-only guild details and self export usable outside the display catalog', () => {
    const regions = [currentRegion(2252, [2252], 1, 1)]

    expect(buildExportOptions(900, regions, { allowUnmappedSource: true })).toEqual([
      { scope: 'self', label: '导出本盟', size: null },
    ])
    expect(() => buildExportOptions(900, regions)).toThrow('未找到跨区 900')
    expect(resolveExportRegionIds('self', 900, regions)).toEqual([900])
    expect(() => resolveExportRegionIds('current', 900, regions))
      .toThrow('未找到跨区 900')
  })

  it('rejects an incomplete newest 32 or 64-region group', () => {
    const regions = [
      currentRegion(1, [1], 32, 1),
      currentRegion(2, [2], 8, 2),
    ]

    expect(() => resolveExportRegionIds('region32', 2, regions)).toThrow('尚未凑齐完整 32 合区')
    expect(() => resolveExportRegionIds('region64', 1, regions)).toThrow('尚未凑齐完整 64 合区')
  })

  it('rejects an export request for a source id outside the current catalog', () => {
    expect(() => resolveExportRegionIds('region64', 999, pairedRegions))
      .toThrow('未找到跨区 999')
  })
})
