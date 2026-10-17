/** Activity identifiers are supplied by the API; the UI must not infer them from labels. */
export type GuildOverviewActivityId = string

export interface GuildOverviewActivity {
  id: GuildOverviewActivityId
  name: string
  description: string
}

export interface GuildOverviewActivityTable {
  id: string
  title: string
  columns: string[]
  rows: Array<Array<string | number | null>>
}

export interface GuildOverviewActivitySnapshot {
  activity: GuildOverviewActivityId
  regionId: number
  unionId: string
  queriedAt: string
  roundId: string | null
  roundLabel: string
  tables: GuildOverviewActivityTable[]
  warnings: string[]
}

export interface GuildOverviewJob {
  id: string
  activity: GuildOverviewActivityId
  status: 'running' | 'success' | 'unavailable' | 'error'
  message: string
  createdAt: string
  updatedAt: string
}

export interface GuildOverviewState {
  ok: true
  /** Canonical target (may differ from the requested alias in the URL). */
  target?: { regionId: number; unionId: string; guildName?: string }
  enabled: boolean
  account: {
    configured: boolean
    label?: string
    serverId?: number
  }
  activities: GuildOverviewActivity[]
  snapshots: Record<GuildOverviewActivityId, GuildOverviewActivitySnapshot | null>
  job: GuildOverviewJob | null
}

export interface GuildOverviewJobResponse {
  ok: true
  job: GuildOverviewJob
  snapshot?: GuildOverviewActivitySnapshot
}

export interface AdminGuildOverviewRow {
  regionId: number
  unionId: string
  guildName: string
  enabled: boolean
  accountConfigured: boolean
  updatedAt: string | null
}

export interface AdminGuildOverviewListResponse {
  ok: true
  guilds: AdminGuildOverviewRow[]
}

export interface ManagedGuildOption {
  regionId: number
  unionId: string
  allianceName: string
  regionName: string
  status: 'active' | 'excluded'
}

export class GuildOverviewApiError extends Error {
  readonly status?: number
  readonly code?: string

  constructor(message: string, status?: number, code?: string) {
    super(message)
    this.name = 'GuildOverviewApiError'
    this.status = status
    this.code = code
  }
}

const SAFE_API_ERROR_MESSAGES: Record<string, string> = {
  authentication_required: '请登录后访问妖盟概览。',
  admin_required: '只有管理员可以管理妖盟概览。',
  own_guild_required: '仅该妖盟已绑定会员及管理员可访问概览。',
  invalid_guild_target: '妖盟目标参数无效。',
  invalid_enabled: '请指定是否开通妖盟概览。',
  invalid_activity: '请选择可用的轮换活动。',
  guild_not_found: '未找到该妖盟，请从妖盟详情进入。',
  guild_overview_disabled: '管理员尚未为该妖盟开通概览。',
  collection_busy: '其他采集任务正在执行，请稍后查询，避免账号顶号。',
  query_busy: '查询服务正在处理其他任务，请稍后再试。',
  guild_query_busy: '该妖盟正在查询，暂不能修改或解除账号关联。',
  rate_limited: '查询过于频繁，请稍后再试。',
  guild_disabled: '管理员尚未为该妖盟开通概览。',
  account_required: '请先配置该妖盟的活动查询账号。',
  invalid_account: '账号配置无效，请检查账号和密码。',
  guild_server_unknown: '妖盟原始服号缺失，请先更新该妖盟的数据。',
  invalid_guild_name: '妖盟名称无效，请刷新后重试。',
  service_closed: '妖盟概览服务暂不可用，请稍后重试。',
  storage_failure: '妖盟概览暂不可用，请稍后重试。',
  overview_job_not_found: '未找到该妖盟的查询任务。',
  guild_overview_unavailable: '妖盟概览暂不可用，请稍后重试。',
  overview_snapshot_required: '暂无可导出的成功快照，请先查询该活动。',
  overview_table_not_found: '未找到要导出的活动表，请刷新后重试。',
  overview_export_unavailable: '活动数据导出暂不可用，请稍后重试。',
  method_not_allowed: '该操作暂不可用，请刷新页面后重试。',
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error
    && (error as { name?: unknown }).name === 'AbortError'
}

