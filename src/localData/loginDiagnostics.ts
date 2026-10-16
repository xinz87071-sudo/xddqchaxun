/** Public, credential-free evidence; never a claim of continuous game presence. */
export const LOGIN_PHASES = [
  'channel', 'player_login', 'material', 'account_storage',
  'wss_connect', 'wss_login', 'business', 'connection',
] as const
export type LoginPhase = typeof LOGIN_PHASES[number]
export const LOGIN_STAGE_STATUSES = [
  'checking', 'passed', 'ready', 'closed', 'not_checked', 'failed', 'risk_control',
  'captcha_required', 'rejected', 'expired', 'no_response', 'network_error',
  'invalid_response', 'storage_error',
] as const
export type LoginStageStatus = typeof LOGIN_STAGE_STATUSES[number]
export interface LoginStageEvidence {
  status: LoginStageStatus
  at: string
  code?: number
  httpStatus?: number
}
export interface LoginDiagnostics {
  version: 1
  stages: Partial<Record<LoginPhase, LoginStageEvidence>>
  lastFailure?: LoginStageEvidence & { phase: LoginPhase }
}

const FAILURE_STATUSES = new Set<LoginStageStatus>([
  'failed', 'risk_control', 'captcha_required', 'rejected', 'expired',
  'no_response', 'network_error', 'invalid_response', 'storage_error',
])
const phaseLabels: Record<LoginPhase, string> = {
  channel: '渠道 SDK 认证', player_login: 'HTTP 游戏会话', material: '登录材料保存',
  account_storage: '账号库同步', wss_connect: 'WSS 建连', wss_login: '游戏 WSS 认证',
  business: '业务请求', connection: '连接记录',
}
const statusLabels: Record<LoginStageStatus, string> = {
  checking: '检查中', passed: '通过', ready: '已保存', closed: '已关闭（非实时在线）',
  not_checked: '尚未验证', failed: '未完成', risk_control: '明确防刷/风控限制',
  captcha_required: '需要验证码', rejected: '服务端拒绝', expired: '明确会话失效',
  no_response: '未收到响应，状态未知', network_error: '网络失败，认证状态未知',
  invalid_response: '响应格式/字段无效', storage_error: '本地保存/同步失败',
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null
}

export function sanitizeLoginDiagnostics(value: unknown): LoginDiagnostics | undefined {
  const raw = record(value)
  const stages = record(raw?.stages)
  if (raw?.version !== 1 || !stages) return undefined
  const result: LoginDiagnostics = { version: 1, stages: {} }
  for (const phase of LOGIN_PHASES) {
    const entry = record(stages[phase])
    if (!entry || !LOGIN_STAGE_STATUSES.includes(entry.status as LoginStageStatus)) continue
    if (typeof entry.at !== 'string' || entry.at.length > 40
      || !/(?:Z|[+-]\d{2}:\d{2})$/.test(entry.at) || !Number.isFinite(Date.parse(entry.at))) continue
    const safe: LoginStageEvidence = { status: entry.status as LoginStageStatus, at: entry.at }
    if (typeof entry.code === 'number' && Number.isSafeInteger(entry.code)) safe.code = entry.code
    if (phase === 'wss_login' && safe.status === 'passed' && safe.code !== 0) safe.status = 'invalid_response'
    if (typeof entry.httpStatus === 'number' && Number.isInteger(entry.httpStatus)
      && entry.httpStatus >= 100 && entry.httpStatus <= 599) safe.httpStatus = entry.httpStatus
    result.stages[phase] = safe
  }
  const failure = record(raw.lastFailure)
  if (failure && LOGIN_PHASES.includes(failure.phase as LoginPhase)) {
    const phase = failure.phase as LoginPhase
    const entry = result.stages[phase]
    if (entry && FAILURE_STATUSES.has(entry.status)) result.lastFailure = { phase, ...entry }
  }
  return result
}

export function loginDiagnosticLines(value: unknown) {
  const diagnostics = sanitizeLoginDiagnostics(value)
  return LOGIN_PHASES.flatMap((phase) => {
    const entry = diagnostics?.stages[phase]
    return entry ? [{ phase, label: phaseLabels[phase], text: statusLabels[entry.status], ...entry }] : []
  })
}

export function wssVerificationText(value: unknown): string {
  const status = sanitizeLoginDiagnostics(value)?.stages.wss_login?.status
  if (!status) return '尚未验证；有登录 JSON 不代表游戏登录成功'
  if (status === 'passed') return '最近认证已通过（不代表此刻仍在线）'
  return statusLabels[status]
}
