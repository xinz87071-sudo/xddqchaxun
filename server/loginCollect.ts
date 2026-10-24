import type { CollectionJob } from '../src/localData/types.ts'

export interface LoginCollectMetadata {
  crossServerName: string
  serverRange: string
  serverStart: number
  serverEnd: number
  serverId?: number
}

export type LoginCollectMetadataResult =
  | { ok: true; value: LoginCollectMetadata }
  | { ok: false; error: 'missing_region_meta' | 'invalid_server_range' | 'invalid_server_id'; message: string }

type LoginCollectProgress = NonNullable<CollectionJob['progress']>

export type LoginCollectRunningJob = Pick<CollectionJob, 'id' | 'accountId' | 'regionId' | 'createdAt' | 'message'> & {
  type: 'login-and-collect'
  status: 'running'
  finishedAt: null
  progress: LoginCollectProgress
}

export type LoginCollectFailedJob = Omit<LoginCollectRunningJob, 'status' | 'finishedAt'> & {
  status: 'failed'
  finishedAt: string
}

const MIN_SERVER_ID = 100_000
const MAX_SERVER_ID = 9_999_999
const MISSING_REGION_META = '跨服名和服段不能为空'
const INVALID_SERVER_RANGE = '服段无效，请填写与起止服号一致的六位或七位数字范围'
const INVALID_SERVER_ID = '所选角色区服不属于当前服段'
const FAILED_TERMINAL_MESSAGE = '自动登录采集器未能完成任务，已停止'
const LOGIN_COLLECT_PHASE = 'automatic-login-collect'
const LOGIN_COLLECT_TOTAL = 2

/** Parse the route capture without accepting numeric coercions or overflow. */
export function parseLoginCollectRegionId(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

/** Strictly validate saveable routing metadata before credential persistence. */
export function validateLoginCollectMetadata(input: {
  crossServerName?: unknown
  serverRange?: unknown
  serverStart?: unknown
  serverEnd?: unknown
  serverId?: unknown
}): LoginCollectMetadataResult {
  const crossServerName = typeof input.crossServerName === 'string' ? input.crossServerName.trim() : ''
  const serverRange = typeof input.serverRange === 'string' ? input.serverRange : ''
  if (!crossServerName || !serverRange) {
    return { ok: false, error: 'missing_region_meta', message: MISSING_REGION_META }
  }

  const { serverStart, serverEnd } = input
  if (!Number.isSafeInteger(serverStart) || !Number.isSafeInteger(serverEnd)
    || (serverStart as number) < MIN_SERVER_ID || (serverStart as number) > MAX_SERVER_ID
    || (serverEnd as number) < MIN_SERVER_ID || (serverEnd as number) > MAX_SERVER_ID
    || (serverEnd as number) < (serverStart as number)) {
    return { ok: false, error: 'invalid_server_range', message: INVALID_SERVER_RANGE }
  }

  const matched = /^(\d{6,7})-(\d{6,7})$/.exec(serverRange)
  if (!matched || Number(matched[1]) !== serverStart || Number(matched[2]) !== serverEnd
    || serverRange !== `${serverStart}-${serverEnd}`) {
    return { ok: false, error: 'invalid_server_range', message: INVALID_SERVER_RANGE }
  }

  let serverId: number | undefined
  if (input.serverId !== undefined && input.serverId !== null) {
    if (!Number.isSafeInteger(input.serverId)
      || (input.serverId as number) < serverStart
      || (input.serverId as number) > serverEnd
      || (input.serverId as number) < MIN_SERVER_ID
      || (input.serverId as number) > MAX_SERVER_ID) {
      return { ok: false, error: 'invalid_server_id', message: INVALID_SERVER_ID }
    }
    serverId = input.serverId as number
  }

  return {
    ok: true,
    value: {
      crossServerName,
      serverRange,
      serverStart: serverStart as number,
      serverEnd: serverEnd as number,
      ...(serverId !== undefined ? { serverId } : {}),
    },
  }
}

export function buildLoginCollectChildArgs(
  collectorPath: string,
  accountId: string,
  jobId: string,
  serverId?: number,
): string[] {
  const args = [collectorPath, '--account-id', accountId, '--job-id', jobId]
  if (serverId !== undefined) args.push('--server-id', String(serverId))
  return args
}

/** The parent record is written before spawn and contains no credential fields. */
export function buildLoginCollectRunningJob(input: {
  jobId: string
  accountId: string
  regionId: number
  createdAt: string
}): LoginCollectRunningJob {
  return {
    id: input.jobId,
    type: 'login-and-collect',
    accountId: input.accountId,
    regionId: input.regionId,
    status: 'running',
    createdAt: input.createdAt,
    finishedAt: null,
    message: '正在启动自动登录采集器',
    progress: {
      phase: LOGIN_COLLECT_PHASE,
      current: 0,
      total: LOGIN_COLLECT_TOTAL,
      percent: 0,
      message: '正在启动自动登录采集器',
    },
  }
}

function failedProgress(current: unknown, fallback: LoginCollectProgress): LoginCollectProgress {
  const progress = current && typeof current === 'object' && !Array.isArray(current)
    ? (current as Record<string, unknown>).progress
    : undefined
  const source = progress && typeof progress === 'object' && !Array.isArray(progress)
    ? progress as Record<string, unknown>
    : {}
  const boundedInteger = (value: unknown, fallbackValue: number, max: number) => (
    typeof value === 'number' && Number.isFinite(value)
      ? Math.max(0, Math.min(max, Math.floor(value)))
      : fallbackValue
  )
  return {
    phase: LOGIN_COLLECT_PHASE,
    current: boundedInteger(source.current, fallback.current, LOGIN_COLLECT_TOTAL),
    total: LOGIN_COLLECT_TOTAL,
    // A failed or still-running job must not imply that all work completed.
    percent: boundedInteger(source.percent, fallback.percent, 99),
    message: FAILED_TERMINAL_MESSAGE,
  }
}

/** Complete only nonterminal/missing jobs; never replace collector success or failure. */
export function terminalizeLoginCollectJob(
  current: unknown,
  fallback: LoginCollectRunningJob,
  finishedAt: string,
): LoginCollectFailedJob | null {
  if (current && typeof current === 'object' && !Array.isArray(current)) {
    const currentJob = current as Record<string, unknown>
    if (currentJob.status === 'success' || currentJob.status === 'failed') return null
    if (currentJob.id != null && currentJob.id !== fallback.id) return null
  }
  return {
    ...fallback,
    status: 'failed',
    finishedAt,
    message: FAILED_TERMINAL_MESSAGE,
    progress: failedProgress(current, fallback.progress),
  }
}

/** Fixed public failure for initial job-file or synchronous spawn failures. */
export class LoginCollectStartError extends Error {
  constructor() {
    super('login_collect_start_unavailable')
    this.name = 'LoginCollectStartError'
  }
}
