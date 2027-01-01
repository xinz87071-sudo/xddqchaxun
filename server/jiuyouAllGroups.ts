import { sanitizeLoginDiagnostics } from '../src/localData/loginDiagnostics.js'
import {
  buildJiuyouAccountOptions,
  type JiuyouAccountOption,
  type JiuyouAccountRegion,
  type JiuyouAccountUsage,
  type JiuyouPrivateAccountRow,
  type JiuyouRuntimeAccountRow,
} from './jiuyou.ts'
import { sanitizeJiuyouSettlementSummary } from './jiuyouSettlement.ts'
import { safeJiuyouExportRelativePath } from './jiuyouExportFiles.ts'
import { JIUYOU_ZONE_COUNT } from '../shared/jiuyouMapping.ts'

export interface JiuyouAllGroupsPlanItem {
  scopeKey?: string
  index: number
  accountId: string
  label: string
  status: 'queued' | 'skipped'
  reasonCode?: string
  message?: string
}

export interface JiuyouCapturedScope {
  zone: number
  half: 'upper' | 'lower' | 'final'
}


export interface JiuyouBlockCaptureAccount {
  block: number
  accountId: string
  label: string
}

/**
 * Resolve how many two-war-zone blocks the weekly all-block capture button
 * should cover. New months can start with fewer open warzones than the legacy
 * 16-zone layout (2027-01 opens 12 zones => 6 blocks), so follow the newest
 * month's highest captured zone and keep the legacy count as fallback.
 */
export function resolveJiuyouBlockCapturePlan(
  captures: ReadonlyArray<{ eventMonth?: unknown; zone?: unknown; half?: unknown }>,
  fallbackZoneCount = JIUYOU_ZONE_COUNT,
): { blockCount: number; zoneCount: number } {
  const monthOf = (value: unknown) => typeof value === 'string' ? value.trim() : ''
  let latestMonth = ''
  for (const capture of captures) {
    const month = monthOf(capture.eventMonth)
    if (!/^\d{4}-\d{2}$/.test(month)) continue
    if (String(capture.half || '') === 'final') continue
    if (month > latestMonth) latestMonth = month
  }
  let maxZone = 0
  if (latestMonth) {
    for (const capture of captures) {
      if (monthOf(capture.eventMonth) !== latestMonth) continue
      if (String(capture.half || '') === 'final') continue
      const zone = Number(capture.zone)
      if (Number.isInteger(zone) && zone >= 1 && zone <= JIUYOU_ZONE_COUNT && zone > maxZone) maxZone = zone
    }
  }
  const rawZones = maxZone > 0 ? maxZone : Math.min(fallbackZoneCount, 16)
  const zoneCount = Math.min(16, Math.max(2, rawZones + (rawZones % 2)))
  return { blockCount: Math.max(1, Math.ceil(zoneCount / 2)), zoneCount }
}

/**
 * Select one ready account for each two-war-zone block from the latest
 * captures. Existing login JSON materials only; missing blocks are returned
 * so the caller can reject an incomplete all-block batch instead of guessing.
 */
