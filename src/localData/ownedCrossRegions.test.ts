import { describe, expect, it } from 'vitest'
import type { CurrentRegionDefinition } from './types'
import {
  buildMountainCatalog,
  buildOwnedCrossRegions,
  filterOutputForCurrentRegion,
  mergeOwnedCrossAllianceTags,
  reprojectFallbackOwnedCrossRegions,
  selectMountainReference,
} from './ownedCrossRegions'

describe('owned cross-region distribution', () => {
  it('splits a shared source-900 output by current definition home range', () => {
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
    const output = {
      createdAt: '2026-09-30T00:00:00Z',
      topUnions: [
        { unionId: '31201379940', union_name: '甲盟', serverId: 3120137, amount: 2, queried_at: '2026-09-29T00:00:00Z' },
        { unionId: '31201710001', union_name: '乙盟', serverId: 3120171, amount: 3, queried_at: '2026-09-30T00:00:00Z' },
      ],
      unions: [
        { union: { unionId: '31201379940', union_name: '甲盟', serverId: 3120137 } },
        { union: { unionId: '31201710001', union_name: '乙盟', serverId: 3120171 } },
      ],
    }

    const firstOutput = filterOutputForCurrentRegion(output, 900, first, [first, second])
    const secondOutput = filterOutputForCurrentRegion(output, 900, second, [first, second])
    expect(firstOutput.topUnions?.map((union) => union.unionId)).toEqual(['31201379940'])
    expect(secondOutput.topUnions?.map((union) => union.unionId)).toEqual(['31201710001'])
    expect(firstOutput.memberCount).toBe(2)
    expect(secondOutput.memberCount).toBe(3)
    expect(firstOutput.createdAt).toBe('2026-09-29T00:00:00Z')
    expect(secondOutput.createdAt).toBe('2026-09-30T00:00:00Z')

    const regions = buildOwnedCrossRegions(
      [first, second],
      [{ regionId: 900, output }],
    )
    expect(regions.map((region) => ({
      id: region.id,
      unionIds: region.alliances.map((alliance) => alliance.unionId),
      sourceIds: region.alliances.map((alliance) => alliance.sourceRegionId),
    }))).toEqual([
      { id: first.id, unionIds: ['31201379940'], sourceIds: [900] },
      { id: second.id, unionIds: ['31201710001'], sourceIds: [900] },
    ])
    expect(regions.map((region) => region.collectedAt)).toEqual([
      '2026-09-29T00:00:00Z', '2026-09-30T00:00:00Z',
    ])
  })

  it('does not duplicate fresh or ambiguous unions across overlapping 644 definitions', () => {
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
    const output = {
      topUnions: [
        { unionId: '31120019940', union_name: '旧盟', serverId: 3112001, amount: 1 },
        { unionId: '31120029940', union_name: '旧区新盟', serverId: 3112002, amount: 2 },
        { unionId: '31120099940', union_name: '新盟', serverId: 3112009, amount: 3 },
        // Falls in both ranges but is not explicitly owned by either.
        { unionId: '31120109940', union_name: '边界歧义盟', serverId: 3112010, amount: 4 },
      ],
    }

    const rows = buildOwnedCrossRegions(
      [legacy, observed],
      [{ regionId: 644, output }],
    )

    expect(rows.map((row) => ({
      id: row.id,
      unionIds: row.alliances.map((alliance) => alliance.unionId),
    }))).toEqual([
      { id: legacy.id, unionIds: ['31120019940', '31120029940'] },
      { id: observed.id, unionIds: ['31120099940'] },
    ])
    expect(rows.flatMap((row) => row.alliances.map((alliance) => alliance.unionId)))
      .not.toContain('31120109940')
  })

  it('keeps a physical neighboring source on the canonical card per union', () => {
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
    const output = {
      topUnions: [
        { unionId: '31136958914', union_name: '前段盟', serverId: 3113695, amount: 2 },
        { unionId: '31137059999', union_name: '后段盟', serverId: 3113705, amount: 3 },
      ],
    }

    const rows = buildOwnedCrossRegions(
      [canonical, physicalNeighbor],
      [{ regionId: 1001, output }],
    )

    expect(rows.map((row) => ({
      id: row.id,
      sourceRegionIds: row.sourceRegionIds,
      alliances: row.alliances.map((alliance) => ({
        unionId: alliance.unionId,
        sourceRegionId: alliance.sourceRegionId,
      })),
    }))).toEqual([
      {
        id: canonical.id,
        sourceRegionIds: [998, 1000],
        alliances: [{ unionId: '31136958914', sourceRegionId: 1001 }],
      },
      {
        id: physicalNeighbor.id,
        sourceRegionIds: [1001, 1003],
        alliances: [{ unionId: '31137059999', sourceRegionId: 1001 }],
      },
    ])
  })

  it('returns only locally collected regions with their own alliance rows', () => {
    const regions = buildOwnedCrossRegions(
      [
        { id: 407, name: '番条13-东始-金星4', min_sid: 101, max_sid: 132, sort_order: 407 },
        { id: 408, name: '金星5-泰威16', min_sid: 133, max_sid: 164, sort_order: 408 },
      ],
      [
        {
          regionId: 408,
          output: {
            createdAt: '2026-07-31T10:00:00+08:00',
            crossServers: [1, 2, 3, 4],
            topUnions: [
              { union_rank: 1, union_name: '无极', unionId: 4081, union_fight_raw: '300', amount: 65 },
              { union_rank: 2, union_name: '云游', unionId: 4082, union_fight_raw: '200', amount: 41 },
            ],
          },
        },
      ],
    )

    expect(regions).toHaveLength(1)
    expect(regions[0]).toMatchObject({
      id: 408,
      label: '金星5-泰威16',
      minSid: 133,
      maxSid: 164,
      size: null,
      bandLabel: '待确认',
      collectedAt: '2026-07-31T10:00:00+08:00',
    })
    expect(regions[0]?.alliances).toEqual([
      { id: '4081', name: '无极', unionId: '4081', sourceRegionId: 408, totalPower: '300', rank: 1, memberCount: 65, allianceTag: null },
      { id: '4082', name: '云游', unionId: '4082', sourceRegionId: 408, totalPower: '200', rank: 2, memberCount: 41, allianceTag: null },
    ])
  })

  it('keeps a discovered alliance visible when its source region is not in the current catalog', () => {
    const regions = buildOwnedCrossRegions(
      [{ id: 408, name: '金星5-泰威16', min_sid: 133, max_sid: 164, sort_order: 408 }],
      [{
        regionId: 900,
        region: {
          id: 900,
          name: '归隐9-飞羽20',
          display_name: '归隐9-飞羽20',
          sort_order: 900,
        },
        output: {
          createdAt: '2026-09-29T07:00:00Z',
          topUnions: [{
            unionId: '31201379940',
            union_name: '👑豪门',
            union_fight_raw: '123',
            amount: 65,
          }],
        },
      }],
      {
        mountains: [
          { sid: 1007, name: '归隐山' },
          { sid: 1008, name: '飞羽山' },
        ],
      },
    )

    expect(regions).toHaveLength(1)
    expect(regions[0]).toMatchObject({
      id: 900,
      sourceRegionIds: [900],
      label: '归隐9-飞羽20',
      minSid: 1007,
      maxSid: 1008,
      collectedAt: '2026-09-29T07:00:00Z',
      alliances: [{
        unionId: '31201379940',
        name: '👑豪门',
        sourceRegionId: 900,
      }],
    })
  })

  it('does not duplicate a snapshot fallback already covered by a current merged region', () => {
    const current: CurrentRegionDefinition = {
      id: 976,
      sourceRegionIds: [900, 976],
      name: '归隐9-云裔山12',
      displayName: '归隐9-云裔山12',
      sortOrder: 427,
      bid: 3120137,
      eid: 3120200,
      minSid: 1019,
      maxSid: 1022,
      size: 32,
      bandLabel: '32合区',
    }
    const regions = buildOwnedCrossRegions([current], [{
      regionId: 900,
      region: { id: 900, name: '归隐9-飞羽20', display_name: '归隐9-飞羽20' },
      output: { topUnions: [{ unionId: '31201379940', union_name: '👑豪门' }] },
    }])

    expect(regions).toHaveLength(1)
    expect(regions[0]).toMatchObject({
      id: 976,
      sourceRegionIds: [900, 976],
      alliances: [{ unionId: '31201379940', sourceRegionId: 900 }],
    })
  })

  it('splits stale fallback cards by current alliance placements and preserves detail source ids', () => {
    const projected = reprojectFallbackOwnedCrossRegions([{
      id: 900,
      sourceRegionIds: [900],
      label: '归隐9-飞羽20',
      minSid: 1007,
      maxSid: 1008,
      size: 32,
      bandLabel: '32合区',
      collectedAt: '2026-09-29T07:00:00Z',
      alliances: [
        { id: '31201379940', name: '👑豪门', unionId: '31201379940', sourceRegionId: 900, totalPower: '300', rank: 1, memberCount: 53, allianceTag: null },
        { id: '31201510001', name: '飞羽盟', unionId: '31201510001', sourceRegionId: 900, totalPower: '200', rank: 2, memberCount: 50, allianceTag: null },
      ],
    }], new Map([
      ['900:31201379940', {
        sourceRegionId: 900, unionId: '31201379940', id: 312013704, bid: 3120137, eid: 3120140,
        label: '归隐山17服-归隐山20服', minSid: 1007, maxSid: 1007, size: 4 as const, bandLabel: '4合区' as const,
      }],
      ['900:31201510001', {
        sourceRegionId: 900, unionId: '31201510001', id: 312015101, bid: 3120151, eid: 3120151,
        label: '飞羽山11服', minSid: 1008, maxSid: 1008, size: 1 as const, bandLabel: '不合区' as const,
      }],
    ]))

    expect(projected).toHaveLength(2)
    expect(projected[0]).toMatchObject({
      label: '归隐山17服-归隐山20服', minSid: 1007, maxSid: 1007, bandLabel: '4合区',
      alliances: [{ name: '👑豪门', sourceRegionId: 900 }],
    })
    expect(projected[1]).toMatchObject({
      label: '飞羽山11服', minSid: 1008, maxSid: 1008, bandLabel: '不合区',
      alliances: [{ name: '飞羽盟', sourceRegionId: 900 }],
    })
  })

  it('combines adjacent source snapshots into one current card and retains guild source ids', () => {
    const current: CurrentRegionDefinition = {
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
    const regions = buildOwnedCrossRegions([current], [
      {
        regionId: 976,
        output: {
          createdAt: '2026-09-18T00:00:00Z',
          topUnions: [{ unionId: '31132810001', union_name: '甲盟', union_fight_raw: '100', queried_at: '2026-09-18T00:00:00Z' }],
        },
      },
      {
        regionId: 977,
        output: {
          createdAt: '2026-09-18T01:00:00Z',
          topUnions: [{ unionId: '31132970001', union_name: '乙盟', union_fight_raw: '200', queried_at: '2026-09-18T01:00:00Z' }],
        },
      },
    ])

    expect(regions).toHaveLength(1)
    expect(regions[0]).toMatchObject({
      id: 976,
      sourceRegionIds: [976, 977],
      label: '归虚山1-云裔山12',
      size: 32,
      bandLabel: '32合区',
      collectedAt: '2026-09-18T01:00:00Z',
      alliances: [
        { unionId: '31132970001', sourceRegionId: 977, rank: 1 },
        { unionId: '31132810001', sourceRegionId: 976, rank: 2 },
      ],
    })
  })

  it('keeps maintained cards visible when their explicit mountain bounds are absent', () => {
    const current: CurrentRegionDefinition = {
      id: 853,
      sourceRegionIds: [853],
      name: '仙聆9-真元20',
      displayName: '仙聆9-真元20',
      sortOrder: 500,
      bid: 3118689,
      eid: 3118720,
      minSid: null,
      maxSid: null,
      size: 32,
      bandLabel: '32合区',
    }

    const rows = buildOwnedCrossRegions([current], [{
      regionId: 853,
      output: { topUnions: [{ unionId: '31187101899', union_name: '测试盟' }] },
    }])

    expect(rows[0]).toMatchObject({ id: 853, minSid: 1, maxSid: 2 })
  })

  it('deduplicates a guild by newest query and keeps the winning source id', () => {
    const current: CurrentRegionDefinition = {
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
    const regions = buildOwnedCrossRegions([current], [
      { regionId: 976, output: { topUnions: [{ unionId: 'same', union_name: '旧名', queried_at: '2026-09-18T00:00:00Z' }] } },
      { regionId: 977, output: { topUnions: [{ unionId: 'same', union_name: '新名', queried_at: '2026-09-18T01:00:00Z' }] } },
    ])

    expect(regions[0].alliances).toHaveLength(1)
    expect(regions[0].alliances[0]).toMatchObject({
      unionId: 'same',
      name: '新名',
      sourceRegionId: 977,
    })
  })

  it('derives the reference-style mountain range from the locally maintained region names', () => {
    const regions = buildOwnedCrossRegions(
      [
        { id: 371, name: '蓬莱1-方丈12', bid: 310001, eid: 310032, sort_order: 1 },
        { id: 372, name: '方丈13-瀛洲-泰山4', bid: 310033, eid: 310064, sort_order: 2 },
        { id: 917, name: '天机13-飞雪-X4', bid: 3120673, eid: 3120704, sort_order: 3 },
      ],
      [
        {
          regionId: 372,
          output: {
            topUnions: [{ union_rank: 1, union_name: '问鼎', unionId: 3721, union_fight_raw: '100' }],
          },
        },
        {
          regionId: 917,
          output: {
            topUnions: [{ union_rank: 1, union_name: '终章', unionId: 9171, union_fight_raw: '99' }],
          },
        },
      ],
    )

    expect(regions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 372, minSid: 2, maxSid: 4, size: null, bandLabel: '待确认' }),
        expect.objectContaining({ id: 917, minSid: 5, maxSid: 6, size: null, bandLabel: '待确认' }),
      ]),
    )
  })

  it('uses the current mountain name index instead of stale explicit SIDs', () => {
    const regions = buildOwnedCrossRegions(
      [{ id: 2573, name: '雨露山13服', min_sid: 1026, max_sid: 1026, sort_order: 1 }],
      [{ regionId: 2573, output: { topUnions: [{ unionId: '2573', union_name: '欧皇奇迹' }] } }],
      { mountains: [{ sid: 1027, name: '雨露山' }] },
    )

    expect(regions[0]).toMatchObject({ minSid: 1027, maxSid: 1027 })
  })

  it('does not turn a 32-server source window into a 32-merge fallback card', () => {
    const regions = buildOwnedCrossRegions(
      [
        { id: 907, name: '青萝13-陈伯-丹青4', bid: 3120353, eid: 3120384, sort_order: 1 },
        { id: 911, name: '云幻1-雨露12', bid: 3120481, eid: 3120512, sort_order: 2 },
        { id: 917, name: '天机13-飞雪-X4', bid: 3120673, eid: 3120704, sort_order: 3 },
      ],
      [
        { regionId: 907, output: { topUnions: [{ unionId: '907', union_name: '强盛集团' }] } },
        { regionId: 911, output: { topUnions: [{ unionId: '911', union_name: '墨染' }] } },
        { regionId: 917, output: { topUnions: [{ unionId: '917', union_name: '天机盟' }] } },
      ],
    )

    expect(regions).toHaveLength(3)
    expect(regions.map((region) => ({ id: region.id, size: region.size, bandLabel: region.bandLabel }))).toEqual([
      { id: 907, size: null, bandLabel: '待确认' },
      { id: 911, size: null, bandLabel: '待确认' },
      { id: 917, size: null, bandLabel: '待确认' },
    ])
  })

  it('maps every legal explicit merge tier to its matching label', () => {
    const tiers = [1, 4, 8, 16, 32] as const
    const regions = buildOwnedCrossRegions(
      tiers.map((size, index) => ({
        id: 700 + index,
        name: `山头${index + 1}服`,
        size,
        sort_order: index + 1,
      })),
      tiers.map((_, index) => ({
        regionId: 700 + index,
        output: { topUnions: [{ unionId: `700${index}`, union_name: `盟${index}` }] },
      })),
    )

    expect(regions.map((region) => ({ size: region.size, bandLabel: region.bandLabel }))).toEqual([
      { size: 1, bandLabel: '不合区' },
      { size: 4, bandLabel: '4合区' },
      { size: 8, bandLabel: '8合区' },
      { size: 16, bandLabel: '16合区' },
      { size: 32, bandLabel: '32合区' },
    ])
  })

  it('sorts cards by current mountain bounds rather than mixed source sort orders', () => {
    const regions = buildOwnedCrossRegions(
      [
        { id: 1035, name: '天机山1服', min_sid: 1035, max_sid: 1035, sort_order: 1 },
        { id: 1027, name: '雨露山13服', min_sid: 1026, max_sid: 1026, sort_order: 2 },
        { id: 1019, name: '陈伯山1服', min_sid: 1019, max_sid: 1019, sort_order: 3 },
        { id: 1018, name: '青萝山13服', min_sid: 1018, max_sid: 1018, sort_order: 4 },
      ],
      [
        { regionId: 1035, output: { topUnions: [{ unionId: '1035', union_name: '天机盟' }] } },
        { regionId: 1027, output: { topUnions: [{ unionId: '1027', union_name: '雨露盟' }] } },
        { regionId: 1019, output: { topUnions: [{ unionId: '1019', union_name: '陈伯盟' }] } },
        { regionId: 1018, output: { topUnions: [{ unionId: '1018', union_name: '青萝盟' }] } },
      ],
      {
        mountains: [
          { sid: 1018, name: '青萝山' },
          { sid: 1019, name: '陈伯山' },
          { sid: 1027, name: '雨露山' },
          { sid: 1035, name: '天机山' },
        ],
      },
    )

    expect(regions.map((region) => region.minSid)).toEqual([1018, 1019, 1027, 1035])
    expect(regions.map((region) => region.id)).toEqual([1018, 1019, 1027, 1035])
  })

  it('builds a mountain catalog from the locally maintained region order and ignores the X placeholder', () => {
    expect(
      buildMountainCatalog([
        { id: 371, name: '蓬莱1-方丈12', sort_order: 1 },
        { id: 372, name: '方丈13-瀛洲-泰山4', sort_order: 2 },
        { id: 917, name: '天机13-飞雪-X4', sort_order: 3 },
      ]),
    ).toEqual({ minSid: 1, maxSid: 6, names: ['蓬莱', '方丈', '瀛洲', '泰山', '天机', '飞雪'] })
  })

  it('uses explicit mountain ids and places single-server mountain names at their real position', () => {
    const catalog = buildMountainCatalog([
      { id: 371, name: '蓬莱山1-方丈山12', min_sid: 1, max_sid: 2, sort_order: 1 },
      { id: 2421, name: '陈伯山1服', min_sid: 1019, max_sid: 1019, sort_order: 914 },
    ])

    expect(catalog.minSid).toBe(1)
    expect(catalog.maxSid).toBe(1019)
    expect(catalog.names[0]).toBe('蓬莱山')
    expect(catalog.names[1]).toBe('方丈山')
    expect(catalog.names[1018]).toBe('陈伯山')
  })

  it('prefers the complete public mountain catalog over regions that currently contain alliances', () => {
    const catalog = buildMountainCatalog([], {
      mountainMaxSid: 1035,
      mountains: [
        { sid: 1, name: '蓬莱山' },
        { sid: 1019, name: '陈伯山' },
        { sid: 1035, name: '无尽山' },
      ],
    })

    expect(catalog).toMatchObject({ minSid: 1, maxSid: 1035 })
    expect(catalog.names[1018]).toBe('陈伯山')
  })

  it('prefers the checked-in maintained mountain index over a stale runtime snapshot', () => {
    const reference = selectMountainReference(
      {
        mountainCount: 1055,
        mountainMaxSid: 1055,
        mountains: [
          { sid: 1019, name: '陈伯山' },
          { sid: 1020, name: '逐鹿山' },
          { sid: 1055, name: '拂云山' },
        ],
      },
      {
        mountainCount: 1051,
        mountainMaxSid: 1051,
        mountains: [
          { sid: 1019, name: '丹青山' },
          { sid: 1051, name: '拂云山' },
        ],
      },
    )

    expect(reference.mountainMaxSid).toBe(1055)
    expect(reference.mountains?.map((mountain) => mountain.name)).toEqual([
      '陈伯山',
      '逐鹿山',
      '拂云山',
    ])
  })

  it('keeps the locally maintained sort_order instead of sorting by cross-region id', () => {
    const regions = buildOwnedCrossRegions(
      [
        { id: 999, name: '蓬莱1-方丈12', sort_order: 1 },
        { id: 100, name: '方丈13-瀛洲-泰山4', sort_order: 2 },
      ],
      [
        { regionId: 100, output: { topUnions: [{ unionId: 1001, union_name: '后' }] } },
        { regionId: 999, output: { topUnions: [{ unionId: 9991, union_name: '前' }] } },
      ],
    )

    expect(regions.map((region) => region.id)).toEqual([999, 100])
  })

  it('merges only locally persisted administrator tags by region and union id', () => {
    const regions = buildOwnedCrossRegions(
      [{ id: 408, name: '金星5-泰威16', min_sid: 1, max_sid: 2 }],
      [{
        regionId: 408,
        output: {
          topUnions: [
            { union_rank: 1, union_name: '无极', unionId: 4081 },
            { union_rank: 2, union_name: '云游', unionId: 4082 },
          ],
        },
      }],
    )
    const tagged = mergeOwnedCrossAllianceTags(regions, new Map([
      ['408:4082', { tagName: '九霄联盟', tagColor: '#49a985' }],
      ['999:4081', { tagName: '错误跨区', tagColor: '#ffffff' }],
    ]))

    expect(tagged[0]?.alliances[0]?.allianceTag).toBeNull()
    expect(tagged[0]?.alliances[1]?.allianceTag).toEqual({ name: '九霄联盟', color: '#49a985' })
  })

  it('looks up a merged-card guild tag by its source region id', () => {
    const regions = buildOwnedCrossRegions(
      [{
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
      }],
      [{ regionId: 977, output: { topUnions: [{ unionId: 'same', union_name: '乙盟' }] } }],
    )
    const tagged = mergeOwnedCrossAllianceTags(regions, new Map([
      ['977:same', { tagName: '九霄联盟', tagColor: '#49a985' }],
    ]))

    expect(tagged[0].alliances[0].allianceTag).toEqual({ name: '九霄联盟', color: '#49a985' })
  })
})
