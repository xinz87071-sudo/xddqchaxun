/**
 * 跨服列表 — 领域模型
 *
 * 术语：
 * - 跨服 ≈ 原站 region（合区段），展示为「起山头+区 → 止山头+区」
 * - 下属妖盟后续由自有接口填充；当前可走占位实现
 */

import type { LocalCrossAllianceMember } from '../localData/types'

/** 山头 + 区内编号，如 鹿蹄 / 9 */
export interface MountainZone {
  mountain: string
  zone: number | null
  /** 原始片段，如「鹿蹄9」 */
  raw: string
}

/** 跨服（一条合区） */
export interface CrossServer {
  id: number
  /** 展示名，多同 region.display_name */
  name: string
  /** 解析后的区段：起 → 止 */
  from: MountainZone
  to: MountainZone
  /** 可读区间文案，如「鹿蹄 9 区 → 朝歌 20 区」 */
  rangeLabel: string
  /** 下属妖盟数量；未知时为 null（接口未接） */
  allianceCount: number | null
  /** 排序权重，越小越靠前 */
  sortOrder: number
  /** 原始区服字段（调试/对接用） */
  meta?: {
    bid?: number
    eid?: number
    min_sid?: number
    max_sid?: number
    localStatus?: 'covered' | 'missing'
    localLatestAt?: string
    coveredServerCount?: number
    totalServerCount?: number
  }
}

/** 跨服下的妖盟摘要（列表用，非完整详情） */
export interface CrossServerAlliance {
  id: number
  name: string
  total_power?: string | null
  parent_alliance?: string | null
  parent_color?: string | null
  flagship?: boolean
  rank?: number | null
  serverId?: number | null
  serverText?: string
  leaderName?: string
  memberCount?: number
  members?: LocalCrossAllianceMember[]
  detailPath?: string
  /** 是否本盟等，可选 */
  is_own_alliance?: boolean
}

export interface CrossServerDetail extends CrossServer {
  alliances: CrossServerAlliance[]
  snapshotCreatedAt?: string
  /** 数据来源标记，便于 UI 提示 */
  source: 'live' | 'stub' | 'partial' | 'local'
}

/**
 * 跨服数据源接口 — 后续换自有后端时只改实现，页面不动
 */
export interface CrossServerDataSource {
  /** 全部跨服列表（可无下属明细） */
  listCrossServers(): Promise<CrossServer[]>
  /** 单个跨服 + 下属妖盟 */
  getCrossServerDetail(id: number): Promise<CrossServerDetail | null>
}
