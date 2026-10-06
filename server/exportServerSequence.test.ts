import { describe, expect, it } from 'vitest'
import type {
  CurrentRegionCatalog,
  CurrentRegionDefinition,
  MergeTier,
  ReferenceMountain,
  ReferenceUnionIndex,
  RegionMergeDiagnostics,
  RegionMergeState,
} from '../src/localData/types.ts'
import { annotateExportServerSequence } from './exportServerSequence.ts'

const state: RegionMergeState = { version: 2, updatedAt: 'test', regions: {} }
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

function mountain(
  sid: number | string,
  bid: number | string,
  eid: number | string,
): ReferenceMountain {
  const start = Number(String(bid).slice(2))
  const end = Number(String(eid).slice(2))
  return { sid, bid, eid, serverCount: end - start + 1 }
}

function region(
  id: number,
  bid: number | string | null,
  eid: number | string | null,
  size: number | string,
  name = `当前${id}`,
): CurrentRegionDefinition {
  return {
    id,
    sourceRegionIds: [id],
    name,
    displayName: name,
    sortOrder: id,
    bid: bid as number | null,
    eid: eid as number | null,
    minSid: null,
    maxSid: null,
    size: size as MergeTier,
    bandLabel: size === 1 ? '不合区' : `${size}合区` as CurrentRegionDefinition['bandLabel'],
  }
}

function catalog(
  regions: CurrentRegionDefinition[],
  currentBySourceId = new Map<number, CurrentRegionDefinition>(),
  currentByUnionId = new Map<string, CurrentRegionDefinition>(),
): CurrentRegionCatalog {
  if (currentBySourceId.size === 0) {
    for (const row of regions) {
      for (const sourceId of row.sourceRegionIds) currentBySourceId.set(sourceId, row)
    }
  }
  if (currentByUnionId.size === 0) {
    for (const row of regions) {
      for (const unionId of row.unionIds ?? []) currentByUnionId.set(unionId, row)
    }
  }
  return { regions, currentBySourceId, currentByUnionId, state, diagnostics }
}

function reference(mountains: ReferenceMountain[]): Pick<ReferenceUnionIndex, 'mountains'> {
  return { mountains }
}