export function selectJiuyouBlockCaptureAccounts(
  captures: ReadonlyArray<{ createdAt?: string | null; zone?: unknown; half?: unknown; accountId?: unknown }>,
  options: ReadonlyArray<JiuyouAccountOption & { status?: string }>,
  blockCount = 8,
  loginKeys: ReadonlyMap<string, string> = new Map(),
): { accounts: JiuyouBlockCaptureAccount[]; missingBlocks: number[] } {
  const ready = new Map<string, JiuyouAccountOption & { status?: string }>()
  for (const option of options) {
    if (option.accountId && option.ready) ready.set(option.accountId, option)
  }
  const candidates = new Map<number, JiuyouBlockCaptureAccount[]>()
  const ordered = [...captures].sort((left, right) => (
    String(right.createdAt || '').localeCompare(String(left.createdAt || ''))
  ))
  for (const capture of ordered) {
    const zone = Number(capture.zone)
    const half = String(capture.half || '')
    const accountId = String(capture.accountId || '').trim()
    if (!Number.isInteger(zone) || zone < 1 || zone > 16 || half === 'final' || !accountId) continue
    const block = Math.floor((zone - 1) / 2) + 1
    if (block < 1 || block > blockCount) continue
    const option = ready.get(accountId)
    if (!option) continue
    const list = candidates.get(block) || []
    if (list.some(row => row.accountId === accountId)) continue
    list.push({ block, accountId, label: option.crossServerName || option.label || accountId })
    candidates.set(block, list)
  }
  const loginKeyOf = (accountId: string) => loginKeys.get(accountId) || `account:${accountId}`
  const selected = new Map<number, { row: JiuyouBlockCaptureAccount; loginKey: string }>()
  const missingBlocks: number[] = []
  for (let block = 1; block <= blockCount; block += 1) {
    if (!(candidates.get(block) || []).length) missingBlocks.push(block)
  }
  // Assign the most constrained blocks first (those whose candidates share
  // the fewest distinct login identities) so their accounts are reserved;
  // less constrained blocks then prefer an unused login identity when one
  // exists, maximizing how many blocks can run concurrently.
  const blockOrder = [...candidates.keys()].sort((left, right) => {
    const distinct = (block: number) => new Set(
      (candidates.get(block) || []).map(row => loginKeyOf(row.accountId)),
    ).size
    return distinct(left) - distinct(right) || left - right
  })
  const usedLoginKeys = new Set<string>()
  const usedAccounts = new Set<string>()
  for (const block of blockOrder) {
    const rows = (candidates.get(block) || []).filter(row => !usedAccounts.has(row.accountId))
    if (!rows.length) {
      missingBlocks.push(block)
      continue
    }
    const preferred = rows.find(row => !usedLoginKeys.has(loginKeyOf(row.accountId))) || rows[0]
    usedAccounts.add(preferred.accountId)
    usedLoginKeys.add(loginKeyOf(preferred.accountId))
    selected.set(block, { row: preferred, loginKey: loginKeyOf(preferred.accountId) })
  }
  const accounts: JiuyouBlockCaptureAccount[] = []
  for (let block = 1; block <= blockCount; block += 1) {
    const row = selected.get(block)
    if (row) accounts.push(row.row)
  }
  return { accounts, missingBlocks: [...new Set(missingBlocks)].sort((left, right) => left - right) }
}

const skipMessages: Record<string, string> = {
  missing_account: '未配置游戏账号，已跳过',
  missing_password: '未配置游戏密码，已跳过',
  missing_region: '跨服归属未确认，已跳过',
  missing_server_range: '服号范围未确认，已跳过',
  duplicate_config: '账号配置重复，已跳过',
  disabled: '账号已停用，已跳过',
  missing_private_config: '未配置采集登录信息，已跳过',
  missing_login_material: '没有可用登录 JSON，已跳过',
  invalid_login_material: '登录 JSON 不可用，已跳过',
  login_material_account_mismatch: '登录 JSON 与账号配置不匹配，已跳过',
  login_material_outside_root: '登录 JSON 路径无效，已跳过',
}

type JiuyouPoolAccountOption = JiuyouAccountOption & { status: string }

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim()
}

function rowValue(row: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (row[key] != null) return row[key]
  }
  return undefined
}

function integer(value: unknown): number | null {
  const candidate = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() ? Number(value.trim()) : NaN
  return Number.isSafeInteger(candidate) ? candidate : null
}

function gameServerRange(startValue: unknown, endValue: unknown): { start: number; end: number } | null {
  const start = integer(startValue)
  const end = integer(endValue)
  return start != null && end != null
    && start >= 100_000 && start <= 9_999_999
    && end >= 100_000 && end <= 9_999_999
    && end >= start
    ? { start, end }
    : null
}

function gameServerRangeText(value: unknown): { start: number; end: number } | null {
  const match = text(value).match(/(\d{6,7})\s*[-–]\s*(\d{6,7})/)
  return match ? gameServerRange(match[1], match[2]) : null
}

/** Mirrors refresh_login_material_from_credentials.account_server_range(). */
function accountServerRange(
  runtime: Record<string, unknown>,
  credential?: Record<string, unknown>,
): { start: number; end: number } | null {
  for (const [startKey, endKey] of [
    ['serverStart', 'serverEnd'],
    ['bid', 'eid'],
    ['min_sid', 'max_sid'],
  ]) {
    const range = gameServerRange(runtime[startKey], runtime[endKey])
    if (range) return range
  }
  // Python chooses the first non-empty text before parsing it: a non-empty,
  // malformed runtime.serverRange blocks credential.server_range fallback.
  const selectedRange = text(runtime.serverRange) || text(credential?.server_range)
  return gameServerRangeText(selectedRange)
}

function accountId(row: Record<string, unknown>, ...keys: string[]): string {
  return text(rowValue(row, ...keys))
}

/**
 * Build the batch catalog from the configured runtime pool only. Credential
 * rows join by exact non-empty account_id; region-based legacy aliases are not
 * safe for a batch. Runtime routing is authoritative, while credentials may
 * supply only the final server_range fallback accepted by the Python helper.
 */
