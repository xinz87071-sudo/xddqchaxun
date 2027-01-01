import { reportPoints } from './pointsFeedback'
import type { SimulationRoster, SimulationAnalysis } from '../../shared/mergeSimulation'
import type {
  ActiveUpdateJobs,
  CollectionJob,
  AdminDailyUpdateStatus,
  AdminCrossRegionOption,
  CrossCoverage,
  BulkUpdateStartOptions,
  FullMemberUpdateJob,
  FullUnionUpdateJob,
  JiuyouAccountOption,
  JiuyouCapture,
  JiuyouCaptureList,
  JiuyouCaptureJob,
  JiuyouScheduleConfig,
  JiuyouScheduleView,
  JiuyouDiscussionAdminEntry,
  JiuyouDiscussionPage,
  JiuyouDiscussionScope,
  JiuyouHalf,
  JiuyouPredictionPage,
  JiuyouPublicCapture,
  JiuyouPublicPageData,
  LocalGuildData,
  OwnGuildTrendResponse,
  LocalRankingBoard,
  LocalRankingsResponse,
  LocalRankingSort,
  LocalCrossSnapshot,
  LocalCrossTopOutput,
  LocalSearchResponse,
  LocalSearchChunk,
  LocalSearchScope,
  LocalStatus,
  LoginCollectInput,
  ManualRatingBackfillJob,
  ManualRatingBlockBatch,
  ManualRatingBlockBatchStatus,
  ManualRatingBlocksResponse,
  ManualRatingCoverage,
  PrivateCrossCredential,
  RatingUpdateJob,
  RatingUpdateStartOptions,
  SafeCrossAccount,
} from './types'
import type { Member, MemberHistoryRow, PowerHistoryRow } from '../api/types'
import type { GuildSupremeLinesData } from '../../shared/supremeLines'
import type { SupremeDailyRecalculationState } from '../../shared/supremeDailyRecalculation'
import type { MemberSearchFilters } from './memberSearchFilters'
import type { PlayerServer, PlayerServerBatchResult } from './playerServers'
import type { OwnedCrossRegion } from './ownedCrossRegions'
import type { ExportScope } from './exportScope'
import type { RealmFilterKey } from '../utils/realm'
import { readLocalSearchProgress } from './searchProgress'
import type { AdminRatingManagement } from './ratingManagement'
import { MANUAL_GAME_LOGIN_HEADERS, MANUAL_JSON_CAPTCHA_HEADERS } from '../../shared/manualGameLogin'

const LOCAL_DATA_CACHE_TTL_MS = 60_000
const ownedCrossRegionsCache = new Map<string, {
  expiresAt: number
  data?: OwnedCrossRegionsResponse
  pending?: Promise<OwnedCrossRegionsResponse>
}>()
const rankingsCache = new Map<string, {
  expiresAt: number
  data?: LocalRankingsResponse
  pending?: Promise<LocalRankingsResponse>
}>()
const jiuyouPageCache = new Map<string, {
  expiresAt: number
  data?: JiuyouPublicPageData
  pending?: Promise<JiuyouPublicPageData>
}>()

export function clearLocalDataRequestCache() {
  ownedCrossRegionsCache.clear()
  rankingsCache.clear()
  jiuyouPageCache.clear()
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
  if (!init?.signal?.aborted && (!res.ok || data !== null)) reportPoints(res)
  if (!res.ok) {
    const message =
      data && typeof data === 'object' && 'message' in data
        ? String((data as { message: unknown }).message)
        : `HTTP ${res.status}`
    throw Object.assign(new Error(message), { status: res.status })
  }
  return data as T
}

export function newPointsVisit() {
  return `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2).padEnd(12, '0').slice(0, 12)}`
}

type PointsReadOptions = Pick<RequestInit, 'signal'> & { visit?: string; selection?: boolean }

function pointsRead(options?: PointsReadOptions): RequestInit | undefined {
  if (!options) return undefined
  return options.visit
    ? { signal: options.signal, cache: 'no-store', headers: { 'x-wendingtai-visit': options.visit } }
    : { signal: options.signal }
}

function createAbortError() {
  const error = new Error('请求已取消')
  error.name = 'AbortError'
  return error
}

