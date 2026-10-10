export interface JiuyouSettlementAccountOption {
  accountId?: unknown
  ready?: unknown
  status?: unknown
}

export interface JiuyouSettlementSelectionInput {
  body: unknown
  captureAccountId?: unknown
  settlementAccountIds?: unknown
  poolAccountOptions: JiuyouSettlementAccountOption[]
  legacyAccountOptions: JiuyouSettlementAccountOption[]
}

export type JiuyouSettlementAccountSelection =
  | { ok: true; accountId: string; source: 'pool' | 'legacy' }
  | { ok: false; status: 400 | 409; error: string; message: string }

const SAFE_SETTLEMENT_WARNING_CODES = new Set([
  'partial_final_rank',
  'final_rank_missing',
  'invalid_final_rank',
  'missing_baseline',
  'identity_conflict',
  'incomplete_result_data',
  'no_valid_score_delta',
  'incomplete_result',
  'missing_result_data',
])

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizedId(value: unknown): string {
  const id = text(value)
  const hasControl = [...id].some((character) => {
    const code = character.codePointAt(0) || 0
    return code <= 31 || (code >= 127 && code <= 159)
  })
  return id && id.length <= 128 && !hasControl ? id : ''
}

function invalidRequest(): JiuyouSettlementAccountSelection {
  return {
    ok: false,
    status: 400,
    error: 'invalid_jiuyou_settlement_request',
    message: '九幽结算请求无效，只能选择已配置的结算账号',
  }
}

function unavailableAccount(): JiuyouSettlementAccountSelection {
  return {
    ok: false,
    status: 409,
    error: 'jiuyou_settlement_account_unavailable',
    message: '关联的九幽结算账号暂不可用，请选择一个已就绪的跨服账号',
  }
}

function noAssociatedAccount(): JiuyouSettlementAccountSelection {
  return {
    ok: false,
    status: 409,
    error: 'jiuyou_settlement_account_required',
    message: '该分组没有已验证的结算账号来源，请选择一个已就绪的跨服账号',
  }
}

function resolveReadyAccount(
  accountId: string,
  poolAccountOptions: JiuyouSettlementAccountOption[],
  legacyAccountOptions: JiuyouSettlementAccountOption[],
): { accountId: string; source: 'pool' | 'legacy' } | null {
  const poolMatches = poolAccountOptions.filter((option) => normalizedId(option.accountId) === accountId)
  // A pool row is authoritative for configured accounts. Do not let a stale
  // legacy catalog entry override a disabled, duplicate, or incomplete pool row.
  if (poolMatches.length) {
    return poolMatches.length === 1 && poolMatches[0].ready === true
      ? { accountId, source: 'pool' }
      : null
  }
  const legacyMatches = legacyAccountOptions.filter((option) => normalizedId(option.accountId) === accountId)
  return legacyMatches.length === 1 && legacyMatches[0].ready === true
    ? { accountId, source: 'legacy' }
    : null
}

/**
 * Select only from server-built, ready account catalogs. An explicit request
 * may choose any ready configured account; automatic selection is restricted
 * to verified source IDs, then the legacy capture.accountId fallback.
 */
