import { describe, expect, it } from 'vitest'
import type { CurrentRegionDefinition, MergeTier } from '../src/localData/types.ts'
import type { ObservedMountainRange } from './observedCrossCatalog.ts'
import { applyCurrentRegionTierFloor } from './currentRegionTierFloor.ts'

const SEQUENCE = 'servers:7:3114369'

function mountains(): ObservedMountainRange[] {
  return [
    { sid: 719, name: '玄岚', bid: 3_114_369, eid: 3_114_384, sequenceKey: SEQUENCE },
    { sid: 720, name: '古剑', bid: 3_114_385, eid: 3_114_400, sequenceKey: SEQUENCE },
    { sid: 721, name: '雁霞', bid: 3_114_401, eid: 3_114_420, sequenceKey: SEQUENCE },
    { sid: 722, name: '衔月', bid: 3_114_421, eid: 3_114_440, sequenceKey: SEQUENCE },
    { sid: 723, name: '婆娑', bid: 3_114_441, eid: 3_114_460, sequenceKey: SEQUENCE },
    { sid: 724, name: '玄紫', bid: 3_114_461, eid: 3_114_480, sequenceKey: SEQUENCE },
  ]
}

function definition(
  id: number,
  sourceRegionIds: number[],
  bid: number | null,
  eid: number | null,
  size: MergeTier,
  unionIds: string[] = [],
  sortOrder = id,
): CurrentRegionDefinition {
  return {
    id,
    sourceRegionIds,
    ...(unionIds.length ? { unionIds } : {}),
    name: `fixture-${id}`,
    displayName: `fixture-${id}`,
    sortOrder,
    bid,
    eid,
    minSid: 719,
    maxSid: 724,
    size,
    bandLabel: size === 1 ? '不合区' : `${size}合区` as CurrentRegionDefinition['bandLabel'],
  }
}

function mainInput(): CurrentRegionDefinition[] {
  const left = definition(1, [1043, 1044], 3_114_369, 3_114_400, 32, ['31143701234'], 1)
  const middle = definition(2, [1046], 3_114_401, 3_114_416, 16, ['31144154987'], 2)
  const right = definition(
    3,
    [1048, 1049],
    3_114_433,
    3_114_464,
    32,
    ['31144645414', '31144475621'],
    3,
  )
  return [left, middle, right]
}

function physicalRanges(regions: readonly CurrentRegionDefinition[]): string[] {
  return regions
    .filter((region) => region.bid != null && region.eid != null)
    .map((region) => `${region.bid}-${region.eid}`)
}

