import { isAxiosError } from 'axios'
import { api } from './client'
import type {
  AlliancesStats,
  AdminPersonalMembershipDetails,
  AdminSiteStats,
  AdminUserListResponse,
  AdminUserStatusFilter,
  AllianceTopRow,
  AllianceMembershipBulkRenewalInput,
  AllianceMembershipBulkRenewalPreview,
  AllianceMembershipHistoryPage,
  AllianceMembershipRow,
  AllianceTagAdminResponse,
  AllianceTagBatchRequest,
  AllianceTagBatchResponse,
  DepartedMember,
  GuildDetail,
  LoginResponse,
  MiniBindingCode,
  MiniBindingStatus,
  MeUser,
  PersonalPointsStatus,
  Member,
  MemberChanges,
  MemberHistoryRow,
  ManagedAllianceAdminResponse,
  PowerHistoryRow,
  RankingBoard,
  RankingResponse,
  RegistrationAlliance,
  RegistrationDiscoveryJob,
  RegistrationRegion,
  RenewAdminPersonalMembershipInput,
  SearchResponse,
  SupremePrediction,
  UserAllianceMembershipHistoryPage,
} from './types'

export async function fetchAdminSiteStats() {
  const { data } = await api.get<AdminSiteStats>('/admin/site-stats')
  return data
}

export async function fetchAdminUsers(input: {
  search?: string
  role?: 'all' | 'admin' | 'member' | 'user'
  baseRole?: 'all' | 'admin' | 'user'
  status?: AdminUserStatusFilter
  page?: number
  pageSize?: number
} = {}) {
  const { data } = await api.get<AdminUserListResponse>('/admin/users', { params: input })
  return data
}

export async function fetchAdminPersonalMembership(userId: number) {
  const { data } = await api.get<AdminPersonalMembershipDetails>(`/admin/users/${userId}/personal-membership`)
  return data
}

export async function renewAdminPersonalMembership(userId: number, input: RenewAdminPersonalMembershipInput) {
  const { data } = await api.post<AdminPersonalMembershipDetails>(`/admin/users/${userId}/personal-membership`, input)
  return data
}

export async function setAdminUserDisabled(userId: number, disabled: boolean) {
  const { data } = await api.post<{
    ok: boolean
    user: AdminUserListResponse['rows'][number]
    revokedSessions: number
  }>(`/admin/users/${userId}/status`, { disabled })
  return data
}

export async function forceLogoutAdminUser(userId: number) {
  const { data } = await api.post<{ ok: boolean; userId: number; revokedSessions: number }>(
    `/admin/users/${userId}/revoke-sessions`,
  )
  return data
}

export async function deleteAdminUser(userId: number) {
  const { data } = await api.delete<{ userId: number; revokedSessions: number }>(`/admin/users/${userId}`)
  return data
}

export async function resetAdminUserPassword(userId: number) {
  const { data } = await api.post<{
    ok: true
    user: AdminUserListResponse['rows'][number]
    revokedSessions: number
    revokedMiniSessions: number
  }>(`/admin/users/${userId}/reset-password`)
  return data
}

export async function clearAdminMiniBindingCooldown(userId: number) {
  const { data } = await api.post<{
    ok: boolean
    cleared: boolean
    user: AdminUserListResponse['rows'][number]
  }>(`/admin/users/${userId}/mini-binding-cooldown`)
  return data
}

export async function login(username: string, password: string) {
  const { data } = await api.post<LoginResponse>('/user/login', { username, password })
  return data
}

export async function register(input: {
  username: string
  password: string
  gameRoleId: string
  gameRoleName: string
  regionId: number
  unionId: string
}) {
  const { data } = await api.post<LoginResponse>('/user/register', input)
  return data
}

export async function fetchRegistrationRegions(query = '') {
  const { data } = await api.get<{ rows: RegistrationRegion[] }>('/registration/regions', {
    params: query ? { q: query } : undefined,
  })
  return data.rows
}

