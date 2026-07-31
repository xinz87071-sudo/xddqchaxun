/**
 * 跨服数据 API（前端适配层）
 *
 * 当前策略：
 * - 只读取本地 /local-data/cross/snapshots。
 * - 没有本地快照的跨服不出现在列表，也不会回退到原站。
 * - 妖盟成员在当前跨服详情内联返回，页面不跳转 /guild/:id。
 */

import { fetchLocalCrossSnapshots } from '../localData/client'
import { buildLocalCrossAllianceMembers } from '../localData/normalizers'
import type { LocalCrossSnapshot, LocalCrossTopUnion } from '../localData/types'
import type {
  CrossServer,
  CrossServerAlliance,
  CrossServerDataSource,
} from './crossServerTypes'
import { parseRegionRange } from './parseRegionRange'

function snapshotName(snapshot: LocalCrossSnapshot): string {
  return snapshot.region?.display_name || snapshot.region?.name || `跨服#${snapshot.regionId ?? 0}`
}

function mapSnapshotToCrossServer(snapshot: LocalCrossSnapshot): CrossServer {
  const r = snapshot.region
  const id = snapshot.regionId ?? 0
  const name = snapshotName(snapshot)
  const { from, to, rangeLabel } = parseRegionRange(name)
  return {
    id,
    name,
    from,
    to,
    rangeLabel,
    allianceCount: snapshot.output.topUnions?.length || 0,
    sortOrder: r?.sort_order ?? id,
    meta: {
      bid: r?.bid,
      eid: r?.eid,
      min_sid: r?.min_sid,
      max_sid: r?.max_sid,
      localStatus: 'covered',
      localLatestAt: snapshot.output.createdAt,
      coveredServerCount: snapshot.output.crossServers?.length || 0,
      totalServerCount: r?.bid != null && r?.eid != null && r.eid >= r.bid ? r.eid - r.bid + 1 : undefined,
    },
  }
}

function mapLocalTopUnion(row: LocalCrossTopUnion, snapshot: LocalCrossSnapshot): CrossServerAlliance {
  const id = Number(row.unionId || 0)
  const serverId = row.serverId == null || row.serverId === '' ? null : Number(row.serverId)
  return {
    id,
    name: row.union_name || `妖盟 ${row.unionId || ''}`,
    total_power: row.union_fight_raw || String(row.union_fight_value || ''),
    parent_alliance: null,
    parent_color: null,
    flagship: false,
    rank: row.union_rank ?? null,
    serverId: Number.isFinite(serverId) ? serverId : null,
    serverText: row.server_text || (Number.isFinite(serverId) ? `server ${serverId}` : ''),
    leaderName: row.leaderName || '',
    memberCount: Number(row.amount || 0),
    members: buildLocalCrossAllianceMembers(snapshot.output, row.unionId || id),
    detailPath: `/guild/cross/${snapshot.regionId ?? 0}/${id}`,
  }
}

const defaultSource: CrossServerDataSource = {
  async listCrossServers() {
    const snapshots = await fetchLocalCrossSnapshots()
    return snapshots
      .filter((snapshot) => Number.isFinite(snapshot.regionId))
      .map(mapSnapshotToCrossServer)
      .sort((a, b) => a.sortOrder - b.sortOrder)
  },

  async getCrossServerDetail(id: number) {
    const snapshots = await fetchLocalCrossSnapshots()
    const snapshot = snapshots.find((row) => row.regionId === id)
    if (!snapshot) return null
    const base = mapSnapshotToCrossServer(snapshot)
    const alliances = (snapshot.output.topUnions || []).map((row) => mapLocalTopUnion(row, snapshot))
    return {
      ...base,
      allianceCount: alliances.length,
      alliances,
      snapshotCreatedAt: snapshot.output.createdAt,
      source: 'local',
    }
  },
}

let activeSource: CrossServerDataSource = defaultSource

/** 测试或切换后端时注入 */
export function setCrossServerDataSource(source: CrossServerDataSource) {
  activeSource = source
}

export function getCrossServerDataSource(): CrossServerDataSource {
  return activeSource
}

export function listCrossServers() {
  return activeSource.listCrossServers()
}

export function getCrossServerDetail(id: number) {
  return activeSource.getCrossServerDetail(id)
}
