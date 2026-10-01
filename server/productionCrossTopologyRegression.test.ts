import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type {
  CurrentRegionDefinition,
  ReferenceUnionIndex,
  RegionMemberEvidenceRow,
  RegionMergeObservedRegion,
  RegionMergeState,
  RegionRow,
} from '../src/localData/types.ts'
import { inferCurrentRegionCatalog } from './regionMergeInference.ts'
import { readRegionMergeState, saveRegionMergeStateAtomic } from './regionMergeCatalog.ts'
import { currentRegionForGuild } from './regionMergeProjection.ts'

const at = '2026-10-01T00:00:00.000Z'
const fullMountainReference = JSON.parse(readFileSync(
  new URL('../samples/mountains.json', import.meta.url),
  'utf8',
)) as ReferenceUnionIndex
const emptyState = (): RegionMergeState => ({ version: 2, updatedAt: '', regions: {} })
const unionIdFor = (regionId: number, homeServerId: number) => (
  `${homeServerId}${String(5000 + regionId).slice(-4)}`
)

function memberRows(
  regionId: number,
  homeServerId: number,
  serverIds: readonly number[],
): RegionMemberEvidenceRow[] {
  return serverIds.map((serverId, index) => ({
    regionId,
    unionId: unionIdFor(regionId, homeServerId),
    serverId,
    lastSeenAt: `2026-10-01T00:00:${String(index).padStart(2, '0')}Z`,
  }))
}

function observedRange(
  sequenceKey: string,
  bid: number,
  eid: number,
  sourceRegionIds: readonly number[],
  unionIds: readonly string[],
): RegionMergeObservedRegion {
  return {
    sequenceKey,
    bid,
    eid,
    size: eid - bid + 1 as 1 | 4 | 8 | 16 | 32,
    name: `fixture-${bid}-${eid}`,
    displayName: `fixture-${bid}-${eid}`,
    sortOrder: bid,
    minSid: null,
    maxSid: null,
    sourceRegionIds: [...sourceRegionIds],
    unionIds: [...unionIds],
    observations: sourceRegionIds.map((sourceRegionId, index) => ({
      sourceRegionId,
      unionId: unionIds[index],
      homeServerId: Number(unionIds[index].slice(0, 7)),
      observedServerCount: eid - bid + 1,
      observedAt: at,
    })),
  }
}

function singleSource(
  id: number,
  name: string,
  sortOrder: number,
  minSid: number,
  bid: number | null = null,
  eid: number | null = null,
  size = 1,
): RegionRow {
  return {
    id,
    name,
    display_name: name,
    sort_order: sortOrder,
    size,
    band_label: size === 1 ? '不合区' : `${size}合区`,
    ...(bid == null ? {} : { bid }),
    ...(eid == null ? {} : { eid }),
    min_sid: minSid,
    max_sid: minSid,
  }
}

function bounded(region: CurrentRegionDefinition): region is CurrentRegionDefinition & { bid: number; eid: number } {
  return region.bid != null && region.eid != null
}

function expectNoBoundedOverlap(regions: readonly CurrentRegionDefinition[]) {
  const rows = regions.filter(bounded).sort((left, right) => left.bid - right.bid || left.eid - right.eid)
  for (let index = 1; index < rows.length; index += 1) {
    expect(rows[index].bid).toBeGreaterThan(rows[index - 1].eid)
  }
}

function expectPhysicalOrder(regions: readonly CurrentRegionDefinition[]) {
  const rows = regions.filter(bounded).sort((left, right) => left.bid - right.bid || left.eid - right.eid)
  for (let index = 1; index < rows.length; index += 1) {
    expect(rows[index].sortOrder).toBeGreaterThan(rows[index - 1].sortOrder)
  }
}

