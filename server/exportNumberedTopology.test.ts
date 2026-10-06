import { describe, expect, it } from 'vitest'
import type {
  CurrentRegionCatalog,
  CurrentRegionDefinition,
  ReferenceUnionIndex,
  ReferenceUnionRegion,
  RegionMergeDiagnostics,
  RegionMergeState,
  RegionRow,
} from '../src/localData/types.ts'
import { annotateNumberedExportTopology } from './exportNumberedTopology.ts'

const at = '2026-10-04T00:00:00.000Z'
const state: RegionMergeState = { version: 2, updatedAt: at, regions: {} }
const diagnostics: RegionMergeDiagnostics = {
  sourceRegionCount: 0,
  currentRegionCount: 0,
  tierCounts: { 1: 0, 4: 0, 8: 0, 16: 0, 32: 0 },
  guildEvidenceAccepted: 0,
  guildsRejectedBySourceRange: 0,
  serverIdsRejectedByWidth: 0,
  remoteServerIdsExcluded: 0,
  directlyRaisedRegions: 0,
  propagatedRaisedRegions: 0,
  mergeBoundariesRejected: 0,
}

function reference(
  ids: readonly number[],
  size: 1 | 4 | 8 | 16 | 32 = 16,
  mountain = 1,
): ReferenceUnionIndex {
  return {
    regions: ids.map((id) => ({
      id,
      size,
      min_sid: mountain,
      max_sid: mountain,
    })),
  }
}

function refRow(
  id: number,
  size: 1 | 4 | 8 | 16 | 32,
  minSid?: number,
  maxSid = minSid,
): ReferenceUnionRegion {
  return {
    id,
    size,
    ...(minSid == null ? {} : { min_sid: minSid, max_sid: maxSid }),
  }
}

function source(
  id: number,
  size: 1 | 4 | 8 | 16 | 32 = 16,
  bid?: number,
): RegionRow {
  return {
    id,
    name: `来源${id}`,
    display_name: `来源${id}`,
    sort_order: id,
    size,
    band_label: size === 1 ? '不合区' : `${size}合区`,
    ...(bid == null ? {} : { bid, eid: bid + size - 1 }),
  }
}

function current(
  id: number,
  sourceRegionIds: number[],
  size: 1 | 4 | 8 | 16 | 32,
  bounds: { bid: number | null; eid: number | null } = { bid: null, eid: null },
): CurrentRegionDefinition {
  return {
    id,
    sourceRegionIds,
    name: `当前${id}`,
    displayName: `当前${id}`,
    sortOrder: id,
    bid: bounds.bid,
    eid: bounds.eid,
    minSid: null,
    maxSid: null,
    size,
    bandLabel: size === 1 ? '不合区' : `${size}合区`,
  }
}

function catalog(regions: CurrentRegionDefinition[]): CurrentRegionCatalog {
  const currentBySourceId = new Map<number, CurrentRegionDefinition>()
  const currentByUnionId = new Map<string, CurrentRegionDefinition>()
  for (const region of regions) {
    for (const sourceId of region.sourceRegionIds) currentBySourceId.set(sourceId, region)
    for (const unionId of region.unionIds ?? []) currentByUnionId.set(unionId, region)
  }
  return { regions, currentBySourceId, currentByUnionId, state, diagnostics }
}

