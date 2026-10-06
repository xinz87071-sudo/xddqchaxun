import { describe, expect, it } from 'vitest'
import type { CurrentRegionDefinition } from './types'
import {
  buildExportOptions,
  exportScopeLabel,
  resolveExportRegions,
  resolveExportRegionIds,
} from './exportScope'

function currentRegion(
  id: number,
  sourceRegionIds: number[],
  size: 1 | 4 | 8 | 16 | 32,
  sortOrder: number,
): CurrentRegionDefinition {
  return {
    id,
    sourceRegionIds,
    name: `当前跨服 ${id}`,
    displayName: `当前跨服 ${id}`,
    sortOrder,
    bid: null,
    eid: null,
    minSid: null,
    maxSid: null,
    size,
    bandLabel: size === 1 ? '不合区' : `${size}合区`,
  }
}

function boundedRegion(
  id: number,
  bid: number,
  size: 1 | 4 | 8 | 16 | 32,
  sortOrder: number,
  metadata: { sequenceKey?: string; sequenceBaseServerId?: number } = {},
): CurrentRegionDefinition {
  return {
    ...currentRegion(id, [id], size, sortOrder),
    bid,
    eid: bid + size - 1,
    ...metadata,
  }
}

function numberedRegion(
  id: number,
  size: 1 | 4 | 8 | 16 | 32,
  start: number,
  end: number,
  sortOrder: number,
  options: {
    sequenceKey?: string
    bid?: number | null
    eid?: number | null
    sourceRegionIds?: number[]
    unitSize?: 1 | 4 | 8 | 16 | 32
  } = {},
): CurrentRegionDefinition {
  const sequenceKey = options.sequenceKey ?? 'numbered:test:16'
  return {
    ...currentRegion(id, options.sourceRegionIds ?? [id], size, sortOrder),
    bid: options.bid ?? null,
    eid: options.eid ?? null,
    exportNumbering: {
      sequenceKey,
      start,
      end,
      unitSize: options.unitSize ?? (size <= 16 ? size : 16),
    },
  }
}

const pairedRegions = [
  currentRegion(371, [371], 32, 1),
  currentRegion(372, [372], 32, 2),
]

function indexedRegion(id: number, start: number, size: 1 | 4 | 8 | 16 | 32, digits = 7) {
  const bid = (digits === 6 ? 310_000 : 3_100_000) + start
  return {
    ...boundedRegion(id, bid, size, 100 - id),
    exportServerSequence: { sequenceKey: 'server-order:31:1', prefix: '31', origin: 1, start, end: start + size - 1 },
  }
}