describe('applyCurrentRegionTierFloor', () => {
  it('raises only the immediately preceding lower range and does not borrow the later 32-range', () => {
    const source = mainInput()
    const middle = source[1] as CurrentRegionDefinition & {
      boundaryEvidence?: 'member_span'
    }
    middle.boundaryEvidence = 'member_span'
    middle.exportBoundarySource = 'member_span'
    middle.exportServerSequence = {
      sequenceKey: SEQUENCE,
      prefix: '31',
      origin: 1_143_369,
      start: 1_143_401,
      end: 1_143_416,
    }
    middle.exportNumbering = {
      sequenceKey: 'stale-numbering',
      start: 21,
      end: 36,
      unitSize: 16,
    }
    const before = structuredClone(source)

    const result = applyCurrentRegionTierFloor(source, mountains())

    expect(result).toHaveLength(3)
    expect(result[0]).toBe(source[0])
    expect(result[2]).toBe(source[2])
    expect(result[1]).toMatchObject({
      id: 2,
      sourceRegionIds: [1046],
      unionIds: ['31144154987'],
      bid: 3_114_401,
      eid: 3_114_432,
      size: 32,
      bandLabel: '32合区',
      name: '雁霞山1服-衔月山12服',
      displayName: '雁霞山1服-衔月山12服',
      minSid: 721,
      maxSid: 722,
      sequenceKey: SEQUENCE,
      sequenceBaseServerId: 3_114_369,
    })
    expect(result[1]).not.toHaveProperty('boundaryEvidence')
    expect(result[1]).not.toHaveProperty('exportBoundarySource')
    expect(result[1]).not.toHaveProperty('exportServerSequence')
    expect(result[1]).not.toHaveProperty('exportNumbering')
    expect(source).toEqual(before)
    expect(physicalRanges(result)).toEqual(['3114369-3114400', '3114401-3114432', '3114433-3114464'])
    expect(result.flatMap((region) => region.sourceRegionIds)).toEqual([1043, 1044, 1046, 1048, 1049])
    expect(result.flatMap((region) => region.unionIds || []).sort()).toEqual([
      '31143701234',
      '31144154987',
      '31144475621',
      '31144645414',
    ])
  })

  it('deduplicates an existing correct floor row while preserving unique provenance and unions', () => {
    const rows = mainInput()
    const existing = definition(4, [2046], 3_114_401, 3_114_432, 32, ['31144201234'], 4)
    const result = applyCurrentRegionTierFloor([rows[0], rows[1], existing, rows[2]], mountains())

    expect(result).toHaveLength(3)
    const floor = result.find((region) => region.bid === 3_114_401)
    expect(floor).toMatchObject({
      id: 4,
      sourceRegionIds: [1046, 2046],
      unionIds: ['31144154987', '31144201234'],
      bid: 3_114_401,
      eid: 3_114_432,
      size: 32,
    })
    expect(physicalRanges(result)).toEqual(['3114369-3114400', '3114401-3114432', '3114433-3114464'])
    expect(new Set(result.flatMap((region) => region.unionIds || [])).size)
      .toBe(result.flatMap((region) => region.unionIds || []).length)
  })

  it('coalesces fully contained lower peers without importing adjacent high-tier provenance', () => {
    const source = mainInput()
    const firstHalf = definition(4, [2046], 3_114_401, 3_114_416, 16, ['31144154987'], 4)
    const secondHalf = definition(5, [2047], 3_114_417, 3_114_432, 16, ['31144201234'], 5)
    const result = applyCurrentRegionTierFloor([source[0], firstHalf, secondHalf, source[2]], mountains())

    expect(result).toHaveLength(3)
    expect(result[1]).toMatchObject({
      sourceRegionIds: [2046, 2047],
      unionIds: ['31144154987', '31144201234'],
      bid: 3_114_401,
      eid: 3_114_432,
      size: 32,
    })
    expect(result[2]).toBe(source[2])
    expect(physicalRanges(result)).toEqual(['3114369-3114400', '3114401-3114432', '3114433-3114464'])
    expect(result[1].sourceRegionIds).not.toContain(1048)
    expect(result[1].sourceRegionIds).not.toContain(1049)
  })

  it('rejects a partial overlap at the candidate edge instead of shifting either neighbor', () => {
    const source = mainInput()
    const conflict = definition(4, [77], 3_114_429, 3_114_436, 8, ['31144301234'], 4)
    const input = [...source, conflict]

    const result = applyCurrentRegionTierFloor(input, mountains())

    expect(result).toEqual(input)
    expect(result[1].size).toBe(16)
    expect(result[2].bid).toBe(3_114_433)
  })

  it('does not promote through a missing physical mountain slice', () => {
    const source = mainInput()
    const brokenTopology = mountains().map((mountain) => (
      mountain.sid === 722 ? { ...mountain, bid: 3_114_425 } : mountain
    ))

    const result = applyCurrentRegionTierFloor(source, brokenTopology)

    expect(result).toEqual(source)
  })

  it('does not use an anchor from a different sequence partition', () => {
    const source = mainInput()
    const split = mountains().map((mountain) => (
      mountain.sid >= 722 ? { ...mountain, sequenceKey: 'servers:7:3114421' } : mountain
    ))

    const result = applyCurrentRegionTierFloor(source, split)

    expect(result).toEqual(source)
  })

  it('leaves blank and unbounded rows unchanged', () => {
    const unbounded = definition(1, [10], null, null, 16, ['31144154987'])
    const blank = definition(2, [], null, null, 1)
    const source = [unbounded, blank]

    const result = applyCurrentRegionTierFloor(source, mountains())

    expect(result).toEqual(source)
    expect(result[0]).toBe(unbounded)
    expect(result[1]).toBe(blank)
  })

  it('does not mutate the input arrays or nested provenance', () => {
    const source = mainInput()
    const before = structuredClone(source)

    applyCurrentRegionTierFloor(source, mountains())

    expect(source).toEqual(before)
    expect(source[1].sourceRegionIds).toEqual([1046])
    expect(source[1].unionIds).toEqual(['31144154987'])
  })

  it('recomputes mutated region facts on a later call instead of retaining a cross-call cache', () => {
    const source = mainInput()
    const first = applyCurrentRegionTierFloor(source, mountains())
    expect(first[1]).toMatchObject({ bid: 3_114_401, eid: 3_114_432, size: 32 })

    // The same source object is deliberately changed between independent calls.
    source[1].eid = 3_114_410
    const second = applyCurrentRegionTierFloor(source, mountains())

    expect(second[1]).toBe(source[1])
    expect(second[1]).toMatchObject({ bid: 3_114_401, eid: 3_114_410, size: 16 })
    expect(first[1]).toMatchObject({ bid: 3_114_401, eid: 3_114_432, size: 32 })
  })

  it('returns the same projection when the same unchanged input is reused', () => {
    const source = mainInput()
    const before = structuredClone(source)
    const first = applyCurrentRegionTierFloor(source, mountains())
    const second = applyCurrentRegionTierFloor(source, mountains())

    expect(first).toEqual(second)
    expect(first[1]).not.toBe(second[1])
    expect(source).toEqual(before)
  })
})