export function buildJiuyouPoolAccountOptions(
  privateRows: JiuyouPrivateAccountRow[],
  runtimeAccounts: JiuyouRuntimeAccountRow[] = [],
  regions: JiuyouAccountRegion[] = [],
  captureUsage: JiuyouAccountUsage[] = [],
): JiuyouPoolAccountOption[] {
  const runtimeById = new Map<string, JiuyouRuntimeAccountRow>()
  const runtimeCountById = new Map<string, number>()
  for (const runtimeAccount of runtimeAccounts) {
    const runtime = record(runtimeAccount)
    const id = accountId(runtime, 'id', 'accountId', 'account_id')
    if (!id) continue
    runtimeCountById.set(id, (runtimeCountById.get(id) || 0) + 1)
    if (!runtimeById.has(id)) runtimeById.set(id, runtimeAccount)
  }
  if (!runtimeById.size) return []

  const credentialsById = new Map<string, JiuyouPrivateAccountRow[]>()
  for (const privateRow of privateRows) {
    const id = accountId(record(privateRow), 'accountId', 'account_id')
    if (!id) continue
    const matching = credentialsById.get(id)
    if (matching) matching.push(privateRow)
    else credentialsById.set(id, [privateRow])
  }
  const poolPrivateRows = [...runtimeById.keys()].flatMap((id) => credentialsById.get(id) || [])
  const privateOptions = buildJiuyouAccountOptions(poolPrivateRows, [], [], captureUsage)
  const optionById = new Map(privateOptions.map((option) => [option.accountId, option]))

  const regionsById = new Map<number, JiuyouAccountRegion>()
  for (const region of regions) {
    const id = integer(region.id)
    if (id != null && !regionsById.has(id)) regionsById.set(id, region)
  }

  return [...runtimeById].map(([id, runtimeAccount]) => {
    const runtime = record(runtimeAccount)
    const matchingCredentials = credentialsById.get(id) || []
    const credential = matchingCredentials.length === 1 ? record(matchingCredentials[0]) : undefined
    const privateOption = optionById.get(id)
    const regionId = integer(rowValue(runtime, 'regionId', 'region_id'))
    const region = regionId != null ? regionsById.get(regionId) : undefined
    const runtimeName = text(rowValue(runtime, 'crossServerName', 'cross_server_name'))
    const credentialName = text(credential ? rowValue(credential, 'crossServerName', 'cross_server_name') : undefined)
    const crossServerName = runtimeName
      || text(region?.display_name)
      || text(region?.displayName)
      || text(region?.name)
      || credentialName
      || (regionId != null && regionId > 0 ? `跨服 ${regionId}` : '未知跨服')
    const runtimeDisabled = text(rowValue(runtime, 'tokenStatus', 'token_status')).toLowerCase() === 'disabled'
    const credentialDisabled = matchingCredentials.some((row) => (
      text(rowValue(record(row), 'tokenStatus', 'token_status')).toLowerCase() === 'disabled'
    ))
    const regionIsValid = regionId != null && regionId > 0 && Boolean(region)
    const hasRange = Boolean(accountServerRange(runtime, credential))
    const regionRecord = record(region)
    const rawMinSid = integer(rowValue(regionRecord, 'min_sid', 'minSid'))
    const minSid = rawMinSid != null && rawMinSid >= 1 ? rawMinSid : null
    const serverStart = accountServerRange(runtime, credential)?.start
      ?? gameServerRange(regionRecord.bid, regionRecord.eid)?.start
      ?? null
    let status = 'ready'
    if ((runtimeCountById.get(id) || 0) > 1 || matchingCredentials.length > 1) status = 'duplicate_config'
    else if (runtimeDisabled || credentialDisabled) status = 'disabled'
    else if (!credential) status = 'missing_private_config'
    else if (!text(rowValue(credential, 'account'))) status = 'missing_account'
    else if (!text(rowValue(credential, 'password'))) status = 'missing_password'
    else if (!regionIsValid) status = 'missing_region'
    else if (!hasRange) status = 'missing_server_range'

    const maskedAccount = matchingCredentials.length === 1 ? privateOption?.maskedAccount || '' : ''
    const lastVerifiedAt = text(rowValue(runtime, 'lastVerifiedAt', 'last_verified_at'))
      || (credential ? text(rowValue(credential, 'lastVerifiedAt', 'last_verified_at')) : '')
      || (matchingCredentials.length === 1 ? privateOption?.lastVerifiedAt : null)
      || null
    return {
      accountId: id,
      regionId: regionId != null && regionId > 0 ? regionId : null,
      minSid,
      serverStart,
      crossServerName,
      maskedAccount,
      label: crossServerName,
      ready: status === 'ready',
      status,
      lastVerifiedAt,
      captureCount: privateOption?.captureCount || 0,
      lastCaptureAt: privateOption?.lastCaptureAt || null,
    }
  })
}

