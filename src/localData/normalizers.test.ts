import { describe, expect, it } from 'vitest'
import {
  buildCrossCoverage,
  buildLocalCrossAllianceMembers,
  buildLocalCrossAllianceRankings,
  buildLocalCrossGuildData,
  buildLocalGuildData,
  sanitizeCrossAccount,
} from './normalizers'
import type { CurrentRegionDefinition, StoredCrossAccount } from './types'

const COVERAGE_UNION_A = '31201379940'
const COVERAGE_UNION_A_NEW = '31201389941'
const COVERAGE_UNION_B = '31201419942'

function coverageGroup(
  id: number,
  unionIds: string[],
  bid: number,
  eid: number,
  sortOrder: number,
): CurrentRegionDefinition {
  return {
    id,
    sourceRegionIds: [900],
    unionIds,
    name: `${bid}-${eid}`,
    displayName: `${bid}-${eid}`,
    sortOrder,
    bid,
    eid,
    minSid: null,
    maxSid: null,
    size: 4,
    bandLabel: '4合区',
  }
}

function coverageAccount(
  id: string,
  values: Partial<StoredCrossAccount> = {},
): StoredCrossAccount {
  return {
    id,
    label: id,
    regionId: 900,
    createdAt: '2026-10-01T00:00:00Z',
    ...values,
  }
}

