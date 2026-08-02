import { describe, expect, it } from 'vitest'
import { resolveRankingAccess } from './rankingAccess.ts'

describe('ranking access', () => {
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
})
