import { describe, expect, it } from 'vitest'
import {
  buildCurrentExportRegionSources,
  buildDeduplicatedExportRegions,
  buildExportGuilds,
  buildHistoryUnionBundle,
} from './exportManifest'
import { buildLocalCrossGuildData } from './normalizers'
import type { CurrentRegionDefinition } from './types'

const output = {
  topUnions: [
    { unionId: 3100040043, union_name: '劳资蜀道山' },
  ],
  unions: [
    {
      union: { unionId: 3100040043 },
      memberResults: [
        {
          ok: true,
          member: { playerId: 1, name: '甲', fight_raw: '100', realmsId: 99, rate: 4 },
          selectedRaw: { 增伤: 2942, 减伤: 100, 强疗: 0, 弱疗: 0, 强灵: 0, 弱灵: 0 },
        },
      ],
    },
  ],
}

describe('buildExportGuilds', () => {
  it('reads historical neighbouring sources per union without exporting their other current guilds', () => {
    const first: CurrentRegionDefinition = {
      id: 998, sourceRegionIds: [998, 1000], unionIds: ['31136958914'],
      name: '旧可信前组', displayName: '旧可信前组', sortOrder: 1,
      bid: null, eid: null, minSid: 682, maxSid: 684, size: 32, bandLabel: '32合区',
    }
    const second = {
      ...first, id: 1001, sourceRegionIds: [1001, 1003], unionIds: ['31137201234'],
      name: '旧可信后组', displayName: '旧可信后组', sortOrder: 2,
    }
    const sources = [{
      regionId: 1001, regionName: '历史存储源', output: {
        topUnions: [{ unionId: '31136958914' }, { unionId: '31137201234' }],
        unions: [
          { union: { unionId: '31136958914' }, memberResults: [] },
          { union: { unionId: '31137201234' }, memberResults: [] },
        ],
      },
    }]
    const rows = buildCurrentExportRegionSources([first, second], sources)
    expect(rows.map((row) => row.output.topUnions?.map((union) => union.unionId))).toEqual([
      ['31136958914'], ['31137201234'],
    ])
    const selected = buildCurrentExportRegionSources([first], sources, [first, second])
    expect(selected[0].output.topUnions?.map((union) => union.unionId)).toEqual(['31136958914'])
    expect(selected[0].output.unions?.map((bundle) => bundle.union?.unionId)).toEqual(['31136958914'])
  })

  it('resolves overlapping current exports against the complete catalog, not the selected slice', () => {
    const parent: CurrentRegionDefinition = {
      id: 1, sourceRegionIds: [900], name: '父范围', displayName: '父范围',
      sortOrder: 1, bid: 3120129, eid: 3120160, minSid: 1007, maxSid: 1008,
      size: 32, bandLabel: '32合区',
    }
    const child: CurrentRegionDefinition = {
      ...parent, id: 2, name: '子范围', displayName: '子范围',
      bid: 3120137, eid: 3120140, size: 4, bandLabel: '4合区', sortOrder: 2,
    }
    const source = {
      regionId: 900, regionName: '历史来源', output: {
        topUnions: [{ unionId: '31201379940', serverId: 3120137 }],
        unions: [{ union: { unionId: '31201379940', serverId: 3120137 }, memberResults: [] }],
      },
    }
    const rows = buildCurrentExportRegionSources([parent, child], [source])
    expect(rows.map((row) => row.output.topUnions?.map((union) => union.unionId))).toEqual([
      [], ['31201379940'],
    ])
    // Selecting only the parent must not move a child's union into the export.
    const selected = buildCurrentExportRegionSources([parent], [source], [parent, child])
    expect(selected[0].output.topUnions).toEqual([])
    expect(selected[0].output.unions).toEqual([])

    const explicitParent = { ...parent, unionIds: ['31201379940'] }
    const explicit = buildCurrentExportRegionSources([explicitParent, child], [source])
    expect(explicit.map((row) => row.output.topUnions?.length)).toEqual([1, 0])

    const ambiguousPeer = { ...child, id: 3 }
    const ambiguous = buildCurrentExportRegionSources([child, ambiguousPeer], [source])
    expect(ambiguous.map((row) => row.output.topUnions?.length)).toEqual([0, 0])
  })

  it('splits shared source-900 export rows by selected current home range', () => {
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
    const source = {
      regionId: 900,
      regionName: '共享源窗口',
      output: {
        createdAt: '2026-09-30T00:00:00Z',
        topUnions: [
          { unionId: '31201379940', union_name: '甲盟', serverId: 3120137, amount: 2 },
          // A newer standard union in the same server segment is not yet in
          // the persisted allow-list, but its home still proves it belongs to
          // the first current range.
          { unionId: '31201389999', union_name: '甲盟新盟', serverId: 3120138, amount: 1 },
          { unionId: '31201710001', union_name: '乙盟', serverId: 3120171, amount: 3 },
        ],
        unions: [
          {
            union: { unionId: '31201379940', union_name: '甲盟', serverId: 3120137 },
            memberResults: [],
          },
          {
            union: { unionId: '31201710001', union_name: '乙盟', serverId: 3120171 },
            memberResults: [],
          },
        ],
      },
    }

    const rows = buildCurrentExportRegionSources([first, second], [source])
    expect(rows.map((row) => ({
      regionId: row.regionId,
      regionName: row.regionName,
      top: row.output.topUnions?.map((union) => union.unionId),
      details: row.output.unions?.map((bundle) => bundle.union?.unionId),
    }))).toEqual([
      {
        regionId: first.id,
        regionName: first.displayName,
        top: ['31201379940', '31201389999'],
        details: ['31201379940'],
      },
      {
        regionId: second.id,
        regionName: second.displayName,
        top: ['31201710001'],
        details: ['31201710001'],
      },
    ])
  })

  it('uses explicit unionIds for non-standard legacy guild ids', () => {
    const first: CurrentRegionDefinition = {
      id: 1,
      sourceRegionIds: [900],
      unionIds: ['legacy-a'],
      name: '甲',
      displayName: '甲',
      sortOrder: 1,
      bid: null,
      eid: null,
      minSid: null,
      maxSid: null,
      size: 1,
      bandLabel: '不合区',
    }
    const second: CurrentRegionDefinition = {
      ...first,
      id: 2,
      unionIds: ['legacy-b'],
      name: '乙',
      displayName: '乙',
      sortOrder: 2,
    }
    const rows = buildCurrentExportRegionSources([first, second], [{
      regionId: 900,
      regionName: '共享源窗口',
      output: {
        topUnions: [
          { unionId: 'legacy-a', union_name: '甲盟' },
          { unionId: 'legacy-b', union_name: '乙盟' },
        ],
      },
    }])

    expect(rows.map((row) => row.output.topUnions?.map((union) => union.unionId))).toEqual([
      ['legacy-a'],
      ['legacy-b'],
    ])

    const selectedOnlyFirst = buildCurrentExportRegionSources([first], [{
      regionId: 900,
      regionName: '共享源窗口',
      output: {
        topUnions: [
          { unionId: 'legacy-a', union_name: '甲盟' },
          { unionId: 'legacy-b', union_name: '乙盟' },
        ],
      },
    }])
    expect(selectedOnlyFirst[0]?.output.topUnions?.map((union) => union.unionId)).toEqual(['legacy-a'])
  })

  it('deduplicates a guild across source regions and keeps the newest collected record', () => {
    const older = {
      createdAt: '2026-09-18T00:00:00Z',
      topUnions: [{ unionId: 'guild-a', union_name: '旧名', queried_at: '2026-09-18T00:00:00Z' }],
      unions: [{
        union: { unionId: 'guild-a' },
        memberResults: [{ ok: true, member: { playerId: 1, name: '旧成员', fight_raw: '100' }, selectedRaw: {} }],
      }],
    }
    const newer = {
      createdAt: '2026-09-19T00:00:00Z',
      topUnions: [{ unionId: 'guild-a', union_name: '新名', queried_at: '2026-09-19T00:00:00Z' }],
      unions: [{
        union: { unionId: 'guild-a' },
        memberResults: [{ ok: true, member: { playerId: 1, name: '新成员', fight_raw: '200' }, selectedRaw: {} }],
      }],
    }

    expect(buildDeduplicatedExportRegions([
      { regionId: 976, regionName: '旧源区', output: older },
      { regionId: 977, regionName: '新源区', output: newer },
    ])).toEqual([
      { regionId: 976, regionName: '旧源区', guilds: [] },
      {
        regionId: 977,
        regionName: '新源区',
        guilds: [{
          unionId: 'guild-a',
          name: '新名',
          members: [expect.objectContaining({ name: '新成员', power: '200' })],
        }],
      },
    ])
  })

  it('keeps members from a numeric union id in a local collected output', () => {
    expect(buildExportGuilds(output)).toEqual([
      {
        unionId: '3100040043',
        name: '劳资蜀道山',
        members: [
          expect.objectContaining({
            rank: 1,
            name: '甲',
            rate: 4,
            power: '100',
            damageBuff: 2942,
          }),
        ],
      },
    ])
  })

  it('builds an exportable bundle from member history rows when the legacy region file is absent', () => {
    const union = { unionId: '3132739720', union_name: '戰・流年' }
    const bundle = buildHistoryUnionBundle(union, [
      {
        player_id: '1001',
        server_id: '31316',
        player_name: '甲',
        fight_power: '998877',
        realm_id: 123,
        position: 'member',
        rate: '4',
        damage_buff: '3010',
        damage_reduction: '2890',
        strong_heal: '12',
        weak_heal: '13',
        strong_spirit: '14',
        weak_spirit: '15',
        parry: '0',
        reduce_parry: '0.125',
        breaking_armor: '9007199254740993',
        universe_level: 18,
        universe_puzzle_level: 0,
        divine_spinal_level: 7,
        attrs_updated_at: '2026-08-04T00:00:00Z',
      },
    ])

    expect(bundle).not.toBeNull()
    expect(bundle?.memberResults?.[0]).toMatchObject({
      universe_level: 18,
      universe_puzzle_level: 0,
      divine_spinal_level: 7,
      selectedRaw: {
        格挡: '0',
        抗格挡: '0.125',
        破甲: '9007199254740993',
        抗破甲: null,
      },
    })
    expect(buildExportGuilds({ topUnions: [union], unions: bundle ? [bundle] : [] })).toEqual([
      {
        unionId: '3132739720',
        name: '戰・流年',
        members: [
          expect.objectContaining({
            name: '甲',
            power: '998877',
            level: 123,
            damageBuff: 3010,
            damageReduction: 2890,
            parry: '0',
            reduceParry: '0.125',
            breakingArmor: '9007199254740993',
            reduceBreakingArmor: null,
          }),
        ],
      },
    ])

    const detail = buildLocalCrossGuildData({
      regionId: 407,
      region: { id: 407, name: '测试战区' },
      output: {
        topUnions: [union],
        unions: bundle ? [bundle] : [],
      },
    }, union.unionId)
    expect(detail?.members[0]).toMatchObject({
      universe_level: 18,
      universe_puzzle_level: 0,
      divine_spinal_level: 7,
      parry: '0',
      reduce_parry: '0.125',
      breaking_armor: '9007199254740993',
      reduce_breaking_armor: null,
    })
  })

  it('keeps missing history levels null while preserving explicit zero', () => {
    const union = { unionId: '3132739721', union_name: '零值盟' }
    const bundle = buildHistoryUnionBundle(union, [{
      player_id: '1002',
      player_name: '乙',
      universe_level: 0,
      universe_puzzle_level: null,
      divine_spinal_level: '',
      attrs_updated_at: '2026-08-04T00:00:00Z',
    }])

    expect(bundle?.memberResults?.[0]).toMatchObject({
      universe_level: 0,
      universe_puzzle_level: null,
      divine_spinal_level: null,
    })
  })

  it('sorts mixed unit power text by its real value before exporting', () => {
    const mixedUnits = {
      topUnions: [{ unionId: '3132739720', union_name: '戰・流年' }],
      unions: [{
        union: { unionId: '3132739720' },
        memberResults: [
          { ok: true, member: { playerId: 1, name: '几千亿', fight_raw: '7992.93亿' }, selectedRaw: {} },
          { ok: true, member: { playerId: 2, name: '万亿', fight_raw: '1.02万亿' }, selectedRaw: {} },
        ],
      }],
    }

    expect(buildExportGuilds(mixedUnits)[0].members.map((member) => member.name)).toEqual(['万亿', '几千亿'])
  })
})
