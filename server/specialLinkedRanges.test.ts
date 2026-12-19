import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildMountainCatalog } from '../src/localData/ownedCrossRegions.ts'
import { buildPlayerServerCatalog, matchPlayerServers, playerServerLabel, resolvePlayerServerBatch } from '../src/localData/playerServers.ts'
import { getSpecialLinkedRanges } from '../src/localData/specialLinkedRanges.ts'
import type { CurrentRegionCatalog, CurrentRegionDefinition, ReferenceUnionIndex, SpecialLinkedRange } from '../src/localData/types.ts'
import { annotateExportServerSequence } from './exportServerSequence.ts'

const fixture = JSON.parse(readFileSync(new URL('../samples/mountains.legacy-1055.json', import.meta.url), 'utf8')) as ReferenceUnionIndex

function catalog(ids: number[]): CurrentRegionCatalog {
  const regions = ids.map((id): CurrentRegionDefinition => ({
    id, sourceRegionIds: [id], name: String(id), displayName: String(id), sortOrder: id,
    bid: id, eid: id, minSid: null, maxSid: null, size: 1, bandLabel: '不合区',
  }))
  return {
    regions, currentBySourceId: new Map(regions.map(row => [row.id, row])), currentByUnionId: new Map(),
    state: { version: 2, updatedAt: 'test', regions: {} },
    diagnostics: {
      sourceRegionCount: 0, currentRegionCount: 0, tierCounts: { 1: 0, 4: 0, 8: 0, 16: 0, 32: 0 },
      guildEvidenceAccepted: 0, guildsRejectedBySourceRange: 0, serverIdsRejectedByWidth: 0,
      remoteServerIdsExcluded: 0, directlyRaisedRegions: 0, propagatedRaisedRegions: 0, mergeBoundariesRejected: 0,
    },
  }
}

describe('special linked server coverage', () => {
  it('keeps holes and unnumbered entries out of the new regular server sequence', () => {
    const current = JSON.parse(readFileSync(new URL('../samples/mountains.json', import.meta.url), 'utf8')) as ReferenceUnionIndex
    const ids = [3120855, 3121078, 3121079, 3121080, 3121129, 3121130, 3121131, 3121228, 3199998, 3199999]
    const result = annotateExportServerSequence(catalog(ids), current)
    expect(result.regions.filter(row => !row.exportServerSequence).map(row => row.bid))
      .toEqual([3121079, 3121130, 3199998, 3199999])
  })

  it('covers all 1090 actual server IDs without renumbering the 1055 ordinary mountains', () => {
    const ids = Array.from({ length: 1090 }, (_, index) => 3_119_981 + index)
    const result = annotateExportServerSequence(catalog(ids), fixture)
    expect(result.regions.filter(row => !row.exportServerSequence).map(row => row.bid)).toEqual([])
    const names = buildMountainCatalog([], fixture)
    expect(names.maxSid).toBe(1055)
    expect(names.names[1043]).toBe('悟玄山')
    expect(names.names[1044]).toBe('通天山')
    expect(names.names[1054]).toBe('拂云山')
    expect(fixture.mountains).toHaveLength(1055)
  })

  it('exposes all 15 linked servers under their actual names rather than inventing a mountain', () => {
    const servers = buildPlayerServerCatalog([], [], fixture)
    for (let zone = 1; zone <= 15; zone++) {
      expect(playerServerLabel(3_120_854 + zone, servers)).toBe(`陈伯${zone}服`)
    }
    expect(servers.filter(row => row.id >= 3_120_855 && row.id <= 3_120_869)).toHaveLength(15)
    expect(playerServerLabel(3_120_870, servers)).not.toBe('陈伯16服')
  })

  it('retains the original sequence origin when a physical range crosses both linked boundaries', () => {
    const input = catalog([1])
    Object.assign(input.regions[0], { bid: 3_120_849, eid: 3_120_880, size: 32, bandLabel: '32合区' })
    const result = annotateExportServerSequence(input, fixture)
    expect(result.regions[0].exportServerSequence).toEqual({
      sequenceKey: 'server-order:31:1', prefix: '31', origin: 1, start: 20849, end: 20880,
    })
    expect(result.regions[0]).toMatchObject({ bid: 3_120_849, eid: 3_120_880, size: 32 })
    expect(result.state).toBe(input.state)
    expect(result.currentBySourceId.get(1)).toBe(result.regions[0])
    expect(annotateExportServerSequence(input, { mountains: fixture.mountains }).regions[0].exportServerSequence).toBeUndefined()
  })

  it('uses exact linked names ahead of a synthesized cross-region fallback label', () => {
    const servers = buildPlayerServerCatalog([], [
      { bid: 3_120_855, eid: 3_120_869, name: '陈伯1-陈伯15' },
    ], fixture)
    expect(playerServerLabel(3_120_855, servers)).toBe('陈伯1服')
    expect(playerServerLabel(3_120_869, servers)).toBe('陈伯15服')
  })

  it('distinguishes 陈伯联动服 from the existing 陈伯山 even though mountain suffixes are optional', () => {
    const servers = [{ id: 3_120_361, label: '陈伯山1服' }, ...buildPlayerServerCatalog([], [], fixture)]
    expect(matchPlayerServers('陈伯1服', servers).map(row => row.id)).toEqual([3_120_855])
    expect(matchPlayerServers('陈伯山1服', servers).map(row => row.id)).toEqual([3_120_361])
    const result = resolvePlayerServerBatch('陈伯1服 陈伯山1服', servers)
    expect(result.unresolved).toEqual([])
    expect(result.servers.map(row => row.id)).toEqual([3_120_855, 3_120_361])
  })

  it.each([
    ['wrong anchor', { positionBeforeSid: 1046 }],
    ['wrong kind', { kind: 'mountain' }],
    ['overlapping ordinary mountain', { bid: 3_120_854, serverCount: 16 }],
    ['wrong count', { serverCount: 16 }],
    ['cross-family range', { eid: 3_220_869 }],
    ['partial gap', { bid: 3_120_856, serverCount: 14, sourceNames: Array.from({ length: 14 }, (_, i) => `陈伯${i + 2}服`) }],
    ['missing names', { sourceNames: [] }],
    ['duplicate names', { sourceNames: Array(15).fill('陈伯1服') }],
  ])('does not grant linked coverage for %s', (_label, changes) => {
    const invalid = { ...fixture, specialLinkedRanges: [{ ...fixture.specialLinkedRanges![0], ...changes } as SpecialLinkedRange] }
    expect(getSpecialLinkedRanges(invalid)).toEqual([])
    expect(annotateExportServerSequence(catalog([3_120_855]), invalid).regions[0].exportServerSequence).toBeUndefined()
    expect(playerServerLabel(3_120_855, buildPlayerServerCatalog([], [], invalid))).toBe('')
    expect(annotateExportServerSequence(catalog([3_120_870]), invalid).regions[0].exportServerSequence).toBeDefined()
  })

  it('rejects duplicate supplements without dropping the ordinary index', () => {
    const invalid = { ...fixture, specialLinkedRanges: [fixture.specialLinkedRanges![0], fixture.specialLinkedRanges![0]] }
    expect(getSpecialLinkedRanges(invalid)).toEqual([])
    const result = annotateExportServerSequence(catalog([3_120_855, 3_120_870]), invalid)
    expect(result.regions[0].exportServerSequence).toBeUndefined()
    expect(result.regions[1].exportServerSequence).toBeDefined()
  })
})