export async function fetchRegistrationAlliances(regionId: number, query = '') {
  const { data } = await api.get<{ rows: RegistrationAlliance[] }>(
    `/registration/regions/${regionId}/alliances`,
    { params: query ? { q: query } : undefined },
  )
  return data.rows
}

export async function startRegistrationDiscovery(unionId: string) {
  const { data } = await api.post<{ jobId: string; status: RegistrationDiscoveryJob['status'] }>(
    '/registration/discovery',
    { unionId },
  )
  return data
}

export async function fetchRegistrationDiscoveryJob(jobId: string) {
  const { data } = await api.get<RegistrationDiscoveryJob>(
    `/registration/discovery/${encodeURIComponent(jobId)}`,
  )
  return data
}

export async function fetchManagedAlliances(query = '', status: 'all' | 'active' | 'excluded' = 'all') {
  const { data } = await api.get<ManagedAllianceAdminResponse>('/admin/managed-alliances', {
    params: { ...(query ? { q: query } : {}), status },
  })
  return data
}

export async function addManagedAlliance(unionId: string) {
  const { data } = await api.post<{
    ok: boolean
    status: 'active' | 'discovering'
    jobId?: string
    alliance?: { allianceName: string }
  }>('/admin/managed-alliances', { unionId })
  return data
}

export async function fetchManagedAllianceDiscovery(jobId: string) {
  const { data } = await api.get<RegistrationDiscoveryJob>(
    `/admin/managed-alliances/discovery/${encodeURIComponent(jobId)}`,
  )
  return data
}

export type ManagedAllianceRefreshJob = Omit<RegistrationDiscoveryJob, 'phase'> & {
  phase: string
  refresh?: {
    unionPowerUpdated: boolean
    membersUpdated: number
    monthlyRatingsUpdated: boolean
    ratedMembers: number
    ratingQuotasUpdated: boolean
  }
}

export async function startManagedAllianceRefresh(unionId: string, regionId: number) {
  try {
    const { data } = await api.post<{ ok: true; status: 'refreshing'; jobId: string }>(
      `/admin/managed-alliances/${encodeURIComponent(unionId)}/refresh`,
      { regionId },
    )
    return data
  } catch (reason) {
    if (isAxiosError<{ message?: unknown }>(reason) && typeof reason.response?.data?.message === 'string') {
      throw new Error(reason.response.data.message, { cause: reason })
    }
    throw reason
  }
}

export async function fetchManagedAllianceRefresh(jobId: string) {
  const { data } = await api.get<ManagedAllianceRefreshJob>(
    `/admin/managed-alliances/refresh/${encodeURIComponent(jobId)}`,
  )
  return data
}

export async function setManagedAllianceStatus(
  unionId: string,
  status: 'active' | 'excluded',
) {
  const { data } = await api.post<{ ok: boolean }>(
    `/admin/managed-alliances/${encodeURIComponent(unionId)}/status`,
    { status },
  )
  return data
}

export async function verifyRegistrationMember(input: {
  gameRoleId: string
  gameRoleName: string
  regionId: number
  unionId: string
}) {
  const { data } = await api.post<{ ok: boolean }>('/registration/member/verify', input)
  return data
}

export async function changePassword(currentPassword: string, newPassword: string) {
  await api.post('/user/password', { currentPassword, newPassword })
}

export async function fetchAllianceMemberships(query = '', regionId?: number) {
  const { data } = await api.get<{ rows: AllianceMembershipRow[] }>('/admin/memberships', {
    params: { ...(query ? { q: query } : {}), ...(regionId ? { region_id: regionId } : {}) },
  })
  return data.rows
}

export async function fetchAllianceMembershipHistory(regionId: number, unionId: string, beforeId: number | null) {
  const { data } = await api.get<AllianceMembershipHistoryPage>('/admin/memberships/history', {
    params: { regionId, unionId, beforeId },
  })
  return data
}

