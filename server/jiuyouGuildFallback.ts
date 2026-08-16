import type { LocalGuildData, RegionRow } from '../src/localData/types.ts'
import type { JiuyouGuildSnapshot } from './jiuyou.ts'

function numericGuildId(unionId: string) {
  const value = Number(unionId)
  return Number.isSafeInteger(value) && value > 0 ? value : 0
}

/**
 * Preserve the cross-guild detail response contract when an activity listing
 * has not yet received a full local cross snapshot. Empty collections mean
 * data was not collected; they never stand in for a real member roster.
 */
export function buildJiuyouGuildFallbackData(
  snapshot: JiuyouGuildSnapshot,
  regionId: number,
  unionId: string,
  region?: RegionRow,
): LocalGuildData {
  const recordedAt = snapshot.capturedAt || snapshot.publishedAt
  const totalPower = snapshot.power || '0'
  return {
    guild: {
      id: numericGuildId(unionId),
      name: snapshot.name || `妖盟 ${unionId}`,
      total_power: totalPower,
      union_id: unionId,
      region_id: regionId,
      region_name: region?.display_name || region?.name || `九幽 ${snapshot.zone} 区`,
      parent_alliance: '',
      parent_color: '',
      flagship: false,
      last_update_at: recordedAt,
      grade_s_num: 0,
      grade_s_max: 0,
      grade_a_num: 0,
      grade_a_max: 0,
      grade_b_num: 0,
      grade_b_max: 0,
      grade_c_num: 0,
      grade_c_max: 0,
      leaders: snapshot.leaderName ? [{
        player_name: snapshot.leaderName,
        power: '',
        player_rank: 1,
      }] : [],
      has_rating: false,
      grades: {},
      is_own_alliance: false,
    },
    members: [],
    departed: [],
    changes: { days: 30, joined: 0, left: 0 },
    history: [{
      total_power: totalPower,
      member_count: 0,
      recorded_at: recordedAt,
    }],
    supreme: null,
    meta: {
      source: 'jiuyou-snapshot',
      createdAt: recordedAt,
      unionCreatedAt: snapshot.capturedAt,
      unionId,
      serverId: null,
      slogan: `${snapshot.eventMonth} 第 ${snapshot.weekIndex} 周 ${snapshot.groupLabel}`.trim(),
      ratingConfigured: false,
      ratingAccountReady: false,
    },
  }
}
