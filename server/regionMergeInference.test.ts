import { describe, expect, it } from 'vitest'
import type {
  RegionMergeState,
  RegionRow,
} from '../src/localData/types.ts'
import {
  bestServerWindowCount,
  inferCurrentRegionCatalog,
  mergeTierForObservedCount,
  unionHomeServerId,
  type RegionMemberEvidenceRow,
} from './regionMergeInference.ts'

const EMPTY_STATE: RegionMergeState = {
  version: 2,
  updatedAt: '',
  regions: {},
}

function range(first: number, last: number) {
  return Array.from({ length: last - first + 1 }, (_, index) => first + index)
}

function sourceRegion(
  id: number,
  sortOrder: number,
  size: number,
  bid?: number,
  eid?: number,
  name = '测试山1-测试山4',
): RegionRow {
  return {
    id,
    name,
    display_name: name,
    sort_order: sortOrder,
    size,
    band_label: size <= 1 ? '不合区' : size + '合区',
    bid,
    eid,
  }
}

function members(
  regionId: number,
  unionId: string,
  serverIds: number[],
): RegionMemberEvidenceRow[] {
  return serverIds.map((serverId, index) => ({
    regionId,
    unionId,
    serverId,
    lastSeenAt: '2026-09-19T00:00:' + String(index).padStart(2, '0') + 'Z',
  }))
}

function infer(
  sourceRegions: RegionRow[],
  memberRows: RegionMemberEvidenceRow[] = [],
  previousState: RegionMergeState = EMPTY_STATE,
) {
  return inferCurrentRegionCatalog({
    sourceRegions,
    members: memberRows,
    previousState,
    observedAt: '2026-09-19T00:01:00.000Z',
  })
}

