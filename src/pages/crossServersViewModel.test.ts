import { describe, expect, it } from 'vitest'
import type { OwnedCrossRegion } from '../localData/ownedCrossRegions'
import {
  buildAllianceTagFilterOptions,
  filterOwnedCrossRegions,
  NO_ALLIANCE_TAG,
  ownedAlliancePath,
  reconcileMountainRange,
} from './crossServersViewModel'

const rows: OwnedCrossRegion[] = [
  {
    id: 407,
    sourceRegionIds: [407],
    label: '番条13-东始-金星4',
    minSid: 58,
    maxSid: 60,
    size: 32,
    bandLabel: '32合区',
    collectedAt: '2026-07-31 10:00:00',
    alliances: [{
      id: '4071', name: '蜀山', unionId: '4071', sourceRegionId: 407, totalPower: '100', rank: 1, memberCount: 65,
      allianceTag: { name: '九霄联盟', color: '#49a985' },
    }],
  },
  {
    id: 408,
    sourceRegionIds: [408],
    label: '金星5-泰威16',
    minSid: 60,
    maxSid: 61,
    size: 32,
    bandLabel: '32合区',
    collectedAt: '2026-07-31 10:00:00',
    alliances: [{ id: '4081', name: '云游', unionId: '4081', sourceRegionId: 408, totalPower: '99', rank: 1, memberCount: 60, allianceTag: null }],
  },
]

describe('cross-server distribution filters', () => {
  it('builds a guild link from its source region rather than the merged card anchor', () => {
    expect(ownedAlliancePath({ ...rows[0].alliances[0], sourceRegionId: 977 }))
      .toBe('/guild/cross/977/4071')
  })

  it('matches a cross-server label or an owned alliance name within the inclusive mountain range', () => {
    expect(filterOwnedCrossRegions(rows, { query: '云游', minSid: 60, maxSid: 60 })).toEqual([rows[1]])
    expect(filterOwnedCrossRegions(rows, { query: '番条', minSid: 59, maxSid: 59 })).toEqual([rows[0]])
    expect(filterOwnedCrossRegions(rows, { query: '', minSid: 62, maxSid: 70 })).toEqual([])
  })

  it('combines a merge-tier selection with the existing alliance keyword and range filters', () => {
    const sixteenMerge = {
      ...rows[1],
      id: 416,
      size: 16,
      minSid: 90,
      maxSid: 92,
      alliances: [{ ...rows[1].alliances[0], id: '4161', unionId: '4161' }],
    }
    const mixed = [...rows, sixteenMerge]

    expect(filterOwnedCrossRegions(mixed, {
      query: '云游', minSid: 60, maxSid: 60, mergeTier: 32,
    })).toEqual([rows[1]])
    expect(filterOwnedCrossRegions(mixed, {
      query: '云游', minSid: 90, maxSid: 92, mergeTier: 16,
    })).toEqual([sixteenMerge])
    expect(filterOwnedCrossRegions(mixed, {
      query: '云游', minSid: 90, maxSid: 92, mergeTier: 32,
    })).toEqual([])
  })

  it('filters alliance rows by a configured tag or no-alliance state', () => {
    expect(filterOwnedCrossRegions(rows, {
      query: '', minSid: 1, maxSid: 100, allianceTag: '九霄联盟\u001f#49a985',
    })).toEqual([rows[0]])
    expect(filterOwnedCrossRegions(rows, {
      query: '', minSid: 1, maxSid: 100, allianceTag: NO_ALLIANCE_TAG,
    })).toEqual([rows[1]])
  })

  it('builds a unique tag catalog with covered mountain ranges', () => {
    expect(buildAllianceTagFilterOptions(rows)).toEqual([{
      key: '九霄联盟\u001f#49a985',
      name: '九霄联盟',
      color: '#49a985',
      minSid: 58,
      maxSid: 60,
      count: 1,
    }])
  })

  it('keeps same-name tags with different colors as separate alliance filters', () => {
    const sameNameRows: OwnedCrossRegion[] = [
      rows[0],
      {
        ...rows[1],
        alliances: [{
          ...rows[1].alliances[0],
          allianceTag: { name: '九霄联盟', color: '#667eea' },
        }],
      },
    ]

    expect(buildAllianceTagFilterOptions(sameNameRows).map((option) => option.key)).toEqual([
      '九霄联盟\u001f#49a985',
      '九霄联盟\u001f#667eea',
    ])
  })

  it('expands a previously full mountain range when the catalog grows', () => {
    expect(reconcileMountainRange(
      { minSid: 1, maxSid: 886 },
      { minSid: 1, maxSid: 886 },
      { minSid: 1, maxSid: 1019 },
    )).toEqual({ minSid: 1, maxSid: 1019 })
  })

  it('migrates legacy ranges once but preserves an intentional partial range', () => {
    expect(reconcileMountainRange(
      { minSid: 1, maxSid: 886 },
      null,
      { minSid: 1, maxSid: 1019 },
    )).toEqual({ minSid: 1, maxSid: 1019 })

    expect(reconcileMountainRange(
      { minSid: 100, maxSid: 800 },
      { minSid: 1, maxSid: 886 },
      { minSid: 1, maxSid: 1019 },
    )).toEqual({ minSid: 100, maxSid: 800 })
  })
})
