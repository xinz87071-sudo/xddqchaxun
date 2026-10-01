import { describe, expect, it } from 'vitest'
import type {
  CurrentRegionCatalog,
  CurrentRegionDefinition,
  RegionMergeDiagnostics,
  RegionMergeState,
} from '../src/localData/types.ts'
import {
  buildCurrentRegistrationRegions,
  createCurrentRegionGuildResolver,
  currentRegionForGuild,
  currentRegionForSource,
  currentRegionNameBySource,
  registrationAlliancesForCurrent,
  regionMergeStatusForAdmin,
  currentRegionRows,
  currentSourceRegionRows,
  sourceIdsForCurrent,
} from './regionMergeProjection.ts'

interface Alliance {
  regionId: number
  regionName?: string
  unionId: string
  allianceName: string
}

const merged: CurrentRegionDefinition = {
  id: 976,
  sourceRegionIds: [976, 977],
  name: '归虚山1-云裔山12',
  displayName: '归虚山1-云裔山12',
  sortOrder: 427,
  bid: 3113281,
  eid: 3113312,
  minSid: 665,
  maxSid: 666,
  size: 32,
  bandLabel: '32合区',
}

const later: CurrentRegionDefinition = {
  id: 978,
  sourceRegionIds: [978],
  name: '云裔山13-祈愿山8',
  displayName: '云裔山13-祈愿山8',
  sortOrder: 428,
  bid: 3113313,
  eid: 3113328,
  minSid: 666,
  maxSid: 667,
  size: 16,
  bandLabel: '16合区',
}

const state: RegionMergeState = { version: 2, updatedAt: '', regions: {} }
const diagnostics: RegionMergeDiagnostics = {
  sourceRegionCount: 3,
  currentRegionCount: 2,
  tierCounts: { 1: 0, 4: 0, 8: 0, 16: 1, 32: 1 },
  guildEvidenceAccepted: 0,
  guildsRejectedBySourceRange: 0,
  serverIdsRejectedByWidth: 0,
  remoteServerIdsExcluded: 0,
  directlyRaisedRegions: 0,
  propagatedRaisedRegions: 0,
  mergeBoundariesRejected: 0,
}
const catalog: CurrentRegionCatalog = {
  regions: [merged, later],
  currentBySourceId: new Map([
    [976, merged],
    [977, merged],
    [978, later],
  ]),
  state,
  diagnostics,
}

const alliances: Alliance[] = [
  { regionId: 976, unionId: 'A', allianceName: '甲盟' },
  { regionId: 977, unionId: 'B', allianceName: '乙盟' },
  { regionId: 978, unionId: 'C', allianceName: '丙盟' },
]

