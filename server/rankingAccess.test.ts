import { describe, expect, it } from 'vitest'
import {
  resolveRankingAccess,
  resolveRankingMountainRangeForAccess,
  buildRankingAllianceFilter,
} from './rankingAccess.ts'

describe('ranking access', () => {
  const tags = new Map([['A', ['1:1', '1:2']], ['B', ['1:3']], ['C', ['1:4']]])
  const tagged = ['1:1', '1:2', '1:3', '1:4']
  it('combines selected alliances before ranking and always excludes hidden unions', () => {
    expect(buildRankingAllianceFilter(['A', 'B'], tags, tagged, new Set(['1:2', '1:9']))).toEqual({ mode: 'include', keys: ['1:1', '1:3'] })
    expect(buildRankingAllianceFilter(['unknown'], tags, tagged, new Set())).toEqual({ mode: 'include', keys: [] })
  })
  it('includes untagged unions alongside selected tags using the complement', () => {
    expect(buildRankingAllianceFilter(['none', 'A'], tags, tagged, new Set(['1:2', '1:9']))).toEqual({ mode: 'exclude', keys: ['1:2', '1:3', '1:4', '1:9'] })
    expect(buildRankingAllianceFilter(['all'], tags, tagged, new Set(['1:9']))).toEqual({ mode: 'exclude', keys: ['1:9'] })
  })
  it('limits guests and regular users to the unfiltered alliance top 10', () => {
    for (const role of [null, 'user'] as const) {
      expect(resolveRankingAccess(role, 'alliance_power', '联盟标签')).toEqual({
        allowed: true,
        premium: false,
        limit: 10,
        limited: true,
        allianceTag: 'all',
      })
      expect(resolveRankingAccess(role, 'leader_power', 'all')).toMatchObject({ allowed: false })
    }
  })

  it('keeps complete boards and alliance filters for members and administrators', () => {
    for (const role of ['member', 'admin'] as const) {
      expect(resolveRankingAccess(role, 'leader_bonus', '联盟标签')).toEqual({
        allowed: true,
        premium: true,
        limit: 100,
        limited: false,
        allianceTag: '联盟标签',
      })
    }
  })

  it('ignores direct mountain-range query parameters for guests and users', () => {
    const mountains = { minSid: 10, maxSid: 20 }
    for (const role of [null, 'user'] as const) {
      const access = resolveRankingAccess(role, 'alliance_power', 'all')
      expect(resolveRankingMountainRangeForAccess(access.premium, true, '12', '14', mountains)).toBeUndefined()
    }
    for (const role of ['member', 'admin'] as const) {
      const access = resolveRankingAccess(role, 'alliance_power', 'all')
      expect(resolveRankingMountainRangeForAccess(access.premium, true, '14', '12', mountains)).toEqual({
        minSid: 12,
        maxSid: 14,
      })
      expect(resolveRankingMountainRangeForAccess(access.premium, false, null, null, mountains)).toBeUndefined()
    }
  })
})
