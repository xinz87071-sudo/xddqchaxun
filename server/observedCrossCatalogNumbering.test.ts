import { describe, expect, it } from 'vitest'
import {
  buildObservedCrossCatalog,
  canonicalObservedRegionKey,
  normaliseObservedMountainRanges,
  observedMergeGridBase,
  observedRangeIsCovered,
} from './observedCrossCatalog.ts'
import type { RegionMergeObservedRegion } from '../src/localData/types.ts'
import type { RegionMemberEvidenceRow } from './regionMergeInference.ts'

const observedAt = '2026-10-08T12:00:00Z'

// Compact, fully covered reference intervals for the production family-31
// numbering pattern. The first interval represents ordinals 1..5000 in the
// six-digit encoding; the second begins at ordinal 5001 in the seven-digit
// encoding. Keeping two intervals makes the width transition explicit while
// avoiding a copied mountain catalog in this regression.
const compactProductionNumbering = {
  mountains: [
    { sid: 1, name: '六位起点', bid: 310001, eid: 315000 },
    { sid: 2, name: '七位区间', bid: 3105001, eid: 3119999 },
  ],
}

function memberRows(
  regionId: number,
  unionId: string,
  serverIds: readonly number[],
): RegionMemberEvidenceRow[] {
  return serverIds.map((serverId) => ({ regionId, unionId, serverId, lastSeenAt: observedAt }))
}

function previousNarrowRegion(
  sourceRegionId: number,
  unionId: string,
  homeServerId: number,
  bid: number,
  eid: number,
  observedServerCount: number,
  size: 8 = 8,
): RegionMergeObservedRegion {
  return {
    sequenceKey: 'servers:7:3105001',
    bid,
    eid,
    size,
    name: '旧观察范围',
    displayName: '旧观察范围',
    sortOrder: sourceRegionId,
    minSid: null,
    maxSid: null,
    sourceRegionIds: [sourceRegionId],
    unionIds: [unionId],
    observations: [{
      sourceRegionId,
      unionId,
      homeServerId,
      observedServerCount,
      observedAt: '2026-10-07T12:00:00Z',
    }],
  }
}

