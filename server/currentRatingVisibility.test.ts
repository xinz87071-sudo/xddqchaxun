import { describe, expect, it } from 'vitest'
import {
  buildDeduplicatedExportRegions,
  buildExportGuilds,
} from '../src/localData/exportManifest.ts'
import { buildLocalGuildData } from '../src/localData/normalizers.ts'
import type {
  LocalCrossTopOutput,
  LocalCrossTopUnion,
  LocalCrossUnionDetail,
} from '../src/localData/types.ts'
import {
  gateLegacyRatingBundle,
  gateOwnGuildRatings,
  gateRawMember,
  type CurrentRatingVisibility,
} from './currentRatingVisibility.ts'

const validFreshState: CurrentRatingVisibility = {
  invalidatedAt: '2026-10-09 12:00:00',
  rates: { '102': 0 },
}

function legacyBundle(): LocalCrossUnionDetail {
  const union: LocalCrossTopUnion = {
    unionId: 'u-1',
    union_name: 'fixture guild',
    serverId: 100,
    amount: 2,
  }
  return {
    union,
    memberCount: 2,
    okCount: 2,
    memberResults: [
      {
        ok: true,
        member: {
          playerId: '101', serverId: 100, name: 'cached-s',
          fight_raw: '2000', realmsId: 99, rate: 4,
        },
        selectedRaw: { 增伤: 123, 减伤: 456, 强疗: 1, 弱疗: 2, 强灵: 3, 弱灵: 4 },
      },
      {
        ok: true,
        member: {
          playerId: '102', serverId: 100, name: 'fresh-zero',
          fight_raw: '1000', realmsId: 98, rate: 3,
        },
        selectedRaw: { 增伤: 321, 减伤: 654, 强疗: 5, 弱疗: 6, 强灵: 7, 弱灵: 8 },
      },
    ],
  }
}

describe('current rating visibility', () => {
  it('clears cached JSON rates after invalidation and preserves only fresh zero', () => {
    const original = legacyBundle()
    const gated = gateLegacyRatingBundle(original, validFreshState)

    expect(gated.memberResults?.map((result) => result.member?.rate)).toEqual([null, 0])
    expect(gated.union).toBe(original.union)
    expect(gated.memberResults?.[0].selectedRaw).toBe(original.memberResults?.[0].selectedRaw)
    expect(gated.memberResults?.[1].member).toMatchObject({
      playerId: '102', name: 'fresh-zero', fight_raw: '1000', realmsId: 98,
    })
  })

  it('keeps the non-invalidated legacy behavior and exact input object', () => {
    const original = legacyBundle()
    const state: CurrentRatingVisibility = { invalidatedAt: null, rates: {} }

    expect(gateLegacyRatingBundle(original, state)).toBe(original)
    expect(gateRawMember(original.memberResults![0].member!, state)).toBe(original.memberResults![0].member)
    expect(original.memberResults?.map((result) => result.member?.rate)).toEqual([4, 3])
  })

  it('passes gated values through the actual export manifest projection', () => {
    const original = legacyBundle()
    const gatedBundle = gateLegacyRatingBundle(original, validFreshState)
    const union = original.union!
    const output: LocalCrossTopOutput = {
      topUnions: [union],
      unions: [gatedBundle],
    }

    const guilds = buildExportGuilds(output)
    expect(guilds).toHaveLength(1)
    expect(Object.fromEntries(guilds[0].members.map((member) => [member.name, member.rate]))).toEqual({
      'cached-s': null,
      'fresh-zero': 0,
    })

    const payload = buildDeduplicatedExportRegions([{
      regionId: 100,
      regionName: 'fixture region',
      output,
    }])
    expect(payload[0].guilds[0].members.map(({ name, rate }) => ({ name, rate }))).toEqual([
      { name: 'cached-s', rate: null },
      { name: 'fresh-zero', rate: 0 },
    ])
  })

  it('recounts own-guild has_rating and scalar grade counts while preserving non-rating data', () => {
    const data = buildLocalGuildData({
      serverId: 88,
      unionId: '8800',
      members: [
        { playerId: 1, name: 'cached-s', rate: 4, fight_raw: '3000', realmsId: 99 },
        { playerId: 2, name: 'fresh-zero', rate: 3, fight_raw: '2000', realmsId: 98 },
        { playerId: 3, name: 'cached-b', rate: 2, fight_raw: '1000', realmsId: 97 },
      ],
    }, { results: [] })
    const before = data.members.map((member) => ({
      id: member.id,
      latest_power: member.latest_power,
      role_level: member.role_level,
      damage_buff: member.damage_buff,
    }))

    const gated = gateOwnGuildRatings(data, {
      invalidatedAt: '2026-10-09 12:00:00',
      rates: { '2': 0 },
    })

    expect(gated.members.map((member) => member.rate)).toEqual([null, 0, null])
    expect(gated.guild.has_rating).toBe(true)
    expect([
      gated.guild.grade_s_num, gated.guild.grade_a_num,
      gated.guild.grade_b_num, gated.guild.grade_c_num,
    ]).toEqual([0, 0, 0, 0])
    expect([
      gated.guild.grade_s_max, gated.guild.grade_a_max,
      gated.guild.grade_b_max, gated.guild.grade_c_max,
    ]).toEqual([0, 0, 0, 0])
    expect(gated.members.map((member) => ({
      id: member.id,
      latest_power: member.latest_power,
      role_level: member.role_level,
      damage_buff: member.damage_buff,
    }))).toEqual(before)
  })

  it('recounts displayed nested grade buckets after invalidation', () => {
    const data = buildLocalGuildData({
      serverId: 88,
      unionId: '8800',
      members: [
        { playerId: 1, name: 'old-s', rate: 4, fight_raw: '3000' },
        { playerId: 2, name: 'old-a', rate: 3, fight_raw: '2000' },
      ],
    }, { results: [] })

    const gated = gateOwnGuildRatings(data, {
      invalidatedAt: '2026-10-09 12:00:00',
      rates: {},
    })

    expect(gated.guild.has_rating).toBe(false)
    expect(gated.guild.grades).toEqual({
      S: { current: 0, max: 0 },
      A: { current: 0, max: 0 },
      B: { current: 0, max: 0 },
      C: { current: 0, max: 0 },
    })
  })
})
