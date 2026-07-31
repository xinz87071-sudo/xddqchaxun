import { api } from './client'
import type {
  AlliancesStats,
  AllianceTopRow,
  DepartedMember,
  GuildDetail,
  LoginResponse,
  MeUser,
  Member,
  MemberChanges,
  MemberHistoryRow,
  PowerHistoryRow,
  RankingBoard,
  RankingResponse,
  SearchResponse,
  SupremePrediction,
} from './types'

export async function login(username: string, password: string) {
  const { data } = await api.post<LoginResponse>('/user/login', { username, password })
  return data
}

export async function logout() {
  try {
    await api.post('/user/logout')
  } catch {
    /* ignore */
  }
}

export async function fetchMe() {
  const { data } = await api.get<{ user: MeUser }>('/user/me')
  return data.user
}

export async function fetchGuild(id: number) {
  const { data } = await api.get<GuildDetail>(`/guild/${id}`)
  return data
}

export async function fetchGuildMembers(id: number) {
  const { data } = await api.get<{ rows: Member[] }>(`/guild/${id}/members`)
  return data.rows
}

export async function fetchDepartedMembers(id: number) {
  const { data } = await api.get<{ rows: DepartedMember[] }>(`/guild/${id}/departed-members`)
  return data.rows
}

export async function fetchMemberChanges(id: number) {
  const { data } = await api.get<MemberChanges>(`/guild/${id}/member-changes`)
  return data
}

export async function fetchPowerHistory(id: number, days = 30) {
  const { data } = await api.get<{ rows: PowerHistoryRow[] }>(`/guild/${id}/power-history`, {
    params: { days },
  })
  return data.rows
}

export async function fetchSupremePrediction(id: number) {
  const { data } = await api.get<SupremePrediction>(`/guild/${id}/supreme-prediction`)
  return data
}

export async function fetchMemberHistory(memberPk: number, days = 30) {
  const { data } = await api.get<{ rows: MemberHistoryRow[] }>(`/guild/member/${memberPk}/history`, {
    params: { days },
  })
  return data.rows
}

export async function fetchRankings(params: {
  board: RankingBoard
  limit?: number
  parent_alliance_id?: number | 'none'
  sort?: string
  trim?: number
}) {
  const { data } = await api.get<RankingResponse>('/rankings', { params })
  return data
}

export async function fetchSearch(q: string, scope = 'all', limit = 30) {
  const { data } = await api.get<SearchResponse>('/search', { params: { q, scope, limit } })
  return data
}

export async function fetchStats() {
  const { data } = await api.get<AlliancesStats>('/alliances/stats')
  return data
}

export async function fetchAllianceTop() {
  const { data } = await api.get<{ rows: AllianceTopRow[] }>('/alliances/top')
  return data.rows
}

/** 导出直链（浏览器带 Cookie/需自行拼 token 场景用 a 标签打开） */
export function exportUrl(guildId: number, granularity: 'self' | 'region32' | 'region64') {
  return `/api/guild/${guildId}/export?granularity=${granularity}`
}

/** 用 Bearer 拉 xlsx 并触发下载 */
export async function downloadExport(
  guildId: number,
  granularity: 'self' | 'region32' | 'region64',
  filename?: string,
) {
  const { data } = await api.get(`/guild/${guildId}/export`, {
    params: { granularity },
    responseType: 'blob',
  })
  const url = URL.createObjectURL(data)
  const a = document.createElement('a')
  a.href = url
  a.download = filename || `guild-${guildId}-${granularity}.xlsx`
  a.click()
  URL.revokeObjectURL(url)
}