describe('complete server-index export windows', () => {
  it('keeps disjoint 64 windows across six/seven-digit encodings and input permutations', () => {
    const rows = [indexedRegion(1, 1, 32, 6), indexedRegion(2, 33, 32), indexedRegion(3, 65, 32), indexedRegion(4, 97, 32)]
    for (const regions of [rows, [...rows].reverse(), [rows[2], rows[0], rows[3], rows[1]]]) {
      for (const entry of [1, 2]) expect(resolveExportRegionIds('next', entry, regions)).toEqual([1, 2])
      for (const entry of [3, 4]) expect(resolveExportRegionIds('region64', entry, regions)).toEqual([3, 4])
    }
  })

  it('does not restart at the first collected row or borrow the next group after a missing slot', () => {
    const rows = [indexedRegion(2, 33, 32), indexedRegion(3, 65, 32), indexedRegion(4, 97, 32)]
    expect(() => resolveExportRegionIds('next', 2, rows)).toThrow('尚未凑齐完整 64 合区')
    expect(resolveExportRegionIds('next', 3, rows)).toEqual([3, 4])
    expect(resolveExportRegionIds('next', 4, rows)).toEqual([3, 4])
  })

  it('reserves a missing single slot but advances past an entire missing group without rephasing', () => {
    const rows = [indexedRegion(1, 1, 32), indexedRegion(2, 33, 32), indexedRegion(4, 97, 32),
      indexedRegion(5, 129, 32), indexedRegion(6, 161, 32), indexedRegion(9, 257, 32), indexedRegion(10, 289, 32)]
    expect(() => resolveExportRegionIds('next', 4, rows)).toThrow('尚未凑齐完整 64 合区')
    for (const entry of [5, 6]) expect(resolveExportRegionIds('next', entry, rows)).toEqual([5, 6])
    for (const entry of [9, 10]) expect(resolveExportRegionIds('next', entry, rows)).toEqual([9, 10])
  })

  it('rejects an overlapping alias, an unproved peer, and malformed metadata rather than falling back', () => {
    const first = indexedRegion(1, 1, 32, 6)
    const second = indexedRegion(2, 33, 32)
    expect(() => resolveExportRegionIds('next', 1, [first, second, indexedRegion(3, 1, 32)]))
      .toThrow('尚未凑齐完整 64 合区')
    const { exportServerSequence: _proof, ...unproved } = second
    expect(() => resolveExportRegionIds('next', 1, [first, unproved])).toThrow('尚未凑齐完整 64 合区')
    const malformed = { ...first, exportServerSequence: { ...first.exportServerSequence, start: 2 } }
    expect(() => resolveExportRegionIds('next', 1, [malformed, second])).toThrow('尚未凑齐完整 64 合区')
  })

  it.each([4, 8, 16] as const)('preserves origin and reciprocal next groups for current tier %s', (size) => {
    const rows = [indexedRegion(1, 1, size), indexedRegion(2, size + 1, size),
      indexedRegion(4, size * 3 + 1, size), indexedRegion(5, size * 4 + 1, size), indexedRegion(6, size * 5 + 1, size)]
    for (const entry of [1, 2]) expect(resolveExportRegionIds('next', entry, rows)).toEqual([1, 2])
    expect(() => resolveExportRegionIds('next', 4, rows)).toThrow(`尚未凑齐完整 ${size * 2} 合区`)
    for (const entry of [5, 6]) expect(resolveExportRegionIds('next', entry, rows)).toEqual([5, 6])
  })

  it('retains legitimate local physical anchors for a smaller future tier', () => {
    const rows = [indexedRegion(1, 5, 8), indexedRegion(2, 13, 4), indexedRegion(3, 17, 4)]
    expect(resolveExportRegionIds('next', 2, rows)).toEqual([2, 3])
    expect(resolveExportRegionIds('next', 3, rows)).toEqual([2, 3])
  })

  it('corrects stale reference-ID pairs after exact bounds reveal the physical 8-to-16 slots', () => {
    // Published-data regression: IDs jumped inside reference-cross:1319:8.
    // Old ID arithmetic paired 2829+2830 and 2831+2832, half a slot late.
    // The established prior 16-block phase is 19057 (1 mod 16), not ID parity.
    const rows = [indexedRegion(1365, 19057, 16),
      indexedRegion(2828, 19569, 8), indexedRegion(2829, 19577, 8),
      indexedRegion(2830, 19585, 8), indexedRegion(2831, 19593, 8),
      indexedRegion(2832, 19601, 8),
      // The required 19609..19616 slot is not present. Do not use 2831 twice.
      indexedRegion(2834, 19617, 8), indexedRegion(2835, 19625, 8)]
    for (const regions of [rows, [...rows].reverse()]) {
      for (const id of [2828, 2829]) expect(resolveExportRegionIds('next', id, regions)).toEqual([2828, 2829])
      for (const id of [2830, 2831]) expect(resolveExportRegionIds('next', id, regions)).toEqual([2830, 2831])
      for (const id of [2834, 2835]) expect(resolveExportRegionIds('next', id, regions)).toEqual([2834, 2835])
      expect(() => resolveExportRegionIds('next', 2832, regions)).toThrow('尚未凑齐完整 16 合区')
    }
  })

  it('allows a numbered null peer only when its implied window agrees with the server index', () => {
    const sequenceKey = 'reference-cross:1:16'
    const physical = { ...numberedRegion(2, 16, 2, 2, 2, { sequenceKey, bid: 3_100_017, eid: 3_100_032 }),
      exportServerSequence: indexedRegion(2, 17, 16).exportServerSequence }
    const missingBounds = numberedRegion(1, 16, 1, 1, 1, { sequenceKey })
    expect(resolveExportRegionIds('next', 2, [missingBounds, physical])).toEqual([1, 2])
    const shifted = { ...physical, exportNumbering: { ...physical.exportNumbering!, start: 1, end: 1 } }
    const shiftedNull = numberedRegion(3, 16, 2, 2, 3, { sequenceKey })
    expect(() => resolveExportRegionIds('next', 2, [shifted, shiftedNull])).toThrow('尚未凑齐完整 32 合区')
  })

  it.each([false, true])('does not let numbered fallback hide an extra physical peer (proved=%s)', (proved) => {
    const sequenceKey = 'reference-cross:1:4'
    const physical = { ...indexedRegion(1, 1, 4),
      exportNumbering: { sequenceKey, start: 1, end: 1, unitSize: 4 as const } }
    const nullPeer = numberedRegion(2, 4, 2, 2, 2, { sequenceKey })
    // The proved one-server fragment cannot form a complete physical group
    // by itself. A null resolver result must not mean that the conflicting
    // physical fragment can safely be replaced with the null-bound peer.
    const extra = proved ? indexedRegion(3, 5, 1, 6) : boundedRegion(3, 3_100_005, 4, 3)
    for (const entry of [1, 2]) {
      expect(() => resolveExportRegionIds('next', entry, [physical, nullPeer, extra]))
        .toThrow('尚未凑齐完整 8 合区')
    }
  })

  it.each([
    { bid: 3_100_005, eid: null },
    { bid: null, eid: 3_100_008 },
    { bid: 310_004, eid: null },
  ])('rejects a partial-bound peer touching an indexed target window: %o', (bounds) => {
    const rows = [indexedRegion(1, 1, 4), indexedRegion(2, 5, 4),
      { ...currentRegion(3, [3], 4, 3), ...bounds }]
    for (const entry of [1, 2]) {
      expect(() => resolveExportRegionIds('next', entry, rows)).toThrow('尚未凑齐完整 8 合区')
    }
  })
})

