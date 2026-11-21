import { describe, expect, it } from 'vitest'
import type { Member } from '../api/types'
import type { OwnedCrossRegion } from '../localData/ownedCrossRegions'
import {
  ALL_COMPARE_ALLIANCES,
  buildBonusDistributionSeries,
  buildGuildDistributionSeries,
  buildGuildCompareCandidates,
  buildPowerDistributionSeries,
  filterGuildCompareCandidates,
  NO_COMPARE_ALLIANCE,
  selectTopMembersByPower,
} from './guildComparisonData'

function member(
  id: string,
  name: string,
  power: string,
  damageBuff = 0,
  damageReduction = 0,
): Member {
  return {
    id,
    role_name: name,
    role_level: 100,
    rate: 2,
    latest_power: power,
    damage_buff: damageBuff,
    damage_reduction: damageReduction,
    strong_heal: 0,
    weak_heal: 0,
    strong_spirit: 0,
    weak_spirit: 0,
  }
}

const regions: OwnedCrossRegion[] = [
  {
    id: 10,
    sourceRegionIds: [10],
    label: '蓬莱1-方丈12',
    minSid: 1,
    maxSid: 32,
    size: 32,
    bandLabel: '32合区',
    collectedAt: '2026-08-03',
    alliances: [
      {
        id: '100',
        unionId: '100',
        sourceRegionId: 10,
        name: '甲盟',
        totalPower: '900',
        rank: 1,
        memberCount: 65,
        allianceTag: { name: '星河', color: '#33aa88' },
      },
      {
        id: '101',
        unionId: '101',
        sourceRegionId: 10,
        name: '乙盟',
        totalPower: '300',
        rank: 2,
        memberCount: 60,
        allianceTag: null,
      },
    ],
  },
  {
    id: 11,
    sourceRegionIds: [11],
    label: '方丈13-瀛洲-泰山4',
    minSid: 33,
    maxSid: 64,
    size: 32,
    bandLabel: '32合区',
    collectedAt: '2026-08-03',
    alliances: [{
      id: '200',
      unionId: '200',
      sourceRegionId: 11,
      name: '丙盟',
      totalPower: '1200',
      rank: 1,
      memberCount: 65,
      allianceTag: { name: '灯火', color: '#dd9944' },
    }],
  },
]

describe('guild comparison data', () => {
  it('selects the highest-power members without mutating their source order', () => {
    const members = [
      member('1', '一号', '100'),
      member('2', '二号', '900'),
      member('3', '三号', '300'),
      member('4', '零战力', '0'),
    ]

    expect(selectTopMembersByPower(members, 2).map(({ id }) => id)).toEqual(['2', '3'])
    expect(members.map(({ id }) => id)).toEqual(['1', '2', '3', '4'])
  })

  it('uses the same top-ranked members for both distribution charts', () => {
    const series = buildGuildDistributionSeries('测试盟', [
      member('1', '一号', '100', 100, 200),
      member('2', '二号', '900', 900, 1000),
      member('3', '三号', '300', 300, 400),
    ], 2)

    expect(series.power.map(({ id }) => id)).toEqual(['2', '3'])
    expect(series.bonus.map(({ id }) => id)).toEqual(['2', '3'])
  })

  it('keeps all members when no rank limit is selected', () => {
    const series = buildGuildDistributionSeries('测试盟', [
      member('1', '一号', '100', 100, 200),
      member('2', '二号', '900', 900, 1000),
      member('3', '无增减伤', '300'),
    ], null)

    expect(series.power.map(({ id }) => id)).toEqual(['2', '3', '1'])
    expect(series.bonus.map(({ id }) => id)).toEqual(['1', '2'])
  })

  it('sorts power points from strongest to weakest and assigns ranks', () => {
    const points = buildPowerDistributionSeries('测试盟', [
      member('1', '一号', '100'),
      member('2', '二号', '900'),
      member('3', '三号', '300'),
    ])

    expect(points.map((point) => [point.name, point.rank, point.powerRaw])).toEqual([
      ['二号', 1, '900'],
      ['三号', 2, '300'],
      ['一号', 3, '100'],
    ])
  })

  it('uses damage and reduction as scatter coordinates and skips missing attributes', () => {
    const points = buildBonusDistributionSeries('测试盟', [
      member('1', '有六维', '100', 4500, 5200),
      member('2', '缺六维', '200', 0, 0),
    ])

    expect(points).toHaveLength(1)
    expect(points[0]).toMatchObject({ name: '有六维', x: 4500, y: 5200 })
  })

  it('flattens guilds, excludes the current guild and sorts by power descending', () => {
    const rows = buildGuildCompareCandidates(regions, { regionId: 10, unionId: '100' })
    expect(rows.map((row) => row.unionId)).toEqual(['200', '101'])
  })

  it('keeps each comparison guild source region when its card is merged', () => {
    const merged: OwnedCrossRegion = {
      ...regions[0],
      id: 10,
      sourceRegionIds: [10, 11],
      alliances: [{
        ...regions[0].alliances[0],
        unionId: 'from-11',
        sourceRegionId: 11,
      }],
    }

    expect(buildGuildCompareCandidates([merged])[0].regionId).toBe(11)
  })

  it('filters comparison candidates by fuzzy text and alliance tag', () => {
    const rows = buildGuildCompareCandidates(regions)
    expect(filterGuildCompareCandidates(rows, '方丈', ALL_COMPARE_ALLIANCES).map((row) => row.unionId))
      .toEqual(['200', '100', '101'])
    expect(filterGuildCompareCandidates(rows, '乙', NO_COMPARE_ALLIANCE).map((row) => row.unionId))
      .toEqual(['101'])
    expect(filterGuildCompareCandidates(rows, '', '星河\u001f#33aa88').map((row) => row.unionId))
      .toEqual(['100'])
  })
})
