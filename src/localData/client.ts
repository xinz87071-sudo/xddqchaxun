import type {
  CollectionJob,
  AdminDailyUpdateStatus,
  CrossCoverage,
  BulkUpdateStartOptions,
  FullMemberUpdateJob,
  FullUnionUpdateJob,
  LocalGuildData,
  LocalRankingBoard,
  LocalRankingsResponse,
  LocalRankingSort,
  LocalCrossSnapshot,
  LocalCrossTopOutput,
  LocalSearchResponse,
  LocalSearchScope,
  LocalStatus,
  LoginCollectInput,
  PrivateCrossCredential,
  RatingUpdateJob,
  RatingUpdateStartOptions,
  SafeCrossAccount,
} from './types'
import type { MemberHistoryRow, PowerHistoryRow } from '../api/types'
import type { OwnedCrossRegion } from './ownedCrossRegions'
import type { ExportScope } from './exportScope'
import type { RealmFilterKey } from '../utils/realm'

const LOCAL_DATA_CACHE_TTL_MS = 60_000
const ownedCrossRegionsCache = new Map<string, {
  expiresAt: number
  data: OwnedCrossRegionsResponse
}>()

export function clearLocalDataRequestCache() {
  ownedCrossRegionsCache.clear()
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const message =
      data && typeof data === 'object' && 'message' in data
        ? String((data as { message: unknown }).message)
        : `HTTP ${res.status}`
    throw new Error(message)
  }
  return data as T
}

export function isLocalGuildRouteId(value: string | undefined): boolean {
  return value === 'local'
}

export async function fetchLocalStatus() {
  return fetchJson<LocalStatus>('/local-data/status')
}

export async function fetchLocalGuild() {
  const data = await fetchJson<Pick<LocalGuildData, 'guild' | 'meta'>>('/local-data/guild/current')
  return data.guild
}

export async function fetchLocalGuildMembers() {
  const data = await fetchJson<{ rows: LocalGuildData['members']; meta: LocalGuildData['meta'] }>(
    '/local-data/guild/members',
  )
  return data.rows
}

export async function fetchLocalDepartedMembers() {
  const data = await fetchJson<{ rows: LocalGuildData['departed']; meta: LocalGuildData['meta'] }>(
    '/local-data/guild/departed-members',
  )
  return data.rows
}

export async function fetchLocalMemberChanges() {
  return fetchJson<LocalGuildData['changes']>('/local-data/guild/member-changes')
}

export async function fetchLocalPowerHistory() {
  const data = await fetchJson<{ rows: LocalGuildData['history']; meta: LocalGuildData['meta'] }>(
    '/local-data/guild/power-history',
  )
  return data.rows
}

export async function fetchLocalSupremePrediction() {
  return fetchJson<LocalGuildData['supreme']>('/local-data/guild/supreme-prediction')
}

export async function fetchLocalMemberHistory(memberId: number | string) {
  const data = await fetchJson<{ rows: [] }>(`/local-data/guild/member/${memberId}/history`)
  return data.rows
}

export async function fetchLocalCrossTop() {
  return fetchJson<LocalCrossTopOutput>('/local-data/cross/top')
}

export async function fetchLocalCrossSnapshots() {
  const data = await fetchJson<{ rows: LocalCrossSnapshot[] }>('/local-data/cross/snapshots')
  return data.rows
}

export async function fetchLocalRankings(
  options: {
    board?: LocalRankingBoard
    sort?: LocalRankingSort
    trim?: number
    allianceTag?: string
    realm?: RealmFilterKey
  } = {},
  init?: Pick<RequestInit, 'signal'>,
) {
  const params = new URLSearchParams()
  if (options.board) params.set('board', options.board)
  if (options.sort) params.set('sort', options.sort)
  if (options.trim != null) params.set('trim', String(options.trim))
  if (options.allianceTag) params.set('alliance', options.allianceTag)
  if (options.realm && options.realm !== 'all') params.set('realm', options.realm)
  const query = params.toString()
  return fetchJson<LocalRankingsResponse>(`/local-data/rankings${query ? `?${query}` : ''}`, init)
}

export async function fetchLocalSearch(
  query: string,
  scope: LocalSearchScope = 'all',
  limit = 50,
) {
  const params = new URLSearchParams({
    q: query,
    scope,
    limit: String(limit),
  })
  return fetchJson<LocalSearchResponse>(`/local-data/search?${params}`)
}

export interface OwnedCrossRegionsQuery {
  all?: boolean
  query?: string
  minSid?: number | null
  maxSid?: number | null
  offset?: number
  limit?: number
}

