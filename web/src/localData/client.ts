import type {
  CollectionJob,
  CrossCoverage,
  DailyUpdateStartOptions,
  DailyUpdateJob,
  LocalGuildData,
  LocalCrossSnapshot,
  LocalCrossTopOutput,
  LocalStatus,
  LoginCollectInput,
  PrivateCrossCredential,
  SafeCrossAccount,
} from './types'
import type { MemberHistoryRow, PowerHistoryRow } from '../api/types'
import { getToken } from '../api/client'
import { buildLocalCrossGuildData } from './normalizers'

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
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

export async function fetchLocalMemberHistory(memberId: number) {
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

export async function fetchLocalCrossGuild(regionId: number, unionId: number | string) {
  const snapshots = await fetchLocalCrossSnapshots()
  const snapshot = snapshots.find((row) => row.regionId === regionId)
  const data = snapshot ? buildLocalCrossGuildData(snapshot, unionId) : null
  if (!data) throw new Error('未找到本地跨服妖盟快照')
  return data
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

export async function startDailyUpdateCrossAccounts(options: DailyUpdateStartOptions = {}) {
  const body = options.onlyPendingToday ? JSON.stringify({ onlyPendingToday: true }) : undefined
  return fetchJson<{ jobId: string; status: 'running' }>('/local-admin/cross-accounts/daily-update', {
    method: 'POST',
    body,
  })
}

export async function fetchDailyUpdateJob(jobId: string) {
  return fetchJson<DailyUpdateJob>(`/local-admin/daily-update/jobs/${encodeURIComponent(jobId)}`)
}