describe('observed cross catalog merge-grid numbering', () => {
  it('rejects duplicate topology rows even when the first row covers the entire candidate', () => {
    const mountains = normaliseObservedMountainRanges({ mountains: [
      { sid: 1, name: '起点', bid: 310001, eid: 310020 },
      { sid: 2, name: '重复范围', bid: 310001, eid: 310020 },
    ] })
    expect(mountains[0].sequenceKey).toBe(mountains[1].sequenceKey)
    expect(observedRangeIsCovered(mountains[0].sequenceKey, 310001, 310004, mountains)).toBe(false)
  })

  it('keeps the family ordinal origin across the six-to-seven digit transition', () => {
    const mountains = normaliseObservedMountainRanges(compactProductionNumbering)
    const sixDigitHome = mountains.find((mountain) => mountain.sid === 1)!
    const sevenDigitHome = mountains.find((mountain) => mountain.sid === 2)!

    expect(sevenDigitHome.sequenceKey).toBe('servers:7:3105001')
    expect(observedMergeGridBase(sixDigitHome, mountains)).toBe(310001)
    // The first seven-digit mountain is ordinal 5001, not a new grid origin.
    expect(sevenDigitHome.bid).toBe(3105001)
    expect(observedMergeGridBase(sevenDigitHome, mountains)).toBe(3100001)
  })

  it('falls back to the local sequence anchor when sid=1 coverage is incomplete or discontinuous', () => {
    const partial = normaliseObservedMountainRanges({
      mountains: [{ sid: 717, name: '局部参考', bid: 3114337, eid: 3114368 }],
    })
    expect(observedMergeGridBase(partial[0], partial)).toBe(3114337)

    const withOrdinalGap = normaliseObservedMountainRanges({
      mountains: [
        { sid: 1, name: '起点', bid: 310001, eid: 315000 },
        // Ordinal 5001 is absent between the two compact intervals.
        { sid: 2, name: '缺口后', bid: 3105002, eid: 3119999 },
      ],
    })
    expect(observedMergeGridBase(withOrdinalGap[1], withOrdinalGap)).toBe(3105002)

    const duplicateOrigin = normaliseObservedMountainRanges({
      mountains: [
        { sid: 1, name: '起点一', bid: 310001, eid: 315000 },
        { sid: 1, name: '起点二', bid: 3105001, eid: 3105020 },
        { sid: 2, name: '当前段', bid: 3105021, eid: 3119999 },
      ],
    })
    expect(observedMergeGridBase(duplicateOrigin[2], duplicateOrigin)).toBe(3105001)
  })

  it('prepares grid origins once per immutable array and never reuses a different array result', () => {
    const continuous = normaliseObservedMountainRanges({
      mountains: [
        { sid: 1, name: '六位起点', bid: 310001, eid: 315000 },
        { sid: 2, name: '七位前段', bid: 3105001, eid: 3105020 },
        { sid: 3, name: '七位home', bid: 3105021, eid: 3119999 },
      ],
    })
    const withGap = normaliseObservedMountainRanges({
      mountains: [
        { sid: 1, name: '六位起点', bid: 310001, eid: 315000 },
        { sid: 2, name: '七位前段', bid: 3105001, eid: 3105019 },
        // Same home and sequence key as the other array, but ordinal 5020 is
        // absent from this topology, so the global origin is not trustworthy.
        { sid: 3, name: '七位home', bid: 3105021, eid: 3119999 },
      ],
    })
    const continuousHome = continuous.find((mountain) => mountain.sid === 3)!
    const gapHome = withGap.find((mountain) => mountain.sid === 3)!

    expect(Object.isFrozen(continuous)).toBe(true)
    expect(Object.isFrozen(continuousHome)).toBe(true)
    expect(gapHome).toMatchObject({
      sid: continuousHome.sid,
      bid: continuousHome.bid,
      eid: continuousHome.eid,
      sequenceKey: continuousHome.sequenceKey,
    })
    expect(observedMergeGridBase(continuousHome, continuous)).toBe(3100001)
    // A WeakMap keyed by the immutable array identity prevents the complete
    // chain prepared above from leaking into this distinct, discontinuous one.
    expect(observedMergeGridBase(gapHome, withGap)).toBe(3105001)
  })

  it('replays the two persisted 8-card regressions from their actual distinct server lists', () => {
    const source1042Servers = [
      3114337, 3114338, 3114339, 3114340, 3114341, 3114342,
      3114344, 3114345, 3114346, 3114347, 3114349, 3114351,
      3114354, 3114357, 3114359, 3114360, 3114361, 3114363,
      3114365, 3114367,
    ]
    const source1046Servers = Array.from({ length: 15 }, (_, index) => 3114402 + index)
    const source1042Union = '31143373022'
    const source1046Union = '31144154987'
    const source1042Previous = previousNarrowRegion(1042, source1042Union, 3114337, 3114337, 3114344, 7)
    const source1046Previous = previousNarrowRegion(1046, source1046Union, 3114415, 3114409, 3114416, 8)
    const previous = {
      [canonicalObservedRegionKey(source1042Previous.sequenceKey, source1042Previous.bid, source1042Previous.eid)]: source1042Previous,
      [canonicalObservedRegionKey(source1046Previous.sequenceKey, source1046Previous.bid, source1046Previous.eid)]: source1046Previous,
    }

    const result = buildObservedCrossCatalog({
      members: [
        ...memberRows(1042, source1042Union, source1042Servers),
        ...memberRows(1046, source1046Union, source1046Servers),
      ],
      mountainReference: compactProductionNumbering,
      previous,
      observedAt,
    })

    expect(source1042Servers).toHaveLength(20)
    expect(source1046Servers).toEqual([
      3114402, 3114403, 3114404, 3114405, 3114406,
      3114407, 3114408, 3114409, 3114410, 3114411,
      3114412, 3114413, 3114414, 3114415, 3114416,
    ])

    const source1042 = result.bySourceUnion.get(`1042:${source1042Union}`)
    expect(source1042).toMatchObject({
      sequenceKey: 'servers:7:3105001',
      bid: 3114337,
      eid: 3114368,
      size: 32,
      observations: [expect.objectContaining({ observedServerCount: 20 })],
    })
    expect(source1042?.boundaryEvidence).toBeUndefined()

    const source1046 = result.bySourceUnion.get(`1046:${source1046Union}`)
    expect(source1046).toMatchObject({
      sequenceKey: 'servers:7:3105001',
      bid: 3114401,
      eid: 3114416,
      size: 16,
      observations: [expect.objectContaining({ observedServerCount: 15 })],
    })
    expect(source1046?.boundaryEvidence).toBeUndefined()
    expect(Object.values(result.observedRegions)).toHaveLength(2)
  })

  it('does not generate a canonical range across a real gap inside one partial sequence key', () => {
    const mountainReference = {
      mountains: [
        { sid: 1, name: '起点', bid: 310001, eid: 310020 },
        { sid: 2, name: '缺口前', bid: 310021, eid: 310039 },
        // The 8-server hole is small enough to remain in the same legacy
        // sequenceKey, but it must not be treated as covered server slots.
        { sid: 3, name: '缺口后', bid: 310048, eid: 310067 },
      ],
    }
    const unionId = '3100489001'
    const ids = Array.from({ length: 20 }, (_, index) => 310048 + index)
    const mountains = normaliseObservedMountainRanges(mountainReference)
    const homeMountain = mountains.find((mountain) => mountain.sid === 3)!
    expect(homeMountain.sequenceKey).toBe('servers:6:310001')
    expect(observedMergeGridBase(homeMountain, mountains)).toBe(310001)

    const result = buildObservedCrossCatalog({
      members: memberRows(903, unionId, ids),
      mountainReference,
      observedAt,
    })
    const region = result.bySourceUnion.get(`903:${unionId}`)
    expect(region).toMatchObject({ bid: 310048, eid: 310048, size: 1 })
    expect(region?.boundaryEvidence).toBeUndefined()
  })
})
