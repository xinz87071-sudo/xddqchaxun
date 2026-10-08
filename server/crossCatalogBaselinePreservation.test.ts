import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type {
  CurrentRegionDefinition,
  ReferenceUnionIndex,
  RegionMemberEvidenceRow,
  RegionMergeState,
  RegionRow,
} from '../src/localData/types.ts'
import { inferCurrentRegionCatalog } from './regionMergeInference.ts'
import { currentRegionForGuild } from './regionMergeProjection.ts'

// Public checked-in topology only. Never use a developer's runtime database.
const mountainReference = JSON.parse(readFileSync(
  new URL('../samples/mountains.json', import.meta.url), 'utf8',
)) as ReferenceUnionIndex
const publicRegions = JSON.parse(readFileSync(
  new URL('../samples/regions.json', import.meta.url), 'utf8',
)) as RegionRow[]
const at = '2026-10-01T06:00:00Z'
const empty = (): RegionMergeState => ({ version: 2, updatedAt: '', regions: {} })
const rows = (regionId: number, home: number, servers: number[]): RegionMemberEvidenceRow[] => (
  servers.map((serverId) => ({ regionId, unionId: `${home}1234`, serverId, lastSeenAt: at }))
)
const servers = (first: number, count: number) => Array.from({ length: count }, (_, i) => first + i)
const signature = (region: CurrentRegionDefinition) => ({
  id: region.id, sources: region.sourceRegionIds, name: region.name,
  bid: region.bid, eid: region.eid, size: region.size, order: region.sortOrder,
})
const catalogSignature = (regions: CurrentRegionDefinition[]) => createHash('sha256')
  .update(JSON.stringify(regions.map(signature))).digest('hex')