/** Plan exactly the caller's configured-pool snapshot; never add other catalogs. */
export function buildJiuyouAllGroupsPlan(
  options: Array<JiuyouAccountOption & { status?: string }>,
  loginMode: 'refresh_credentials' | 'existing_json' = 'refresh_credentials',
) {
  if (loginMode !== 'refresh_credentials' && loginMode !== 'existing_json') {
    throw new Error('Invalid Jiuyou login mode')
  }
  const accounts: JiuyouAllGroupsPlanItem[] = []
  const ids = new Set<string>()
  for (const option of options) {
    if (!option.accountId || ids.has(option.accountId)) continue
    ids.add(option.accountId)
    const reasonCode = option.ready ? undefined : option.status || 'unavailable'
    accounts.push({
      index: accounts.length + 1,
      accountId: option.accountId,
      label: option.crossServerName || option.label || `账号 ${accounts.length + 1}`,
      status: option.ready ? 'queued' : 'skipped',
      ...(reasonCode ? { reasonCode, message: skipMessages[reasonCode] || '账号配置暂不可用，已跳过' } : {}),
    })
  }
  return {
    version: 1 as const,
    ...(loginMode === 'existing_json' ? { loginMode } : {}),
    accounts,
  }
}

const publicJobFields = [
  'id', 'type', 'status', 'createdAt', 'finishedAt', 'message', 'progress',
  'accountTotal', 'accountCompleted', 'accountSuccess', 'accountFailed', 'accountSkipped',
  'activeAccountCount',
  'scopeMode', 'blockMode', 'finalBlockMode',
  'groupCount', 'addedGroupCount', 'duplicateGroupCount', 'partial', 'requiresAdminAttention',
  'failureCode', 'failureStage', 'failureType',
] as const
const publicItemFields = ['index', 'label', 'status', 'groupCount', 'message', 'failureCode'] as const
const publicItemBooleanFields = ['sessionRefreshAttempted', 'sessionRefreshRecovered', 'partial'] as const
const publicCollectionCountFields = ['powerCollectedCount', 'powerMissingCount', 'missingRankCount',
  'warningCount', 'scoreUpdateCount', 'updatedCount', 'settledGroupCount'] as const

function safeCollectionCounts(value: Record<string, unknown>) {
  const result: Record<string, number> = {}
  for (const key of publicCollectionCountFields) {
    const number = value[key]
    if (typeof number === 'number' && Number.isSafeInteger(number) && number >= 0) result[key] = number
  }
  return result
}
const publicOriginalWsFailureReasons = new Set(['login_no_response', 'session_expired'])
const MAX_JIUYOU_ZONE = JIUYOU_ZONE_COUNT
const MAX_CAPTURED_SCOPES = MAX_JIUYOU_ZONE * 3
const MAX_CAPTURED_SCOPE_INPUT = MAX_CAPTURED_SCOPES * 2
const JIUYOU_HALF_ORDER: Record<JiuyouCapturedScope['half'], number> = { upper: 0, lower: 1, final: 2 }

/** Project only bounded, legal zone/half pairs; collector extras are never serialized. */
export function sanitizeJiuyouCapturedScopes(value: unknown): JiuyouCapturedScope[] {
  if (!Array.isArray(value)) return []
  const scopes = new Map<string, JiuyouCapturedScope>()
  for (const raw of value.slice(0, MAX_CAPTURED_SCOPE_INPUT)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const row = raw as Record<string, unknown>
    const zone = row.zone
    const half = row.half
    if (typeof zone !== 'number' || !Number.isSafeInteger(zone) || zone < 1 || zone > MAX_JIUYOU_ZONE) continue
    if (half !== 'upper' && half !== 'lower' && half !== 'final') continue
    const key = `${zone}:${half}`
    if (!scopes.has(key)) scopes.set(key, { zone, half })
    if (scopes.size >= MAX_CAPTURED_SCOPES) break
  }
  return [...scopes.values()].sort((left, right) => (
    left.zone - right.zone || JIUYOU_HALF_ORDER[left.half] - JIUYOU_HALF_ORDER[right.half]
  ))
}