describe('region merge inference', () => {
  it.each([
    ['3100010001', 310001],
    ['31000010001', 3100001],
    [' 3100010001 ', 310001],
    ['abc', null],
    ['12345', null],
  ])('parses the home server from union id %s', (unionId, expected) => {
    expect(unionHomeServerId(unionId)).toBe(expected)
  })

  it.each([
    [0, 1],
    [1, 1],
    [2, 4],
    [4, 4],
    [5, 8],
    [8, 8],
    [9, 16],
    [16, 16],
    [17, 32],
    [32, 32],
    [33, 32],
    [100, 32],
  ] as const)('maps %i observed servers to tier %i', (count, expected) => {
    expect(mergeTierForObservedCount(count)).toBe(expected)
  })

  it('selects the largest 32-server window that contains the guild home server', () => {
    expect(bestServerWindowCount(310016, [
      ...range(310001, 310032),
      399999,
      310001,
    ])).toEqual({
      count: 32,
      excluded: 1,
    })
  })

  it('does not mix six-digit and seven-digit member server IDs', () => {
    const result = infer(
      [sourceRegion(10, 1, 4, 310001, 310004)],
      members(10, '3100010001', [
        310001, 310002, 310003, 310004, 310005,
        3100001, 3100002, 3100003, 3100004, 3100005,
      ]),
    )

    expect(result.nextState.regions['10']?.minimumSize).toBe(8)
    expect(result.diagnostics.serverIdsRejectedByWidth).toBe(5)
  })

  it('caps a 33-value input at a 32-server window and tier', () => {
    const result = infer(
      [sourceRegion(10, 1, 1, 310001, 310001)],
      members(10, '3100010001', range(310001, 310033)),
    )

    expect(result.nextState.regions['10'].minimumSize).toBe(32)
    expect(result.nextState.regions['10'].observedServerCount).toBe(32)
    expect(result.diagnostics.remoteServerIdsExcluded).toBe(1)
  })

  it('rejects an entire guild whose home server is outside a trustworthy source range', () => {
    const result = infer(
      [sourceRegion(10, 1, 4, 310100, 310103)],
      members(10, '3100010001', range(310001, 310017)),
    )

    expect(result.nextState.regions).toEqual({})
    expect(result.diagnostics.guildsRejectedBySourceRange).toBe(1)
  })

  it('does not combine separate guild member sets to cross a threshold', () => {
    const result = infer(
      [sourceRegion(10, 1, 4)],
      [
        ...members(10, '3100010001', range(310001, 310004)),
        ...members(10, '3100020001', range(310005, 310008)),
      ],
    )

    expect(result.nextState.regions['10'].minimumSize).toBe(4)
    expect(result.nextState.regions['10'].observedServerCount).toBe(4)
  })

  it('does not persist a one-server observation as proof that a region is unmerged', () => {
    const result = infer(
      [sourceRegion(10, 1, 1, 310001, 310001)],
      members(10, '3100010001', [310001]),
    )

    expect(result.nextState.regions).toEqual({})
  })

  it('keeps a persisted 32 tier when current evidence falls to nine servers', () => {
    const previousState: RegionMergeState = {
      version: 2,
      updatedAt: '2026-09-18T00:00:00.000Z',
      regions: {
        '10': {
          minimumSize: 32,
          unionId: '3100010001',
          homeServerId: 310001,
          observedServerCount: 20,
          observedAt: '2026-09-18T00:00:00.000Z',
        },
      },
    }
    const result = infer(
      [sourceRegion(10, 1, 16)],
      members(10, '3100010001', range(310001, 310009)),
      previousState,
    )

    expect(result.nextState.regions['10']).toEqual(previousState.regions['10'])
  })

  it('propagates a newer 32 tier toward older sort orders but not newer ones', () => {
    const result = infer(
      [
        sourceRegion(10, 1, 16, 310001, 310016, '甲山1-甲山16'),
        sourceRegion(11, 2, 16, 310017, 310032, '甲山17-乙山12'),
        sourceRegion(12, 3, 16, 310033, 310048, '乙山13-丙山8'),
      ],
      members(11, '3100170001', range(310001, 310020)),
    )

    expect(result.currentBySourceId.get(10)?.size).toBe(32)
    expect(result.currentBySourceId.get(11)?.size).toBe(32)
    expect(result.currentBySourceId.get(10)).toBe(result.currentBySourceId.get(11))
    expect(result.currentBySourceId.get(12)?.size).toBe(16)
  })

  it('folds two adjacent 16-server sources into one 32-server current card', () => {
    const result = infer(
      [
        sourceRegion(976, 427, 16, 3113281, 3113296, '归虚山1-归虚山16'),
        sourceRegion(977, 428, 16, 3113297, 3113312, '归虚山17-云裔山12'),
      ],
      members(977, '31132970001', range(3113281, 3113301)),
    )

    expect(result.regions).toEqual([expect.objectContaining({
      id: 976,
      sourceRegionIds: [976, 977],
      displayName: '归虚山1-云裔山12',
      bid: 3113281,
      eid: 3113312,
      size: 32,
      bandLabel: '32合区',
    })])
    expect(result.currentBySourceId.get(977)?.id).toBe(976)
  })

  it('keeps an unlabelled 32-server directory row as one 32-tier source', () => {
    const result = infer([{
      id: 700,
      name: '方丈13-瀛洲-泰山4',
      display_name: '方丈13-瀛洲-泰山4',
      sort_order: 1,
      bid: 3110001,
      eid: 3110032,
    }])

    expect(result.regions).toEqual([expect.objectContaining({
      id: 700,
      sourceRegionIds: [700],
      displayName: '方丈13-瀛洲-泰山4',
      bid: 3110001,
      eid: 3110032,
      size: 32,
      bandLabel: '32合区',
    })])
  })

  it('does not fold 32 unlabelled 32-server rows into one 1024-server card', () => {
    const rows = Array.from({ length: 40 }, (_, index): RegionRow => ({
      id: 700 + index,
      name: `山${index + 1}-山${index + 2}`,
      display_name: `山${index + 1}-山${index + 2}`,
      sort_order: index + 1,
      bid: 3110001 + index * 32,
      eid: 3110032 + index * 32,
    }))
    const last = rows.at(-1)!
    const result = infer(rows, [], {
      version: 2,
      updatedAt: '2026-09-28T00:00:00.000Z',
      regions: {
        [last.id]: {
          minimumSize: 32,
          unionId: String(last.bid) + '0001',
          homeServerId: last.bid!,
          observedServerCount: 20,
          observedAt: '2026-09-28T00:00:00.000Z',
        },
      },
    })

    expect(result.regions).toHaveLength(40)
    expect(result.regions.every((region) => (
      region.size === 32
      && region.sourceRegionIds.length === 1
      && region.bid != null
      && region.eid != null
      && region.eid - region.bid + 1 === 32
    ))).toBe(true)
  })

  it('keeps distinct intermediate mountains in a current region name', () => {
    const result = infer([
      sourceRegion(372, 2, 32, 310033, 310064, '方丈山13-瀛洲山-泰山4'),
    ])

    expect(result.regions[0]?.displayName).toBe('方丈山13-瀛洲山-泰山4')
  })

  it('keeps intermediate mountains while removing repeated merge boundaries', () => {
    const result = infer(
      [
        sourceRegion(10, 1, 16, 310001, 310016, '甲山1-乙山4'),
        sourceRegion(11, 2, 16, 310017, 310032, '乙山5-丙山8'),
      ],
      members(11, '3100170001', range(310001, 310020)),
    )

    expect(result.regions[0]?.displayName).toBe('甲山1-乙山-丙山8')
  })

  it.each([
    { size: 8, count: 4 },
    { size: 4, count: 8 },
    { size: 1, count: 32 },
  ])('folds $count adjacent $size-server sources into one 32-server card', ({ size, count }) => {
    const firstServer = 310001
    const rows = Array.from({ length: count }, (_, index) => {
      const bid = firstServer + index * size
      return sourceRegion(
        100 + index,
        index + 1,
        size,
        bid,
        bid + size - 1,
        '山' + index + '服-山' + (index + 1) + '服',
      )
    })
    const last = rows.at(-1)!
    const result = infer(
      rows,
      members(last.id, String(last.bid) + '0001', range(firstServer, firstServer + 20)),
    )

    expect(result.regions).toHaveLength(1)
    expect(result.regions[0]).toMatchObject({
      id: 100,
      sourceRegionIds: rows.map((row) => row.id),
      size: 32,
      bandLabel: '32合区',
    })
  })

  it('refuses to merge across discontinuous trustworthy server bounds', () => {
    const result = infer(
      [
        sourceRegion(10, 1, 16, 310001, 310016, '甲山1-甲山16'),
        sourceRegion(11, 2, 16, 310033, 310048, '乙山13-丙山8'),
      ],
      members(11, '3100330001', range(310033, 310049)),
    )

    expect(result.regions).toHaveLength(2)
    expect(result.regions.map((row) => row.sourceRegionIds)).toEqual([[10], [11]])
    expect(result.regions.every((row) => row.size === 16)).toBe(true)
    expect(result.diagnostics.mergeBoundariesRejected).toBeGreaterThan(0)
  })

  it('uses sort_order rather than numeric region id for rolling propagation', () => {
    const result = infer(
      [
        sourceRegion(900, 1, 8),
        sourceRegion(100, 2, 8),
        sourceRegion(500, 3, 8),
        sourceRegion(200, 4, 8),
        sourceRegion(50, 5, 8),
      ],
      members(200, '3100010001', range(310001, 310017)),
    )

    expect(result.currentBySourceId.get(900)?.size).toBe(32)
    expect(result.currentBySourceId.get(100)?.size).toBe(32)
    expect(result.currentBySourceId.get(500)?.size).toBe(32)
    expect(result.currentBySourceId.get(200)?.size).toBe(32)
    expect(result.currentBySourceId.get(50)?.size).toBe(8)
  })
})