describe('annotateNumberedExportTopology', () => {
  it('uses reference ids, keeps a numeric gap in one segment, and rejects a gap-fold', () => {
    const first = current(1031, [1031, 1032], 32, { bid: 3_110_001, eid: 3_110_032 })
    const afterGap = current(1034, [1034, 1035], 32, { bid: 3_110_033, eid: 3_110_064 })
    const input = catalog([first, afterGap])
    const result = annotateNumberedExportTopology(
      input,
      reference([1031, 1032, 1034, 1035]),
      [
        source(1031, 16, 3_110_001), source(1032, 16, 3_110_017),
        source(1034, 16, 3_110_033), source(1035, 16, 3_110_049),
      ],
    )

    expect(result.regions.map((region) => region.exportNumbering)).toEqual([
      { sequenceKey: 'reference-cross:1031:16', start: 1031, end: 1032, unitSize: 16 },
      { sequenceKey: 'reference-cross:1031:16', start: 1034, end: 1035, unitSize: 16 },
    ])
    expect(input.regions[0].exportNumbering).toBeUndefined()

    const gapFold = annotateNumberedExportTopology(
      catalog([current(1031, [1031, 1034], 32, { bid: 3_110_001, eid: 3_110_032 })]),
      reference([1031, 1032, 1034, 1035]),
      [source(1031, 16, 3_110_001), source(1034, 16, 3_110_017)],
    )
    expect(gapFold.regions[0].exportNumbering).toBeUndefined()
  })

  it('marks a folded 32 range and null-bound single sources in the same reference sequence', () => {
    const folded = current(1031, [1031, 1032], 32, { bid: 3_110_001, eid: 3_110_032 })
    const bounded = current(1051, [1051], 16, { bid: 3_110_321, eid: 3_110_336 })
    const unbounded = current(1052, [1052], 16)
    const result = annotateNumberedExportTopology(
      catalog([folded, bounded, unbounded]),
      reference([1031, 1032, 1051, 1052]),
      [
        source(1031, 16, 3_110_001), source(1032, 16, 3_110_017),
        source(1051, 16, 3_110_321), source(1052),
      ],
    )

    expect(result.regions.map((region) => region.exportNumbering)).toEqual([
      { sequenceKey: 'reference-cross:1031:16', start: 1031, end: 1032, unitSize: 16 },
      { sequenceKey: 'reference-cross:1031:16', start: 1051, end: 1051, unitSize: 16 },
      { sequenceKey: 'reference-cross:1031:16', start: 1052, end: 1052, unitSize: 16 },
    ])
  })

  it('cuts sequences at size changes, id retreats, mountain retreats, and invalid records', () => {
    const sizeChanged: ReferenceUnionIndex = {
      regions: [refRow(100, 16, 1), refRow(101, 16, 1), refRow(102, 32, 1), refRow(103, 32, 1)],
    }
    const idRetreated: ReferenceUnionIndex = {
      regions: [refRow(200, 16, 1), refRow(201, 16, 1), refRow(150, 16, 1), refRow(151, 16, 1)],
    }
    const mountainRetreated: ReferenceUnionIndex = {
      regions: [refRow(300, 16, 1), refRow(301, 16, 2), refRow(302, 16, 1), refRow(303, 16, 1)],
    }
    const invalidRecord: ReferenceUnionIndex = {
      regions: [refRow(400, 16, 1), refRow(401, 8, 1), { id: 402, size: 17 }, refRow(403, 16, 1)],
    }

    const result = annotateNumberedExportTopology(
      catalog([
        current(100, [100], 16), current(102, [102], 32),
        current(150, [150, 151], 32), current(302, [302, 303], 32),
        current(403, [403], 16),
      ]),
      {
        regions: [
          ...(sizeChanged.regions ?? []),
          ...(idRetreated.regions ?? []),
          ...(mountainRetreated.regions ?? []),
          ...(invalidRecord.regions ?? []),
        ],
      },
      [
        source(100), source(102, 32), source(150), source(151),
        source(302), source(303), source(403),
      ],
    )

    expect(result.regions.map((region) => region.exportNumbering)).toEqual([
      { sequenceKey: 'reference-cross:100:16', start: 100, end: 100, unitSize: 16 },
      { sequenceKey: 'reference-cross:102:32', start: 102, end: 102, unitSize: 32 },
      { sequenceKey: 'reference-cross:150:16', start: 150, end: 151, unitSize: 16 },
      { sequenceKey: 'reference-cross:302:16', start: 302, end: 303, unitSize: 16 },
      { sequenceKey: 'reference-cross:403:16', start: 403, end: 403, unitSize: 16 },
    ])
  })

  it('does not mark shared sources, generated ids, partial bounds, or a re-anchored union', () => {
    const sharedLeft = current(501, [501, 502], 32)
    const sharedRight = current(502, [502, 503], 32)
    const generated = current(3_110_132, [504, 505], 32, { bid: 3_110_001, eid: 3_110_032 })
    const partial = current(506, [506], 16, { bid: 3_110_101, eid: null })
    const reanchored = current(507, [507], 16, { bid: 3_110_301, eid: 3_110_316 })
    const result = annotateNumberedExportTopology(
      catalog([sharedLeft, sharedRight, generated, partial, reanchored]),
      reference([501, 502, 503, 504, 505, 506, 507]),
      [
        source(501, 16, 3_110_001), source(502, 16, 3_110_017), source(503, 16, 3_110_033),
        source(504), source(505), source(506, 16, 3_110_101), source(507, 16, 3_110_201),
      ],
    )

    expect(result.regions.map((region) => region.exportNumbering)).toEqual([
      undefined, undefined, undefined, undefined, undefined,
    ])
  })

  it('replaces stale metadata, clones map values, and keeps state/diagnostics and inputs untouched', () => {
    const region = {
      ...current(601, [601], 16),
      unionIds: ['u-601'],
      exportNumbering: {
        sequenceKey: 'stale', start: 1, end: 1, unitSize: 1 as const,
      },
    }
    const input = catalog([region])
    const sourceRows = [source(601)]
    const referenceIndex = reference([601])
    const result = annotateNumberedExportTopology(input, referenceIndex, sourceRows)

    expect(result.regions[0]).not.toBe(region)
    expect(result.regions[0].exportNumbering).toEqual({
      sequenceKey: 'reference-cross:601:16', start: 601, end: 601, unitSize: 16,
    })
    expect(result.currentBySourceId.get(601)).toBe(result.regions[0])
    expect(result.currentBySourceId.get(601)).not.toBe(region)
    expect(result.currentByUnionId?.get('u-601')).toBe(result.regions[0])
    expect(result.state).toBe(state)
    expect(result.diagnostics).toBe(diagnostics)
    expect(region.exportNumbering).toEqual({ sequenceKey: 'stale', start: 1, end: 1, unitSize: 1 })
    expect(sourceRows).toEqual([source(601)])
    expect(referenceIndex).toEqual(reference([601]))
  })

  it('does not redirect detached or duplicate-id map values through source/union keys', () => {
    const left = { ...current(701, [701], 16), unionIds: ['u-left'] }
    const duplicate = current(702, [702], 16)
    const duplicateAgain = current(702, [703], 16)
    const detached = current(999, [701], 16)
    const sharedIdValue = current(702, [999], 16)
    const input = catalog([left, duplicate, duplicateAgain])
    input.currentBySourceId = new Map([[701, detached], [702, sharedIdValue]])
    input.currentByUnionId = new Map([['u-left', detached], ['u-duplicate', sharedIdValue]])

    const result = annotateNumberedExportTopology(
      input,
      reference([701, 702, 703]),
      [source(701), source(702), source(703)],
    )

    expect(result.currentBySourceId.get(701)).toBe(detached)
    expect(result.currentBySourceId.get(702)).toBe(sharedIdValue)
    expect(result.currentByUnionId?.get('u-left')).toBe(detached)
    expect(result.currentByUnionId?.get('u-duplicate')).toBe(sharedIdValue)
  })
})