export interface OwnedCrossRegionsResponse {
  rows: OwnedCrossRegion[]
  total: number
  offset: number
  limit: number
  mountains: {
    minSid: number
    maxSid: number
    names: string[]
  }
}

export async function fetchOwnedCrossRegions(
  query: OwnedCrossRegionsQuery = {},
  init?: Pick<RequestInit, 'signal'>,
): Promise<OwnedCrossRegionsResponse> {
  const params = new URLSearchParams()
  if (query.all) {
    params.set('all', '1')
  }
  if (query.query?.trim()) params.set('q', query.query.trim())
  if (query.minSid != null) params.set('sid_min', String(query.minSid))
  if (query.maxSid != null) params.set('sid_max', String(query.maxSid))
  if (!query.all) {
    params.set('offset', String(Math.max(0, query.offset ?? 0)))
    params.set('limit', String(Math.min(100, Math.max(1, query.limit ?? 24))))
  }
  const url = `/local-data/cross/regions?${params}`
  const cached = ownedCrossRegionsCache.get(url)
  if (cached && cached.expiresAt > Date.now()) return cached.data

  const data = await fetchJson<OwnedCrossRegionsResponse>(url, init)
  ownedCrossRegionsCache.set(url, {
    expiresAt: Date.now() + LOCAL_DATA_CACHE_TTL_MS,
    data,
  })
  return data
}

export async function fetchOwnedCrossGuild(regionId: number, unionId: number | string) {
  return fetchJson<LocalGuildData>(
    `/local-data/cross/${encodeURIComponent(String(regionId))}/union/${encodeURIComponent(String(unionId))}`,
  )
}

