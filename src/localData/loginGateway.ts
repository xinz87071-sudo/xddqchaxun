import { LOGIN_PHASES, LOGIN_STAGE_STATUSES, sanitizeLoginDiagnostics } from './loginDiagnostics.js'
import type { CollectionJob } from './types.js'

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
export function loginServerCandidates(value: unknown): number[] {
  if (!Array.isArray(value) || value.length > 256
    || value.some(v => typeof v !== 'number' || !Number.isInteger(v) || v < 100000 || v > 9999999)) return []
  return [...new Set(value)]
}
const errorCodes = new Set([
  'server_selection_required', 'server_no_roles', 'server_scope_mismatch', 'login_gateway_busy', 'account_library_sync_error',
  ...LOGIN_PHASES.flatMap(phase => LOGIN_STAGE_STATUSES.map(status => `${phase}_${status}`)),
])
function safeTime(value: unknown): string {
  return typeof value === 'string' && value.length <= 40 && /(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value)) ? value : ''
}

/** Strict public projection. Never spread the private Python job into an API response. */
export function sanitizeLoginGatewayJob(value: unknown): CollectionJob | undefined {
  const raw = record(value)
  if (raw.schemaVersion !== 2 || raw.type !== 'login-gateway') return undefined
  const server = record(raw.server)
  const material = record(raw.material)
  const candidates = loginServerCandidates(server.candidates ?? raw.serverCandidates)
  const errorCode = typeof raw.errorCode === 'string' && errorCodes.has(raw.errorCode) ? raw.errorCode : undefined
  const status = raw.status === 'success' ? 'success' : raw.status === 'running' ? 'running' : 'failed'
  const state = errorCode === 'server_selection_required' ? 'needs_selection'
    : status === 'success' ? 'succeeded' : status === 'running' ? 'running' : 'failed'
  const diagnostics = sanitizeLoginDiagnostics(raw.loginDiagnostics)
  const evidence = diagnostics?.lastFailure
    ?? [...LOGIN_PHASES].reverse().map(p => ({ phase: p, ...diagnostics?.stages[p] })).find(v => v.status)
  const sid = loginServerCandidates([server.serverId])[0] ?? null
  return {
    schemaVersion: 2, type: 'login-gateway',
    ...(raw.source === 'pool' || raw.source === 'mumu' ? { source: raw.source } : {}),
    id: typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(raw.id) ? raw.id : '',
    accountId: typeof raw.accountId === 'string' && raw.accountId.length <= 160 && [...raw.accountId].every(char => char.charCodeAt(0) >= 32) ? raw.accountId : '',
    regionId: typeof raw.regionId === 'number' && Number.isSafeInteger(raw.regionId) ? raw.regionId : 0,
    status, state, createdAt: safeTime(raw.createdAt), finishedAt: safeTime(raw.finishedAt) || null,
    message: state === 'needs_selection' ? '存在多个或待确认的角色区服，请明确选择；不会自动遍历登录'
      : status === 'success' ? '登录材料已获取；游戏 WSS 是否通过请查看独立诊断'
        : status === 'running' ? '登录网关处理中' : '登录网关未完成，请查看分阶段诊断',
    ...(errorCode ? { errorCode } : {}), loginDiagnostics: diagnostics,
    serverCandidates: candidates,
    login: { phase: evidence?.phase, status: evidence?.status, code: evidence?.code, substage: evidence?.substage },
    server: { selection: state === 'needs_selection' ? 'required' : sid ? server.selection === 'discovered' ? 'discovered' : 'known' : 'none',
      serverId: sid, candidates },
    material: { materialPathPresent: material.materialPathPresent === true,
      playerIdMasked: typeof material.playerIdMasked === 'string' && /^\d{3}\*{3}\d{2}$/.test(material.playerIdMasked) ? material.playerIdMasked : null },
  }
}

/** Validates metadata only. API authentication and account existence checks remain mandatory. */
export function validateLoginServerSelection(input: unknown, job: unknown, accountId: string, now = Date.now()) {
  const raw = record(input)
  const safe = sanitizeLoginGatewayJob(job)
  if (!safe || safe.status !== 'failed' || safe.accountId !== accountId || safe.id !== raw.selectionJobId
    || safe.errorCode !== 'server_selection_required' || safe.state !== 'needs_selection'
    || !loginServerCandidates(safe.serverCandidates).includes(raw.serverId as number)
    || !safe.createdAt || now - Date.parse(safe.createdAt) > 30 * 60_000
    || Date.parse(safe.createdAt) > now + 60_000) {
    throw new Error('login_server_selection_invalid')
  }
  return raw.serverId as number
}