describe('production cross topology regressions', () => {
  it('reanchors upgraded sparse singles to the observed canonical four-ranges', () => {
    const mountainReference: ReferenceUnionIndex = {
      mountains: [
        { sid: 1004, name: '灵涧山', bid: 3120061, eid: 3120080 },
        { sid: 1005, name: '紫陌山', bid: 3120081, eid: 3120100 },
      ],
    }
    const sourceRegions = [
      // 898 is an observed cross-catalog source only; it is intentionally
      // absent from the display source rows.  The current reference rows
      // expose the four sparse single-server anchors with trusted bounds.
      singleSource(1558, '灵涧山16服', 863, 1004, 3120076, 3120076),
      singleSource(1559, '灵涧山18服', 864, 1004, 3120078, 3120078),
      singleSource(1560, '灵涧山19服', 865, 1004, 3120079, 3120079),
      singleSource(1561, '灵涧山20服', 866, 1004, 3120080, 3120080),
    ]
    const members = [
      ...memberRows(898, 3120073, [3120073, 3120074, 3120075, 3120076]),
      ...memberRows(1558, 3120076, [3120076]),
      ...memberRows(1559, 3120078, [3120078]),
      ...memberRows(1560, 3120079, [3120079, 3120080]),
      ...memberRows(1561, 3120080, [3120077, 3120078, 3120079, 3120080]),
    ]
    const previousState = emptyState()
    previousState.regions['1560'] = {
      minimumSize: 4,
      unionId: '31200795060',
      homeServerId: 3120079,
      observedServerCount: 2,
      observedAt: at,
    }
    previousState.regions['1561'] = {
      minimumSize: 4,
      unionId: '31200805061',
      homeServerId: 3120080,
      observedServerCount: 4,
      observedAt: at,
    }

    const catalog = inferCurrentRegionCatalog({
      sourceRegions,
      members,
      previousState,
      observedAt: at,
      mountainReference,
    })
    const first = currentRegionForGuild(catalog, 1558, '31200765058')
    const second = currentRegionForGuild(catalog, 1559, '31200785059')

    expect(first).toMatchObject({
      bid: 3120073,
      eid: 3120076,
      size: 4,
      displayName: '灵涧山13服-灵涧山16服',
    })
    expect(second).toMatchObject({
      bid: 3120077,
      eid: 3120080,
      size: 4,
      displayName: '灵涧山17服-灵涧山20服',
    })
    expect(first?.id).not.toBe(second?.id)
    expectNoBoundedOverlap(catalog.regions)
    // The one-server observations are not promoted to direct persisted facts;
    // the displayed four-ranges come from canonical topology/evidence only.
    expect(catalog.nextState.regions['1558']).toBeUndefined()
    expect(catalog.nextState.regions['1559']).toBeUndefined()
    expect(catalog.nextState.regions['1561']).toMatchObject({ minimumSize: 4 })

    const reread = inferCurrentRegionCatalog({
      sourceRegions,
      members: [],
      previousState: catalog.nextState,
      observedAt: at,
      mountainReference,
    })
    expect(reread.regions.map((region) => ({
      id: region.id,
      sourceRegionIds: region.sourceRegionIds,
      bid: region.bid,
      eid: region.eid,
      size: region.size,
      displayName: region.displayName,
      sortOrder: region.sortOrder,
    }))).toEqual(catalog.regions.map((region) => ({
      id: region.id,
      sourceRegionIds: region.sourceRegionIds,
      bid: region.bid,
      eid: region.eid,
      size: region.size,
      displayName: region.displayName,
      sortOrder: region.sortOrder,
    })))
  })

  it('does not learn a member-span boundary across a six-to-seven-digit sequence split', () => {
    const mountainReference: ReferenceUnionIndex = {
      mountains: [
        { sid: 1, name: '六位山', bid: 999981, eid: 999999 },
        { sid: 2, name: '七位山', bid: 1000000, eid: 1000019 },
      ],
    }
    const sequenceKey = 'servers:6:999981'
    const unionId = unionIdFor(900, 999997)
    const key = `${sequenceKey}:999997:1000000`
    const previousState = emptyState()
    previousState.observedRegions = {
      [key]: {
        sequenceKey,
        bid: 999997,
        eid: 1000000,
        size: 4,
        name: 'mixed-width',
        displayName: 'mixed-width',
        sortOrder: 1,
        minSid: null,
        maxSid: null,
        sourceRegionIds: [900],
        unionIds: [unionId],
        observations: [{
          sourceRegionId: 900,
          unionId,
          homeServerId: 999997,
          observedServerCount: 4,
          observedAt: at,
        }],
      },
    }
    const catalog = inferCurrentRegionCatalog({
      sourceRegions: [],
      members: memberRows(900, 999997, [999997, 999998, 999999, 1000000]),
      previousState,
      observedAt: at,
      mountainReference,
    })
    expect(catalog.nextState.observedRegions?.[key].boundaryEvidence).toBeUndefined()
  })

  it('reanchors a persisted floor-expanded singleton instead of keeping its raw start', () => {
    const mountainReference: ReferenceUnionIndex = {
      mountains: [{ sid: 1004, name: '灵涧山', bid: 3120061, eid: 3120080 }],
    }
    const sourceRegions = [
      singleSource(1558, '灵涧山16服', 863, 1004, 3120076, 3120076),
      singleSource(1559, '灵涧山18服', 864, 1004, 3120078, 3120078),
      singleSource(1560, '灵涧山19服', 865, 1004, 3120079, 3120079),
      singleSource(1561, '灵涧山20服', 866, 1004, 3120080, 3120080),
    ]
    const previousState = emptyState()
    for (const [sourceRegionId, homeServerId] of [
      [1558, 3120076], [1559, 3120078], [1560, 3120079], [1561, 3120080],
    ] as const) {
      previousState.regions[String(sourceRegionId)] = {
        minimumSize: 4,
        unionId: unionIdFor(sourceRegionId, homeServerId),
        homeServerId,
        observedServerCount: 2,
        observedAt: at,
      }
    }
    const members = [
      ...memberRows(898, 3120075, [3120073, 3120074, 3120075, 3120076]),
      ...memberRows(1558, 3120076, [3120076]),
      ...memberRows(1559, 3120078, [3120078]),
      ...memberRows(1560, 3120079, [3120079, 3120080]),
      ...memberRows(1561, 3120080, [3120077, 3120078, 3120079, 3120080]),
    ]
    const catalog = inferCurrentRegionCatalog({
      sourceRegions,
      members,
      previousState,
      observedAt: at,
      mountainReference,
    })
    expect(currentRegionForGuild(catalog, 1558, unionIdFor(1558, 3120076))).toMatchObject({
      bid: 3120073,
      eid: 3120076,
      size: 4,
    })
    expect(currentRegionForGuild(catalog, 1559, unionIdFor(1559, 3120078))).toMatchObject({
      bid: 3120077,
      eid: 3120080,
      size: 4,
    })
    expectNoBoundedOverlap(catalog.regions)
  })

  it('inserts orphan observed cards between trusted catalog sort anchors', () => {
    const mountainReference: ReferenceUnionIndex = {
      mountains: [{ sid: 829, name: '浩渺山', bid: 3116401, eid: 3119188 }],
    }
    const sourceRegions = [
      singleSource(100, '早期可信八合', 770, 829, 3116401, 3116408, 8),
      singleSource(200, '后段可信八合', 780, 959, 3119169, 3119176, 8),
    ]
    const catalog = inferCurrentRegionCatalog({
      sourceRegions,
      members: memberRows(9999, 3116561, Array.from({ length: 16 }, (_, index) => 3116561 + index)),
      previousState: emptyState(),
      observedAt: at,
      mountainReference,
    })
    const orphan = catalog.regions.find((region) => region.sourceRegionIds.includes(9999))
    const first = catalog.regions.find((region) => region.id === 100)
    const last = catalog.regions.find((region) => region.id === 200)

    expect(orphan).toMatchObject({
      bid: 3116561,
      eid: 3116576,
      size: 16,
    })
    expect(first?.sortOrder).toBe(770)
    expect(last?.sortOrder).toBe(780)
    expect(orphan?.sortOrder).toBeGreaterThan(770)
    expect(orphan?.sortOrder).toBeLessThan(780)
    expectPhysicalOrder(catalog.regions)

    const reread = inferCurrentRegionCatalog({
      sourceRegions,
      members: [],
      previousState: catalog.nextState,
      observedAt: at,
      mountainReference,
    })
    expect(reread.regions.map((region) => ({ id: region.id, sortOrder: region.sortOrder })))
      .toEqual(catalog.regions.map((region) => ({ id: region.id, sortOrder: region.sortOrder })))
  })

  it('uses a null-bound trusted fold as an insertion anchor without inventing display bounds', () => {
    const mountainReference: ReferenceUnionIndex = {
      mountains: [
        { sid: 829, name: '浩渺山', bid: 3116401, eid: 3116432 },
        { sid: 850, name: '中段山', bid: 3116433, eid: 3116464 },
        { sid: 900, name: '中段山', bid: 3116465, eid: 3116496 },
        { sid: 920, name: '中段山', bid: 3116497, eid: 3116528 },
        { sid: 950, name: '后段山', bid: 3116529, eid: 3116560 },
        { sid: 959, name: '尾段山', bid: 3116561, eid: 3116592 },
      ],
    }
    const sourceRegions = [
      singleSource(100, '早段可信八合', 700, 829, 3116401, 3116408, 8),
      // This is a trusted existing display card whose source range is not
      // server-bounded.  min/max mountain ids are topology metadata only.
      singleSource(300, '后段可信三十二合', 750, 950, null, null, 32),
      singleSource(200, '尾段可信八合', 1000, 959, 3116561, 3116568, 8),
    ]
    const catalog = inferCurrentRegionCatalog({
      sourceRegions,
      members: memberRows(9999, 3116497, Array.from({ length: 16 }, (_, index) => 3116497 + index)),
      previousState: emptyState(),
      observedAt: at,
      mountainReference,
    })
    const orphan = catalog.regions.find((region) => region.sourceRegionIds.includes(9999))
    const nullAnchor = catalog.regions.find((region) => region.id === 300)
    expect(orphan).toMatchObject({ bid: 3116497, eid: 3116512, size: 16 })
    expect(nullAnchor).toMatchObject({ bid: null, eid: null, size: 32, sortOrder: 750 })
    expect(orphan?.sortOrder).toBeGreaterThan(700)
    expect(orphan?.sortOrder).toBeLessThan(nullAnchor?.sortOrder || 0)

    const reread = inferCurrentRegionCatalog({
      sourceRegions,
      members: [],
      previousState: catalog.nextState,
      observedAt: at,
      mountainReference,
    })
    expect(reread.regions.map((region) => ({
      id: region.id,
      bid: region.bid,
      eid: region.eid,
      sortOrder: region.sortOrder,
    }))).toEqual(catalog.regions.map((region) => ({
      id: region.id,
      bid: region.bid,
      eid: region.eid,
      sortOrder: region.sortOrder,
    })))
  })

  it('keeps two observed ranges for one source instead of choosing the first identity candidate', () => {
    const mountainReference: ReferenceUnionIndex = {
      mountains: [{ sid: 1200, name: '分叉山', bid: 3130001, eid: 3130032 }],
    }
    const sourceRegions = [singleSource(300, '分叉山来源', 500, 1200)]
    const members = [
      ...memberRows(300, 3130001, [3130001, 3130002, 3130003, 3130004]),
      ...memberRows(300, 3130009, [3130009, 3130010, 3130011, 3130012]),
    ]
    const catalog = inferCurrentRegionCatalog({
      sourceRegions,
      members,
      previousState: emptyState(),
      observedAt: at,
      mountainReference,
    })

    expect(catalog.regions
      .filter((region) => region.size === 4)
      .map((region) => `${region.bid}:${region.eid}`))
      .toEqual(['3130001:3130004', '3130009:3130012'])
    expect(catalog.regions.filter((region) => region.sourceRegionIds.includes(300))).toHaveLength(2)
    expectNoBoundedOverlap(catalog.regions)
  })

  it('prefers full member-supported ranges over global-origin floor anchors', () => {
    const sourceRegions: RegionRow[] = [
      {
        id: 672,
        name: '星玉山17-灵桐山-仙榕山8',
        display_name: '星玉山17-灵桐山-仙榕山8',
        size: 32,
        band_label: '32合区',
        bid: 3112897,
        eid: 3112928,
        min_sid: 645,
        max_sid: 647,
        sort_order: 404,
      },
      {
        id: 954,
        name: '灵桐山5-仙榕山16',
        display_name: '灵桐山5-仙榕山16',
        size: 16,
        band_label: '16合区',
        bid: 3112905,
        eid: 3112920,
        min_sid: 646,
        max_sid: 647,
        sort_order: 405,
      },
      {
        id: 962,
        name: '入微山17服-霜云山8服',
        display_name: '入微山17服-霜云山8服',
        size: 32,
        band_label: '32合区',
        bid: 3113057,
        eid: 3113088,
        min_sid: 653,
        max_sid: 655,
        sort_order: 406,
      },
      {
        id: 964,
        name: '流影山5-霜云山16',
        display_name: '流影山5-霜云山16',
        size: 16,
        band_label: '16合区',
        bid: 3113065,
        eid: 3113080,
        min_sid: 654,
        max_sid: 655,
        sort_order: 407,
      },
    ]
    const members = [
      ...memberRows(954, 3112931, [
        3112929, 3112930, 3112931, 3112933, 3112934, 3112935, 3112936, 3112937,
        3112938, 3112939, 3112940, 3112941, 3112942, 3112943, 3112944, 3112949,
        3112950, 3112952, 3112954, 3112960,
      ]),
      ...memberRows(954, 3112936, [
        3112929, 3112931, 3112932, 3112933, 3112934, 3112935, 3112936, 3112937,
        3112938, 3112939, 3112941, 3112942, 3112943, 3112944, 3112947, 3112950,
        3112954, 3112956,
      ]),
      ...memberRows(954, 3112943, [
        3112929, 3112930, 3112931, 3112934, 3112935, 3112936, 3112937, 3112938,
        3112939, 3112941, 3112942, 3112943, 3112944,
      ]),
      ...memberRows(964, 3113091, [
        3113089, 3113090, 3113091, 3113092, 3113093, 3113094, 3113095, 3113096,
        3113097, 3113098, 3113099, 3113100, 3113101, 3113102, 3113103, 3113104,
        3113106, 3113108, 3113110, 3113111, 3113112, 3113113, 3113114, 3113115,
        3113116, 3113117, 3113118, 3113119, 3113120,
      ]),
      ...memberRows(964, 3113102, [
        3113089, 3113090, 3113091, 3113092, 3113093, 3113095, 3113096, 3113097,
        3113099, 3113100, 3113101, 3113103, 3113104, 3113105, 3113108, 3113111,
        3113113, 3113114, 3113115, 3113116, 3113117, 3113118, 3113119, 3113120,
      ]),
    ]
    const catalog = inferCurrentRegionCatalog({
      sourceRegions,
      members,
      previousState: emptyState(),
      observedAt: at,
      mountainReference: fullMountainReference,
    })
    const source954 = catalog.regions.filter((region) => region.sourceRegionIds.includes(954))
    expect(source954).toHaveLength(1)
    expect(source954[0]).toMatchObject({ bid: 3112929, eid: 3112960, size: 32 })
    const source964 = catalog.regions.filter((region) => region.sourceRegionIds.includes(964))
    expect(source964).toHaveLength(1)
    expect(source964[0]).toMatchObject({ bid: 3113089, eid: 3113120, size: 32 })
    const observedRegions = Object.values(catalog.nextState.observedRegions || {})
    expect(observedRegions
      .filter((region) => region.sourceRegionIds.includes(954))
      .every((region) => region.boundaryEvidence === 'member_span')).toBe(true)
    expect(observedRegions
      .filter((region) => region.sourceRegionIds.includes(964))
      .every((region) => region.boundaryEvidence === 'member_span')).toBe(true)
    expectNoBoundedOverlap(catalog.regions)

    const reread = inferCurrentRegionCatalog({
      sourceRegions,
      members: [],
      previousState: catalog.nextState,
      observedAt: at,
      mountainReference: fullMountainReference,
    })
    expect(reread.regions.filter((region) => region.sourceRegionIds.includes(954))).toEqual([
      expect.objectContaining({ bid: 3112929, eid: 3112960, size: 32 }),
    ])
    expect(reread.regions.filter((region) => region.sourceRegionIds.includes(964))).toEqual([
      expect.objectContaining({ bid: 3113089, eid: 3113120, size: 32 }),
    ])
    expectNoBoundedOverlap(reread.regions)
  })

  it('reanchors historical windows to member-supported and following trusted boundaries', () => {
    const mountainReference: ReferenceUnionIndex = {
      mountains: [
        { sid: 688, name: '前段山', bid: 3113741, eid: 3113760 },
        { sid: 689, name: '瑞石山', bid: 3113761, eid: 3113780 },
        { sid: 690, name: '月镜山', bid: 3113781, eid: 3113800 },
        { sid: 691, name: '龙纹山', bid: 3113801, eid: 3113820 },
        { sid: 692, name: '凰羽山', bid: 3113821, eid: 3113840 },
        { sid: 1013, name: '前幻月山', bid: 3120241, eid: 3120260 },
        { sid: 1014, name: '幻月山', bid: 3120261, eid: 3120280 },
        { sid: 1015, name: '飞泉山', bid: 3120281, eid: 3120300 },
        { sid: 1016, name: '韶光山', bid: 3120301, eid: 3120320 },
      ],
    }
    const sourceRegions = [
      // The production reference rows expose sparse home/boundary values,
      // not complete 16-server intervals.  Canonical ranges must therefore
      // come from member support and the trusted neighbouring boundaries.
      singleSource(1006, '瑞石山-月镜山', 600, 689, 3113762, 3113771, 16),
      singleSource(1007, '月镜山', 601, 690, 3113781, 3113781, 16),
      singleSource(1008, '月镜山-龙纹山', 602, 690, 3113806, 3113806, 16),
      singleSource(1009, '龙纹山-凰羽山', 603, 691, 3113810, 3113810, 16),
      singleSource(1562, '幻月山20服', 700, 1014),
      singleSource(1563, '飞泉山1服', 701, 1015),
      singleSource(1564, '飞泉山7服', 702, 1015),
      singleSource(1565, '飞泉山12服', 703, 1015),
      singleSource(1567, '韶光山3服', 704, 1016),
      singleSource(1568, '韶光山5服', 705, 1016),
      singleSource(1569, '韶光山7服', 706, 1016),
      singleSource(1570, '韶光山8服', 707, 1016),
    ]
    const previousState = emptyState()
    for (const [id, homeServerId, minimumSize, observedServerCount] of [
      [1006, 3113771, 32, 24], [1007, 3113781, 32, 26],
      [1008, 3113806, 32, 23], [1009, 3113810, 32, 24],
      [1563, 3120281, 4, 3], [1565, 3120292, 4, 3], [1568, 3120305, 4, 2],
    ] as const) {
      previousState.regions[String(id)] = {
        minimumSize,
        unionId: unionIdFor(id, homeServerId),
        homeServerId,
        observedServerCount,
        observedAt: at,
      }
    }
    const sequence689 = 'servers:7:3113741'
    const sequence1013 = 'servers:7:3120241'
    previousState.observedRegions = {
      [`${sequence689}:3113769:3113800`]: observedRange(
        sequence689,
        3113769,
        3113800,
        [1006, 1007],
        [unionIdFor(1006, 3113771), unionIdFor(1007, 3113781)],
      ),
      [`${sequence1013}:3120280:3120283`]: observedRange(
        sequence1013,
        3120280,
        3120283,
        [1562],
        [unionIdFor(1562, 3120280)],
      ),
      [`${sequence1013}:3120287:3120290`]: observedRange(
        sequence1013,
        3120287,
        3120290,
        [1564],
        [unionIdFor(1564, 3120287)],
      ),
      [`${sequence1013}:3120303:3120306`]: observedRange(
        sequence1013,
        3120303,
        3120306,
        [1567],
        [unionIdFor(1567, 3120303)],
      ),
    }
    const members = [
      ...memberRows(1006, 3113771, Array.from({ length: 32 }, (_, index) => 3113761 + index)),
      ...memberRows(1007, 3113781, Array.from({ length: 32 }, (_, index) => 3113761 + index)),
      ...memberRows(1008, 3113806, Array.from({ length: 32 }, (_, index) => 3113793 + index)),
      ...memberRows(1009, 3113810, Array.from({ length: 32 }, (_, index) => 3113793 + index)),
      ...memberRows(1562, 3120280, [3120280]),
      ...memberRows(1563, 3120281, [3120281, 3120282, 3120283]),
      ...memberRows(1564, 3120287, [3120287]),
      ...memberRows(1565, 3120292, [3120290, 3120291, 3120292]),
      ...memberRows(1567, 3120303, [3120303]),
      ...memberRows(1568, 3120305, [3120305, 3120306]),
      ...memberRows(1569, 3120307, [3120307]),
      ...memberRows(1570, 3120308, [3120308]),
    ]
    const catalog = inferCurrentRegionCatalog({
      sourceRegions,
      members,
      previousState,
      observedAt: at,
      mountainReference,
    })
    const boundedRanges = catalog.regions
      .filter(bounded)
      .map((region) => `${region.bid}:${region.eid}`)
    expect(boundedRanges).toEqual(expect.arrayContaining([
      '3113761:3113792',
      '3113793:3113824',
      '3120277:3120280',
      '3120281:3120284',
      '3120285:3120288',
      '3120289:3120292',
      '3120301:3120304',
      '3120305:3120308',
    ]))
    expect(catalog.regions.some((region) => region.bid === 3120280 && region.eid === 3120283)).toBe(false)
    expect(catalog.regions.some((region) => region.bid === 3120287 && region.eid === 3120290)).toBe(false)
    expect(catalog.regions.some((region) => region.bid === 3120303 && region.eid === 3120306)).toBe(false)
    expectNoBoundedOverlap(catalog.regions)

    const reread = inferCurrentRegionCatalog({
      sourceRegions,
      members: [],
      previousState: catalog.nextState,
      observedAt: at,
      mountainReference,
    })
    expect(reread.regions.map((region) => ({
      id: region.id,
      sourceRegionIds: region.sourceRegionIds,
      bid: region.bid,
      eid: region.eid,
      size: region.size,
      sortOrder: region.sortOrder,
    }))).toEqual(catalog.regions.map((region) => ({
      id: region.id,
      sourceRegionIds: region.sourceRegionIds,
      bid: region.bid,
      eid: region.eid,
      size: region.size,
      sortOrder: region.sortOrder,
    })))
  })

  it('keeps persisted source aliases stable beside a member-supported multi-source fold', async () => {
    const mountainReference: ReferenceUnionIndex = {
      mountains: [{ sid: 1, name: '别名山', bid: 3200001, eid: 3200128 }],
    }
    const sourceRegions = [
      singleSource(400, '别名山1-别名山16', 1, 1, undefined, undefined, 16),
      singleSource(401, '别名山17-别名山32', 2, 1, undefined, undefined, 16),
    ]
    const historicalUnion = unionIdFor(400, 3200009)
    const observedUnion = unionIdFor(401, 3200020)
    const previousState = emptyState()
    previousState.regions['400'] = {
      minimumSize: 32,
      unionId: historicalUnion,
      homeServerId: 3200009,
      observedServerCount: 20,
      observedAt: at,
    }
    const members = memberRows(401, 3200020, Array.from({ length: 32 }, (_, index) => 3200001 + index))
    const current = inferCurrentRegionCatalog({
      sourceRegions,
      members,
      previousState,
      observedAt: at,
      mountainReference,
    })
    const currentHistoricalOwner = currentRegionForGuild(current, 400, historicalUnion)
    const currentObservedOwner = currentRegionForGuild(current, 401, observedUnion)
    expect(currentHistoricalOwner).toMatchObject({ id: 400, sourceRegionIds: [400, 401] })
    expect(currentObservedOwner).toMatchObject({ id: 400, sourceRegionIds: [400, 401], size: 32 })
    expect(currentObservedOwner?.id).toBe(currentHistoricalOwner?.id)
    expect(Object.values(current.nextState.observedRegions || {})).toEqual([
      expect.objectContaining({ bid: 3200001, eid: 3200032, size: 32, boundaryEvidence: 'member_span' }),
    ])
    for (const region of Object.values(current.nextState.observedRegions || {})) {
      for (const observation of region.observations) {
        expect(observation.homeServerId).toBeGreaterThanOrEqual(region.bid)
        expect(observation.homeServerId).toBeLessThanOrEqual(region.eid)
      }
    }

    const tempRoot = await mkdtemp(join(tmpdir(), 'merge-alias-'))
    const statePath = join(tempRoot, 'state.json')
    try {
      await saveRegionMergeStateAtomic(statePath, current.nextState)
      const persisted = await readRegionMergeState(statePath)
      expect(persisted.observedRegions).toEqual(current.nextState.observedRegions)
      const reread = inferCurrentRegionCatalog({
        sourceRegions,
        members: [],
        previousState: persisted,
        observedAt: at,
        mountainReference,
      })
      const signature = (catalog: typeof current) => catalog.regions.map((region) => ({
        id: region.id,
        sourceRegionIds: region.sourceRegionIds,
        unionIds: region.unionIds,
        bid: region.bid,
        eid: region.eid,
        size: region.size,
        displayName: region.displayName,
        sortOrder: region.sortOrder,
      }))
      expect(signature(reread)).toEqual(signature(current))
      expect(currentRegionForGuild(reread, 400, historicalUnion)?.id).toBe(currentHistoricalOwner?.id)
      expect(currentRegionForGuild(reread, 401, observedUnion)?.id).toBe(currentObservedOwner?.id)
    } finally {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })

  it('reconciles a persisted home alias onto its unique bounded member card', async () => {
    const mountainReference: ReferenceUnionIndex = {
      mountains: [{ sid: 1, name: '物理山', bid: 3200101, eid: 3200192 }],
    }
    const sourceRegions = [
      singleSource(500, '物理山历史折叠', 1, 1),
      singleSource(501, '物理山1-物理山32', 2, 1, 3200101, 3200132, 32),
    ]
    const historicalUnion = unionIdFor(500, 3200110)
    const previousState = emptyState()
    previousState.regions['500'] = {
      minimumSize: 1,
      unionId: historicalUnion,
      homeServerId: 3200110,
      observedServerCount: 1,
      observedAt: at,
    }
    const members = memberRows(501, 3200110, Array.from({ length: 32 }, (_, index) => 3200101 + index))
    const current = inferCurrentRegionCatalog({
      sourceRegions,
      members,
      previousState,
      observedAt: at,
      mountainReference,
    })
    const owner = currentRegionForGuild(current, 500, historicalUnion)
    expect(owner).toMatchObject({
      id: 501,
      bid: 3200101,
      eid: 3200132,
      size: 32,
    })
    expect(current.regions.filter((region) => region.unionIds?.includes(historicalUnion))).toHaveLength(1)
    expect(current.regions.find((region) => region.unionIds?.includes(historicalUnion))?.id).toBe(501)

    const tempRoot = await mkdtemp(join(tmpdir(), 'merge-home-alias-'))
    const statePath = join(tempRoot, 'state.json')
    try {
      await saveRegionMergeStateAtomic(statePath, current.nextState)
      const persisted = await readRegionMergeState(statePath)
      const reread = inferCurrentRegionCatalog({
        sourceRegions,
        members: [],
        previousState: persisted,
        observedAt: at,
        mountainReference,
      })
      expect(currentRegionForGuild(reread, 500, historicalUnion)?.id).toBe(owner?.id)
      expect(reread.regions.filter((region) => region.unionIds?.includes(historicalUnion))).toHaveLength(1)
      expect(reread.regions.find((region) => region.unionIds?.includes(historicalUnion))?.id).toBe(501)
    } finally {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })
})