async function requestJson<T>(
  url: string,
  fixedErrorMessage: string,
  init: RequestInit = {},
): Promise<T> {
  let response: Response
  try {
    const headers = new Headers(init.headers)
    headers.set('Accept', 'application/json')
    if (init.body) headers.set('Content-Type', 'application/json')
    response = await fetch(url, {
      ...init,
      credentials: 'include',
      cache: 'no-store',
      headers,
    })
  } catch (error) {
    if (isAbortError(error)) throw error
    throw new GuildOverviewApiError(fixedErrorMessage)
  }

  if (!response.ok) {
    let code: string | undefined
    try {
      const errorBody = await response.json() as { error?: unknown } | null
      if (errorBody && typeof errorBody.error === 'string') code = errorBody.error
    } catch {
      // Error response bodies are optional; never expose raw body or parser text.
    }
    throw new GuildOverviewApiError(SAFE_API_ERROR_MESSAGES[code || ''] || fixedErrorMessage, response.status, code)
  }

  try {
    return await response.json() as T
  } catch (error) {
    if (isAbortError(error)) throw error
    throw new GuildOverviewApiError(fixedErrorMessage, response.status)
  }
}

function overviewPath(regionId: number, unionId: string): string {
  return `/local-data/cross/${encodeURIComponent(String(regionId))}/union/${encodeURIComponent(unionId)}/overview`
}

export function fetchGuildOverview(
  regionId: number,
  unionId: string,
  signal?: AbortSignal,
) {
  return requestJson<GuildOverviewState>(overviewPath(regionId, unionId), '加载妖盟概览失败', { signal })
}

export function saveGuildOverviewAccount(input: {
  regionId: number
  unionId: string
  username: string
  password: string
  signal?: AbortSignal
}) {
  const { regionId, unionId, signal } = input
  return requestJson<GuildOverviewState>(`${overviewPath(regionId, unionId)}/account`, '保存妖盟概览账号失败', {
    method: 'PUT',
    signal,
    body: JSON.stringify({ username: input.username, password: input.password }),
  })
}

export function removeGuildOverviewAccount(
  regionId: number,
  unionId: string,
  signal?: AbortSignal,
) {
  return requestJson<GuildOverviewState>(`${overviewPath(regionId, unionId)}/account`, '解除本盟账号关联失败', {
    method: 'DELETE',
    signal,
  })
}

export function startGuildOverviewQuery(
  regionId: number,
  unionId: string,
  activity: GuildOverviewActivityId,
  signal?: AbortSignal,
) {
  return requestJson<{ ok: true; job: GuildOverviewJob }>(
    `${overviewPath(regionId, unionId)}/queries`,
    '提交活动查询失败',
    { method: 'POST', signal, body: JSON.stringify({ activity }) },
  )
}

export function fetchGuildOverviewJob(
  regionId: number,
  unionId: string,
  jobId: string,
  signal?: AbortSignal,
) {
  return requestJson<GuildOverviewJobResponse>(
    `${overviewPath(regionId, unionId)}/jobs/${encodeURIComponent(jobId)}`,
    '读取活动查询状态失败',
    { signal },
  )
}

function abortIfRequested(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
}

function headerParameter(header: string, name: string): string | undefined {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|;)\\s*${escapedName}\\s*=\\s*(?:"((?:\\\\.|[^"])*)"|([^;]*))`, 'i').exec(header)
  if (!match) return undefined
  return (match[1] ?? match[2] ?? '').replace(/\\(.)/g, '$1').trim()
}