/** Never serialize a plan, account IDs, credentials or arbitrary collector fields. */
export function sanitizeJiuyouAllGroupsJob(job: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const key of publicJobFields) {
    const value = job[key]
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) result[key] = value
  }
  Object.assign(result, safeCollectionCounts(job), sanitizeJiuyouSettlementSummary(job))
  if (typeof job.concurrency === 'number' && Number.isInteger(job.concurrency)
    && job.concurrency >= 1 && job.concurrency <= (job.scopeMode === true ? 297 : 16)) result.concurrency = job.concurrency
  if (typeof job.intervalSeconds === 'number' && Number.isFinite(job.intervalSeconds)
    && job.intervalSeconds >= 0 && job.intervalSeconds <= 300) result.intervalSeconds = job.intervalSeconds
  const accounts = Array.isArray(job.accounts) ? job.accounts.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const row: Record<string, unknown> = {}
    const itemRecord = item as Record<string, unknown>
    if (typeof itemRecord.scopeKey === 'string' && /^[1-9]\d?:(upper|lower|final)$/.test(itemRecord.scopeKey)) row.scopeKey = itemRecord.scopeKey
    if (typeof itemRecord.progress === 'number' && Number.isFinite(itemRecord.progress)) row.progress = Math.min(100, Math.max(0, itemRecord.progress))
    const relative = safeJiuyouExportRelativePath(itemRecord.exportRelativePath)
    if (relative) {
      row.exportRelativePath = relative
      const filename = relative.split('/')[2]
      row.exportFileName = filename.replace(/-[0-9a-f-]{36}\.json$/i, '.json')
    }
    for (const key of publicItemFields) {
      const value = (item as Record<string, unknown>)[key]
      if (['string', 'number'].includes(typeof value)) row[key] = value
    }
    for (const key of publicItemBooleanFields) {
      const value = (item as Record<string, unknown>)[key]
      if (typeof value === 'boolean') row[key] = value
    }
    Object.assign(row, safeCollectionCounts(item as Record<string, unknown>))
    const diagnostics = sanitizeLoginDiagnostics((item as Record<string, unknown>).loginDiagnostics)
    if (diagnostics) row.loginDiagnostics = diagnostics
    const state = (item as Record<string, unknown>).settlementState
    if (state === 'settled' || state === 'partial' || state === 'unsettled') row.settlementState = state
    const originalWSFailureReason = (item as Record<string, unknown>).originalWSFailureReason
    if (typeof originalWSFailureReason === 'string' && publicOriginalWsFailureReasons.has(originalWSFailureReason)) {
      row.originalWSFailureReason = originalWSFailureReason
    }
    if (row.status === 'success' || row.status === 'duplicate') {
      const capturedScopes = sanitizeJiuyouCapturedScopes((item as Record<string, unknown>).capturedScopes)
      if (capturedScopes.length) row.capturedScopes = capturedScopes
    }
    return [row]
  }) : []
  result.accounts = accounts
  // Every row has already been bounded and sanitized. Deduplicate before the
  // final projection so a large repeated prefix cannot hide a later account's
  // distinct scope behind the raw-input scan limit.
  const uniqueScopes = new Map<string, JiuyouCapturedScope>()
  for (const row of accounts) {
    if (row.status !== 'success' && row.status !== 'duplicate') continue
    const scopes = Array.isArray(row.capturedScopes) ? row.capturedScopes as JiuyouCapturedScope[] : []
    for (const scope of scopes) uniqueScopes.set(`${scope.zone}:${scope.half}`, scope)
  }
  const capturedScopes = sanitizeJiuyouCapturedScopes([...uniqueScopes.values()])
  if (capturedScopes.length) result.capturedScopes = capturedScopes
  return result
}

export function failInterruptedJiuyouAllGroupsJob(job: Record<string, unknown>, finishedAt: string) {
  if (job.status === 'success' || job.status === 'failed' || job.status === 'duplicate') return null
  const accounts = (Array.isArray(job.accounts) ? job.accounts : []).filter((item): item is Record<string, unknown> => (
    Boolean(item) && typeof item === 'object' && !Array.isArray(item)
  )).map((item) => (
    item.status === 'queued' || item.status === 'running'
      ? { ...item, status: 'skipped', message: '任务中断，未完成采集', failureCode: 'collector_interrupted' }
      : item
  ))
  return {
    ...job,
    accounts,
    accountCompleted: accounts.length,
    accountSkipped: accounts.filter(row => row.status === 'skipped').length,
    activeAccountCount: 0,
    status: 'failed',
    finishedAt,
    message: '全部账号分组任务已中断，已获取的分组保留，请检查后重试',
    failureCode: 'collector_interrupted',
    partial: true,
    requiresAdminAttention: true,
    progress: 100,
  }
}