export async function downloadOwnedCrossExport(
  regionId: number,
  unionId: number | string,
  scope: ExportScope,
  filename?: string,
) {
  const url = `/local-data/cross/${encodeURIComponent(String(regionId))}/union/${encodeURIComponent(String(unionId))}/export?scope=${scope}`
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    },
  })
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    const message = data && typeof data === 'object' && 'message' in data
      ? String((data as { message: unknown }).message)
      : `导出失败（HTTP ${res.status}）`
    throw new Error(message)
  }
  const file = await res.blob()
  const objectUrl = URL.createObjectURL(file)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = filename || `cross-${regionId}-${scope}-members.xlsx`
  try {
    anchor.click()
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export async function fetchLocalCrossPowerHistory(
  regionId: number,
  unionId: number | string,
  days = 30,
) {
  const params = new URLSearchParams({ days: String(days) })
  const data = await fetchJson<{ rows: PowerHistoryRow[] }>(
    `/local-data/cross/${encodeURIComponent(String(regionId))}/${encodeURIComponent(String(unionId))}/power-history?${params}`,
  )
  return data.rows
}

export async function fetchLocalCrossMemberHistory(
  regionId: number,
  unionId: number | string,
  memberId: number | string,
  days = 30,
) {
  const params = new URLSearchParams({ days: String(days) })
  const data = await fetchJson<{ rows: MemberHistoryRow[] }>(
    `/local-data/cross/${encodeURIComponent(String(regionId))}/${encodeURIComponent(String(unionId))}/member/${encodeURIComponent(String(memberId))}/history?${params}`,
  )
  return data.rows
}

export async function fetchLocalCrossCoverage() {
  return fetchJson<CrossCoverage>('/local-data/cross/coverage')
}

export async function fetchCrossAccounts() {
  const data = await fetchJson<{ rows: SafeCrossAccount[] }>('/local-admin/cross-accounts')
  return data.rows
}

export async function deleteCrossAccount(id: string) {
  return fetchJson<{ ok: true; rows: SafeCrossAccount[] }>(
    `/local-admin/cross-accounts/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  )
}

export async function fetchAdminDailyUpdateStatus() {
  return fetchJson<AdminDailyUpdateStatus>('/local-admin/daily-update-status')
}

export async function fetchPrivateCrossCredentials() {
  const data = await fetchJson<{ rows: PrivateCrossCredential[] }>('/local-admin/cross-accounts/private')
  return data.rows
}

export async function createCrossAccount(input: Record<string, string>) {
  const data = await fetchJson<{ account: SafeCrossAccount; rows: SafeCrossAccount[] }>(
    '/local-admin/cross-accounts',
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  )
  return data
}

export async function collectCrossAccount(id: string) {
  return fetchJson<{ jobId: string; status: 'running' }>(
    `/local-admin/cross-accounts/${encodeURIComponent(id)}/collect`,
    { method: 'POST' },
  )
}

export async function collectExistingLoginCrossAccount(id: string) {
  return fetchJson<{ jobId: string; status: 'running' }>(
    `/local-admin/cross-accounts/${encodeURIComponent(id)}/collect-existing`,
    { method: 'POST' },
  )
}

export async function refreshLoginMaterialCrossAccount(id: string) {
  return fetchJson<{ jobId: string; status: 'running' }>(
    `/local-admin/cross-accounts/${encodeURIComponent(id)}/refresh-login-material`,
    { method: 'POST' },
  )
}

export async function loginCollectCrossRegion(input: LoginCollectInput) {
  return fetchJson<{
    jobId: string
    accountId: string
    status: 'running'
    account: SafeCrossAccount
    rows: SafeCrossAccount[]
  }>(`/local-admin/cross-regions/${encodeURIComponent(String(input.regionId))}/login-collect`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function manualCollectCrossRegion(input: LoginCollectInput) {
  return fetchJson<{
    jobId: string
    accountId: string
    status: 'running'
    account: SafeCrossAccount
    rows: SafeCrossAccount[]
  }>(`/local-admin/cross-regions/${encodeURIComponent(String(input.regionId))}/manual-collect`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function saveCrossRegionCredential(input: LoginCollectInput) {
  return fetchJson<{
    accountId: string
    status: 'saved'
    account: SafeCrossAccount
    rows: SafeCrossAccount[]
  }>(`/local-admin/cross-regions/${encodeURIComponent(String(input.regionId))}/accounts`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function configureCrossRegionRatingAccount(
  regionId: number,
  unionId: number | string,
  input: { account: string; password: string },
) {
  return fetchJson<{
    ok: true
    status: 'collecting' | 'saved'
    jobId: string | null
    refreshError: string
    account: SafeCrossAccount
  }>(`/local-data/cross/${encodeURIComponent(String(regionId))}/union/${encodeURIComponent(String(unionId))}/rating-account`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function fetchRatingAccountJob(
  regionId: number,
  unionId: number | string,
  jobId: string,
) {
  return fetchJson<CollectionJob>(
    `/local-data/cross/${encodeURIComponent(String(regionId))}/union/${encodeURIComponent(String(unionId))}/rating-account/jobs/${encodeURIComponent(jobId)}`,
  )
}

export async function updateCrossAccountSettings(id: string, input: { topN: number }) {
  return fetchJson<{ ok: true; account: SafeCrossAccount; rows: SafeCrossAccount[] }>(
    `/local-admin/cross-accounts/${encodeURIComponent(id)}/settings`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  )
}

export async function updateCrossRegionSettings(regionId: number, input: { topN: number }) {
  return fetchJson<{ ok: true; rows: SafeCrossAccount[] }>(
    `/local-admin/cross-regions/${encodeURIComponent(String(regionId))}/settings`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  )
}

export async function fetchCollectionJob(jobId: string) {
  return fetchJson<CollectionJob>(`/local-admin/collect/jobs/${encodeURIComponent(jobId)}`)
}

export async function startMonthlyRatingUpdate(options: RatingUpdateStartOptions = {}) {
  const body = options.onlyPendingMonth ? JSON.stringify({ onlyPendingMonth: true }) : undefined
  return fetchJson<{ jobId: string; status: 'running' }>('/local-admin/rating-accounts/monthly-update', {
    method: 'POST',
    body,
  })
}

export async function fetchRatingUpdateJob(jobId: string) {
  return fetchJson<RatingUpdateJob>(`/local-admin/rating-update/jobs/${encodeURIComponent(jobId)}`)
}

export async function startFullUnionUpdate(options: BulkUpdateStartOptions = {}) {
  return fetchJson<{ jobId: string; status: 'running' }>('/local-admin/full-union-pool/update', {
    method: 'POST',
    body: JSON.stringify(options),
  })
}

export async function fetchFullUnionUpdateJob(jobId: string) {
  return fetchJson<FullUnionUpdateJob>(
    `/local-admin/full-union-pool/jobs/${encodeURIComponent(jobId)}`,
  )
}

export async function startFullMemberUpdate(options: BulkUpdateStartOptions = {}) {
  return fetchJson<{ jobId: string; status: 'running' }>('/local-admin/full-member-pool/update', {
    method: 'POST',
    body: JSON.stringify(options),
  })
}

export async function fetchFullMemberUpdateJob(jobId: string) {
  return fetchJson<FullMemberUpdateJob>(
    `/local-admin/full-member-pool/jobs/${encodeURIComponent(jobId)}`,
  )
}