describe('existing cross baseline preservation', () => {
  it.each([3120001, 3120025])('applies the rolling floor to an earlier base at %s even when only the later missing range has members', (earlierBid) => {
    const mountainReference: ReferenceUnionIndex = {
      mountains: [
        { sid: 1, name: '前山', bid: 3120001, eid: 3120032 },
        { sid: 2, name: '后山', bid: 3120033, eid: 3120064 },
      ],
    }
    const earlier: RegionRow = {
      id: 1, name: '前山既有八合', bid: earlierBid, eid: earlierBid + 7,
      min_sid: 1, max_sid: 1, size: 8, band_label: '8合区', sort_order: 1,
    }
    const catalog = inferCurrentRegionCatalog({
      sourceRegions: [earlier], mountainReference, previousState: empty(), observedAt: at,
      members: rows(99, 3120033, servers(3120033, 20)),
    })
    const before = currentRegionForGuild(catalog, 1, `${earlierBid}1234`)
    const after = currentRegionForGuild(catalog, 99, '31200331234')
    expect(before?.size).toBe(32)
    expect(after?.size).toBe(32)
    expect(before).toMatchObject({
      bid: 3120001, eid: 3120032,
      displayName: '前山1服-前山32服', minSid: 1, maxSid: 1,
    })
    expect(catalog.regions).toHaveLength(2)
    const reread = inferCurrentRegionCatalog({
      sourceRegions: [earlier], mountainReference, previousState: catalog.nextState,
      observedAt: at, members: [],
    })
    expect(catalogSignature(reread.regions)).toBe(catalogSignature(catalog.regions))
  })

  it('does not downgrade a known same-source 32 group when five member servers are sparse', () => {
    const source: RegionRow = {
      id: 644, name: '沧涛山1-青浪山12', size: 32, band_label: '32合区',
      bid: 3112001, eid: 3112032, min_sid: 601, max_sid: 602, sort_order: 376,
    }
    const catalog = inferCurrentRegionCatalog({
      sourceRegions: [source], mountainReference, previousState: empty(), observedAt: at,
      members: rows(644, 3112001, [3112001, 3112004, 3112010, 3112014, 3112020]),
    })
    expect(catalog.regions).toHaveLength(1)
    expect(catalog.regions[0]).toMatchObject({
      id: 644, name: source.name, bid: 3112001, eid: 3112032, size: 32, sortOrder: 376,
    })
    expect(currentRegionForGuild(catalog, 644, '31120011234')?.id).toBe(644)
  })

  it('preserves the complete public trusted baseline through sparse observations and reread', () => {
    const sourceRegions = publicRegions.map((region) => ({
      ...region, size: 32, band_label: '32合区',
    }))
    const members = sourceRegions.flatMap((region) => {
      const home = Number(region.bid)
      return rows(region.id, home, [home, home + 3, home + 9, home + 13, home + 19])
    })
    const input = { sourceRegions, members, previousState: empty(), observedAt: at }
    const baseline = inferCurrentRegionCatalog(input)
    const observed = inferCurrentRegionCatalog({ ...input, mountainReference })
    const reread = inferCurrentRegionCatalog({
      ...input, mountainReference, members: [], previousState: observed.nextState,
    })
    expect(baseline.regions).toHaveLength(647)
    expect(observed.regions).toHaveLength(baseline.regions.length)
    expect(reread.regions).toHaveLength(baseline.regions.length)
    expect(catalogSignature(observed.regions)).toBe(catalogSignature(baseline.regions))
    expect(catalogSignature(reread.regions)).toBe(catalogSignature(baseline.regions))
  })

  it('does not retain an 8 child when mountain 703 proves 32 after mountain 701', () => {
    const sourceRegions: RegionRow[] = [
      { id: 1020, name: '风逸山5-风逸山20', size: 16, min_sid: 700, max_sid: 700, bid: 3113999, eid: 3113999, sort_order: 469 },
      { id: 1021, name: '月见山1-月见山16', size: 16, min_sid: 701, max_sid: 701, bid: 3114001, eid: 3114002, sort_order: 470 },
      { id: 1022, name: '月见山17-神陨山12', size: 16, min_sid: 701, max_sid: 702, bid: 3114018, eid: 3114020, sort_order: 471 },
      { id: 1023, name: '神陨山13-紫竹山8', size: 16, min_sid: 702, max_sid: 703, bid: 3114043, eid: 3114043, sort_order: 472 },
    ]
    const members = [
      ...rows(1020, 3113999, servers(3113993, 12)),
      ...rows(1021, 3114001, servers(3114001, 17)),
      ...rows(1022, 3114018, servers(3114017, 6)),
      ...rows(1023, 3114043, servers(3114025, 20)),
    ]
    const previousState = empty()
    for (const [id, home, count, tier] of [
      [1020, 3113999, 12, 16], [1021, 3114001, 17, 32],
      [1022, 3114018, 6, 8], [1023, 3114043, 20, 32],
    ] as const) {
      previousState.regions[String(id)] = {
        unionId: `${home}1234`, homeServerId: home, minimumSize: tier,
        observedServerCount: count, observedAt: at,
      }
    }
    const input = { sourceRegions, members, previousState, observedAt: at }
    const catalog = inferCurrentRegionCatalog({ ...input, mountainReference })
    // Source aliases are not physical slots. With the continuous family-31
    // origin, home 3114018 belongs to 3114017..3114048, not to the preceding
    // 3113985..3114016 range. The old first-seven-digit-mountain origin moved
    // this identity across the boundary; do not preserve that misplaced alias.
    expect(catalog.regions).toHaveLength(2)
    expect(currentRegionForGuild(catalog, 1022, '31140181234'))
      .toBe(currentRegionForGuild(catalog, 1023, '31140431234'))
    expect(currentRegionForGuild(catalog, 1021, '31140011234')).not.toBe(
      currentRegionForGuild(catalog, 1022, '31140181234'),
    )
    expect(currentRegionForGuild(catalog, 1023, '31140431234')).toMatchObject({
      bid: 3114017, eid: 3114048, size: 32, sourceRegionIds: [1022, 1023],
    })
    for (const [sourceId, home] of [[1021, 3114001], [1022, 3114018], [1023, 3114043]]) {
      const owner = currentRegionForGuild(catalog, sourceId, `${home}1234`)!
      expect(owner.bid!).toBeLessThanOrEqual(home)
      expect(owner.eid!).toBeGreaterThanOrEqual(home)
    }
    expect(catalog.regions.every((region) => region.size === 32)).toBe(true)
    expect(catalog.regions.filter((region) => region.sourceRegionIds.includes(1022))).toHaveLength(1)
    expect(currentRegionForGuild(catalog, 1022, '31140181234')?.size).toBe(32)
    // Preserve direct evidence, not the derived 32 display level.
    expect(catalog.nextState.regions['1022'].minimumSize).toBe(8)
    expect(catalog.nextState.regions['1022'].observedServerCount).toBe(6)
    const reread = inferCurrentRegionCatalog({
      ...input, mountainReference, members: [], previousState: catalog.nextState,
    })
    expect(catalogSignature(reread.regions)).toBe(catalogSignature(catalog.regions))
  })

  it('does not resurrect overlapping generated state inside a trusted existing range', () => {
    const source: RegionRow = {
      id: 644, name: '沧涛山1-青浪山12', size: 32,
      bid: 3112001, eid: 3112032, sort_order: 376,
    }
    const previousState = empty()
    previousState.observedRegions = {
      'servers:7:3105001:3112009:3112040': {
        sequenceKey: 'servers:7:3105001', bid: 3112009, eid: 3112040, size: 32,
        name: '错误重算范围', displayName: '错误重算范围', sortOrder: 601,
        minSid: 601, maxSid: 602, sourceRegionIds: [644], unionIds: ['31120091234'],
        observations: [{ sourceRegionId: 644, unionId: '31120091234', homeServerId: 3112009, observedServerCount: 20, observedAt: at }],
      },
    }
    const catalog = inferCurrentRegionCatalog({
      sourceRegions: [source], members: [], mountainReference, previousState, observedAt: at,
    })
    expect(catalog.regions).toHaveLength(1)
    expect(catalog.regions[0]).toMatchObject({ id: 644, bid: 3112001, eid: 3112032, size: 32 })
    expect(currentRegionForGuild(catalog, 644, '31120091234')?.id).toBe(644)
  })

  it('does not propagate a later eight tier across an independent sequence gap', () => {
    const reference = { mountains: [
      { sid: 1, name: '独立甲山', bid: 3100001, eid: 3100020 },
      { sid: 2, name: '独立乙山', bid: 3100054, eid: 3100073 },
    ] }
    const sourceRegions: RegionRow[] = [
      ...servers(3100001, 8).map((serverId, index) => ({
        id: index + 1, name: `独立甲山${index + 1}服`, size: 1,
        bid: serverId, eid: serverId, min_sid: 1, max_sid: 1, sort_order: index + 1,
      })),
      { id: 9, name: '独立乙山1-独立乙山8', size: 8,
        bid: 3100054, eid: 3100061, min_sid: 2, max_sid: 2, sort_order: 9 },
    ]
    const catalog = inferCurrentRegionCatalog({
      sourceRegions, mountainReference: reference, members: rows(9, 3100054, servers(3100054, 5)),
      previousState: empty(), observedAt: at,
    })
    expect(catalog.regions).toHaveLength(9)
    expect(catalog.regions.filter((region) => region.sourceRegionIds.some((id) => id < 9))
      .every((region) => region.size === 1)).toBe(true)
    expect(currentRegionForGuild(catalog, 9, '31000541234')?.size).toBe(8)
  })
})