function safeExportFilename(contentDisposition: string | null): string {
  if (contentDisposition) {
    const encodedName = headerParameter(contentDisposition, 'filename*')
    if (encodedName) {
      const extendedValue = /^([^']*)'[^']*'(.*)$/.exec(encodedName)
      if (extendedValue?.[1].toLowerCase() === 'utf-8') {
        try {
          const decoded = decodeURIComponent(extendedValue[2])
          const safe = normalizeExportFilename(decoded)
          if (safe) return safe
        } catch {
          // Fall back to the regular filename when the extended value is malformed.
        }
      }
    }

    const regularName = headerParameter(contentDisposition, 'filename')
    if (regularName) {
      const safe = normalizeExportFilename(regularName)
      if (safe) return safe
    }
  }
  return 'guild-overview-export.xlsx'
}

function normalizeExportFilename(value: string): string | null {
  const filename = value.trim()
  if (!filename || /[\\/\p{Cc}]/u.test(filename) || filename === '.' || filename === '..') return null
  const safe = filename.replace(/[<>:"|?*]/g, '_')
  return safe && safe !== '.' && safe !== '..' ? safe : null
}

/** Download an XLSX generated from the latest successful snapshot, without starting a game request. */
export async function downloadGuildOverviewExport(input: {
  regionId: number
  unionId: string
  activity: GuildOverviewActivityId
  tableId?: string
  signal?: AbortSignal
}): Promise<void> {
  const { regionId, unionId, activity, tableId, signal } = input
  const basePath = `${overviewPath(regionId, unionId)}/exports/${encodeURIComponent(activity)}`
  const url = tableId === undefined
    ? basePath
    : `${basePath}/tables/${encodeURIComponent(tableId)}`
  let response: Response
  try {
    response = await fetch(url, {
      credentials: 'include',
      cache: 'no-store',
      signal,
      headers: { Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    })
  } catch (error) {
    if (isAbortError(error)) throw error
    throw new GuildOverviewApiError('导出活动数据失败，请稍后重试。')
  }

  abortIfRequested(signal)
  if (!response.ok) {
    let code: string | undefined
    try {
      const errorBody = await response.json() as { error?: unknown } | null
      if (errorBody && typeof errorBody.error === 'string') code = errorBody.error
    } catch {
      // Error response bodies are optional; never expose raw body or parser text.
    }
    abortIfRequested(signal)
    throw new GuildOverviewApiError(
      SAFE_API_ERROR_MESSAGES[code || ''] || '导出活动数据失败，请稍后重试。',
      response.status,
      code,
    )
  }

  let blob: Blob
  try {
    blob = await response.blob()
  } catch (error) {
    if (isAbortError(error)) throw error
    throw new GuildOverviewApiError('导出活动数据失败，请稍后重试。', response.status)
  }
  abortIfRequested(signal)

  const objectUrl = URL.createObjectURL(blob)
  let anchor: HTMLAnchorElement | null = null
  try {
    anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = safeExportFilename(response.headers.get('Content-Disposition'))
    anchor.hidden = true
    document.body.appendChild(anchor)
    anchor.click()
  } finally {
    anchor?.remove()
    URL.revokeObjectURL(objectUrl)
  }
}

export function fetchAdminGuildOverviews(signal?: AbortSignal) {
  return requestJson<AdminGuildOverviewListResponse>(
    '/local-admin/guild-overviews',
    '加载妖盟概览配置失败',
    { signal },
  )
}

export function setAdminGuildOverviewEnabled(
  regionId: number,
  unionId: string,
  enabled: boolean,
  signal?: AbortSignal,
) {
  return requestJson<GuildOverviewState>(
    `/local-admin/guild-overviews/${encodeURIComponent(String(regionId))}/${encodeURIComponent(unionId)}`,
    '更新妖盟概览开关失败',
    { method: 'PUT', signal, body: JSON.stringify({ enabled }) },
  )
}

export function fetchManagedGuildOptions(signal?: AbortSignal) {
  return requestJson<{ rows: ManagedGuildOption[] }>(
    '/api/admin/managed-alliances?status=all',
    '加载妖盟列表失败',
    { signal },
  ).then((result) => result.rows)
}
