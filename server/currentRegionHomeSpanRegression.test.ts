import { describe, expect, it } from 'vitest'
import type {
  ReferenceUnionIndex,
  RegionMergeState,
  RegionRow,
} from '../src/localData/types.ts'
import { resolveExportRegions } from '../src/localData/exportScope.ts'
import { annotateExportServerSequence } from './exportServerSequence.ts'
import {
  inferCurrentRegionCatalog,
  type RegionMemberEvidenceRow,
} from './regionMergeInference.ts'
import {
  createCurrentRegionGuildResolver,
  currentRegionForGuild,
  currentRegionForSource,
} from './regionMergeProjection.ts'

const EMPTY_STATE: RegionMergeState = {
  version: 2,
  updatedAt: '',
  regions: {},
}

function sourceRegion(
  id: number,
  sortOrder: number,
  size: 4 | 8 | 16,
  bid?: number,
  eid?: number,
): RegionRow {
  const name = `合区回归夹具${id}`
  return {
    id,
    name,
    display_name: name,
    sort_order: sortOrder,
    size,
    band_label: `${size}合区`,
    bid,
    eid,
  }
}

function memberSpan(
  regionId: number,
  homeServerId: number,
  firstServerId: number,
  count: number,
  guildIndex: number,
): { unionId: string; rows: RegionMemberEvidenceRow[] } {
  const unionId = `${homeServerId}${String(guildIndex).padStart(4, '0')}`
  return {
    unionId,
    rows: Array.from({ length: count }, (_, index) => ({
      regionId,
      unionId,
      serverId: firstServerId + index,
      lastSeenAt: '2026-10-05T00:00:00Z',
    })),
  }
}

function mountain(
  sid: number,
  bid: number,
  eid: number,
): NonNullable<ReferenceUnionIndex['mountains']>[number] {
  return {
    sid,
    name: `回归山${sid}`,
    bid,
    eid,
    serverCount: eid - bid + 1,
  }
}

function reference(
  mountains: NonNullable<ReferenceUnionIndex['mountains']>,
): Pick<ReferenceUnionIndex, 'mountains'> {
  return { mountains }
}

function expectedExportStart(serverId: number): number {
  // Fixture IDs use the same two-digit world prefix as the export catalog;
  // sid=1 anchors the sequence at the first server number in that world.
  return Number(String(serverId).slice(2))
}

function infer(
  sourceRegions: RegionRow[],
  members: RegionMemberEvidenceRow[],
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
  previousState: RegionMergeState = EMPTY_STATE,
) {
  return inferCurrentRegionCatalog({
    sourceRegions,
    members,
    previousState,
    observedAt: '2026-10-05T01:00:00Z',
    mountainReference,
  })
}

function currentGeometry(catalog: ReturnType<typeof infer>) {
  return catalog.regions
    .map((region) => ({
      bid: region.bid,
      eid: region.eid,
      size: region.size,
      bandLabel: region.bandLabel,
      sourceRegionIds: [...region.sourceRegionIds].sort((left, right) => left - right),
      unionIds: [...(region.unionIds || [])].sort(),
    }))
    .sort((left, right) => (left.bid || 0) - (right.bid || 0))
}

function expectSourceCoverage(
  catalog: ReturnType<typeof infer>,
  expectedCountBySource: ReadonlyMap<number, number>,
) {
  for (const [sourceRegionId, expectedCount] of expectedCountBySource) {
    expect(
      catalog.regions.filter((region) => region.sourceRegionIds.includes(sourceRegionId)),
      `current-region coverage for source ${sourceRegionId}`,
    ).toHaveLength(expectedCount)
  }
}

function expectBoundedNonOverlapping(
  catalog: ReturnType<typeof infer>,
  firstServerId: number,
  lastServerId: number,
) {
  for (let leftIndex = 0; leftIndex < catalog.regions.length; leftIndex += 1) {
    const left = catalog.regions[leftIndex]
    expect(left.bid).not.toBeNull()
    expect(left.eid).not.toBeNull()
    expect(left.bid!).toBeGreaterThanOrEqual(firstServerId)
    expect(left.eid!).toBeLessThanOrEqual(lastServerId)
    for (let rightIndex = leftIndex + 1; rightIndex < catalog.regions.length; rightIndex += 1) {
      const right = catalog.regions[rightIndex]
      expect(
        left.eid! < right.bid! || right.eid! < left.bid!,
        `overlap: ${left.bid}-${left.eid} / ${right.bid}-${right.eid}`,
      ).toBe(true)
    }
  }
}