function waitForRequest<T>(request: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return request
  if (signal.aborted) return Promise.reject(createAbortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError())
    signal.addEventListener('abort', onAbort, { once: true })
    request.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

export function isLocalGuildRouteId(value: string | undefined): boolean {
  return value === 'local'
}

export async function fetchLocalStatus() {
  return fetchJson<LocalStatus>('/local-data/status')
}

export async function fetchHomeSummary() {
  return fetchJson<Pick<LocalStatus, 'catalog'>>('/local-data/status?home=1')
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

export interface GuildTrendOptions {
  view?: 'bonus'
  month?: string
  startDate?: string
  endDate?: string
  regionId?: number | string
  unionId?: number | string
  visit?: string
}

export async function fetchGuildTrends(options: GuildTrendOptions = {}) {
  const params = new URLSearchParams()
  if (options.view === 'bonus') params.set('view', options.view)
  if (options.month) params.set('month', options.month)
  if (options.startDate) params.set('startDate', options.startDate)
  if (options.endDate) params.set('endDate', options.endDate)
  if (options.regionId != null) params.set('regionId', String(options.regionId))
  if (options.unionId != null) params.set('unionId', String(options.unionId))
  const suffix = params.toString() ? `?${params}` : ''
  return fetchJson<OwnGuildTrendResponse>(`/local-data/guild/trends${suffix}`, pointsRead(options))
}

/** The server derives a member's guild identity from the authenticated session. */
export async function fetchOwnGuildTrends(options: Pick<GuildTrendOptions, 'month' | 'startDate' | 'endDate'> = {}) {
  return fetchGuildTrends(options)
}

export async function fetchLocalSupremePrediction() {
  return fetchJson<LocalGuildData['supreme']>('/local-data/guild/supreme-prediction')
}

export async function fetchGuildSupremeLines(
  options: { regionId?: number; unionId?: number | string } = {},
) {
  const hasRegionId = options.regionId != null
  const hasUnionId = options.unionId != null
  if (hasRegionId !== hasUnionId) {
    throw new Error('跨服至尊线查询必须同时提供 regionId 和 unionId')
  }
  const params = new URLSearchParams()
  if (hasRegionId && hasUnionId) {
    params.set('regionId', String(options.regionId))
    params.set('unionId', String(options.unionId))
  }
  const query = params.toString()
  return fetchJson<GuildSupremeLinesData>(
    `/local-data/guild/supreme-lines${query ? `?${query}` : ''}`,
  )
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
    attributeMode?: import('./rankingAttributes').RankingAttributeMode
    direction?: 'asc' | 'desc'
    growthDays?: number
    sort?: LocalRankingSort
    trim?: number
    allianceTag?: string
    allianceTags?: readonly string[]
    realm?: RealmFilterKey
    minSid?: number
    maxSid?: number
    preview?: boolean
  } = {},
  init?: PointsReadOptions,
) {
  const params = new URLSearchParams()
  if (options.board) params.set('board', options.board)
  if (options.attributeMode) params.set('attribute', options.attributeMode)
  if (options.direction) params.set('direction', 'desc')
  if (options.growthDays) params.set('days', String(options.growthDays))
  if (options.sort) params.set('sort', options.sort)
  if (options.trim != null) params.set('trim', String(options.trim))
  if (options.allianceTags) {
    for (const key of [...new Set(options.allianceTags)].sort()) params.append('alliance', key)
  } else if (options.allianceTag) params.set('alliance', options.allianceTag)
  if (options.realm && options.realm !== 'all') params.set('realm', options.realm)
  if (options.minSid != null) params.set('min_sid', String(options.minSid))
  if (options.maxSid != null) params.set('max_sid', String(options.maxSid))
  if (options.preview) params.set('preview', '1')
  const query = params.toString()
  const url = `/local-data/rankings${query ? `?${query}` : ''}`
  if (init?.visit) return fetchJson<LocalRankingsResponse>(url, pointsRead(init))
  const now = Date.now()
  const cached = rankingsCache.get(url)
  if (cached?.data && cached.expiresAt > now) {
    return waitForRequest(Promise.resolve(cached.data), init?.signal ?? undefined)
  }
  if (cached?.pending) return waitForRequest(cached.pending, init?.signal ?? undefined)

  // Keep the shared request independent from one page's unmount AbortSignal.
  const pending = fetchJson<LocalRankingsResponse>(url)
    .then((data) => {
      rankingsCache.set(url, { data, expiresAt: Date.now() + LOCAL_DATA_CACHE_TTL_MS })
      return data
    })
    .catch((error: unknown) => {
      if (rankingsCache.get(url)?.pending === pending) rankingsCache.delete(url)
      throw error
  })
  rankingsCache.set(url, { expiresAt: 0, pending })
  return waitForRequest(pending, init?.signal ?? undefined)
}

export async function fetchLocalSearch(
  query: string,
  scope: LocalSearchScope = 'all',
  limit = 50,
  filters?: MemberSearchFilters,
  offset = 0,
  init?: PointsReadOptions,
) {
  const params = new URLSearchParams({
    q: query,
    scope,
    limit: String(limit),
  })
  if (filters) params.set('filters', JSON.stringify(filters))
  if (init?.selection) params.set('selection', '1')
  if (offset) params.set('offset', String(offset))
  return fetchJson<LocalSearchResponse>(`/local-data/search?${params}`, pointsRead(init))
}

export async function fetchLocalSearchProgressive(
  query: string, scope: LocalSearchScope, limit: number, filters: MemberSearchFilters, offset: number,
  onChunk: (chunk: LocalSearchChunk) => void, signal: AbortSignal, visit?: string,
) {
  const params = new URLSearchParams({ q: query, scope, limit: String(limit), filters: JSON.stringify(filters),
    offset: String(offset), stream: '1' })
  const response = await fetch(`/local-data/search?${params}`, {
    credentials: 'include',
    ...(visit ? { cache: 'no-store' as const } : {}),
    headers: { Accept: 'application/x-ndjson', ...(visit ? { 'x-wendingtai-visit': visit } : {}) },
    signal,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    if (!signal.aborted) reportPoints(response)
    throw Object.assign(new Error(body?.message || `HTTP ${response.status}`), { status: response.status })
  }
  if (!response.body || !response.headers.get('content-type')?.includes('application/x-ndjson')) {
    throw new Error('搜索返回格式不正确，请刷新页面后重试')
  }
  await readLocalSearchProgress(response.body, onChunk, signal)
  if (!signal.aborted) reportPoints(response)
}

export function fetchPlayerServerOptions(query: string, selected: number[] = []) {
  return fetchJson<{ servers: PlayerServer[]; selectedServers?: PlayerServer[]; total: number }>(`/local-data/search?options=1&q=${encodeURIComponent(query)}&ids=${selected.slice(0, 200).join(',')}`)
}

export function resolvePlayerServerBatchRequest(text: string) {
  return fetchJson<PlayerServerBatchResult>(`/local-data/search?batch=1&text=${encodeURIComponent(text)}`)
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
  projection?: { builtAt: string; refreshing: boolean; refreshFailed: boolean }
  mergeRegions?: Array<Pick<OwnedCrossRegion, 'size' | 'minSid' | 'maxSid'>>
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
  init?: PointsReadOptions,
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
  if (init?.visit && query.query?.trim()) {
    params.set('search', '1')
    return fetchJson<OwnedCrossRegionsResponse>(`/local-data/cross/regions?${params}`, pointsRead(init))
  }
  const url = `/local-data/cross/regions?${params}`
  const cached = ownedCrossRegionsCache.get(url)
  if (cached?.data && cached.expiresAt > Date.now()) {
    return waitForRequest(Promise.resolve(cached.data), init?.signal ?? undefined)
  }
  if (cached?.pending) return waitForRequest(cached.pending, init?.signal ?? undefined)

  const pending = fetchJson<OwnedCrossRegionsResponse>(url)
    .then((data) => {
      ownedCrossRegionsCache.set(url, {
        expiresAt: Date.now() + (data.projection?.refreshing || data.projection?.refreshFailed
          ? 1500 : LOCAL_DATA_CACHE_TTL_MS),
        data,
      })
      return data
    })
    .catch((error: unknown) => {
      if (ownedCrossRegionsCache.get(url)?.pending === pending) ownedCrossRegionsCache.delete(url)
      throw error
    })
  ownedCrossRegionsCache.set(url, { expiresAt: 0, pending })
  return waitForRequest(pending, init?.signal ?? undefined)
}

export async function fetchOwnedCrossGuild(regionId: number, unionId: number | string, init?: PointsReadOptions) {
  return fetchJson<LocalGuildData>(
    `/local-data/cross/${encodeURIComponent(String(regionId))}/union/${encodeURIComponent(String(unionId))}${init?.selection ? '?selection=1' : ''}`,
    pointsRead(init),
  )
}

export function fetchMergeSimulation(regionId:number, peerId:number, signal:AbortSignal) {
  return fetchJson<SimulationRoster>(`/local-data/cross/merge-simulation?regionId=${regionId}&peerId=${peerId}`,
    {signal, cache:'no-store'})
}

export function analyzeMergeSimulation(regionId:number, peerId:number, version:string, ids:string[], signal:AbortSignal) {
  return fetchJson<SimulationAnalysis>(`/local-data/cross/merge-simulation?regionId=${regionId}&peerId=${peerId}`,
    {...pointsRead({signal,visit:newPointsVisit()}), method:'POST',body:JSON.stringify({version,ids})})
}

export async function fetchPlayerComparison(players: readonly string[], init?: PointsReadOptions) {
  const params = new URLSearchParams()
  for (const player of players) params.append('player', player)
  return fetchJson<{ rows: { member: Member; guildName: string; capturedAt?: string }[] }>(`/local-data/compare?${params}`, pointsRead(init))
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
  init?: PointsReadOptions,
) {
  const params = new URLSearchParams({ days: String(days) })
  const data = await fetchJson<{ rows: PowerHistoryRow[] }>(
    `/local-data/cross/${encodeURIComponent(String(regionId))}/${encodeURIComponent(String(unionId))}/power-history?${params}`,
    pointsRead(init),
  )
  return data.rows
}

export async function fetchLocalCrossMemberHistory(
  regionId: number,
  unionId: number | string,
  memberId: number | string,
  days = 30,
  init?: PointsReadOptions,
  includeAllAttributes = false,
  comparison = false,
) {
  const params = new URLSearchParams({ days: String(days) })
  if (includeAllAttributes) params.set('all', '1')
  if (comparison) params.set('comparison', '1')
  const data = await fetchJson<{ rows: MemberHistoryRow[] }>(
    `/local-data/cross/${encodeURIComponent(String(regionId))}/${encodeURIComponent(String(unionId))}/member/${encodeURIComponent(String(memberId))}/history?${params}`,
    pointsRead(init),
  )
  return data.rows
}

export async function fetchLocalCrossCoverage() {
  return fetchJson<CrossCoverage>('/local-admin/cross/coverage')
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

export async function fetchAdminRatingManagement(refresh = false) {
  return fetchJson<AdminRatingManagement>(
    refresh ? '/local-admin/rating-management?refresh=1' : '/local-admin/rating-management',
  )
}

const supremeDailyRecalculationUrl = '/local-admin/supreme-daily/recalculate'

export async function fetchSupremeDailyRecalculation(signal?: AbortSignal) {
  return fetchJson<SupremeDailyRecalculationState>(supremeDailyRecalculationUrl, { cache: 'no-store', signal })
}

export async function startSupremeDailyRecalculation(signal?: AbortSignal) {
  return fetchJson<SupremeDailyRecalculationState>(supremeDailyRecalculationUrl, {
    method: 'POST', body: JSON.stringify({}), signal,
  })
}

export async function fetchPrivateCrossCredentials(secondaryPassword: string) {
  const data = await fetchJson<{ rows: PrivateCrossCredential[] }>('/local-admin/cross-accounts/private', {
    method: 'POST',
    body: JSON.stringify({ secondaryPassword }),
  })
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

export async function refreshLoginMaterialCrossAccount(id: string, selection?: { serverId: number; selectionJobId: string }, options?: { captchaMode?: 'auto' | 'manual' }) {
  return fetchJson<{ jobId: string; status: 'running' }>(
    `/local-admin/cross-accounts/${encodeURIComponent(id)}/refresh-login-material`,
    { method: 'POST', headers: { ...MANUAL_GAME_LOGIN_HEADERS,
      ...(options?.captchaMode === 'manual' ? MANUAL_JSON_CAPTCHA_HEADERS : {}) },
      ...(selection ? { body: JSON.stringify(selection) } : {}) },
  )
}

/** 仅从当前已登录的 MuMu 获取并校验登录 JSON，不启动跨服数据采集。 */
export async function captureMumuLoginMaterialCrossAccount(id: string) {
  return fetchJson<{ jobId: string; status: 'running' }>(
    `/local-admin/cross-accounts/${encodeURIComponent(id)}/mumu-login-material`,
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

type AccountSaveOptions = { groupName?: string; createOnly?: boolean }

export async function saveCrossRegionCredential(input: LoginCollectInput & AccountSaveOptions) {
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

export async function fetchAdminCrossRegionOptions() {
  return fetchJson<{ rows: AdminCrossRegionOption[]; mountainCatalogMaxSid: number }>('/local-admin/cross-regions/options')
}

export async function saveCatalogCrossRegionCredential(input: AccountSaveOptions & {
  regionId: number
  account: string
  password: string
}) {
  return fetchJson<{
    accountId: string
    status: 'saved'
    account: SafeCrossAccount
    rows: SafeCrossAccount[]
  }>(`/local-admin/cross-regions/${encodeURIComponent(String(input.regionId))}/accounts`, {
    method: 'POST',
    body: JSON.stringify({
      source: 'catalog',
      groupName: input.groupName,
      createOnly: input.createOnly,
      account: input.account,
      password: input.password,
    }),
  })
}

export async function configureCrossRegionRatingAccount(
  regionId: number,
  unionId: number | string,
  input: { account: string; password: string },
) {
  return fetchJson<{
    ok: true
    status: 'saved'
    message: string
    account: SafeCrossAccount
  }>(`/local-data/cross/${encodeURIComponent(String(regionId))}/union/${encodeURIComponent(String(unionId))}/rating-account`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function startRatingAccountCollection(accountId: string) {
  return fetchJson<{ jobId: string; status: 'running' }>(
    `/local-admin/cross-accounts/${encodeURIComponent(accountId)}/rating-collection`,
    { method: 'POST', headers: MANUAL_GAME_LOGIN_HEADERS },
  )
}

export async function setCrossAccountLoginMethod(id: string, loginMethod: 'legacy' | 'ni') {
  return fetchJson<{ ok: true; account: SafeCrossAccount; rows: SafeCrossAccount[] }>(
    `/local-admin/cross-accounts/${encodeURIComponent(id)}/login-method`,
    {
      method: 'POST',
      body: JSON.stringify({ loginMethod }),
    },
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

export async function startCrossAccountManualRatingCollection(
  accountId: string,
  input: { minSid: number; maxSid: number },
) {
  return fetchJson<{
    jobId: string
    status: 'running'
    requestedMinSid: number
    requestedMaxSid: number
  }>(
    `/local-admin/cross-accounts/${encodeURIComponent(accountId)}/manual-rating-collection`,
    { method: 'POST', headers: MANUAL_GAME_LOGIN_HEADERS, body: JSON.stringify(input) },
  )
}

export async function startCrossAccountJiuyouGroupCapture(accountId: string) {
  return fetchJson<{ ok: true; jobId: string; status: 'queued' }>(
    `/local-admin/cross-accounts/${encodeURIComponent(accountId)}/jiuyou-group-captures`,
    { method: 'POST', headers: MANUAL_GAME_LOGIN_HEADERS, body: JSON.stringify({}) },
  )
}

export async function updateCrossAccountManualRatingScope(
  accountId: string,
  input: { minSid: number; maxSid: number },
) {
  return fetchJson<{ ok: true; account: SafeCrossAccount; rows: SafeCrossAccount[] }>(
    `/local-admin/cross-accounts/${encodeURIComponent(accountId)}/manual-rating-scope`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  )
}

export async function clearCrossAccountManualRatingScope(accountId: string) {
  return fetchJson<{ ok: true; account: SafeCrossAccount; rows: SafeCrossAccount[] }>(
    `/local-admin/cross-accounts/${encodeURIComponent(accountId)}/manual-rating-scope`,
    { method: 'DELETE' },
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

/** Bound only progress reads, including body decoding; never restart/cancel a job. */
async function fetchJobProgressJson<T>(url: string): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Reject first: aborting body consumption must not become fetchJson's null fallback.
      reject(new Error('进度查询超时，请稍后重试'))
      controller.abort()
    }, 10_000)
  })
  try {
    return await Promise.race([fetchJson<T>(url, { signal: controller.signal }), deadline])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export async function fetchCollectionJob(jobId: string) {
  return fetchJobProgressJson<CollectionJob>(`/local-admin/collect/jobs/${encodeURIComponent(jobId)}`)
}

export async function startMonthlyRatingUpdate(options: RatingUpdateStartOptions = {}) {
  const body = options.onlyPendingMonth || options.concurrency !== undefined
    ? JSON.stringify({ ...(options.onlyPendingMonth ? { onlyPendingMonth: true } : {}), concurrency: options.concurrency })
    : undefined
  return fetchJson<{ jobId: string; status: 'running'; concurrency?: number }>('/local-admin/rating-accounts/monthly-update', {
    method: 'POST',
    headers: MANUAL_GAME_LOGIN_HEADERS,
    body,
  })
}

export async function fetchRatingUpdateJob(jobId: string) {
  return fetchJson<RatingUpdateJob>(`/local-admin/rating-update/jobs/${encodeURIComponent(jobId)}`)
}

export async function fetchManualRatingCoverage(input?: { minSid: number; maxSid: number }) {
  if (!input) return fetchJson<ManualRatingCoverage>('/local-admin/manual-rating/coverage')
  const params = new URLSearchParams()
  params.set('minSid', String(input.minSid))
  params.set('maxSid', String(input.maxSid))
  return fetchJson<ManualRatingCoverage>(`/local-admin/manual-rating/coverage?${params.toString()}`)
}

export async function startManualRatingBackfill(input: { minSid: number; maxSid: number }) {
  return fetchJson<{ jobId: string; status: 'pending' }>('/local-admin/manual-rating/jobs', {
    method: 'POST',
    headers: MANUAL_GAME_LOGIN_HEADERS,
    body: JSON.stringify(input),
  })
}

export async function fetchManualRatingBackfillJob(jobId: string) {
  return fetchJson<ManualRatingBackfillJob>(
    `/local-admin/manual-rating/jobs/${encodeURIComponent(jobId)}`,
  )
}

export async function fetchManualRatingBlocks() {
  return fetchJson<ManualRatingBlocksResponse>('/local-admin/manual-rating/blocks')
}

export async function startManualRatingBlockBatch(input: { blocks?: number[]; concurrency?: number }) {
  return fetchJson<{
    ok: true
    batchId: string
    status: ManualRatingBlockBatchStatus
    concurrency: number
    blockCount: number
    blockNumbers: number[]
  }>('/local-admin/manual-rating/block-batches', {
    method: 'POST',
    headers: MANUAL_GAME_LOGIN_HEADERS,
    body: JSON.stringify(input),
  })
}

export async function fetchManualRatingBlockBatch(batchId: string) {
  const result = await fetchJson<{ ok: true; batch: ManualRatingBlockBatch }>(
    `/local-admin/manual-rating/block-batches/${encodeURIComponent(batchId)}`,
  )
  return result.batch
}

export async function publishJiuyouForecasts(captureIds: string[]) {
  const response = await fetchJson<{ published: string[]; rejected: string[] }>('/local-admin/jiuyou/group-forecasts', {
    method: 'POST', body: JSON.stringify({ captureIds }),
  })
  jiuyouPageCache.clear()
  return response
}

export async function fetchJiuyouCaptures(options?: {
  scope?: 'week' | 'month'
  eventMonth?: string
  weekIndex?: number
  zone?: number | null
}) {
  if (!options) {
    return fetchJson<JiuyouCaptureList>('/local-admin/jiuyou/captures')
  }
  const params = new URLSearchParams()
  params.set('scope', options.scope ?? 'week')
  if (options.eventMonth) params.set('eventMonth', options.eventMonth)
  if (options.weekIndex != null) params.set('weekIndex', String(options.weekIndex))
  if (options.zone != null) params.set('zone', String(options.zone))
  return fetchJson<JiuyouCaptureList>(`/local-admin/jiuyou/captures?${params.toString()}`)
}

export async function fetchJiuyouAccounts() {
  return fetchJson<{
    rows: JiuyouAccountOption[]
    recentAccountIds: string[]
    // Optional so clients can safely handle older servers that do not yet
    // provide the dedicated configured cross-server pool for batch capture.
    batchRows?: JiuyouAccountOption[]
    // Optional for servers that have not added the existing-login-JSON batch
    // mode yet. The UI must not substitute either of the other account lists.
    existingJsonBatchRows?: JiuyouAccountOption[]
  }>('/local-admin/jiuyou/accounts')
}

export async function fetchJiuyouSchedule(query?: string) {
  const normalized = query?.trim() || ''
  const suffix = normalized ? `?accountQuery=${encodeURIComponent(normalized)}` : ''
  return fetchJson<JiuyouScheduleView>(`/local-admin/jiuyou/schedule${suffix}`)
}

export async function updateJiuyouSchedule(config: JiuyouScheduleConfig) {
  return fetchJson<JiuyouScheduleView>('/local-admin/jiuyou/schedule', {
    method: 'PUT',
    body: JSON.stringify(config),
  })
}

export async function importJiuyouLocalPackage(input: unknown) {
  return fetchJson<{
    ok: true
    status: 'created' | 'duplicate' | 'updated'
    message: string
    capture: JiuyouCapture
    scoreUpdateCount: number
    settledGroupCount: number
  }>('/local-admin/jiuyou/imports', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function startJiuyouCapture(input:
  | { accountId: string }
  | { account: string; password: string }) {
  return fetchJson<{ ok: true; jobId: string; status: 'queued' }>(
    '/local-admin/jiuyou/captures',
    { method: 'POST', headers: MANUAL_GAME_LOGIN_HEADERS, body: JSON.stringify(input) },
  )
}

export async function startJiuyouAllBlocksCapture() {
  return fetchJson<{ ok: true; jobId: string; status: 'queued'; blockCount: number; zoneCount?: number }>(
    '/local-admin/jiuyou/block-captures',
    { method: 'POST', headers: MANUAL_GAME_LOGIN_HEADERS, body: '{}' },
  )
}

export async function startJiuyouFinalBlocksCapture() {
  return fetchJson<{ ok: true; jobId: string; status: 'queued'; blockCount: number; zoneCount?: number }>(
    '/local-admin/jiuyou/final-block-captures',
    { method: 'POST', headers: MANUAL_GAME_LOGIN_HEADERS, body: '{}' },
  )
}

export async function startJiuyouAllGroupCapture(input?: {
  existingLoginJsonOnly?: boolean
  concurrency?: number
  intervalSeconds?: number
}) {
  const body = {
    ...(input?.existingLoginJsonOnly !== undefined ? { existingLoginJsonOnly: input.existingLoginJsonOnly } : {}),
    ...(input?.concurrency !== undefined ? { concurrency: input.concurrency } : {}),
    ...(input?.intervalSeconds !== undefined ? { intervalSeconds: input.intervalSeconds } : {}),
  }
  return fetchJson<{ ok: true; jobId: string; status: 'queued' }>(
    '/local-admin/jiuyou/all-group-captures',
    {
      method: 'POST',
      headers: MANUAL_GAME_LOGIN_HEADERS,
      body: JSON.stringify(body),
    },
  )
}

export async function startJiuyouLocalExport(input:
  | { accountId: string; collectionMode?: 'vpn_chained_socks5' }
  | { account: string; password: string; collectionMode?: 'vpn_chained_socks5' }) {
  return fetchJson<{ ok: true; jobId: string; status: 'queued' }>(
    '/local-admin/jiuyou/local-exports',
    { method: 'POST', headers: MANUAL_GAME_LOGIN_HEADERS, body: JSON.stringify(input) },
  )
}

export async function startJiuyouMumuLocalExport() {
  return fetchJson<{ ok: true; jobId: string; status: 'queued' }>(
    '/local-admin/jiuyou/mumu-exports',
    { method: 'POST', body: '{}' },
  )
}

export async function downloadJiuyouMatchTable(input: {
  eventMonth: string
  weekIndex: number
  zone: number
  scope: 'zone' | JiuyouHalf
}) {
  const res = await fetch('/local-admin/jiuyou/match-tables', {
    method: 'POST',
    credentials: 'include',
    headers: { Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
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
  const disposition = res.headers.get('Content-Disposition') || ''
  const encodedFilename = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  anchor.download = encodedFilename ? decodeURIComponent(encodedFilename) : '九幽对阵表.xlsx'
  try {
    anchor.click()
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export async function downloadJiuyouCaptureJson(captureId: string): Promise<'original' | 'stored'> {
  const res = await fetch(`/local-admin/jiuyou/captures/${encodeURIComponent(captureId)}/export`, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw new Error(typeof data?.message === 'string' ? data.message : `导出失败（HTTP ${res.status}）`)
  }
  const source = res.headers.get('X-Jiuyou-Export-Source')
  if (!res.headers.get('Content-Type')?.toLowerCase().includes('application/json')
    || (source !== 'original' && source !== 'stored')) {
    throw new Error('导出响应不是有效的九幽 JSON，请刷新页面后重试')
  }
  const disposition = res.headers.get('Content-Disposition') || ''
  const encodedFilename = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  let filename = '问鼎台-九幽分组.json'
  try { if (encodedFilename) filename = decodeURIComponent(encodedFilename) } catch { /* Use the safe fallback name. */ }
  const file = await res.blob()
  const objectUrl = URL.createObjectURL(file)
  try {
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = filename
    anchor.click()
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
  return source
}

export async function downloadJiuyouLocalExport(jobId: string) {
  const res = await fetch(`/local-admin/jiuyou/local-exports/${encodeURIComponent(jobId)}`, {
    credentials: 'include',
    headers: { Accept: 'application/json' },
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
  const disposition = res.headers.get('Content-Disposition') || ''
  const encodedFilename = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  const filename = encodedFilename ? decodeURIComponent(encodedFilename) : ''
  anchor.download = filename || '问鼎台-九幽分组.json'
  try {
    anchor.click()
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export async function settleJiuyouCapture(captureId: string, accountId?: string) {
  return fetchJson<{ ok: true; jobId: string; status: 'queued' }>(
    `/local-admin/jiuyou/captures/${encodeURIComponent(captureId)}/settlement`,
    { method: 'POST', headers: MANUAL_GAME_LOGIN_HEADERS, body: JSON.stringify(accountId ? { accountId } : {}) },
  )
}

export async function fetchJiuyouCaptureJob(jobId: string) {
  return fetchJobProgressJson<JiuyouCaptureJob>(
    `/local-admin/jiuyou/jobs/${encodeURIComponent(jobId)}`,
  )
}

export async function updateJiuyouCaptureClassification(
  captureId: string,
  input: { zone: number; half: JiuyouHalf },
) {
  return fetchJson<{ ok: true; capture: JiuyouCapture }>(
    `/local-admin/jiuyou/captures/${encodeURIComponent(captureId)}/classification`,
    { method: 'POST', body: JSON.stringify(input) },
  )
}

export async function updateJiuyouGroupFactions(
  captureId: string,
  input: { gameType: number; groupId: number; factions: Array<{ label: string; unionIds: string[]; neutral: boolean }> },
) {
  return fetchJson<{ ok: true; capture: JiuyouCapture }>(
    `/local-admin/jiuyou/captures/${encodeURIComponent(captureId)}/factions`,
    { method: 'POST', body: JSON.stringify(input) },
  )
}

export async function confirmJiuyouCapture(captureId: string) {
  return fetchJson<{ ok: true; capture: JiuyouCapture }>(
    `/local-admin/jiuyou/captures/${encodeURIComponent(captureId)}/confirm`,
    { method: 'POST' },
  )
}

export async function deleteJiuyouCapture(captureId: string) {
  const result = await fetchJson<{ ok: true; captureId: string }>(
    `/local-admin/jiuyou/captures/${encodeURIComponent(captureId)}`,
    { method: 'DELETE' },
  )
  jiuyouPageCache.clear()
  return result
}

export async function publishJiuyouCapture(captureId: string) {
  return fetchJson<{ ok: true; capture: JiuyouCapture }>(
    `/local-admin/jiuyou/captures/${encodeURIComponent(captureId)}/publish`,
    { method: 'POST' },
  )
}

export async function revokeJiuyouPublication(captureId: string) {
  return fetchJson<{ ok: true; capture: JiuyouCapture }>(
    `/local-admin/jiuyou/captures/${encodeURIComponent(captureId)}/publish/revoke`,
    { method: 'POST' },
  )
}

function jiuyouDiscussionQuery(scope: JiuyouDiscussionScope) {
  const params = new URLSearchParams({
    eventMonth: scope.eventMonth,
    weekIndex: String(scope.weekIndex),
    zone: String(scope.zone),
    half: scope.half,
    groupLabel: scope.groupLabel,
  })
  return params.toString()
}

export async function fetchJiuyouDiscussion(
  scope: JiuyouDiscussionScope,
  init?: Pick<RequestInit, 'signal'>,
) {
  return fetchJson<JiuyouDiscussionPage>(
    `/local-data/jiuyou/discussions?${jiuyouDiscussionQuery(scope)}`,
    init,
  )
}

export async function fetchJiuyouPredictions(
  scope: JiuyouDiscussionScope,
  init?: Pick<RequestInit, 'signal'>,
) {
  return fetchJson<JiuyouPredictionPage>(
    `/local-data/jiuyou/predictions?${jiuyouDiscussionQuery(scope)}`,
    init,
  )
}

export async function setJiuyouPrediction(scope: JiuyouDiscussionScope, factionLabel: string) {
  return fetchJson<JiuyouPredictionPage>('/local-data/jiuyou/predictions', {
    method: 'POST',
    body: JSON.stringify({ ...scope, factionLabel }),
  })
}

export async function clearJiuyouPrediction(scope: JiuyouDiscussionScope) {
  return fetchJson<JiuyouPredictionPage>('/local-data/jiuyou/predictions', {
    method: 'DELETE',
    body: JSON.stringify(scope),
  })
}

export async function createJiuyouDiscussionTopic(
  scope: JiuyouDiscussionScope,
  input: { title?: string; body: string },
) {
  return fetchJson<{ ok: true; discussion: JiuyouDiscussionPage }>('/local-data/jiuyou/discussions/topics', {
    method: 'POST',
    body: JSON.stringify({ ...scope, ...input }),
  })
}

export async function setJiuyouDiscussionTopicLiked(topicId: number, liked: boolean) {
  return fetchJson<{ ok: true; discussion: JiuyouDiscussionPage }>(
    `/local-data/jiuyou/discussions/topics/${topicId}/like`,
    { method: liked ? 'POST' : 'DELETE', body: JSON.stringify({}) },
  )
}

export async function createJiuyouDiscussionReply(
  topicId: number,
  input: { body: string; parentReplyId?: number },
) {
  return fetchJson<{ ok: true; discussion: JiuyouDiscussionPage }>(
    `/local-data/jiuyou/discussions/topics/${topicId}/replies`,
    { method: 'POST', body: JSON.stringify(input) },
  )
}

export async function deleteJiuyouDiscussionEntry(kind: 'topic' | 'reply', id: number) {
  const segment = kind === 'topic' ? 'topics' : 'replies'
  return fetchJson<{ ok: true; discussion: JiuyouDiscussionPage }>(
    `/local-data/jiuyou/discussions/${segment}/${id}`,
    { method: 'DELETE', body: JSON.stringify({}) },
  )
}

export async function fetchAdminJiuyouDiscussionEntries(limit = 80) {
  return fetchJson<{ rows: JiuyouDiscussionAdminEntry[] }>(
    `/local-admin/jiuyou/discussions?limit=${Math.max(1, Math.min(200, Math.trunc(limit)))}`,
  )
}

export async function deleteAdminJiuyouDiscussionEntry(
  kind: 'topic' | 'reply',
  id: number,
  reason: string,
) {
  const segment = kind === 'topic' ? 'topics' : 'replies'
  return fetchJson<{ ok: true }>(`/local-admin/jiuyou/discussions/${segment}/${id}`, {
    method: 'DELETE',
    body: JSON.stringify({ reason }),
  })
}

export async function fetchLocalJiuyouPage(
  options: {
    forecast?: boolean
    zonePower?: boolean
    eventMonth?: string
    weekIndex?: number
    zone?: number
    half?: JiuyouHalf
    group?: string
  } = {},
  init?: PointsReadOptions,
): Promise<JiuyouPublicPageData> {
  const params = new URLSearchParams()
  if (options.eventMonth) params.set('eventMonth', options.eventMonth)
  if (options.weekIndex != null) params.set('weekIndex', String(options.weekIndex))
  if (options.zone != null) params.set('zone', String(options.zone))
  if (options.half) params.set('half', options.half)
  if (options.group) params.set('group', options.group)
  if (options.forecast) params.set('view', 'forecast')
  else if (options.zonePower) params.set('view', 'power')
  const query = params.toString()
  const url = `/local-data/jiuyou${query ? `?${query}` : ''}`
  if (init?.visit) return normalizeJiuyouPublicPage(await fetchJson<JiuyouPublicCapture | Partial<JiuyouPublicPageData> | null>(url, pointsRead(init)))
  const now = Date.now()
  const cached = jiuyouPageCache.get(url)
  if (cached?.data && cached.expiresAt > now) {
    return waitForRequest(Promise.resolve(cached.data), init?.signal ?? undefined)
  }
  if (cached?.pending) return waitForRequest(cached.pending, init?.signal ?? undefined)

  const pending = fetchJson<JiuyouPublicCapture | Partial<JiuyouPublicPageData> | null>(url)
    .then((data) => normalizeJiuyouPublicPage(data))
    .then((data) => {
      if (jiuyouPageCache.get(url)?.pending === pending) {
        jiuyouPageCache.set(url, { data, expiresAt: Date.now() + LOCAL_DATA_CACHE_TTL_MS })
      }
      return data
    })
    .catch((error: unknown) => {
      if (jiuyouPageCache.get(url)?.pending === pending) jiuyouPageCache.delete(url)
      throw error
    })
  jiuyouPageCache.set(url, { expiresAt: 0, pending })
  return waitForRequest(pending, init?.signal ?? undefined)
}

function normalizeJiuyouPublicPage(data: JiuyouPublicCapture | Partial<JiuyouPublicPageData> | null): JiuyouPublicPageData {
  const emptyNavigation = { eventMonth: '', weekIndex: 0, periods: [], rows: [] }
  const emptyMonthly = { eventMonth: '', rows: [] }
  if (!data) return { capture: null, navigation: emptyNavigation, monthly: emptyMonthly }
  if (typeof data === 'object' && 'capture' in data) {
    return {
      capture: data.capture || null,
      ...(data.forecast ? { forecast: data.forecast } : {}),
      ...(data.zonePower ? { zonePower: data.zonePower } : {}),
      navigation: data.navigation || emptyNavigation,
      monthly: data.monthly || emptyMonthly,
    }
  }
  const capture = data as JiuyouPublicCapture
  return {
    capture,
    navigation: {
      eventMonth: capture.eventMonth,
      weekIndex: capture.weekIndex,
      periods: [{ eventMonth: capture.eventMonth, weeks: [capture.weekIndex] }],
      rows: [{
        zone: capture.zone,
        half: capture.half,
        groups: capture.groups.map(({ key, label, tier }) => ({ key, label, tier })),
      }],
    },
    monthly: emptyMonthly,
  }
}

export async function fetchLocalJiuyou(
  options: {
    eventMonth?: string
    weekIndex?: number
    zone?: number
    half?: JiuyouHalf
    group?: string
  } = {},
  init?: Pick<RequestInit, 'signal'>,
): Promise<JiuyouPublicCapture | null> {
  return (await fetchLocalJiuyouPage(options, init)).capture
}

export async function startFullUnionUpdate(options: BulkUpdateStartOptions = {}) {
  return fetchJson<{ jobId: string; status: 'running'; concurrency?: number }>('/local-admin/full-union-pool/update', {
    method: 'POST',
    headers: MANUAL_GAME_LOGIN_HEADERS,
    body: JSON.stringify(options),
  })
}

export async function fetchFullUnionUpdateJob(jobId: string) {
  return fetchJson<FullUnionUpdateJob>(
    `/local-admin/full-union-pool/jobs/${encodeURIComponent(jobId)}`,
  )
}

export async function startFullMemberUpdate(options: BulkUpdateStartOptions = {}) {
  return fetchJson<{ jobId: string; status: 'running'; concurrency?: number }>('/local-admin/full-member-pool/update', {
    method: 'POST',
    headers: MANUAL_GAME_LOGIN_HEADERS,
    body: JSON.stringify(options),
  })
}

export async function fetchFullMemberUpdateJob(jobId: string) {
  return fetchJson<FullMemberUpdateJob>(
    `/local-admin/full-member-pool/jobs/${encodeURIComponent(jobId)}`,
  )
}

export async function fetchActiveFullPoolJobs() {
  return fetchJson<ActiveUpdateJobs>('/local-admin/full-pool/active')
}

export async function stopFullPoolUpdate(kind: 'union' | 'member', jobId: string) {
  return fetchJson<{ jobId: string; status: 'stopping' | 'stopped' }>(
    `/local-admin/full-${kind}-pool/jobs/${encodeURIComponent(jobId)}/stop`, { method: 'POST' },
  )
}

