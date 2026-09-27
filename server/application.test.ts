import { describe, expect, it } from 'vitest'
import type {
  CurrentRegionDefinition,
  LocalCrossSnapshot,
  RegionRow,
} from '../src/localData/types.ts'
import { snapshotOnlyRegionsForCatalog } from './application.ts'

function currentRegion(): CurrentRegionDefinition {
  return {
    id: 1319,
    sourceRegionIds: [1319, 1320],
    name: '测试山1-测试山2',
    displayName: '测试山1-测试山2',
    sortOrder: 1,
    bid: 310001,
    eid: 310002,
    minSid: 1,
    maxSid: 2,
    size: 4,
    bandLabel: '4合区',
  }
}

function snapshot(region: RegionRow, regionId: number): LocalCrossSnapshot {
  return {
    regionId,
    region,
    output: { topUnions: [] },
  }
}

describe('snapshot-only cross-region projection', () => {
  it('does not re-add a source row already covered by a current merged card', () => {
    const sourceRegion: RegionRow = {
      id: 1320,
      name: '测试山2',
      sort_order: 2,
    }
    const extraRegion: RegionRow = {
      id: 1330,
      name: '测试山3',
      sort_order: 3,
    }

    expect(snapshotOnlyRegionsForCatalog(
      [currentRegion()],
      [snapshot(sourceRegion, 1320), snapshot(extraRegion, 1330)],
    )).toEqual([extraRegion])
  })

  it('deduplicates repeated snapshot rows that are truly outside the catalog', () => {
    const extraRegion: RegionRow = {
      id: 1330,
      name: '测试山3',
      sort_order: 3,
    }

    expect(snapshotOnlyRegionsForCatalog(
      [currentRegion()],
      [snapshot(extraRegion, 1330), snapshot({ ...extraRegion, name: '旧名称' }, 1330)],
    )).toEqual([extraRegion])
  })
})