function observedGeometry(catalog: ReturnType<typeof infer>) {
  return Object.values(catalog.nextState.observedRegions || {})
    .map((region) => ({
      bid: region.bid,
      eid: region.eid,
      size: region.size,
      boundaryEvidence: region.boundaryEvidence,
      sourceRegionIds: [...region.sourceRegionIds].sort((left, right) => left - right),
      unionIds: [...region.unionIds].sort(),
      homeServerIds: region.observations.map((observation) => observation.homeServerId).sort((left, right) => left - right),
      observedServerCounts: region.observations
        .map((observation) => observation.observedServerCount)
        .sort((left, right) => left - right),
    }))
    .sort((left, right) => left.bid - right.bid)
}

describe('current-region home-span regression', () => {
  it('keeps two sparse 4+4 sources as their own complete 8-server member spans when homes exceed one tier', () => {
    const firstHome = 3_100_001
    const secondHome = firstHome + 8
    expect(secondHome - firstHome + 1).toBeGreaterThan(8)
    const first = memberSpan(10, firstHome, firstHome, 8, 1)
    const second = memberSpan(11, secondHome, secondHome, 8, 2)
    const result = infer(
      [sourceRegion(10, 1, 4), sourceRegion(11, 2, 4)],
      [...first.rows, ...second.rows],
      reference([mountain(1, firstHome, secondHome + 7)]),
    )

    expect(currentGeometry(result)).toEqual([
      {
        bid: firstHome,
        eid: firstHome + 7,
        size: 8,
        bandLabel: '8合区',
        sourceRegionIds: [10],
        unionIds: [first.unionId],
      },
      {
        bid: secondHome,
        eid: secondHome + 7,
        size: 8,
        bandLabel: '8合区',
        sourceRegionIds: [11],
        unionIds: [second.unionId],
      },
    ])
    expect(observedGeometry(result)).toEqual([
      {
        bid: firstHome,
        eid: firstHome + 7,
        size: 8,
        boundaryEvidence: 'member_span',
        sourceRegionIds: [10],
        unionIds: [first.unionId],
        homeServerIds: [firstHome],
        observedServerCounts: [8],
      },
      {
        bid: secondHome,
        eid: secondHome + 7,
        size: 8,
        boundaryEvidence: 'member_span',
        sourceRegionIds: [11],
        unionIds: [second.unionId],
        homeServerIds: [secondHome],
        observedServerCounts: [8],
      },
    ])
  })

  it('does not merge disjoint full 8-tier member spans just because their homes are adjacent', () => {
    const firstStart = 3_120_001
    const firstHome = firstStart + 7
    const secondStart = firstStart + 8
    const secondHome = secondStart
    const first = memberSpan(20, firstHome, firstStart, 8, 1)
    const second = memberSpan(21, secondHome, secondStart, 8, 2)
    const result = infer(
      [sourceRegion(20, 1, 4), sourceRegion(21, 2, 4)],
      [...first.rows, ...second.rows],
      reference([mountain(1, firstStart, secondStart + 7)]),
    )

    // The raw home span is only two servers, but the independently proven
    // physical member-span ranges are adjacent, distinct eight-server cards.
    expect(secondHome - firstHome + 1).toBeLessThanOrEqual(8)
    expect(currentGeometry(result)).toEqual([
      {
        bid: firstStart,
        eid: firstStart + 7,
        size: 8,
        bandLabel: '8合区',
        sourceRegionIds: [20],
        unionIds: [first.unionId],
      },
      {
        bid: secondStart,
        eid: secondStart + 7,
        size: 8,
        bandLabel: '8合区',
        sourceRegionIds: [21],
        unionIds: [second.unionId],
      },
    ])
  })

  it('keeps two sparse 8+8 sources as distinct complete 16-server spans when homes exceed one tier', () => {
    const firstHome = 3_130_001
    const secondHome = firstHome + 16
    expect(secondHome - firstHome + 1).toBeGreaterThan(16)
    const first = memberSpan(30, firstHome, firstHome, 16, 1)
    const second = memberSpan(31, secondHome, secondHome, 16, 2)
    const result = infer(
      [sourceRegion(30, 1, 8), sourceRegion(31, 2, 8)],
      [...first.rows, ...second.rows],
      reference([mountain(1, firstHome, secondHome + 15)]),
    )

    expect(currentGeometry(result)).toEqual([
      {
        bid: firstHome,
        eid: firstHome + 15,
        size: 16,
        bandLabel: '16合区',
        sourceRegionIds: [30],
        unionIds: [first.unionId],
      },
      {
        bid: secondHome,
        eid: secondHome + 15,
        size: 16,
        bandLabel: '16合区',
        sourceRegionIds: [31],
        unionIds: [second.unionId],
      },
    ])
    expect(observedGeometry(result).map(({ bid, eid, size, boundaryEvidence }) => ({
      bid, eid, size, boundaryEvidence,
    }))).toEqual([
      { bid: firstHome, eid: firstHome + 15, size: 16, boundaryEvidence: 'member_span' },
      { bid: secondHome, eid: secondHome + 15, size: 16, boundaryEvidence: 'member_span' },
    ])
  })

  it('does not fold across an eight-server physical gap or let export coverage bleed from the neighbor', () => {
    const firstStart = 3_140_001
    const secondStart = firstStart + 12
    const first = memberSpan(40, firstStart, firstStart, 4, 1)
    const second = memberSpan(41, secondStart, secondStart, 4, 2)
    const sourceRegions = [
      sourceRegion(40, 1, 4, firstStart, firstStart + 3),
      sourceRegion(41, 2, 4, secondStart, secondStart + 3),
    ]
    const referenceIndex = reference([mountain(1, firstStart, firstStart + 15)])
    const result = infer(sourceRegions, [...first.rows, ...second.rows], referenceIndex)

    expect(currentGeometry(result)).toEqual([
      {
        bid: firstStart,
        eid: firstStart + 3,
        size: 4,
        bandLabel: '4合区',
        sourceRegionIds: [40],
        unionIds: [first.unionId],
      },
      {
        bid: secondStart,
        eid: secondStart + 3,
        size: 4,
        bandLabel: '4合区',
        sourceRegionIds: [41],
        unionIds: [second.unionId],
      },
    ])

    const exported = annotateExportServerSequence(result, referenceIndex)
    expect(exported.currentByUnionId?.get(first.unionId)).toMatchObject({
      bid: firstStart,
      eid: firstStart + 3,
      size: 4,
      exportServerSequence: {
        start: expectedExportStart(firstStart),
        end: expectedExportStart(firstStart) + 3,
      },
    })
    expect(exported.currentByUnionId?.get(second.unionId)).toMatchObject({
      bid: secondStart,
      eid: secondStart + 3,
      size: 4,
      exportServerSequence: {
        start: expectedExportStart(firstStart) + 12,
        end: expectedExportStart(firstStart) + 15,
      },
    })
    expect(exported.currentByUnionId?.get(first.unionId))
      .not.toBe(exported.currentByUnionId?.get(second.unionId))
  })

  it('preserves a legal legacy null-bound fold when every source proves the same physical range and home', () => {
    const firstServer = 3_150_001
    const first = memberSpan(50, firstServer, firstServer, 8, 1)
    const second = memberSpan(51, firstServer, firstServer, 8, 2)
    const result = infer(
      [sourceRegion(50, 1, 4), sourceRegion(51, 2, 4)],
      [...first.rows, ...second.rows],
      reference([mountain(1, firstServer, firstServer + 7)]),
    )

    expect(currentGeometry(result)).toEqual([{
      bid: firstServer,
      eid: firstServer + 7,
      size: 8,
      bandLabel: '8合区',
      sourceRegionIds: [50, 51],
      unionIds: [first.unionId, second.unionId].sort(),
    }])
    expect(observedGeometry(result)).toEqual([{
      bid: firstServer,
      eid: firstServer + 7,
      size: 8,
      boundaryEvidence: 'member_span',
      sourceRegionIds: [50, 51],
      unionIds: [first.unionId, second.unionId].sort(),
      homeServerIds: [firstServer, firstServer],
      observedServerCounts: [8, 8],
    }])
  })

  it('uses width-aware physical families instead of raw numeric home distance across 6/7-digit IDs', () => {
    const sixDigitHome = 999_999
    const sevenDigitHome = 1_000_001
    const first = memberSpan(60, sixDigitHome, sixDigitHome - 7, 8, 1)
    const second = memberSpan(61, sevenDigitHome, sevenDigitHome, 8, 2)
    const result = infer(
      [sourceRegion(60, 1, 4), sourceRegion(61, 2, 4)],
      [...first.rows, ...second.rows],
      reference([
        mountain(1, sixDigitHome - 7, sixDigitHome),
        mountain(2, sevenDigitHome, sevenDigitHome + 7),
      ]),
    )

    // Numerically these homes look adjacent (and therefore fit in an 8-tier),
    // but they belong to separate six- and seven-digit server families.
    expect(sevenDigitHome - sixDigitHome + 1).toBeLessThanOrEqual(8)
    expect(currentGeometry(result)).toEqual([
      {
        bid: sixDigitHome - 7,
        eid: sixDigitHome,
        size: 8,
        bandLabel: '8合区',
        sourceRegionIds: [60],
        unionIds: [first.unionId],
      },
      {
        bid: sevenDigitHome,
        eid: sevenDigitHome + 7,
        size: 8,
        bandLabel: '8合区',
        sourceRegionIds: [61],
        unionIds: [second.unionId],
      },
    ])
    expect(new Set(Object.values(result.nextState.observedRegions || {})
      .map((region) => region.sequenceKey)).size).toBe(2)
  })

  it('re-reads split home spans without members and keeps source, union, resolver, and export ownership symmetric', () => {
    const firstHome = 3_160_001
    const secondHome = firstHome + 8
    const first = memberSpan(70, firstHome, firstHome, 8, 1)
    const second = memberSpan(71, secondHome, secondHome, 8, 2)
    const sourceRegions = [sourceRegion(70, 1, 4), sourceRegion(71, 2, 4)]
    const referenceIndex = reference([mountain(1, firstHome, secondHome + 7)])
    const initial = infer(sourceRegions, [...first.rows, ...second.rows], referenceIndex)
    const reread = infer(sourceRegions, [], referenceIndex, initial.nextState)

    expect(currentGeometry(reread)).toEqual(currentGeometry(initial))
    expect(observedGeometry(reread)).toEqual(observedGeometry(initial))

    const resolver = createCurrentRegionGuildResolver(reread)
    const firstOwner = reread.currentByUnionId?.get(first.unionId)
    const secondOwner = reread.currentByUnionId?.get(second.unionId)
    expect(firstOwner).toBeTruthy()
    expect(secondOwner).toBeTruthy()
    expect(firstOwner).not.toBe(secondOwner)
    expect(resolver(70, first.unionId, secondHome)).toBe(firstOwner)
    expect(resolver(71, second.unionId, firstHome)).toBe(secondOwner)
    expect(firstOwner).toMatchObject({ bid: firstHome, eid: firstHome + 7, size: 8, unionIds: [first.unionId] })
    expect(secondOwner).toMatchObject({ bid: secondHome, eid: secondHome + 7, size: 8, unionIds: [second.unionId] })

    const exported = annotateExportServerSequence(reread, referenceIndex)
    const exportedFirst = exported.currentByUnionId?.get(first.unionId)
    const exportedSecond = exported.currentByUnionId?.get(second.unionId)
    expect(exportedFirst).toMatchObject({
      bid: firstHome,
      eid: firstHome + 7,
      exportServerSequence: {
        start: expectedExportStart(firstHome),
        end: expectedExportStart(firstHome) + 7,
      },
    })
    expect(exportedSecond).toMatchObject({
      bid: secondHome,
      eid: secondHome + 7,
      exportServerSequence: {
        start: expectedExportStart(firstHome) + 8,
        end: expectedExportStart(firstHome) + 15,
      },
    })
    expect(exported.currentBySourceId.get(70)).toBe(exportedFirst)
    expect(exported.currentBySourceId.get(71)).toBe(exportedSecond)
    expect(exported.currentByUnionId?.get(first.unionId)).toBe(exportedFirst)
    expect(exported.currentByUnionId?.get(second.unionId)).toBe(exportedSecond)
    expect(createCurrentRegionGuildResolver(exported)(70, first.unionId)).toBe(exportedFirst)
    expect(createCurrentRegionGuildResolver(exported)(71, second.unionId)).toBe(exportedSecond)
  })

  it('splits two old partial 4+4 folds at exact 8-spans and routes every observed source across reread', () => {
    const base = 3_830_001
    const partialAliasBefore = 1512
    const firstTrusted = 1513
    const secondTrusted = 1514
    const partialAliasAfter = 1515
    const sourceRegions = [
      sourceRegion(partialAliasBefore, 1, 4),
      sourceRegion(firstTrusted, 2, 4, base + 4, base + 7),
      sourceRegion(secondTrusted, 3, 4, base + 8, base + 11),
      sourceRegion(partialAliasAfter, 4, 4),
    ]
    const firstAliasSpan = memberSpan(partialAliasBefore, base, base, 8, 1)
    const firstTrustedSpan = memberSpan(firstTrusted, base + 4, base, 8, 2)
    const secondTrustedSpan = memberSpan(secondTrusted, base + 8, base + 8, 8, 4)
    const nextPartialAliasSpan = memberSpan(partialAliasAfter, base + 12, base + 8, 8, 5)
    const referenceIndex = reference([mountain(1, base, base + 15)])
    const result = infer(
      sourceRegions,
      [
        ...firstAliasSpan.rows,
        ...firstTrustedSpan.rows,
        ...secondTrustedSpan.rows,
        ...nextPartialAliasSpan.rows,
      ],
      referenceIndex,
    )
    const firstBounds = { bid: base, eid: base + 7 }
    const secondBounds = { bid: base + 8, eid: base + 15 }
    const firstOwner = result.currentByUnionId?.get(firstAliasSpan.unionId)
    const secondOwner = result.currentByUnionId?.get(secondTrustedSpan.unionId)

    expect(currentGeometry(result)).toEqual([
      {
        ...firstBounds,
        size: 8,
        bandLabel: '8合区',
        sourceRegionIds: [partialAliasBefore, firstTrusted],
        unionIds: [firstAliasSpan.unionId, firstTrustedSpan.unionId].sort(),
      },
      {
        ...secondBounds,
        size: 8,
        bandLabel: '8合区',
        sourceRegionIds: [secondTrusted, partialAliasAfter],
        unionIds: [secondTrustedSpan.unionId, nextPartialAliasSpan.unionId].sort(),
      },
    ])
    expect(firstOwner).toMatchObject({ ...firstBounds, size: 8 })
    expect(secondOwner).toMatchObject({ ...secondBounds, size: 8 })
    expect(firstOwner).not.toBe(secondOwner)
    expectBoundedNonOverlapping(result, base, base + 15)
    expectSourceCoverage(result, new Map([
      [partialAliasBefore, 1],
      [firstTrusted, 1],
      [secondTrusted, 1],
      [partialAliasAfter, 1],
    ]))

    // Source 1515 and its members have one canonical owner, so source-only
    // lookup is useful.
    expect(Object.values(result.nextState.observedRegions || {})
      .flatMap((region) => region.sourceRegionIds)).toContain(partialAliasAfter)
    expect(result.currentBySourceId.get(partialAliasAfter)).toBe(secondOwner)
    expect(currentRegionForSource(result, partialAliasAfter)).toBe(secondOwner)
    expect(result.currentBySourceId.get(partialAliasBefore)).toBe(firstOwner)
    expect(currentRegionForSource(result, partialAliasBefore)).toBe(firstOwner)
    expect(currentRegionForGuild(result, partialAliasAfter, secondTrustedSpan.unionId))
      .toBe(secondOwner)

    const reread = infer(sourceRegions, [], referenceIndex, result.nextState)
    expect(currentGeometry(reread)).toEqual(currentGeometry(result))
    expectBoundedNonOverlapping(reread, base, base + 15)
    expectSourceCoverage(reread, new Map([
      [partialAliasBefore, 1],
      [firstTrusted, 1],
      [secondTrusted, 1],
      [partialAliasAfter, 1],
    ]))
    expect(currentRegionForSource(reread, partialAliasAfter)).toMatchObject({ ...secondBounds, size: 8 })
    expect(reread.currentBySourceId.get(partialAliasBefore)).toMatchObject({ ...firstBounds, size: 8 })
  })

  it('keeps the exact source2+3 32-span while sparse source1 and source4 prevent floor cross-expansion', () => {
    const base = 3_840_001
    const sourceRegions = [
      sourceRegion(1, 1, 16, base, base + 15),
      sourceRegion(2, 2, 16, base + 16, base + 31),
      sourceRegion(3, 3, 16, base + 32, base + 47),
      sourceRegion(4, 4, 16, base + 48, base + 63),
    ]
    const sparseFirst = memberSpan(1, base, base, 4, 1)
    const exactMiddle = memberSpan(2, base + 31, base + 16, 32, 2)
    const sparseLast = memberSpan(4, base + 48, base + 48, 4, 4)
    const referenceIndex = reference([mountain(1, base, base + 63)])
    const result = infer(
      sourceRegions,
      [...sparseFirst.rows, ...exactMiddle.rows, ...sparseLast.rows],
      referenceIndex,
    )

    expect(currentGeometry(result)).toEqual([
      {
        bid: base,
        eid: base + 15,
        size: 16,
        bandLabel: '16合区',
        sourceRegionIds: [1],
        unionIds: [sparseFirst.unionId],
      },
      {
        bid: base + 16,
        eid: base + 47,
        size: 32,
        bandLabel: '32合区',
        sourceRegionIds: [2, 3],
        unionIds: [exactMiddle.unionId],
      },
      {
        bid: base + 48,
        eid: base + 63,
        size: 16,
        bandLabel: '16合区',
        sourceRegionIds: [4],
        unionIds: [sparseLast.unionId],
      },
    ])
    expect(currentRegionForGuild(result, 2, exactMiddle.unionId)).toMatchObject({
      bid: base + 16,
      eid: base + 47,
      size: 32,
      sourceRegionIds: [2, 3],
    })
    expect(result.currentBySourceId.get(1)).toMatchObject({
      bid: base,
      eid: base + 15,
      size: 16,
    })
    expectBoundedNonOverlapping(result, base, base + 63)
    expectSourceCoverage(result, new Map([[1, 1], [2, 1], [3, 1], [4, 1]]))

    const reread = infer(sourceRegions, [], referenceIndex, result.nextState)
    expect(currentGeometry(reread)).toEqual(currentGeometry(result))
    expect(currentRegionForGuild(reread, 2, exactMiddle.unionId)).toMatchObject({
      bid: base + 16,
      eid: base + 47,
      size: 32,
      sourceRegionIds: [2, 3],
    })
    expect(reread.currentBySourceId.get(1)).toMatchObject({
      bid: base,
      eid: base + 15,
      size: 16,
    })
    expectBoundedNonOverlapping(reread, base, base + 63)
    expectSourceCoverage(reread, new Map([[1, 1], [2, 1], [3, 1], [4, 1]]))
  })

  it('keeps shared-source aliases ambiguous when an unobserved source has only an empty bookmark', () => {
    const base = 3_850_001
    const sharedFirst = memberSpan(1512, base, base, 8, 1)
    const sharedSecond = memberSpan(1512, base + 8, base + 8, 8, 2)
    const firstTrusted = memberSpan(1513, base + 4, base, 8, 3)
    const secondTrusted = memberSpan(1514, base + 8, base + 8, 8, 4)
    const sourceRegions = [
      sourceRegion(1512, 1, 4),
      sourceRegion(1513, 2, 4, base + 4, base + 7),
      sourceRegion(1514, 3, 4, base + 8, base + 11),
      sourceRegion(1515, 4, 4),
    ]
    const referenceIndex = reference([mountain(1, base, base + 15)])
    const result = infer(
      sourceRegions,
      [
        ...sharedFirst.rows,
        ...sharedSecond.rows,
        ...firstTrusted.rows,
        ...secondTrusted.rows,
      ],
      referenceIndex,
    )
    const firstBounds = { bid: base, eid: base + 7 }
    const secondBounds = { bid: base + 8, eid: base + 15 }
    const firstOwner = result.currentByUnionId?.get(sharedFirst.unionId)
    const secondOwner = result.currentByUnionId?.get(sharedSecond.unionId)
    const bookmark = result.regions.find((region) =>
      region.bid == null && region.eid == null &&
      region.sourceRegionIds.includes(1515) &&
      (region.unionIds || []).length === 0)

    expect(currentGeometry(result).filter((region) => region.bid != null && region.eid != null))
      .toEqual([
        {
          ...firstBounds,
          size: 8,
          bandLabel: '8合区',
          sourceRegionIds: [1512, 1513],
          unionIds: [sharedFirst.unionId, firstTrusted.unionId].sort(),
        },
        {
          ...secondBounds,
          size: 8,
          bandLabel: '8合区',
          sourceRegionIds: [1512, 1514],
          unionIds: [sharedSecond.unionId, secondTrusted.unionId].sort(),
        },
      ])
    expect(firstOwner).toMatchObject({ ...firstBounds, size: 8, sourceRegionIds: [1512, 1513] })
    expect(secondOwner).toMatchObject({ ...secondBounds, size: 8, sourceRegionIds: [1512, 1514] })
    expect(firstOwner).not.toBe(secondOwner)
    const physicalCatalog = {
      ...result,
      regions: result.regions.filter((region) => region.bid != null && region.eid != null),
    }
    expectBoundedNonOverlapping(physicalCatalog, base, base + 15)
    expect(result.currentByUnionId?.get(firstTrusted.unionId)).toBe(firstOwner)
    expect(result.currentByUnionId?.get(secondTrusted.unionId)).toBe(secondOwner)
    expect(currentRegionForGuild(result, 1512, sharedFirst.unionId)).toBe(firstOwner)
    expect(currentRegionForGuild(result, 1512, sharedSecond.unionId)).toBe(secondOwner)
    expect(currentRegionForGuild(result, 1513, firstTrusted.unionId)).toBe(firstOwner)
    expect(currentRegionForGuild(result, 1514, secondTrusted.unionId)).toBe(secondOwner)

    // Source 1512 has two proven physical owners, so source-only routing must
    // stay ambiguous rather than silently picking either one. Source 1515 has
    // no members and therefore cannot be assigned to the second physical card.
    expect(result.currentBySourceId.has(1512)).toBe(false)
    expect(currentRegionForSource(result, 1512)).toBeNull()
    expect(bookmark).toBeDefined()
    expect(result.currentBySourceId.get(1515)).toBe(bookmark)
    expect(currentRegionForSource(result, 1515)).toBe(bookmark)
    expect(currentRegionForSource(result, 1515)).not.toBe(secondOwner)
    expect(bookmark).toMatchObject({
      bid: null,
      eid: null,
      sourceRegionIds: expect.arrayContaining([1515]),
    })
    expect(bookmark?.unionIds || []).toEqual([])

    const exported = annotateExportServerSequence(result, referenceIndex)
    expect(exported.currentByUnionId?.get(sharedFirst.unionId)).toMatchObject({
      ...firstBounds,
      exportServerSequence: {
        start: expectedExportStart(base),
        end: expectedExportStart(base) + 7,
      },
    })
    expect(exported.currentByUnionId?.get(sharedSecond.unionId)).toMatchObject({
      ...secondBounds,
      exportServerSequence: {
        start: expectedExportStart(base) + 8,
        end: expectedExportStart(base) + 15,
      },
    })
    const exportedBookmark = exported.regions.find((region) => region.id === bookmark?.id)
    expect(exportedBookmark?.exportServerSequence).toBeUndefined()
    expect(exported.currentBySourceId.has(1512)).toBe(false)
    expect(exported.currentBySourceId.get(1515)).toBe(exportedBookmark)
    expect(exported.currentBySourceId.get(1515)).not.toBe(exported.currentByUnionId?.get(sharedSecond.unionId))
    expect(resolveExportRegions('self', 1515, exported.regions)).toEqual([])
    expect(() => resolveExportRegions('next', 1515, exported.regions)).toThrow()
    expect(() => resolveExportRegions('next', bookmark!.id, exported.regions)).toThrow()
  })
})