describe('resolveExportRegionIds', () => {
  it('uses trusted numbering for mixed null-bound 32 groups without compressing a missing slot', () => {
    const sequenceKey = 'reference-cross:1031:16'
    const regions = [
      numberedRegion(1031, 32, 1031, 1032, 1, { sequenceKey }),
      ...Array.from({ length: 20 }, (_, index) => {
        const id = 1033 + index
        return id === 1047
          ? null
          : numberedRegion(id, 16, id, id, id - 1030, {
            sequenceKey,
            ...(id === 1051 ? { bid: 3_114_481, eid: 3_114_496 } : {}),
          })
      }).filter((region): region is CurrentRegionDefinition => region != null),
    ]

    expect(() => resolveExportRegions('next', 1048, regions))
      .toThrow('尚未凑齐完整 32 合区')
    expect(resolveExportRegions('next', 1049, regions).map((region) => region.id))
      .toEqual([1049, 1050])
    expect(resolveExportRegions('next', 1050, regions).map((region) => region.id))
      .toEqual([1049, 1050])
    // 1051 has a real bid/eid while 1052 is null-bound.  Both entry points
    // must use the same trusted numbering group.
    expect(resolveExportRegions('next', 1051, regions).map((region) => region.id))
      .toEqual([1051, 1052])
    expect(resolveExportRegions('next', 1052, regions).map((region) => region.id))
      .toEqual([1051, 1052])
  })

  it('does not let numbered null edges borrow a peer from another physical 32 group', () => {
    const referenceSequence = 'reference-cross:954:16'
    const physicalSequence = {
      sequenceKey: 'servers:7:3105001',
      sequenceBaseServerId: 3_105_001,
    }
    const regions = [
      {
        ...numberedRegion(1031, 32, 1031, 1032, 1, {
          sequenceKey: referenceSequence,
          bid: 3_113_985,
          eid: 3_114_016,
          unitSize: 16,
        }),
        ...physicalSequence,
      },
      numberedRegion(1287, 16, 1287, 1287, 2, { sequenceKey: referenceSequence }),
      {
        ...numberedRegion(1288, 16, 1288, 1288, 3, {
          sequenceKey: referenceSequence,
          bid: 3_118_273,
          eid: 3_118_288,
        }),
        ...physicalSequence,
      },
      {
        ...numberedRegion(1289, 16, 1289, 1289, 4, {
          sequenceKey: referenceSequence,
          bid: 3_118_289,
          eid: 3_118_304,
        }),
        ...physicalSequence,
      },
      numberedRegion(1290, 16, 1290, 1290, 5, { sequenceKey: referenceSequence }),
    ]

    expect(resolveExportRegions('region32', 1288, regions).map((region) => region.id))
      .toEqual([1288, 1289])
    expect(resolveExportRegions('region32', 1289, regions).map((region) => region.id))
      .toEqual([1288, 1289])
    expect(() => resolveExportRegions('region32', 1287, regions))
      .toThrow('尚未凑齐完整 32 合区')
    expect(() => resolveExportRegions('region32', 1290, regions))
      .toThrow('尚未凑齐完整 32 合区')
  })

  it('does not use null-bound canonical source folds as phase anchors', () => {
    const sequenceKey = 'reference-cross:954:16'
    const regions = [
      // These are source/reference folds, not observed physical server ranges.
      numberedRegion(1027, 32, 1027, 1028, 1, { sequenceKey, unitSize: 16 }),
      numberedRegion(1029, 32, 1029, 1030, 2, { sequenceKey, unitSize: 16 }),
      numberedRegion(1031, 32, 1031, 1032, 3, { sequenceKey, unitSize: 16 }),
      numberedRegion(1048, 16, 1048, 1048, 4, { sequenceKey }),
      numberedRegion(1049, 16, 1049, 1049, 5, { sequenceKey }),
      numberedRegion(1106, 16, 1106, 1106, 6, { sequenceKey }),
      numberedRegion(1107, 16, 1107, 1107, 7, { sequenceKey }),
      numberedRegion(1108, 16, 1108, 1108, 8, { sequenceKey }),
      numberedRegion(1109, 16, 1109, 1109, 9, { sequenceKey }),
      // 1110 is intentionally absent; the valid group is 1108+1109.
    ]

    expect(resolveExportRegions('next', 1048, regions).map((region) => region.id))
      .toEqual([1048, 1049])
    expect(resolveExportRegions('next', 1049, regions).map((region) => region.id))
      .toEqual([1048, 1049])
    expect(resolveExportRegions('next', 1106, regions).map((region) => region.id))
      .toEqual([1106, 1107])
    expect(resolveExportRegions('next', 1107, regions).map((region) => region.id))
      .toEqual([1106, 1107])
    expect(resolveExportRegions('next', 1108, regions).map((region) => region.id))
      .toEqual([1108, 1109])
    expect(resolveExportRegions('next', 1109, regions).map((region) => region.id))
      .toEqual([1108, 1109])
  })

  it('keeps numbered groups stable when input rows are reversed and supports 4/8/16/32/64 targets', () => {
    const cases = [
      {
        size: 4 as const,
        first: 701,
        start: 100,
        scope: 'next' as const,
        expected: [701, 702],
      },
      {
        size: 8 as const,
        first: 711,
        start: 200,
        scope: 'next' as const,
        expected: [711, 712],
      },
      {
        size: 16 as const,
        first: 721,
        start: 300,
        scope: 'next' as const,
        expected: [721, 722],
      },
      {
        size: 32 as const,
        first: 731,
        start: 400,
        scope: 'region64' as const,
        expected: [731, 732],
      },
    ]

    for (const item of cases) {
      const regions = [
        numberedRegion(item.first + 1, item.size, item.start + 1, item.start + 1, 2, {
          sequenceKey: `numbered:${item.size}`,
          unitSize: item.size,
        }),
        numberedRegion(item.first, item.size, item.start, item.start, 1, {
          sequenceKey: `numbered:${item.size}`,
          unitSize: item.size,
        }),
      ]
      expect(resolveExportRegions(item.scope, item.first, regions).map((region) => region.id))
        .toEqual(item.expected)
      expect(resolveExportRegions(item.scope, item.first + 1, regions).map((region) => region.id))
        .toEqual(item.expected)
    }
  })

  it('does not compress numbering holes or reset phase at the first row after a gap', () => {
    const sequenceKey = 'numbered:phase-gap:16'
    const regions = [
      numberedRegion(801, 32, 801, 802, 1, { sequenceKey }),
      numberedRegion(803, 16, 803, 803, 2, { sequenceKey }),
      numberedRegion(804, 16, 804, 804, 3, { sequenceKey }),
      // 805 is intentionally absent.  806 must still seek its 805 partner.
      numberedRegion(806, 16, 806, 806, 4, { sequenceKey }),
      numberedRegion(807, 16, 807, 807, 5, { sequenceKey }),
    ]

    expect(() => resolveExportRegions('next', 806, regions))
      .toThrow('尚未凑齐完整 32 合区')
    expect(resolveExportRegions('next', 803, regions).map((region) => region.id))
      .toEqual([803, 804])
  })

  it('rejects shared numbering slots and explicit sequence or unit conflicts', () => {
    const sharedSlot = [
      numberedRegion(811, 4, 900, 900, 1, {
        sourceRegionIds: [991],
      }),
      numberedRegion(812, 4, 900, 900, 2, {
        sourceRegionIds: [991],
      }),
    ]
    expect(() => resolveExportRegions('next', 811, sharedSlot))
      .toThrow('尚未凑齐完整 8 合区')
    expect(() => resolveExportRegions('next', 991, sharedSlot))
      .toThrow('多个当前范围')

    const sharedDistinctSlots = [
      numberedRegion(813, 4, 901, 901, 1, { sourceRegionIds: [992] }),
      numberedRegion(814, 4, 902, 902, 2, { sourceRegionIds: [992] }),
    ]
    expect(() => resolveExportRegions('next', 813, sharedDistinctSlots))
      .toThrow('尚未凑齐完整 8 合区')

    const differentSequence = [
      numberedRegion(821, 4, 910, 910, 1, { sequenceKey: 'sequence-a' }),
      numberedRegion(822, 4, 911, 911, 2, { sequenceKey: 'sequence-b' }),
    ]
    expect(() => resolveExportRegions('next', 821, differentSequence))
      .toThrow('尚未凑齐完整 8 合区')

    const differentUnit = [
      numberedRegion(831, 4, 920, 920, 1, { sequenceKey: 'sequence-u', unitSize: 4 }),
      // Same sequence, but unit 1 is not allowed to stand in for the unit-4
      // slot expected by the current row.
      numberedRegion(832, 4, 921, 924, 2, { sequenceKey: 'sequence-u', unitSize: 1 }),
    ]
    expect(() => resolveExportRegions('next', 831, differentUnit))
      .toThrow('尚未凑齐完整 8 合区')
  })

  it('rejects partial metadata and contradictory legal bounds in a numbered target', () => {
    const partialMetadata = [
      {
        ...numberedRegion(841, 4, 930, 930, 1, { sequenceKey: 'sequence-partial' }),
        sequenceKey: 'server-sequence-only',
      },
      numberedRegion(842, 4, 931, 931, 2, { sequenceKey: 'sequence-partial' }),
    ]
    expect(() => resolveExportRegions('next', 841, partialMetadata))
      .toThrow('尚未凑齐完整 8 合区')

    const gappedBounds = [
      numberedRegion(851, 4, 940, 940, 1, {
        sequenceKey: 'sequence-bounds', bid: 3_200_001, eid: 3_200_004,
      }),
      numberedRegion(852, 4, 941, 941, 2, {
        sequenceKey: 'sequence-bounds', bid: 3_200_006, eid: 3_200_009,
      }),
    ]
    expect(() => resolveExportRegions('next', 851, gappedBounds))
      .toThrow('尚未凑齐完整 8 合区')
  })

  it('allows an explicitly numbered 64 report group without borrowing a 32 phase', () => {
    const regions = [
      numberedRegion(861, 32, 1_000, 1_000, 1, {
        sequenceKey: 'reference-cross:1000:32', unitSize: 32,
      }),
      numberedRegion(862, 32, 1_001, 1_001, 2, {
        sequenceKey: 'reference-cross:1000:32', unitSize: 32,
      }),
    ]
    expect(resolveExportRegions('region64', 861, regions).map((region) => region.id))
      .toEqual([861, 862])
    expect(resolveExportRegions('region64', 862, regions).map((region) => region.id))
      .toEqual([861, 862])
  })

  it('uses the canonical reference origin when the first numbered slot is absent', () => {
    const sequenceKey = 'reference-cross:1000:16'
    const regions = [
      numberedRegion(871, 16, 1001, 1001, 1, { sequenceKey }),
      numberedRegion(872, 16, 1002, 1002, 2, { sequenceKey }),
      numberedRegion(873, 16, 1003, 1003, 3, { sequenceKey }),
    ]

    // Using the first visible marker (1001) would incorrectly make 1001+1002
    // a 32 group.  The trusted reference origin is 1000, so 1001 still seeks
    // the missing 1000 slot; the next complete group is 1002+1003.
    expect(() => resolveExportRegions('next', 871, regions))
      .toThrow('尚未凑齐完整 32 合区')
    expect(resolveExportRegions('next', 872, regions).map((region) => region.id))
      .toEqual([872, 873])
    expect(resolveExportRegions('next', 873, regions).map((region) => region.id))
      .toEqual([872, 873])
  })

  it('keeps the canonical origin for a 64 report when the first slot is absent', () => {
    const sequenceKey = 'reference-cross:2000:32'
    const regions = [
      numberedRegion(881, 32, 2001, 2001, 1, { sequenceKey, unitSize: 32 }),
      numberedRegion(882, 32, 2002, 2002, 2, { sequenceKey, unitSize: 32 }),
      numberedRegion(883, 32, 2003, 2003, 3, { sequenceKey, unitSize: 32 }),
    ]

    expect(() => resolveExportRegions('region64', 881, regions))
      .toThrow('尚未凑齐完整 64 合区')
    expect(resolveExportRegions('region64', 882, regions).map((region) => region.id))
      .toEqual([882, 883])
    expect(resolveExportRegions('region64', 883, regions).map((region) => region.id))
      .toEqual([882, 883])
  })

  it('does not let a disconnected metadata anchor phase-pollute a local range component', () => {
    const metadata = { sequenceKey: 'servers:7:3105001', sequenceBaseServerId: 3_105_001 }
    const regions = [
      // This distant 8-range has a different phase but is separated by a real
      // physical gap from the local 4+4 component.
      boundedRegion(891, 3_119_781, 8, 1, metadata),
      // The nearest prior local anchor establishes the phase for this epoch;
      // the older phase-5 anchor above must not participate in a global vote.
      boundedRegion(894, 3_119_905, 8, 2, metadata),
      boundedRegion(892, 3_119_945, 4, 2, metadata),
      boundedRegion(893, 3_119_949, 4, 3, metadata),
    ]

    expect(resolveExportRegions('next', 892, regions).map((region) => region.id))
      .toEqual([892, 893])
    expect(resolveExportRegions('next', 893, regions).map((region) => region.id))
      .toEqual([892, 893])
  })

  it('keeps self available but blocks definite merged exports for conflicting current ranges', () => {
    const metadata = { sequenceKey: 'conflicting-sequence', sequenceBaseServerId: 3_600_001 }
    const first = boundedRegion(901, 3_600_001, 16, 1, metadata)
    const second = boundedRegion(902, 3_600_009, 32, 2, metadata)
    const regions = [first, second]
    for (const region of regions) {
      expect(buildExportOptions(region.id, regions)).toEqual([
        { scope: 'self', label: '导出本盟', size: null },
      ])
      expect(resolveExportRegionIds('self', region.id, regions)).toEqual([region.id])
      for (const scope of ['current', 'next', 'region32', 'region64'] as const) {
        expect(() => resolveExportRegions(scope, region.id, regions)).toThrow('当前范围存在冲突')
      }
    }
  })

  it('returns selected definitions and rejects an ambiguous shared source alias', () => {
    const first = {
      ...currentRegion(312013732, [900], 32, 1),
      bid: 3120137,
      eid: 3120168,
    }
    const second = {
      ...currentRegion(312016932, [900], 32, 2),
      bid: 3120169,
      eid: 3120200,
    }
    const regions = [first, second]

    expect(resolveExportRegions('current', first.id, regions)).toEqual([first])
    expect(resolveExportRegions('self', 900, regions)).toEqual([])
    expect(() => resolveExportRegions('current', 900, regions))
      .toThrow('对应多个当前范围')
    expect(() => resolveExportRegionIds('current', 900, regions))
      .toThrow('对应多个当前范围')
  })

  it('uses contiguous legal server ranges before sort order for next groups', () => {
    const first = {
      ...currentRegion(312013704, [900], 4, 1007),
      bid: 3120137,
      eid: 3120140,
      minSid: 1007,
      maxSid: 1007,
      sequenceKey: 'servers:7:3120',
      sequenceBaseServerId: 3120121,
    }
    const second = {
      ...currentRegion(312014104, [900], 4, 1008),
      bid: 3120141,
      eid: 3120144,
      minSid: 1008,
      maxSid: 1008,
      sequenceKey: 'servers:7:3120',
      sequenceBaseServerId: 3120121,
    }
    // This reference-only row appears first by sort_order but has no legal
    // current server range. It must not consume one unit of next's offset.
    const referenceOnly = currentRegion(2252, [2252], 1, 1)
    expect(resolveExportRegions('next', first.id, [referenceOnly, first, second]))
      .toEqual([first, second])
    expect(resolveExportRegions('next', second.id, [referenceOnly, first, second]))
      .toEqual([first, second])
  })

  it('follows the phase of a historical 32-region anchor instead of sequence origin', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const regions = [
      boundedRegion(101, 1017, 32, 1, metadata),
      boundedRegion(102, 1049, 16, 2, metadata),
      boundedRegion(103, 1065, 16, 3, metadata),
      boundedRegion(104, 1081, 16, 4, metadata),
      boundedRegion(105, 1097, 16, 5, metadata),
    ]

    for (const id of [102, 103]) {
      expect(resolveExportRegions('next', id, regions).map((region) => region.id)).toEqual([102, 103])
      expect(resolveExportRegions('region32', id, regions).map((region) => region.id)).toEqual([102, 103])
    }
    for (const id of [104, 105]) {
      expect(resolveExportRegions('next', id, regions).map((region) => region.id)).toEqual([104, 105])
      expect(resolveExportRegions('region32', id, regions).map((region) => region.id)).toEqual([104, 105])
    }
  })

  it('keeps the historical 32 phase when a leading range is missing', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const regions = [
      boundedRegion(101, 1017, 32, 1, metadata),
      // The 1049-1064 half is absent.  Re-aligning at the visible 1065 row
      // would incorrectly manufacture a complete 1065-1096 group.
      boundedRegion(103, 1065, 16, 3, metadata),
      boundedRegion(104, 1081, 16, 4, metadata),
    ]

    expect(() => resolveExportRegions('next', 103, regions))
      .toThrow('尚未凑齐完整 32 合区')
  })

  it('allows a phase anchor after the current 16-region range without moving before sequence origin', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const regions = [
      boundedRegion(101, 1017, 16, 1, metadata),
      boundedRegion(102, 1033, 16, 2, metadata),
      boundedRegion(103, 1049, 32, 3, metadata),
    ]

    expect(resolveExportRegions('next', 102, regions).map((region) => region.id)).toEqual([101, 102])
  })

  it('uses shifted 4-to-8 and 8-to-16 phases for both members of each pair', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const fourToEight = [
      boundedRegion(201, 1005, 8, 1, metadata),
      boundedRegion(202, 1013, 4, 2, metadata),
      boundedRegion(203, 1017, 4, 3, metadata),
    ]
    const eightToSixteen = [
      boundedRegion(301, 1009, 16, 1, metadata),
      boundedRegion(302, 1025, 8, 2, metadata),
      boundedRegion(303, 1033, 8, 3, metadata),
    ]

    for (const id of [202, 203]) {
      expect(resolveExportRegions('next', id, fourToEight).map((region) => region.id))
        .toEqual([202, 203])
    }
    for (const id of [302, 303]) {
      expect(resolveExportRegions('next', id, eightToSixteen).map((region) => region.id))
        .toEqual([302, 303])
    }
  })

  it('keeps numerically adjacent canonical sequences independent', () => {
    const sequenceA = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const sequenceB = { sequenceKey: 'sequence-b', sequenceBaseServerId: 1017 }
    const regions = [
      boundedRegion(251, 1001, 8, 1, sequenceA),
      boundedRegion(252, 1009, 4, 2, sequenceA),
      boundedRegion(253, 1013, 4, 3, sequenceA),
      // B starts exactly where A ends; it still must not become A's partner.
      boundedRegion(261, 1017, 8, 4, sequenceB),
      boundedRegion(262, 1025, 4, 5, sequenceB),
      boundedRegion(263, 1029, 4, 6, sequenceB),
    ]

    for (const id of [252, 253]) {
      expect(resolveExportRegions('next', id, regions).map((region) => region.id))
        .toEqual([252, 253])
    }
    for (const id of [262, 263]) {
      expect(resolveExportRegions('next', id, regions).map((region) => region.id))
        .toEqual([262, 263])
    }
  })

  it('keeps a complete canonical target valid beside an external unannotated row', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const canonicalFirst = boundedRegion(271, 1001, 8, 1, metadata)
    const canonicalSecond = boundedRegion(272, 1009, 4, 2, metadata)
    const canonicalThird = boundedRegion(273, 1013, 4, 3, metadata)
    const externalNone = boundedRegion(274, 1017, 4, 4)
    const regions = [canonicalFirst, canonicalSecond, canonicalThird, externalNone]

    // The canonical 4+4 target is complete; the adjacent none row is outside
    // its target and must not poison this canonical lookup.
    expect(resolveExportRegions('next', canonicalSecond.id, regions).map((region) => region.id))
      .toEqual([canonicalSecond.id, canonicalThird.id])
    // Conversely, an unannotated row cannot borrow the canonical component.
    expect(() => resolveExportRegions('next', externalNone.id, regions))
      .toThrow('尚未凑齐完整 8 合区')
  })

  it('uses a larger 16 anchor to align 8-range export groups', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const regions = [
      boundedRegion(401, 1009, 16, 1, metadata),
      boundedRegion(402, 1025, 4, 2, metadata),
      boundedRegion(403, 1029, 4, 3, metadata),
    ]

    for (const id of [402, 403]) {
      expect(resolveExportRegions('next', id, regions).map((region) => region.id))
        .toEqual([402, 403])
    }
  })

  it('rejects conflicting 8 and 16 phase anchors in one canonical sequence', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const eightTarget = [
      boundedRegion(501, 1001, 8, 1, metadata),
      // All rows are physically contiguous; the 8- and 16-range anchors have
      // different local phases and must therefore be rejected together.
      boundedRegion(502, 1009, 4, 2, metadata),
      boundedRegion(506, 1013, 16, 3, metadata),
      boundedRegion(503, 1029, 4, 4, metadata),
      boundedRegion(504, 1033, 4, 5, metadata),
    ]
    const sixteenTarget = [
      boundedRegion(511, 1001, 16, 1, metadata),
      boundedRegion(512, 1017, 8, 2, metadata),
      boundedRegion(513, 1057, 8, 3, metadata),
      boundedRegion(514, 1065, 8, 4, metadata),
      boundedRegion(515, 1025, 32, 5, metadata),
    ]

    expect(() => resolveExportRegions('next', 503, eightTarget))
      .toThrow('尚未凑齐完整 8 合区')
    expect(() => resolveExportRegions('next', 513, sixteenTarget))
      .toThrow('尚未凑齐完整 16 合区')
  })

  it('rejects a leading gap even when a shifted 8 anchor appears after the current range', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const complete = [
      boundedRegion(521, 1001, 4, 1, metadata),
      boundedRegion(522, 1005, 4, 2, metadata),
      boundedRegion(523, 1009, 8, 3, metadata),
    ]
    const gapped = [
      boundedRegion(531, 1001, 4, 1, metadata),
      // 1005-1008 is absent; the visible anchor must not cause re-alignment.
      boundedRegion(533, 1009, 8, 3, metadata),
    ]

    for (const id of [521, 522]) {
      expect(resolveExportRegions('next', id, complete).map((region) => region.id))
        .toEqual([521, 522])
    }
    expect(() => resolveExportRegions('next', 531, gapped))
      .toThrow('尚未凑齐完整 8 合区')
  })

  it('does not let an anchored group start before the canonical natural base', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1010 }
    const regions = [
      boundedRegion(281, 1001, 8, 1, metadata),
      // This row makes the shifted anchor appear to complete 1009-1016, but
      // 1009 is before the canonical natural base 1010.
      boundedRegion(282, 1009, 4, 2, metadata),
      boundedRegion(283, 1013, 4, 3, metadata),
    ]

    expect(() => resolveExportRegions('next', 283, regions))
      .toThrow('尚未凑齐完整 8 合区')
  })

  it('rejects conflicting 32-region anchor phases', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const regions = [
      boundedRegion(101, 1017, 32, 1, metadata),
      boundedRegion(102, 1049, 16, 2, metadata),
      boundedRegion(105, 1065, 32, 3, metadata),
      boundedRegion(103, 1097, 16, 4, metadata),
      boundedRegion(104, 1113, 16, 5, metadata),
    ]

    expect(() => resolveExportRegions('next', 103, regions))
      .toThrow('尚未凑齐完整 32 合区')
  })

  it('uses a 32 anchor in the legacy path when sequence metadata is absent', () => {
    const regions = [
      boundedRegion(101, 1017, 32, 1),
      boundedRegion(102, 1049, 16, 2),
      boundedRegion(103, 1065, 16, 3),
      boundedRegion(104, 1081, 16, 4),
      boundedRegion(105, 1097, 16, 5),
    ]

    expect(resolveExportRegions('next', 102, regions).map((region) => region.id)).toEqual([102, 103])
    expect(resolveExportRegions('next', 104, regions).map((region) => region.id)).toEqual([104, 105])
  })

  it('does not cross different explicit sequence keys in the legacy path', () => {
    const regions = [
      boundedRegion(101, 1001, 16, 1, { sequenceKey: 'sequence-a' }),
      boundedRegion(102, 1017, 16, 2, { sequenceKey: 'sequence-b' }),
    ]

    expect(() => resolveExportRegions('next', 101, regions))
      .toThrow('尚未凑齐完整 32 合区')
  })

  it('ignores display ordering and 32 anchors from another explicit sequence', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const regions = [
      boundedRegion(104, 1081, 16, 1, metadata),
      boundedRegion(102, 1049, 16, 900, metadata),
      boundedRegion(200, 1001, 32, 0, { sequenceKey: 'sequence-b', sequenceBaseServerId: 1001 }),
      boundedRegion(103, 1065, 16, -10, metadata),
      boundedRegion(101, 1017, 32, 500, metadata),
      boundedRegion(105, 1097, 16, 2, metadata),
    ]

    expect(resolveExportRegionIds('next', 103, regions)).toEqual([102, 103])
    expect(resolveExportRegionIds('next', 104, regions)).toEqual([104, 105])
  })

  it('rejects overlapping halves instead of exporting a superficially complete 32 block', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const regions = [
      boundedRegion(101, 1017, 32, 1, metadata),
      boundedRegion(102, 1049, 16, 2, metadata),
      boundedRegion(103, 1065, 16, 3, metadata),
      boundedRegion(202, 1049, 16, 4, metadata),
    ]

    expect(() => resolveExportRegions('next', 103, regions))
      .toThrow('尚未凑齐完整 32 合区')
  })

  it('rejects canonical metadata mixed with an unannotated neighbour in either direction', () => {
    const complete = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const regions = [
      boundedRegion(601, 1001, 4, 1, complete),
      boundedRegion(602, 1005, 4, 2),
    ]

    expect(() => resolveExportRegions('next', 601, regions))
      .toThrow('尚未凑齐完整 8 合区')
    expect(() => resolveExportRegions('next', 602, regions))
      .toThrow('尚未凑齐完整 8 合区')
  })

  it('rejects partial sequence metadata instead of fabricating a canonical sequence', () => {
    const keyOnly = [
      boundedRegion(611, 1001, 4, 1, { sequenceKey: 'sequence-a' }),
      boundedRegion(612, 1005, 4, 2, { sequenceKey: 'sequence-a' }),
    ]
    const baseOnly = [
      boundedRegion(621, 1001, 4, 1, { sequenceBaseServerId: 1001 }),
      boundedRegion(622, 1005, 4, 2, { sequenceBaseServerId: 1001 }),
    ]

    expect(() => resolveExportRegions('next', 611, keyOnly))
      .toThrow('尚未凑齐完整 8 合区')
    expect(() => resolveExportRegions('next', 612, keyOnly))
      .toThrow('尚未凑齐完整 8 合区')
    expect(() => resolveExportRegions('next', 621, baseOnly))
      .toThrow('尚未凑齐完整 8 合区')
    expect(() => resolveExportRegions('next', 622, baseOnly))
      .toThrow('尚未凑齐完整 8 合区')
  })

  it('ignores null or blank-bound singleton rows instead of shifting a bounded group', () => {
    const nullSingleton = currentRegion(631, [631], 1, 0)
    const blankSingleton = {
      ...currentRegion(632, [632], 1, 0),
      bid: '' as unknown as number,
      eid: '' as unknown as number,
    }
    const first = boundedRegion(633, 1001, 4, 1)
    const second = boundedRegion(634, 1005, 4, 2)
    const regions = [nullSingleton, blankSingleton, first, second]

    expect(resolveExportRegions('next', first.id, [first, second])).toEqual([first, second])
    expect(resolveExportRegions('next', first.id, regions)).toEqual([first, second])
    expect(resolveExportRegions('next', second.id, regions)).toEqual([first, second])
  })

  it('rejects undefined, nonpositive, and nonfinite server bounds as topology evidence', () => {
    const invalidRows = [
      {
        ...currentRegion(641, [641], 4, 0),
        bid: undefined as unknown as number,
        eid: 1004,
      },
      {
        ...currentRegion(642, [642], 4, 0),
        bid: 0,
        eid: 3,
      },
      {
        ...currentRegion(643, [643], 4, 0),
        bid: -3,
        eid: 0,
      },
      {
        ...currentRegion(644, [644], 4, 0),
        bid: Number.NaN,
        eid: Number.NaN,
      },
      {
        ...currentRegion(645, [645], 4, 0),
        bid: Number.POSITIVE_INFINITY,
        eid: Number.POSITIVE_INFINITY,
      },
    ]
    const first = boundedRegion(646, 1001, 4, 1)
    const second = boundedRegion(647, 1005, 4, 2)

    for (const invalid of invalidRows) {
      expect(resolveExportRegions('next', first.id, [invalid, first, second]))
        .toEqual([first, second])
    }
  })

  it('keeps current/self scopes and does not invent a 64 pairing from a 32 phase', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const regions = [
      boundedRegion(101, 1017, 32, 1, metadata),
      boundedRegion(102, 1049, 16, 2, metadata),
      boundedRegion(103, 1065, 16, 3, metadata),
    ]

    expect(resolveExportRegions('self', 102, regions)).toEqual([])
    expect(resolveExportRegions('current', 102, regions)).toEqual([regions[1]])
    expect(resolveExportRegions('region32', 101, regions)).toEqual([regions[0]])
    // Knowing where each 32 block starts does not reveal which adjacent
    // pair belongs to the existing fixed 64 reporting grid.
    expect(() => resolveExportRegions('region64', 101, regions))
      .toThrow('尚未凑齐完整 64 合区')
  })

  it('does not infer a 64 phase from two shifted 32 anchors', () => {
    const metadata = { sequenceKey: 'sequence-a', sequenceBaseServerId: 1001 }
    const regions = [
      boundedRegion(651, 1017, 32, 1, metadata),
      boundedRegion(652, 1049, 32, 2, metadata),
    ]

    expect(() => resolveExportRegions('region64', 651, regions))
      .toThrow('尚未凑齐完整 64 合区')
    expect(() => resolveExportRegions('region64', 652, regions))
      .toThrow('尚未凑齐完整 64 合区')
  })

  it('rejects missing, gapped, or cross-sequence range neighbours', () => {
    const first = {
      ...currentRegion(1, [1], 4, 1),
      bid: 3120137,
      eid: 3120140,
    }
    const missing = {
      ...currentRegion(2, [2], 4, 2),
      bid: 3120142,
      eid: 3120145,
    }
    expect(() => resolveExportRegions('next', first.id, [first]))
      .toThrow('尚未凑齐完整 8 合区')
    expect(() => resolveExportRegions('next', first.id, [first, missing]))
      .toThrow('尚未凑齐完整 8 合区')

    const missingEarlyFirst = {
      ...currentRegion(5, [5], 4, 1),
      bid: 3120141,
      eid: 3120144,
      sequenceKey: 'servers:7:3120',
      sequenceBaseServerId: 3120137,
    }
    const missingEarlySecond = {
      ...currentRegion(6, [6], 4, 2),
      bid: 3120145,
      eid: 3120148,
      sequenceKey: 'servers:7:3120',
      sequenceBaseServerId: 3120137,
    }
    expect(() => resolveExportRegions('next', missingEarlyFirst.id, [missingEarlyFirst, missingEarlySecond]))
      .toThrow('尚未凑齐完整 8 合区')

    const sequenceEnd = {
      ...currentRegion(3, [3], 4, 1),
      bid: 3120996,
      eid: 3120999,
      sequenceKey: 'sequence-a',
      sequenceBaseServerId: 3120996,
    }
    const otherSequence = {
      ...currentRegion(4, [4], 4, 2),
      bid: 3121000,
      eid: 3121003,
      sequenceKey: 'sequence-b',
      sequenceBaseServerId: 3121000,
    }
    expect(() => resolveExportRegions('next', sequenceEnd.id, [sequenceEnd, otherSequence]))
      .toThrow('尚未凑齐完整 8 合区')

    const sameSequenceEnd = { ...sequenceEnd, sequenceKey: 'same-run', sequenceBaseServerId: 3120996 }
    const sameSequenceNext = { ...otherSequence, sequenceKey: 'same-run', sequenceBaseServerId: 3120996 }
    expect(resolveExportRegions('next', sameSequenceEnd.id, [sameSequenceEnd, sameSequenceNext]))
      .toEqual([sameSequenceEnd, sameSequenceNext])
  })

  it('keeps self on the requested source id and expands current to every merged source id', () => {
    const regions = [
      currentRegion(976, [976, 977], 32, 1),
      currentRegion(978, [978, 979], 32, 2),
    ]

    expect(resolveExportRegionIds('self', 977, regions)).toEqual([977])
    expect(resolveExportRegionIds('current', 977, regions)).toEqual([976, 977])
    expect(resolveExportRegionIds('region32', 977, regions)).toEqual([976, 977])
  })

  it('keeps 64 as report-only aggregation across two adjacent current 32 cards', () => {
    const regions = [
      currentRegion(976, [976, 977], 32, 1),
      currentRegion(978, [978, 979], 32, 2),
    ]

    expect(exportScopeLabel('current', 977, regions)).toBe('32 合区')
    expect(exportScopeLabel('region64', 977, regions)).toBe('64 合区')
    expect(resolveExportRegionIds('region64', 977, regions)).toEqual([976, 977, 978, 979])
    expect(regions.every((region) => region.size <= 32)).toBe(true)
  })

  it('keeps the current region for self and 32-region exports', () => {
    expect(resolveExportRegionIds('self', 371, pairedRegions)).toEqual([371])
    expect(resolveExportRegionIds('region32', 371, pairedRegions)).toEqual([371])
  })

  it('resolves either member of an adjacent 32+32 pair to the same 64-region range', () => {
    expect(resolveExportRegionIds('region64', 371, pairedRegions)).toEqual([371, 372])
    expect(resolveExportRegionIds('region64', 372, pairedRegions)).toEqual([371, 372])
  })

  it('uses the fixed sort-order pair when both neighbouring 32-region ranges exist', () => {
    const prefix = Array.from({ length: 35 }, (_, index) => (
      currentRegion(index + 1, [index + 1], 32, index + 1)
    ))
    const regions = [
      ...prefix,
      currentRegion(406, [406], 32, 36),
      currentRegion(407, [407], 32, 37),
      currentRegion(408, [408], 32, 38),
    ]

    expect(resolveExportRegionIds('region64', 407, regions)).toEqual([407, 408])
    expect(resolveExportRegionIds('region64', 408, regions)).toEqual([407, 408])
  })

  it('combines 16, 8 and 4-region rows into fixed 32 and 64-region groups', () => {
    const regions = [
      currentRegion(1, [1], 16, 1),
      currentRegion(2, [2], 16, 2),
      currentRegion(3, [3], 8, 3),
      currentRegion(4, [4], 8, 4),
      currentRegion(5, [5], 4, 5),
      currentRegion(6, [6], 4, 6),
      currentRegion(7, [7], 4, 7),
      currentRegion(8, [8], 4, 8),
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
      expect(buildExportOptions(99, [currentRegion(99, [99], size, 1)]).map((row) => row.label))
        .toEqual(expected)
    }
    expect(buildExportOptions(100, [currentRegion(100, [100], 1, 1)])).toEqual([
      { scope: 'self', label: '导出本盟', size: null },
    ])
  })

  it('keeps routing-only guild details and self export usable outside the display catalog', () => {
    const regions = [currentRegion(2252, [2252], 1, 1)]

    expect(buildExportOptions(900, regions, { allowUnmappedSource: true })).toEqual([
      { scope: 'self', label: '导出本盟', size: null },
    ])
    expect(() => buildExportOptions(900, regions)).toThrow('未找到跨区 900')
    expect(resolveExportRegionIds('self', 900, regions)).toEqual([900])
    expect(() => resolveExportRegionIds('current', 900, regions))
      .toThrow('未找到跨区 900')
  })

  it('rejects an incomplete newest 32 or 64-region group', () => {
    const regions = [
      currentRegion(1, [1], 32, 1),
      currentRegion(2, [2], 8, 2),
    ]

    expect(() => resolveExportRegionIds('region32', 2, regions)).toThrow('尚未凑齐完整 32 合区')
    expect(() => resolveExportRegionIds('region64', 1, regions)).toThrow('尚未凑齐完整 64 合区')
  })

  it('rejects an export request for a source id outside the current catalog', () => {
    expect(() => resolveExportRegionIds('region64', 999, pairedRegions))
      .toThrow('未找到跨区 999')
  })
})
