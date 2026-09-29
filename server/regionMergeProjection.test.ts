import { describe, expect, it } from 'vitest'
import type {
  CurrentRegionCatalog,
  CurrentRegionDefinition,
  RegionMergeDiagnostics,
  RegionMergeState,
} from '../src/localData/types.ts'
import {
  buildCurrentRegistrationRegions,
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
