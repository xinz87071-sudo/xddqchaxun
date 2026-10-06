import { describe, expect, it } from 'vitest'
import type { OwnedCrossRegion } from '../localData/ownedCrossRegions'
import type { MountainCatalog } from '../localData/ownedCrossRegions'
import { buildCrossMergeStageSummaries } from './crossMergeStages'

const catalog: MountainCatalog = {
  minSid: 1,
  maxSid: 8,
  names: ['蓬莱', '方丈山', '', '归隐', '浩渺山', '飞雪', '天机', '灵涧'],
}

function row(
  id: number,
  size: number | null,
  minSid: number | null,
  maxSid: number | null,
  alliances: OwnedCrossRegion['alliances'] = [{
    id: `${id}-1`, name: `妖盟${id}`, unionId: `${id}-1`, sourceRegionId: id,
    totalPower: '1', rank: 1, memberCount: 1, allianceTag: null,
  }],
): OwnedCrossRegion {
  return {
    id,
    sourceRegionIds: [id],
    label: `跨服${id}`,
    minSid,
    maxSid,
    size: size as OwnedCrossRegion['size'],
    bandLabel: `${size ?? '未知'}合区`,
    collectedAt: null,
    alliances,
  }
}

describe('cross merge stage summaries', () => {
  it('always returns the four stages in 32/16/8/4 order', () => {
    const summaries = buildCrossMergeStageSummaries([
      row(1, 4, 2, 2),
      row(2, 8, 3, 3),
      row(3, 16, 4, 4),
      row(4, 32, 5, 5),
    ], catalog)

    expect(summaries.map((summary) => summary.tier)).toEqual([32, 16, 8, 4])
    expect(summaries.map((summary) => summary.mountainCount)).toEqual([1, 1, 1, 1])
  })

  it('deduplicates overlapping and repeated rows, while preserving gaps', () => {
    const [summary] = buildCrossMergeStageSummaries([
      row(1, 32, 1, 2),
      row(2, 32, 1, 2),
      row(3, 32, 2, 4),
      row(4, 32, 6, 6),
    ], catalog)

    expect(summary).toMatchObject({ minSid: 1, maxSid: 6, mountainCount: 5 })
    expect(summary.ranges.map(({ minSid, maxSid, mountainCount }) => ({ minSid, maxSid, mountainCount })))
      .toEqual([
        { minSid: 1, maxSid: 4, mountainCount: 4 },
        { minSid: 6, maxSid: 6, mountainCount: 1 },
      ])
  })

  it('clamps valid row bounds to the catalog and skips non-intersecting ranges', () => {
    const clippedCatalog: MountainCatalog = {
      minSid: 2,
      maxSid: 6,
      names: ['', '方丈', '七曜', '归隐', '浩渺', '飞雪'],
    }
    const [summary] = buildCrossMergeStageSummaries([
      row(1, 32, 0, 3),
      row(2, 32, 7, 99),
      row(3, 32, 5, 8),
    ], clippedCatalog)

    expect(summary).toMatchObject({ minSid: 2, maxSid: 6, mountainCount: 4 })
    expect(summary.ranges.map(({ minSid, maxSid }) => ({ minSid, maxSid }))).toEqual([
      { minSid: 2, maxSid: 3 },
      { minSid: 5, maxSid: 6 },
    ])
  })

  it('does not infer names, and consistently appends the mountain suffix', () => {
    const [summary] = buildCrossMergeStageSummaries([row(1, 32, 1, 3)], catalog)
    expect(summary.ranges[0]).toMatchObject({
      startName: '蓬莱山',
      endName: '未知山头',
    })
  })

  it('handles a one-mountain boundary range and skips invalid or unsupported rows', () => {
    const [summary] = buildCrossMergeStageSummaries([
      row(1, 32, 4, 4),
      row(2, 32, null, 5),
      row(3, 32, 6.5, 7),
      row(4, 32, 8, 7),
      row(5, 1, 1, 8),
      row(6, 99, 1, 8),
      row(7, 16, 1, 8),
    ], catalog)
    expect(summary).toMatchObject({ minSid: 4, maxSid: 4, mountainCount: 1 })
    expect(summary.ranges).toHaveLength(1)

    const empty = buildCrossMergeStageSummaries([row(1, 4, null, null)], catalog)[0]
    expect(empty).toEqual({ tier: 32, minSid: null, maxSid: null, mountainCount: 0, ranges: [] })
  })
})