export async function renewAllianceMembership(input: {
  regionId: number
  unionId: string
  kind: 'week' | 'month' | 'custom' | 'custom-days'
  months?: number
  days?: number
}) {
  const { data } = await api.post<{ ok: boolean; expiresAt: string }>('/admin/memberships/renew', input)
  return data
}

export async function reduceAllianceMembership(input: {
  regionId: number
  unionId: string
  days: number
  expectedExpiresAt: string
}) {
  const { data } = await api.post<{ ok: boolean; expiresAt: string }>('/admin/memberships/reduce', input)
  return data
}

export async function previewAllianceMembershipBulkRenewal(input: AllianceMembershipBulkRenewalInput) {
  const { data } = await api.post<AllianceMembershipBulkRenewalPreview>('/admin/memberships/bulk-preview', input)
  return data
}

export async function renewAllianceMembershipsInBulk(input: AllianceMembershipBulkRenewalInput & { previewToken: string }) {
  const { data } = await api.post<{ updated: number }>('/admin/memberships/bulk-renew', input)
  return data
}

export async function fetchAllianceTags(input: {
  query?: string
  tagName?: string
  minSid?: number
  maxSid?: number
} = {}) {
  const { data } = await api.get<AllianceTagAdminResponse>('/admin/alliance-tags', {
    params: {
      ...(input.query ? { q: input.query } : {}),
      ...(input.tagName ? { tag: input.tagName } : {}),
      ...(input.minSid != null ? { sid_min: input.minSid } : {}),
      ...(input.maxSid != null ? { sid_max: input.maxSid } : {}),
    },
  })
  return data
}

export async function batchAllianceTags(input: AllianceTagBatchRequest) {
  const { data } = await api.post<AllianceTagBatchResponse>('/admin/alliance-tags/batch', input)
  return data
}

export async function saveAllianceTag(input: {
  regionId: number
  unionId: string
  tagName: string
  tagColor: string
}) {
  const { data } = await api.post<{ ok: boolean; tag: {
    regionId: number
    unionId: string
    allianceName: string
    tagName: string
    tagColor: string
    updatedAt: string
  } }>('/admin/alliance-tags', input)
  return data.tag
}

export async function clearAllianceTag(regionId: number, unionId: string) {
  const { data } = await api.delete<{ ok: boolean; removed: boolean }>(
    `/admin/alliance-tags/${encodeURIComponent(String(regionId))}/${encodeURIComponent(unionId)}`,
  )
  return data
}

export async function logout() {
  try {
    await api.post('/user/logout')
  } catch {
    /* ignore */
  }
}

export async function fetchPersonalPoints() {
  const { data } = await api.get<{ points: PersonalPointsStatus | null }>('/user/points')
  return data.points
}

export async function fetchMe() {
  const { data } = await api.get<{ user: MeUser }>('/user/me')
  return data.user
}

export async function fetchUserAllianceMembershipHistory(beforeId: number | null, signal?: AbortSignal) {
  const { data } = await api.get<UserAllianceMembershipHistoryPage>('/user/membership-history', {
    params: beforeId === null ? undefined : { beforeId },
    signal,
  })
  return data
}

export async function fetchMiniBindingStatus() {
  const { data } = await api.get<{ ok: boolean } & MiniBindingStatus>('/mini/binding/status')
  return data
}

export async function createMiniBindingCode() {
  const { data } = await api.post<{ ok: boolean } & MiniBindingCode>('/mini/binding/code')
  return data
}

export async function unbindMiniIdentity() {
  const { data } = await api.post<{ ok: boolean; rebindAvailableAt: string }>('/mini/binding/unbind')
  return data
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

export async function fetchMemberHistory(memberPk: number | string, days = 30) {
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

/** 使用同源 HttpOnly Cookie 拉取 xlsx 并触发下载。 */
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