describe('annotateExportServerSequence', () => {
  it('keeps six-to-seven-digit transitions in one anchored sequence across mountains', () => {
    const target = region(700, 3_104_993, 3_105_024, 32)
    target.exportServerSequence = {
      sequenceKey: 'stale', prefix: '99', origin: 1, start: 1, end: 32,
    }
    const input = catalog([target])
    const mountains = [
      mountain(3, 3_105_021, 3_105_040),
      mountain(1, 314_981, 315_000),
      mountain(2, 3_105_001, 3_105_020),
    ]

    const result = annotateExportServerSequence(input, reference(mountains))

    expect(result.regions[0].exportServerSequence).toEqual({
      sequenceKey: 'server-order:31:4981',
      prefix: '31',
      origin: 4981,
      start: 4993,
      end: 5024,
    })
    expect(result.regions[0]).not.toBe(target)
    expect(result.regions[0]).toMatchObject({ bid: 3_104_993, eid: 3_105_024, size: 32 })
    expect(target.exportServerSequence?.sequenceKey).toBe('stale')
    expect(result.currentBySourceId.get(700)).toBe(result.regions[0])
    expect(result.state).toBe(state)
    expect(result.diagnostics).toBe(diagnostics)
  })

  it('preserves index gaps and keeps origin at sid=1 rather than compressing later ranges', () => {
    const afterGap = region(1, 3_105_010, 3_105_013, 4)
    const insideGap = region(2, 3_105_001, 3_105_004, 4)
    const result = annotateExportServerSequence(
      catalog([afterGap, insideGap]),
      reference([
        mountain(1, 314_981, 315_000),
        mountain(2, 3_105_010, 3_105_029),
      ]),
    )

    expect(result.regions[0].exportServerSequence).toEqual({
      sequenceKey: 'server-order:31:4981', prefix: '31', origin: 4981, start: 5010, end: 5013,
    })
    expect(result.regions[1].exportServerSequence).toBeUndefined()
  })

  it('does not establish a new origin when sid=1 is absent or invalid', () => {
    const target = region(1, 3_105_001, 3_105_004, 4)
    target.exportServerSequence = {
      sequenceKey: 'stale', prefix: '31', origin: 5001, start: 5001, end: 5004,
    }
    const onlyLaterMountain = reference([mountain(2, 3_105_001, 3_105_020)])
    const invalidSidOne = reference([
      { sid: 1, bid: 0, eid: 3_150_000 },
      mountain(2, 3_105_001, 3_105_020),
    ])

    for (const index of [onlyLaterMountain, invalidSidOne]) {
      const result = annotateExportServerSequence(catalog([target]), index)
      expect(result.regions[0].exportServerSequence).toBeUndefined()
    }
    expect(target.exportServerSequence?.sequenceKey).toBe('stale')
  })

  it('rejects duplicate sids, overlapping intervals, and backward intervals', () => {
    const target = region(1, 3_104_999, 3_105_002, 4)
    const invalidIndexes = [
      [mountain(1, 314_981, 315_000), mountain(2, 3_105_001, 3_105_020), mountain(2, 3_105_021, 3_105_040)],
      [mountain(1, 314_981, 315_000), mountain(2, 3_105_000, 3_105_020)],
      [mountain(1, 314_981, 315_000), mountain(2, 3_104_990, 3_105_009)],
    ]

    for (const mountains of invalidIndexes) {
      const result = annotateExportServerSequence(catalog([target]), reference(mountains))
      expect(result.regions[0].exportServerSequence).toBeUndefined()
    }
  })

  it('rejects malformed index rows, inconsistent counts, and another prefix in the current bounds', () => {
    const target = region(1, 3_104_999, 3_105_002, 4)
    const malformedIndexes = [
      [{ sid: 1, bid: 314_981, eid: 3_205_000 }],
      [{ ...mountain(1, 314_981, 315_000), serverCount: '19' }],
    ]

    for (const mountains of malformedIndexes) {
      const result = annotateExportServerSequence(catalog([target]), reference(mountains))
      expect(result.regions[0].exportServerSequence).toBeUndefined()
    }

    const differentCurrentPrefix = region(2, 3_204_999, 3_205_002, 4)
    const differentEndPrefix = region(3, 3_104_999, 3_205_002, 4)
    const validIndex = reference([mountain(1, 314_981, 315_000), mountain(2, 3_105_001, 3_105_020)])
    const output = annotateExportServerSequence(catalog([differentCurrentPrefix, differentEndPrefix]), validIndex)
    expect(output.regions.map((row) => row.exportServerSequence)).toEqual([undefined, undefined])
  })

  it('never borrows coverage from another prefix or crosses a real index gap', () => {
    const current = region(1, 314_999, 3_105_002, 4)
    const foreignPrefix = annotateExportServerSequence(
      catalog([current]),
      reference([mountain(1, 314_981, 315_000), mountain(2, 3_205_001, 3_205_020)]),
    )
    const uncoveredGap = annotateExportServerSequence(
      catalog([current]),
      reference([mountain(1, 314_981, 315_000), mountain(2, 3_105_002, 3_105_020)]),
    )

    expect(foreignPrefix.regions[0].exportServerSequence).toBeUndefined()
    expect(uncoveredGap.regions[0].exportServerSequence).toBeUndefined()
  })

  it('accepts decimal numeric-string ids at index and current-range boundaries', () => {
    const target = region(1, '3105001', '3105004', '4')
    const result = annotateExportServerSequence(
      catalog([target]),
      reference([
        { sid: '1', bid: '314981', eid: '315000', serverCount: '20' },
        { sid: '2', bid: '3105001', eid: '3105020', serverCount: '20' },
      ]),
    )

    expect(result.regions[0].exportServerSequence).toEqual({
      sequenceKey: 'server-order:31:4981', prefix: '31', origin: 4981, start: 5001, end: 5004,
    })
  })

  it('clears stale annotations for invalid current ranges and only accepts supported sizes', () => {
    const unsupported = region(1, 3_105_001, 3_105_002, 2)
    unsupported.exportServerSequence = {
      sequenceKey: 'stale', prefix: '31', origin: 1, start: 1, end: 2,
    }
    const malformedBounds = region(2, 3_105_001, 3_105_005, 4)
    const validIndex = reference([mountain(1, 314_981, 315_000), mountain(2, 3_105_001, 3_105_020)])
    const result = annotateExportServerSequence(catalog([unsupported, malformedBounds]), validIndex)

    expect(result.regions[0].exportServerSequence).toBeUndefined()
    expect(result.regions[1].exportServerSequence).toBeUndefined()
  })

  it('clones map values, synchronises catalog references, and preserves detached map facts', () => {
    const catalogRegion = region(900, 314_981, 314_984, 4, 'catalog facts')
    const detachedSameId = region(900, 3_105_010, 3_105_013, 4, 'detached facts')
    const detachedOtherId = region(901, 3_105_001, 3_105_004, 4, 'union projection')
    const currentBySourceId = new Map<number, CurrentRegionDefinition>([
      [900, catalogRegion],
      [901, detachedSameId],
    ])
    const currentByUnionId = new Map<string, CurrentRegionDefinition>([
      ['catalog-union', catalogRegion],
      ['detached-union', detachedSameId],
      ['other-union', detachedOtherId],
    ])
    const input = catalog([catalogRegion], currentBySourceId, currentByUnionId)
    const result = annotateExportServerSequence(
      input,
      reference([mountain(1, 314_981, 315_000), mountain(2, 3_105_001, 3_105_020)]),
    )

    expect(result.regions[0]).not.toBe(catalogRegion)
    expect(result.currentBySourceId).not.toBe(input.currentBySourceId)
    expect(result.currentByUnionId).not.toBe(input.currentByUnionId)
    expect(result.currentBySourceId.get(900)).toBe(result.regions[0])
    expect(result.currentByUnionId?.get('catalog-union')).toBe(result.regions[0])

    const sourceProjection = result.currentBySourceId.get(901)!
    const unionProjection = result.currentByUnionId?.get('detached-union')
    const otherProjection = result.currentByUnionId?.get('other-union')
    if (!unionProjection || !otherProjection) throw new Error('Expected cloned union projections')
    expect(sourceProjection).not.toBe(detachedSameId)
    expect(sourceProjection).not.toBe(result.regions[0])
    expect(sourceProjection.name).toBe('detached facts')
    expect(sourceProjection.exportServerSequence?.start).toBe(5010)
    expect(unionProjection).toBe(sourceProjection)
    expect(otherProjection.name).toBe('union projection')
    expect(otherProjection.exportServerSequence?.start).toBe(5001)
    expect(detachedSameId.exportServerSequence).toBeUndefined()
    expect(result.state).toBe(input.state)
    expect(result.diagnostics).toBe(input.diagnostics)
  })
})