describe('local data normalizers', () => {
  it('merges local union members with selected raw attributes', () => {
    const data = buildLocalGuildData(
      {
        createdAt: '2026-07-22 00:16:13',
        serverId: 311169,
        unionId: 3111694962,
        memberCount: 2,
        members: [
          {
            name: '甲',
            playerId: 1,
            realmsId: 100,
            fight_raw: '10',
            fight_value: 10,
            rate: 4,
            rank_by_fight: 1,
          },
          {
            name: '乙',
            playerId: 2,
            realmsId: 99,
            fight_raw: '30',
            fight_value: 30,
            rate: 2,
            rank_by_fight: 2,
          },
        ],
      },
      {
        createdAt: '2026-07-22 00:20:00',
        results: [
          {
            ok: true,
            member: { name: '乙', playerId: 2, fight_raw: '30', realmsId: 99, rate: 2 },
            selectedRaw: {
              增伤: '2942',
              减伤: '3278',
              强疗: '4336',
              弱疗: '3953',
              强灵: '3724',
              弱灵: '2248',
              格挡: '0',
              抗格挡: '1.25',
              破甲: '9007199254740993',
              抗破甲: '',
            },
          },
        ],
      },
      { guildName: '蜀山', regionName: '番条13-东始-金星4' },
    )

    expect(data.guild.name).toBe('蜀山')
    expect(data.guild.total_power).toBe('40')
    expect(data.members).toHaveLength(2)
    expect(data.members[0]).toMatchObject({
      id: 2,
      role_name: '乙',
      latest_power: '30',
      damage_buff: 2942,
      damage_reduction: 3278,
      strong_heal: 4336,
      weak_heal: 3953,
      strong_spirit: 3724,
      weak_spirit: 2248,
      parry: '0',
      reduce_parry: '1.25',
      breaking_armor: '9007199254740993',
      reduce_breaking_armor: null,
    })
  })

  it('marks regions covered only when the captured server list fully spans a region', () => {
    const coverage = buildCrossCoverage(
      [
        { id: 407, name: '番条13-东始-金星4', display_name: '番条13-东始-金星4', bid: 311153, eid: 311155, sort_order: 37 },
        { id: 408, name: '金星5-泰威16', display_name: '金星5-泰威16', bid: 311156, eid: 311158, sort_order: 38 },
      ],
      {
        createdAt: '2026-07-22 00:17:11',
        crossServers: [311153, 311154, 311155],
        topUnions: [{ union_name: '浮生梦', unionId: 3111542378 }],
        memberCount: 65,
      },
    )

    expect(coverage.summary).toMatchObject({ total: 2, covered: 1, missing: 1 })
    expect(coverage.rows[0]).toMatchObject({ id: 407, status: 'covered' })
    expect(coverage.rows[1]).toMatchObject({ id: 408, status: 'missing' })
  })

  it('merges independent snapshots before calculating coverage', () => {
    const coverage = buildCrossCoverage(
      [
        { id: 407, name: 'A', bid: 1, eid: 2 },
        { id: 408, name: 'B', bid: 3, eid: 4 },
      ],
      [
        { regionId: 407, output: { createdAt: '2026-07-25 10:00:00', crossServers: [1, 2] } },
        { regionId: 408, output: { createdAt: '2026-07-25 10:01:00', crossServers: [3, 4] } },
      ],
      [],
    )

    expect(coverage.summary).toMatchObject({ total: 2, covered: 2, missing: 0 })
    expect(coverage.rows[1]).toMatchObject({ latestAt: '2026-07-25T10:01:00+08:00' })
  })

  it('aggregates source snapshots and accounts into one current coverage row', () => {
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
    const coverage = buildCrossCoverage(
      [current],
      [
        {
          regionId: 976,
          output: {
            createdAt: '2026-09-18T10:00:00Z',
            topUnions: [{ unionId: 'A', union_name: '甲盟', amount: 10 }],
          },
        },
        {
          regionId: 977,
          output: {
            createdAt: '2026-09-18T11:00:00Z',
            topUnions: [
              { unionId: 'B', union_name: '乙盟', amount: 20 },
              { unionId: 'C', union_name: '丙盟', amount: 30 },
            ],
          },
        },
      ],
      [{ id: 'account-977', label: '源 977', regionId: 977, topN: 3, createdAt: '2026-09-18T00:00:00Z' }],
    )

    expect(coverage.summary).toEqual({ total: 1, covered: 1, missing: 0 })
    expect(coverage.rows[0]).toMatchObject({
      id: 976,
      status: 'covered',
      accountCount: 1,
      topUnionCount: 3,
      collectedTopN: 3,
      memberCount: 60,
      latestAt: '2026-09-18T11:00:00Z',
    })
  })

  it('adds collected union summaries to covered cross-region rows', () => {
    const coverage = buildCrossCoverage(
      [
        { id: 408, name: '金星5-泰威16', bid: 1, eid: 2 },
      ],
      [
        {
          regionId: 408,
          output: {
            createdAt: '2026-07-25 13:31:43',
            crossServers: [1, 2],
            topN: 2,
            topUnions: [
              {
                union_rank: 1,
                union_name: '无极',
                unionId: 4081,
                serverId: 1,
                server_text: '金星5',
                union_fight_raw: '300',
                union_fight_text: '300',
                amount: 65,
                leaderName: '奕心',
              },
              {
                union_rank: 2,
                union_name: '云游',
                unionId: 4082,
                serverId: 2,
                server_text: '泰威16',
                union_fight_raw: '200',
                union_fight_text: '200',
                amount: 41,
              },
            ],
          },
        },
      ],
      [{ id: 'a1', label: '408', regionId: 408, topN: 2, createdAt: '2026-07-25T00:00:00Z' }],
    )

    expect(coverage.rows[0]).toMatchObject({
      id: 408,
      status: 'covered',
      configuredTopN: 2,
      collectedTopN: 2,
      topUnionCount: 2,
      unionSummaries: [
        {
          rank: 1,
          name: '无极',
          unionId: '4081',
          serverText: '金星5',
          totalPower: '300',
          memberCount: 65,
          leaderName: '奕心',
        },
        {
          rank: 2,
          name: '云游',
          unionId: '4082',
          serverText: '泰威16',
          totalPower: '200',
          memberCount: 41,
        },
      ],
    })
  })

  it('does not let a source-900 snapshot for A cover B or borrow A member totals', () => {
    const regions = [
      coverageGroup(9001, [COVERAGE_UNION_A], 3120137, 3120140, 1),
      coverageGroup(9002, [COVERAGE_UNION_B], 3120141, 3120144, 2),
    ]
    const coverage = buildCrossCoverage(regions, [{
      regionId: 900,
      output: {
        createdAt: '2026-10-01T01:00:00Z',
        crossServers: [3120137, 3120138, 3120139, 3120140],
        memberCount: 104,
        topUnions: [
          {
            unionId: COVERAGE_UNION_A,
            union_name: '甲盟',
            serverId: 3120141,
            amount: 4,
          },
          // The numeric server field is inside A, but this union's home
          // prefix is outside A/B and must not be assigned by that field.
          {
            unionId: '31201509999',
            union_name: '错误来源盟',
            serverId: 3120137,
            amount: 100,
          },
        ],
      },
    }])

    expect(coverage.rows).toHaveLength(2)
    expect(coverage.rows[0]).toMatchObject({
      id: 9001,
      status: 'covered',
      coveredServerCount: 4,
      totalServerCount: 4,
      latestAt: '2026-10-01T01:00:00Z',
      topUnionCount: 1,
      memberCount: 4,
      unionSummaries: [expect.objectContaining({ unionId: COVERAGE_UNION_A, memberCount: 4 })],
    })
    expect(coverage.rows[1]).toMatchObject({
      id: 9002,
      status: 'missing',
      coveredServerCount: 0,
      totalServerCount: 4,
      topUnionCount: 0,
      collectedTopN: 0,
      memberCount: 0,
      unionSummaries: [],
    })
    expect(coverage.rows[1]?.latestAt).toBeUndefined()
  })

  it('filters repeated source-900 snapshots and accounts by each real union/home range', () => {
    const regions = [
      coverageGroup(9001, [COVERAGE_UNION_A], 3120137, 3120140, 1),
      coverageGroup(9002, [COVERAGE_UNION_B], 3120141, 3120144, 2),
    ]
    const coverage = buildCrossCoverage(
      regions,
      [
        {
          regionId: 900,
          output: {
            createdAt: '2026-10-01T01:00:00Z',
            crossServers: [3120137, 3120138, 3120139, 3120140],
            topUnions: [{ unionId: COVERAGE_UNION_A, union_name: '甲盟', amount: 4 }],
            memberCount: 4,
          },
        },
        {
          regionId: 900,
          output: {
            createdAt: '2026-10-01T02:00:00Z',
            crossServers: [3120141, 3120142, 3120143, 3120144],
            topUnions: [{ unionId: COVERAGE_UNION_B, union_name: '乙盟', amount: 7 }],
            memberCount: 7,
          },
        },
      ],
      [
        coverageAccount('account-a', { serverId: 3120137, topN: 1 }),
        coverageAccount('account-b', { serverId: null, playerId: 31201410001, topN: 2 }),
        // A source-only account has no safe real-group locator and must not
        // be counted for either split region.
        coverageAccount('account-unknown', { topN: 9 }),
      ],
    )

    expect(coverage.summary).toEqual({ total: 2, covered: 2, missing: 0 })
    expect(coverage.rows[0]).toMatchObject({
      id: 9001,
      status: 'covered',
      latestAt: '2026-10-01T01:00:00Z',
      topUnionCount: 1,
      memberCount: 4,
      accountCount: 1,
      configuredTopN: 1,
      unionSummaries: [expect.objectContaining({ unionId: COVERAGE_UNION_A, memberCount: 4 })],
    })
    expect(coverage.rows[1]).toMatchObject({
      id: 9002,
      status: 'covered',
      latestAt: '2026-10-01T02:00:00Z',
      topUnionCount: 1,
      memberCount: 7,
      accountCount: 1,
      configuredTopN: 2,
      unionSummaries: [expect.objectContaining({ unionId: COVERAGE_UNION_B, memberCount: 7 })],
    })
  })

  it('uses union ids as positive evidence while admitting same-group new unions only', () => {
    const regions = [
      coverageGroup(9001, [COVERAGE_UNION_A], 3120137, 3120140, 1),
      coverageGroup(9002, [COVERAGE_UNION_B], 3120141, 3120144, 2),
    ]
    const coverage = buildCrossCoverage(regions, [{
      regionId: 900,
      output: {
        createdAt: '2026-10-01T03:00:00Z',
        crossServers: [3120137, 3120138, 3120139, 3120140, 3120141, 3120142, 3120143, 3120144],
        topUnions: [
          { unionId: COVERAGE_UNION_A, union_name: '甲盟', amount: 4 },
          // Not in A's explicit list, but its union-id home prefix is 3120138.
          { unionId: COVERAGE_UNION_A_NEW, union_name: '甲盟新盟', amount: 6 },
          { unionId: COVERAGE_UNION_B, union_name: '乙盟', amount: 7 },
        ],
      },
    }])

    expect(coverage.rows[0]).toMatchObject({
      id: 9001,
      status: 'covered',
      topUnionCount: 2,
      memberCount: 10,
      unionSummaries: expect.arrayContaining([
        expect.objectContaining({ unionId: COVERAGE_UNION_A }),
        expect.objectContaining({ unionId: COVERAGE_UNION_A_NEW }),
      ]),
    })
    expect(coverage.rows[0]?.unionSummaries.map((summary) => summary.unionId)).not.toContain(COVERAGE_UNION_B)
    expect(coverage.rows[1]).toMatchObject({
      id: 9002,
      status: 'covered',
      topUnionCount: 1,
      memberCount: 7,
      unionSummaries: [expect.objectContaining({ unionId: COVERAGE_UNION_B })],
    })
  })

  it('does not count fresh or ambiguous unions in both overlapping 644 coverage rows', () => {
    const legacy = { ...coverageGroup(644, ['31120019940'], 3112001, 3112032, 1), sourceRegionIds: [644] }
    const observed = { ...coverageGroup(311200932, ['31120099940'], 3112009, 3112040, 2), sourceRegionIds: [644] }
    const coverage = buildCrossCoverage([legacy, observed], [{
      regionId: 644,
      output: {
        createdAt: '2026-10-01T04:00:00Z',
        topUnions: [
          { unionId: '31120019940', union_name: '旧盟', amount: 1 },
          { unionId: '31120029940', union_name: '旧区新盟', amount: 2 },
          { unionId: '31120099940', union_name: '新盟', amount: 3 },
          { unionId: '31120109940', union_name: '边界歧义盟', amount: 4 },
        ],
      },
    }])

    expect(coverage.rows.map((row) => ({
      id: row.id,
      unionIds: row.unionSummaries.map((summary) => summary.unionId),
      memberCount: row.memberCount,
    }))).toEqual([
      { id: legacy.id, unionIds: ['31120019940', '31120029940'], memberCount: 3 },
      { id: observed.id, unionIds: ['31120099940'], memberCount: 3 },
    ])
  })

  it('projects a physical neighboring snapshot to each union owner', () => {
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
    const physical: CurrentRegionDefinition = {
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
    const coverage = buildCrossCoverage([canonical, physical], [{
      regionId: 1001,
      output: {
        createdAt: '2026-10-01T05:00:00Z',
        topUnions: [
          { unionId: '31136958914', union_name: ' canonical盟', amount: 2 },
          { unionId: '31137059999', union_name: '辰见盟', amount: 3 },
        ],
      },
    }])

    expect(coverage.rows.map((row) => ({
      id: row.id,
      unionIds: row.unionSummaries.map((summary) => summary.unionId),
      memberCount: row.memberCount,
    }))).toEqual([
      { id: canonical.id, unionIds: ['31136958914'], memberCount: 2 },
      { id: physical.id, unionIds: ['31137059999'], memberCount: 3 },
    ])
  })

  it('keeps latestAt isolated when one source snapshot mixes group query times', () => {
    const regions = [
      coverageGroup(9001, [COVERAGE_UNION_A], 3120137, 3120140, 1),
      coverageGroup(9002, [COVERAGE_UNION_B], 3120141, 3120144, 2),
    ]
    const coverage = buildCrossCoverage(regions, [{
      regionId: 900,
      output: {
        // This is the shared source snapshot time and must not overwrite A's
        // older, group-specific query time.
        createdAt: '2026-10-02T23:00:00Z',
        crossServers: [3120137, 3120138, 3120139, 3120140, 3120141, 3120142, 3120143, 3120144],
        topUnions: [
          {
            unionId: COVERAGE_UNION_A,
            union_name: '甲盟',
            amount: 4,
            queried_at: '2026-10-01T10:00:00Z',
          },
          {
            unionId: COVERAGE_UNION_B,
            union_name: '乙盟',
            amount: 7,
            queried_at: '2026-10-02T11:00:00Z',
          },
        ],
      },
    }])

    expect(coverage.rows[0]).toMatchObject({
      id: 9001,
      status: 'covered',
      latestAt: '2026-10-01T10:00:00Z',
    })
    expect(coverage.rows[1]).toMatchObject({
      id: 9002,
      status: 'covered',
      latestAt: '2026-10-02T11:00:00Z',
    })
  })

  it('builds local alliance rankings from every collected snapshot sorted by power', () => {
    const rows = buildLocalCrossAllianceRankings([
      {
        regionId: 407,
        region: { id: 407, name: '番条13-东始-金星4' },
        output: {
          createdAt: '2026-07-22 00:17:11',
          topUnions: [
            {
              union_rank: 1,
              union_name: '浮生梦',
              unionId: 4071,
              serverId: 311154,
              union_fight_raw: '10',
              amount: 65,
            },
          ],
        },
      },
      {
        regionId: 408,
        region: { id: 408, name: '金星5-泰威16' },
        output: {
          createdAt: '2026-07-25 13:31:43',
          topUnions: [
            {
              union_rank: 1,
              union_name: '无极',
              unionId: 4081,
              serverId: 311190,
              union_fight_raw: '30',
              amount: 65,
            },
          ],
        },
      },
    ])

    expect(rows.map((row) => row.regionId)).toEqual([408, 407])
    expect(rows.map((row) => row.name)).toEqual(['无极', '浮生梦'])
  })

  it('extracts member attributes for one collected cross-region union', () => {
    const members = buildLocalCrossAllianceMembers(
      {
        unions: [
          {
            union: { unionId: 4081, union_name: '无极' },
            memberResults: [
              {
                ok: true,
                member: {
                  name: '酒剑仙',
                  playerId: 1001,
                  serverId: 311204,
                  fight_raw: '58',
                  realmsId: 123,
                },
                selectedRaw: {
                  增伤: '19679',
                  减伤: '19926',
                  强疗: '15512',
                  弱疗: '10548',
                  强灵: '14817',
                  弱灵: '17325',
                  格挡: '0',
                  抗格挡: '1.25',
                  破甲: '9007199254740993',
                  抗破甲: null,
                },
              },
            ],
          },
        ],
      },
      4081,
    )

    expect(members[0]).toMatchObject({
      id: 1001,
      name: '酒剑仙',
      serverId: 311204,
      power: '58',
      damageBuff: 19679,
      damageReduction: 19926,
      strongHeal: 15512,
      weakHeal: 10548,
      strongSpirit: 14817,
      weakSpirit: 17325,
      parry: '0',
      reduceParry: '1.25',
      breakingArmor: '9007199254740993',
      reduceBreakingArmor: null,
    })
  })

  it('builds a local guild detail page model for one collected cross-region union', () => {
    const detail = buildLocalCrossGuildData(
      {
        regionId: 408,
        region: { id: 408, name: '金星5-泰威16' },
        output: {
          createdAt: '2026-07-25 13:31:43',
          topUnions: [
            {
              union_rank: 1,
              union_name: '无极',
              unionId: 4081,
              serverId: 311190,
              union_fight_raw: '30',
              amount: 1,
              leaderName: '奕心',
            },
          ],
          unions: [
            {
              union: { unionId: 4081, union_name: '无极' },
              memberResults: [
                {
                  ok: true,
                  member: { name: '酒剑仙', playerId: 1001, serverId: 311204, fight_raw: '58', realmsId: 123 },
                  selectedRaw: { 增伤: '19679', 减伤: '19926' },
                },
              ],
            },
          ],
        },
      },
      4081,
    )

    expect(detail?.guild).toMatchObject({
      id: 4081,
      name: '无极',
      total_power: '30',
      region_id: 408,
      region_name: '金星5-泰威16',
      is_own_alliance: false,
    })
    expect(detail?.members[0]).toMatchObject({
      role_name: '酒剑仙',
      latest_power: '58',
      damage_buff: 19679,
      damage_reduction: 19926,
    })
  })

  it('uses game-collected grade limits instead of current member counts', () => {
    const detail = buildLocalCrossGuildData(
      {
        regionId: 408,
        region: { id: 408, name: '金星5-泰威16' },
        output: {
          createdAt: '2026-08-17 22:30:00',
          topUnions: [{
            union_rank: 1,
            union_name: '无极',
            unionId: 4081,
            union_fight_raw: '30',
            amount: 4,
            gradeList: [
              { rate: 4, current: 4, limit: 1 },
              { rate: 3, current: 3, limit: 3 },
              { rate: 2, current: 8, limit: 6 },
              { rate: 1, current: 9, limit: 5 },
            ],
          }],
          unions: [{
            union: { unionId: 4081, union_name: '无极' },
            memberResults: [
              { ok: true, member: { name: '甲', playerId: 1001, fight_raw: '58', realmsId: 123, rate: 4 } },
              { ok: true, member: { name: '乙', playerId: 1002, fight_raw: '57', realmsId: 122, rate: 4 } },
            ],
          }],
        },
      },
      4081,
      {
        ratingProjection: {
          gameRatingAvailable: true,
          manualRatings: new Map(),
        },
      },
    )

    expect(detail?.guild.grades).toEqual({
      S: { current: 2, max: 1 },
      A: { current: 0, max: 3 },
      B: { current: 0, max: 6 },
      C: { current: 0, max: 5 },
    })
    expect(detail?.guild.rating_has_quota).toBe(true)
  })

  it('does not fabricate grade limits from member counts when a legacy game snapshot lacks gradeList', () => {
    const detail = buildLocalCrossGuildData(
      {
        regionId: 408,
        region: { id: 408, name: '金星5-泰威16' },
        output: {
          createdAt: '2026-08-17 22:30:00',
          topUnions: [{ union_rank: 1, union_name: '无极', unionId: 4081, union_fight_raw: '30', amount: 1 }],
          unions: [{
            union: { unionId: 4081, union_name: '无极' },
            memberResults: [{ ok: true, member: { name: '甲', playerId: 1001, fight_raw: '58', realmsId: 123, rate: 4 } }],
          }],
        },
      },
      4081,
      {
        ratingProjection: {
          gameRatingAvailable: true,
          manualRatings: new Map(),
        },
      },
    )

    expect(detail?.guild.grades.S).toEqual({ current: 1, max: 0 })
    expect(detail?.guild.rating_has_quota).toBe(false)
  })

  it('keeps game ratings and ignores manual fallback when rating account is unavailable', () => {
    const detail = buildLocalCrossGuildData(
      {
        regionId: 408,
        region: { id: 408, name: '金星5-泰威16' },
        output: {
          createdAt: '2026-07-25 13:31:43',
          topUnions: [{ union_rank: 1, union_name: '无极', unionId: 4081, union_fight_raw: '30', amount: 1 }],
          unions: [{
            union: { unionId: 4081, union_name: '无极' },
            memberResults: [{
              ok: true,
            member: { name: '酒剑仙', playerId: 1001, fight_raw: '58', realmsId: 123, rate: 2 },
            }],
          }],
        },
      },
      4081,
      {
        ratingProjection: {
          gameRatingAvailable: false,
          manualRatings: new Map([['1001', 4]]),
        },
      },
    )

    expect(detail?.members[0].rate).toBe(2)
    expect(detail?.guild.grades).toMatchObject({ B: { current: 1 } })
    expect(detail?.guild.rating_has_quota).toBe(false)
  })

  it('keeps partial game ratings nullable and hides ratings when all are missing', () => {
    const build = (rates: Array<number | null>) => buildLocalCrossGuildData(
      {
        regionId: 408,
        region: { id: 408, name: '金星5-泰威16' },
        output: {
          createdAt: '2026-08-17 22:30:00',
          topUnions: [{ union_rank: 1, union_name: '无极', unionId: 4081, union_fight_raw: '30', amount: rates.length }],
          unions: [{
            union: { unionId: 4081, union_name: '无极' },
            memberResults: rates.map((rate, index) => ({
              ok: true,
              member: { name: `成员${index + 1}`, playerId: 1001 + index, fight_raw: '58', realmsId: 123, rate },
            })),
          }],
        },
      },
      4081,
      { ratingProjection: { gameRatingAvailable: true, manualRatings: new Map() } },
    )

    const partial = build([4, null])
    expect(partial?.members.map((member) => member.rate)).toEqual([4, null])
    expect(partial?.guild.has_rating).toBe(true)
    expect(partial?.guild.grades).toMatchObject({ S: { current: 1 }, A: { current: 0 } })

    const missing = build([null, null])
    expect(missing?.guild.has_rating).toBe(false)
    expect(missing?.members.map((member) => member.rate)).toEqual([null, null])
  })

  it('hides tokens when returning stored cross-server accounts to the browser', () => {
    const account = sanitizeCrossAccount({
      id: 'a1',
      label: '407 号',
      serverId: 311169,
      playerId: 31116927267,
      token: 'secret-token',
      tokenStatus: 'valid',
      loginMaterialPath: 'D:\\private\\login.secrets.json',
      ratingReviewStatus: 'pending',
      createdAt: '2026-07-25T00:00:00.000Z',
    })

    expect(account).not.toHaveProperty('token')
    expect(account).not.toHaveProperty('loginMaterialPath')
    expect(account).not.toHaveProperty('ratingReviewStatus')
    expect(account.hasToken).toBe(true)
    expect(account.hasLoginMaterial).toBe(true)
    expect(account.serverId).toBe(311169)
  })
})
