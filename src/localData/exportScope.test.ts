import { describe, expect, it } from 'vitest'
import type { RegionRow } from './types'
import { buildExportOptions, resolveExportRegionIds } from './exportScope'

const pairedRegions: RegionRow[] = [
  { id: 371, name: '蓬莱1-方丈12', bid: 310001, eid: 310032, sort_order: 1, size: 32 },
  { id: 372, name: '方丈13-瀛洲-泰山4', bid: 310033, eid: 310064, sort_order: 2, size: 32 },
]

describe('resolveExportRegionIds', () => {
  it('keeps the current region for self and 32-region exports', () => {
    expect(resolveExportRegionIds('self', 371, pairedRegions)).toEqual([371])
    expect(resolveExportRegionIds('region32', 371, pairedRegions)).toEqual([371])
  })

  it('resolves either member of an adjacent 32+32 pair to the same 64-region range', () => {
    expect(resolveExportRegionIds('region64', 371, pairedRegions)).toEqual([371, 372])
    expect(resolveExportRegionIds('region64', 372, pairedRegions)).toEqual([371, 372])
  })

  it('uses the fixed sort-order pair when both neighbouring 32-region ranges exist', () => {
    const prefix = Array.from({ length: 35 }, (_, index): RegionRow => ({
      id: index + 1,
      name: `前置 32 合区 ${index + 1}`,
      sort_order: index + 1,
      size: 32,
    }))
    const regions: RegionRow[] = [
      ...prefix,
      { id: 406, name: '帝都1-番条12', bid: 311121, eid: 311152, sort_order: 36, size: 32 },
      { id: 407, name: '番条13-东始-金星4', bid: 311153, eid: 311184, sort_order: 37, size: 32 },
      { id: 408, name: '金星5-泰威16', bid: 311185, eid: 311216, sort_order: 38, size: 32 },
    ]

    expect(resolveExportRegionIds('region64', 407, regions)).toEqual([407, 408])
    expect(resolveExportRegionIds('region64', 408, regions)).toEqual([407, 408])
  })

  it('combines 16, 8 and 4-region rows into fixed 32 and 64-region groups', () => {
    const regions: RegionRow[] = [
      { id: 1, name: '16合区 A', sort_order: 1, size: 16 },
      { id: 2, name: '16合区 B', sort_order: 2, size: 16 },
      { id: 3, name: '8合区 A', sort_order: 3, size: 8 },
      { id: 4, name: '8合区 B', sort_order: 4, size: 8 },
      { id: 5, name: '4合区 A', sort_order: 5, size: 4 },
      { id: 6, name: '4合区 B', sort_order: 6, size: 4 },
      { id: 7, name: '4合区 C', sort_order: 7, size: 4 },
      { id: 8, name: '4合区 D', sort_order: 8, size: 4 },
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
      expect(buildExportOptions(99, [{ id: 99, name: `${size} 合区`, size }]).map((row) => row.label))
        .toEqual(expected)
    }
    expect(buildExportOptions(100, [{ id: 100, name: '不合区', size: 1 }])).toEqual([
      { scope: 'self', label: '导出本盟', size: null },
    ])
  })

  it('rejects an incomplete newest 32 or 64-region group', () => {
    const regions: RegionRow[] = [
      { id: 1, name: '32合区', sort_order: 1, size: 32 },
      { id: 2, name: '8合区', sort_order: 2, size: 8 },
    ]

    expect(() => resolveExportRegionIds('region32', 2, regions)).toThrow('尚未凑齐完整 32 合区')
    expect(() => resolveExportRegionIds('region64', 1, regions)).toThrow('尚未凑齐完整 64 合区')
  })

  it('rejects a neighbouring range that is not exactly a continuous 64-region', () => {
    expect(() => resolveExportRegionIds('region64', 371, [
      pairedRegions[0],
      { id: 372, name: '错误区间', bid: 310034, eid: 310065 },
    ])).toThrow('完整 64 合区')
  })
})