export function selectJiuyouSettlementAccount(
  input: JiuyouSettlementSelectionInput,
): JiuyouSettlementAccountSelection {
  const body = record(input.body)
  if (!body) return invalidRequest()
  const keys = Object.keys(body)
  if (keys.some((key) => key !== 'accountId')) return invalidRequest()

  let explicitAccountId: string | null = null
  if (Object.hasOwn(body, 'accountId')) {
    const value = body.accountId
    if (typeof value !== 'string') return invalidRequest()
    explicitAccountId = normalizedId(value)
    if (!explicitAccountId) return invalidRequest()
  }

  const poolOptions = Array.isArray(input.poolAccountOptions) ? input.poolAccountOptions : []
  const legacyOptions = Array.isArray(input.legacyAccountOptions) ? input.legacyAccountOptions : []
  if (explicitAccountId) {
    const selected = resolveReadyAccount(explicitAccountId, poolOptions, legacyOptions)
    if (selected) return { ok: true, ...selected }
    const exists = poolOptions.some((option) => normalizedId(option.accountId) === explicitAccountId)
      || legacyOptions.some((option) => normalizedId(option.accountId) === explicitAccountId)
    return {
      ok: false,
      status: exists ? 409 : 400,
      error: exists ? 'jiuyou_settlement_account_unavailable' : 'jiuyou_settlement_account_unknown',
      message: '所选九幽账号不存在或未就绪，请选择已就绪的跨服账号',
    }
  }

  const sourceAccountIds = Array.isArray(input.settlementAccountIds)
    ? input.settlementAccountIds.map(normalizedId).filter(Boolean)
    : []
  if (sourceAccountIds.length) {
    // Python stores verified source IDs oldest-to-newest; prefer the newest
    // source that is currently ready.
    for (const accountId of sourceAccountIds.reverse()) {
      const selected = resolveReadyAccount(accountId, poolOptions, legacyOptions)
      if (selected) return { ok: true, ...selected }
    }
    // A bad or stale verified-source link is not permission to guess a
    // different account or silently fall back to the legacy accountId.
    return unavailableAccount()
  }

  const legacyCaptureAccountId = normalizedId(input.captureAccountId)
  if (legacyCaptureAccountId) {
    const selected = resolveReadyAccount(legacyCaptureAccountId, poolOptions, legacyOptions)
    return selected ? { ok: true, ...selected } : unavailableAccount()
  }
  return noAssociatedAccount()
}

/** Return only the fixed, non-sensitive settlement summary contract. */
export function sanitizeJiuyouSettlementSummary(job: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  if (job.settlementState === 'settled' || job.settlementState === 'partial' || job.settlementState === 'unsettled') {
    result.settlementState = job.settlementState
  }
  for (const key of [
    'fullySettledGroupCount',
    'partialSettlementGroupCount',
    'pendingSettlementGroupCount',
  ] as const) {
    const value = job[key]
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) result[key] = value
  }
  if (Array.isArray(job.settlementWarnings)) {
    result.settlementWarnings = job.settlementWarnings.slice(0, 24).flatMap((value) => {
      const warning = record(value)
      const gameType = warning?.gameType
      const groupId = warning?.groupId
      const code = warning?.code
      if (!warning
        || typeof gameType !== 'number' || !Number.isSafeInteger(gameType) || gameType < 1 || gameType > 4
        || typeof groupId !== 'number' || !Number.isSafeInteger(groupId) || groupId <= 0
        || typeof code !== 'string' || !SAFE_SETTLEMENT_WARNING_CODES.has(code)) return []
      return [{ gameType, groupId, code }]
    })
  }
  return result
}

const SENSITIVE_JOB_FIELD = /(?:^account$|^account_id$|^accountId$|^accountText$|^password$|^pwd$|^settlementAccountIds$|token|session|login.?json|login.?material|credential|secret|authorization|cookie|workbook)/i
const SENSITIVE_JOB_TEXT = /(password|\bpwd\b|token|session|json|login.?material|credential|authorization|cookie|account.?id|runtime[\\/]|secrets[\\/])/i

function isJsonContainerText(value: string): boolean {
  const text = value.trim()
  if (!text.startsWith('{') && !text.startsWith('[')) return false
  try {
    return Boolean(record(JSON.parse(text)) || Array.isArray(JSON.parse(text)))
  } catch {
    return false
  }
}

function sanitizeJobValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return undefined
  if (typeof value === 'string') return SENSITIVE_JOB_TEXT.test(value) || isJsonContainerText(value) ? undefined : value
  if (Array.isArray(value)) {
    return value.slice(0, 128).flatMap((item) => {
      const sanitized = sanitizeJobValue(item, depth + 1)
      return sanitized === undefined ? [] : [sanitized]
    })
  }
  const row = record(value)
  if (!row) return value
  const sanitized: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(row)) {
    if (SENSITIVE_JOB_FIELD.test(key)) continue
    const cleaned = sanitizeJobValue(item, depth + 1)
    if (cleaned !== undefined) sanitized[key] = cleaned
  }
  return sanitized
}

/** Strip private capture/source data and dynamic credential-bearing messages from ordinary jobs. */
export function sanitizeJiuyouRegularCaptureJob(job: Record<string, unknown>): Record<string, unknown> {
  const cleaned = sanitizeJobValue(job)
  const safe = record(cleaned) || {}
  if (typeof job.message === 'string' && safe.message === undefined) safe.message = '九幽任务状态已更新'
  return { ...safe, ...sanitizeJiuyouSettlementSummary(job) }
}