describe('current region server projections', () => {
  it('keeps bulk indexed resolution identical to one-off rules and legacy-index fallback', () => {
    const explicit = { ...merged, unionIds: ['31132810001'] }
    const duplicate = { ...explicit, id: 999 }
    const universes: CurrentRegionCatalog[] = [
      catalog,
      { ...catalog, currentByUnionId: new Map([['legacy-map', merged]]) },
      { ...catalog, regions: [explicit, later], currentByUnionId: new Map([['31132810001', later]]) },
      { ...catalog, regions: [explicit, duplicate, later], currentByUnionId: new Map([['31132810001', explicit]]) },
    ]
    for (const universe of universes) {
      const resolve = createCurrentRegionGuildResolver(universe)
      for (const source of [900, 976, 977, 978, 999]) {
        for (const union of ['', 'A', 'legacy-map', '31132810001', '31133130001', '31200000001']) {
          for (const home of [undefined, null, 3113281, 3113313]) {
            expect(resolve(source, union, home)).toBe(currentRegionForGuild(universe, source, union, home))
          }
        }
      }
    }
  })

  it('prefers a standard union home prefix over a conflicting denormalized server hint', () => {
    expect(currentRegionForGuild(catalog, 976, '31132810001', 3113313)?.id).toBe(976)
    expect(currentRegionForGuild(catalog, 900, 'legacy-id', 3113313)?.id).toBe(978)
  })

  it('keeps physical neighboring source aliases on their canonical union owner', () => {
    const canonical: CurrentRegionDefinition = {
      id: 998,
      sourceRegionIds: [998, 1000],
      unionIds: ['31136958914'],
      name: '点金山13-瑶华山-玉梦山20',
      displayName: '点金山13-瑶华山-玉梦山20',
      sortOrder: 1,
      bid: null,
      eid: null,
      minSid: null,
      maxSid: null,
      size: 16,
      bandLabel: '16合区',
    }
    const physicalNeighbor: CurrentRegionDefinition = {
      id: 1001,
      sourceRegionIds: [1001, 1003],
      unionIds: ['31137059999'],
      name: '辰见山1-天溪山-玉韵山8',
      displayName: '辰见山1-天溪山-玉韵山8',
      sortOrder: 2,
      bid: null,
      eid: null,
      minSid: null,
      maxSid: null,
      size: 32,
      bandLabel: '32合区',
    }
    const aliasCatalog = {
      ...catalog,
      regions: [canonical, physicalNeighbor],
      currentBySourceId: new Map([[998, canonical], [1000, canonical], [1001, physicalNeighbor], [1003, physicalNeighbor]]),
      currentByUnionId: new Map([
        ['31136958914', canonical],
        ['31137059999', physicalNeighbor],
      ]),
    }

    expect(currentRegionForGuild(aliasCatalog, 1001, '31136958914')?.id)
      .toBe(canonical.id)
  })

  it('resolves shared source ids by union/home range instead of source-map insertion order', () => {
    const first: CurrentRegionDefinition = {
      id: 312013732,
      sourceRegionIds: [900],
      unionIds: ['31201379940'],
      name: '归隐9-飞羽20',
      displayName: '归隐9-飞羽20',
      sortOrder: 1,
      bid: 3120137,
      eid: 3120168,
      minSid: 1007,
      maxSid: 1008,
      size: 32,
      bandLabel: '32合区',
    }
    const second: CurrentRegionDefinition = {
      id: 312016932,
      sourceRegionIds: [900],
      unionIds: ['31201710001'],
      name: '归隐21-飞羽32',
      displayName: '归隐21-飞羽32',
      sortOrder: 2,
      bid: 3120169,
      eid: 3120200,
      minSid: 1009,
      maxSid: 1010,
      size: 32,
      bandLabel: '32合区',
    }
    const sharedCatalog = {
      ...catalog,
      regions: [first, second],
      // This deliberately points at the first definition. A shared source
      // alias must not let the stale insertion-order map win.
      currentBySourceId: new Map([[900, first]]),
      currentByUnionId: new Map([
        ['31201379940', first],
        ['31201710001', second],
      ]),
    }

    expect(currentRegionForGuild(sharedCatalog, 900, '31201379940')).toBe(first)
    expect(currentRegionForGuild(sharedCatalog, 900, '31201710001')).toBe(second)
    expect(currentRegionForGuild(sharedCatalog, 900, '31201719999')).toBe(second)
    expect(currentRegionForGuild(sharedCatalog, 900, 'unknown')).toBeNull()
    expect(currentRegionForSource(sharedCatalog, 900)).toBeNull()
    expect(currentRegionNameBySource(sharedCatalog).has(900)).toBe(false)
  })

  it('does not resolve an unowned union into both overlapping 644 definitions', () => {
    const legacy: CurrentRegionDefinition = {
      id: 644,
      sourceRegionIds: [644],
      unionIds: ['31120019940'],
      name: '旧可信区',
      displayName: '旧可信区',
      sortOrder: 1,
      bid: 3112001,
      eid: 3112032,
      minSid: null,
      maxSid: null,
      size: 32,
      bandLabel: '32合区',
    }
    const observed: CurrentRegionDefinition = {
      id: 311200932,
      sourceRegionIds: [644],
      unionIds: ['31120099940'],
      name: '新观测区',
      displayName: '新观测区',
      sortOrder: 2,
      bid: 3112009,
      eid: 3112040,
      minSid: null,
      maxSid: null,
      size: 32,
      bandLabel: '32合区',
    }
    const overlappingCatalog = {
      ...catalog,
      regions: [legacy, observed],
      currentBySourceId: new Map([[644, legacy]]),
      currentByUnionId: new Map([
        ['31120019940', legacy],
        ['31120099940', observed],
      ]),
    }

    expect(currentRegionForGuild(overlappingCatalog, 644, '31120019940')?.id)
      .toBe(legacy.id)
    expect(currentRegionForGuild(overlappingCatalog, 644, '31120099940')?.id)
      .toBe(observed.id)
    expect(currentRegionForGuild(overlappingCatalog, 644, '31120109940')).toBeNull()
    expect(currentRegionForGuild(overlappingCatalog, 644, '31120029940')?.id)
      .toBe(legacy.id)
    expect(currentRegionForSource(overlappingCatalog, 644)).toBeNull()

    const legacyOnly = { ...legacy, unionIds: ['legacy-a'] }
    expect(currentRegionForGuild({
      ...overlappingCatalog,
      regions: [legacyOnly],
      currentBySourceId: new Map([[644, legacyOnly]]),
      currentByUnionId: new Map([['legacy-a', legacyOnly]]),
    }, 644, 'legacy-b')).toBeNull()

    const folded = { ...legacy, bid: null, eid: null }
    const foldedCatalog = {
      ...overlappingCatalog,
      regions: [folded],
      currentBySourceId: new Map([[644, folded]]),
      currentByUnionId: new Map([['31120019940', folded]]),
    }
    expect(currentRegionForGuild(foldedCatalog, 644, '31120029940')?.id)
      .toBe(folded.id)
    expect(currentRegionForGuild(overlappingCatalog, 644, '31120419940')).toBeNull()
  })

  it('keeps registration rows for two current definitions sharing source 900 separate', () => {
    const first: CurrentRegionDefinition = {
      id: 312013732,
      sourceRegionIds: [900],
      unionIds: ['31201379940'],
      name: '归隐9-飞羽20',
      displayName: '归隐9-飞羽20',
      sortOrder: 1,
      bid: 3120137,
      eid: 3120168,
      minSid: null,
      maxSid: null,
      size: 32,
      bandLabel: '32合区',
    }
    const second: CurrentRegionDefinition = {
      id: 312016932,
      sourceRegionIds: [900],
      unionIds: ['31201710001'],
      name: '归隐21-飞羽32',
      displayName: '归隐21-飞羽32',
      sortOrder: 2,
      bid: 3120169,
      eid: 3120200,
      minSid: null,
      maxSid: null,
      size: 32,
      bandLabel: '32合区',
    }
    const sharedCatalog = {
      ...catalog,
      regions: [first, second],
      currentBySourceId: new Map<number, CurrentRegionDefinition>(),
      currentByUnionId: new Map([
        ['31201379940', first],
        ['31201710001', second],
      ]),
    }
    const sharedAlliances: Alliance[] = [
      { regionId: 900, unionId: '31201379940', allianceName: '甲盟' },
      { regionId: 900, unionId: '31201710001', allianceName: '乙盟' },
    ]

    expect(buildCurrentRegistrationRegions(sharedCatalog, sharedAlliances)).toEqual([
      { id: first.id, name: first.displayName, allianceCount: 1, sortOrder: first.sortOrder },
      { id: second.id, name: second.displayName, allianceCount: 1, sortOrder: second.sortOrder },
    ])
    expect(registrationAlliancesForCurrent(sharedCatalog, first.id, sharedAlliances)).toEqual([
      sharedAlliances[0],
    ])
    expect(registrationAlliancesForCurrent(sharedCatalog, second.id, sharedAlliances)).toEqual([
      sharedAlliances[1],
    ])
  })

  it('does not source-fallback ambiguous or explicitly scoped unknown registrations', () => {
    const first: CurrentRegionDefinition = {
      id: 312013732,
      sourceRegionIds: [900],
      unionIds: ['31201379940', 'duplicate-explicit'],
      name: '归隐9-飞羽20',
      displayName: '归隐9-飞羽20',
      sortOrder: 1,
      bid: 3120137,
      eid: 3120168,
      minSid: null,
      maxSid: null,
      size: 32,
      bandLabel: '32合区',
    }
    const second: CurrentRegionDefinition = {
      id: 312016932,
      sourceRegionIds: [900],
      unionIds: ['31201710001', 'duplicate-explicit'],
      name: '归隐21-飞羽32',
      displayName: '归隐21-飞羽32',
      sortOrder: 2,
      bid: 3120169,
      eid: 3120200,
      minSid: null,
      maxSid: null,
      size: 32,
      bandLabel: '32合区',
    }
    const duplicateCatalog = {
      ...catalog,
      regions: [first, second],
      currentBySourceId: new Map<number, CurrentRegionDefinition>(),
      currentByUnionId: new Map([
        ['31201379940', first],
        ['31201710001', second],
        ['duplicate-explicit', first],
      ]),
    }
    const duplicateAlliance: Alliance = {
      regionId: 900,
      unionId: 'duplicate-explicit',
      allianceName: '重复归属盟',
    }

    // The source matches one requested card only after selecting that card,
    // but the complete catalog proves the explicit id is duplicated.  It
    // must not be re-added by the old source-only fallback.
    expect(registrationAlliancesForCurrent(
      duplicateCatalog,
      first.id,
      [duplicateAlliance],
    )).toEqual([])
    expect(registrationAlliancesForCurrent(
      duplicateCatalog,
      900,
      [duplicateAlliance],
    )).toEqual([])
    expect(buildCurrentRegistrationRegions(
      duplicateCatalog,
      [duplicateAlliance],
    )).toEqual([])

    const scoped = { ...first, unionIds: ['known-explicit'] }
    const scopedCatalog = {
      ...duplicateCatalog,
      regions: [scoped],
      currentBySourceId: new Map([[900, scoped]]),
      currentByUnionId: new Map([['known-explicit', scoped]]),
    }
    const unknownAlliance: Alliance = {
      regionId: 900,
      unionId: 'legacy-unknown',
      allianceName: '未知短盟',
    }
    expect(registrationAlliancesForCurrent(
      scopedCatalog,
      scoped.id,
      [unknownAlliance],
    )).toEqual([])
    expect(buildCurrentRegistrationRegions(
      scopedCatalog,
      [unknownAlliance],
    )).toEqual([])

    const legacy = { ...scoped, unionIds: undefined }
    const legacyCatalog = {
      ...scopedCatalog,
      regions: [legacy],
      currentBySourceId: new Map([[900, legacy]]),
      currentByUnionId: new Map<string, CurrentRegionDefinition>(),
    }
    expect(registrationAlliancesForCurrent(
      legacyCatalog,
      legacy.id,
      [unknownAlliance],
    )).toEqual([unknownAlliance])
  })

  it('resolves current definitions from an anchor or any source id', () => {
    expect(currentRegionForSource(catalog, 976)).toBe(merged)
    expect(currentRegionForSource(catalog, 977)).toBe(merged)
    expect(currentRegionForSource(catalog, 999)).toBeNull()
    expect(sourceIdsForCurrent(catalog, 976)).toEqual([976, 977])
    expect(sourceIdsForCurrent(catalog, 977)).toEqual([976, 977])
    expect(sourceIdsForCurrent(catalog, 999)).toEqual([])
  })

  it('maps every raw source id to its merged current display name', () => {
    expect(currentRegionNameBySource(catalog)).toEqual(new Map([
      [976, '归虚山1-云裔山12'],
      [977, '归虚山1-云裔山12'],
      [978, '云裔山13-祈愿山8'],
    ]))
  })

  it('projects anchor rows for display and repeated source rows for raw-id consumers', () => {
    expect(currentRegionRows(catalog)).toEqual([
      expect.objectContaining({ id: 976, display_name: '归虚山1-云裔山12', size: 32 }),
      expect.objectContaining({ id: 978, display_name: '云裔山13-祈愿山8', size: 16 }),
    ])
    expect(currentSourceRegionRows(catalog).map((row) => [row.id, row.display_name])).toEqual([
      [976, '归虚山1-云裔山12'],
      [977, '归虚山1-云裔山12'],
      [978, '云裔山13-祈愿山8'],
    ])
  })

  it('shows one registration option for a merged current region', () => {
    expect(buildCurrentRegistrationRegions(catalog, alliances)).toEqual([
      {
        id: 976,
        name: '归虚山1-云裔山12',
        allianceCount: 2,
        sortOrder: 427,
      },
      {
        id: 978,
        name: '云裔山13-祈愿山8',
        allianceCount: 1,
        sortOrder: 428,
      },
    ])
  })

  it('returns guilds from all source ids while preserving their raw ids', () => {
    expect(registrationAlliancesForCurrent(catalog, 976, alliances)).toEqual([
      alliances[0],
      alliances[1],
    ])
    expect(registrationAlliancesForCurrent(catalog, 977, alliances)).toEqual([
      alliances[0],
      alliances[1],
    ])
    expect(registrationAlliancesForCurrent(catalog, 999, alliances)).toEqual([])
  })

  it('does not show current regions that have no registered guilds', () => {
    expect(buildCurrentRegistrationRegions(catalog, alliances.slice(0, 2))).toEqual([
      {
        id: 976,
        name: '归虚山1-云裔山12',
        allianceCount: 2,
        sortOrder: 427,
      },
    ])
  })

  it('keeps discovered alliances visible when their stored region is absent from the current catalog', () => {
    const discovered = {
      regionId: 900,
      regionName: '归隐9-飞羽20',
      unionId: '31201379940',
      allianceName: '妖盟 #31201379940',
    }

    expect(buildCurrentRegistrationRegions(catalog, [discovered])).toEqual([{
      id: 900,
      name: '归隐9-飞羽20',
      allianceCount: 1,
      sortOrder: 900,
    }])
    expect(registrationAlliancesForCurrent(catalog, 900, [discovered])).toEqual([discovered])
  })

  it('projects only aggregate merge diagnostics for the administrator endpoint', () => {
    const sensitiveCatalog: CurrentRegionCatalog = {
      ...catalog,
      state: {
        version: 2,
        updatedAt: '2026-09-19T08:00:00Z',
        regions: {
          977: {
            minimumSize: 32,
            unionId: 'must-not-leak',
            homeServerId: 3113297,
            observedServerCount: 17,
            observedAt: '2026-09-19T08:00:00Z',
          },
        },
      },
    }

    expect(regionMergeStatusForAdmin(sensitiveCatalog)).toEqual({
      updatedAt: '2026-09-19T08:00:00Z',
      sourceRegionCount: 3,
      currentRegionCount: 2,
      tierCounts: { 1: 0, 4: 0, 8: 0, 16: 1, 32: 1 },
      guildEvidenceAccepted: 0,
      guildsRejectedBySourceRange: 0,
      serverIdsRejectedByWidth: 0,
      remoteServerIdsExcluded: 0,
      directlyRaisedRegions: 0,
      propagatedRaisedRegions: 0,
      mergeBoundariesRejected: 0,
    })
    expect(JSON.stringify(regionMergeStatusForAdmin(sensitiveCatalog))).not.toContain('must-not-leak')
  })
})
