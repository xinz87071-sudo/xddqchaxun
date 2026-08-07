import { describe, expect, it } from 'vitest'
import { buildMountainCatalog, buildOwnedCrossRegions, mergeOwnedCrossAllianceTags } from './ownedCrossRegions'

describe('owned cross-region distribution', () => {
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
      bandLabel: '4合区',
      collectedAt: '2026-07-31T10:00:00+08:00',
    })
    expect(regions[0]?.alliances).toEqual([
      { id: '4081', name: '无极', unionId: '4081', totalPower: '300', rank: 1, memberCount: 65, allianceTag: null },
      { id: '4082', name: '云游', unionId: '4082', totalPower: '200', rank: 2, memberCount: 41, allianceTag: null },
    ])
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
        expect.objectContaining({ id: 372, minSid: 2, maxSid: 4, size: 32, bandLabel: '32合区' }),
        expect.objectContaining({ id: 917, minSid: 5, maxSid: 6, size: 32, bandLabel: '32合区' }),
      ]),
    )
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
})
