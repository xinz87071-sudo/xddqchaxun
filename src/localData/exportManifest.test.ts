import { describe, expect, it } from 'vitest'
import {
  buildDeduplicatedExportRegions,
  buildExportGuilds,
  buildHistoryUnionBundle,
} from './exportManifest'
import { buildLocalCrossGuildData } from './normalizers'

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
