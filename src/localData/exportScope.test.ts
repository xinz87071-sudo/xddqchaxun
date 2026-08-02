import { describe, expect, it } from 'vitest'
import type { RegionRow } from './types'
import { resolveExportRegionIds } from './exportScope'

const pairedRegions: RegionRow[] = [
  { id: 371, name: '蓬莱1-方丈12', bid: 310001, eid: 310032 },
  { id: 372, name: '方丈13-瀛洲-泰山4', bid: 310033, eid: 310064 },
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

  it('rejects a neighbouring range that is not exactly a continuous 64-region', () => {
    expect(() => resolveExportRegionIds('region64', 371, [
      pairedRegions[0],
      { id: 372, name: '错误区间', bid: 310034, eid: 310065 },
    ])).toThrow('无法组成连续 64 合区')
  })
})
