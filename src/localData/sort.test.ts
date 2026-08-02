import { describe, expect, it } from 'vitest'
import { sortByCrossRegionId } from './sort'

describe('cross-region sorting', () => {
  it('sorts rows by region id ascending without mutating the source array', () => {
    const rows = [
      { regionId: 409, label: '409' },
      { regionId: 407, label: '407' },
      { regionId: null, label: 'unknown' },
      { regionId: 408, label: '408-a' },
      { regionId: 408, label: '408-b' },
    ]

    const sorted = sortByCrossRegionId(rows, (row) => row.regionId)

    expect(sorted.map((row) => row.label)).toEqual(['407', '408-a', '408-b', '409', 'unknown'])
    expect(rows.map((row) => row.label)).toEqual(['409', '407', 'unknown', '408-a', '408-b'])
  })

  it('can sort rows by official region sort_order instead of numeric region id', () => {
    const rows = [
      { regionId: 6, sortOrder: 115, label: '古月9-寒冰20' },
      { regionId: 365, sortOrder: 49, label: '江浮17-真陵-阳帝8' },
      { regionId: 371, sortOrder: 1, label: '蓬莱1-方丈12' },
    ]

    const sorted = sortByCrossRegionId(
      rows,
      (row) => row.regionId,
      (row) => row.sortOrder,
    )

    expect(sorted.map((row) => row.label)).toEqual([
      '蓬莱1-方丈12',
      '江浮17-真陵-阳帝8',
      '古月9-寒冰20',
    ])
  })

  it('sorts account rows by server range start before region metadata', () => {
    const rows = [
      { regionId: 6, sortOrder: 1, serverRange: '313649-313680', label: '古月9-寒冰20' },
      { regionId: 371, sortOrder: 99, serverRange: '310001-310032', label: '蓬莱1-方丈12' },
    ]

    const sorted = sortByCrossRegionId(
      rows,
      (row) => row.regionId,
      (row) => row.sortOrder,
      (row) => row.serverRange,
    )

    expect(sorted.map((row) => row.label)).toEqual(['蓬莱1-方丈12', '古月9-寒冰20'])
  })
})
