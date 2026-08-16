import { describe, expect, it } from 'vitest'
import { buildJiuyouGuildFallbackData } from './jiuyouGuildFallback.ts'

describe('Jiuyou guild detail fallback', () => {
  it('builds the existing cross-guild detail contract without inventing member data', () => {
    const data = buildJiuyouGuildFallbackData({
      source: 'jiuyou',
      name: '九幽妖盟',
      leaderName: '活动盟主',
      power: '987654321',
      eventMonth: '2026-08',
      weekIndex: 2,
      publishedAt: '2026-08-08T01:00:00Z',
      capturedAt: '2026-08-08T00:00:00Z',
      zone: 2,
      half: 'lower',
      groupLabel: '神威B',
      tier: 'divine',
      seedRank: 1,
      score: 12,
      overallRank: 1,
    }, 10, '3114326072', {
      id: 10,
      name: '目标跨服',
      display_name: '目标跨服展示名',
    })

    expect(data).toMatchObject({
      guild: {
        name: '九幽妖盟',
        total_power: '987654321',
        union_id: '3114326072',
        region_id: 10,
        region_name: '目标跨服展示名',
        leaders: [{ player_name: '活动盟主', player_rank: 1 }],
        has_rating: false,
      },
      members: [],
      departed: [],
      changes: { days: 30, joined: 0, left: 0 },
      history: [{ total_power: '987654321', member_count: 0, recorded_at: '2026-08-08T00:00:00Z' }],
      supreme: null,
      meta: {
        source: 'jiuyou-snapshot',
        unionId: '3114326072',
        ratingConfigured: false,
        ratingAccountReady: false,
      },
    })
  })
})
