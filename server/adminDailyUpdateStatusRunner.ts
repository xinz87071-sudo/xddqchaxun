import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams, type SpawnOptions } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  AdminDailyUpdateStatus,
} from '../src/localData/types.ts'
import type {
  AdminAllianceTarget,
  AdminDailyUpdateEvidence,
} from './adminDailyUpdateStatus.ts'

const MAX_STDIN_BYTES = 4 * 1024 * 1024
const MAX_STDOUT_BYTES = 4 * 1024 * 1024
const MAX_STDERR_BYTES = 16 * 1024
const MAX_TARGETS = 20_000
const DEFAULT_TIMEOUT_MS = 10_000
const MIN_TIMEOUT_MS = 20
const MAX_TIMEOUT_MS = 15_000
const TERMINATE_GRACE_MS = 1_000

export type AdminDailyUpdateStatusProcessErrorCode =
  | 'ADMIN_DAILY_STATUS_INVALID_OPTIONS'
  | 'ADMIN_DAILY_STATUS_INPUT_TOO_LARGE'
  | 'ADMIN_DAILY_STATUS_ABORTED'
  | 'ADMIN_DAILY_STATUS_TIMEOUT'
  | 'ADMIN_DAILY_STATUS_OUTPUT_TOO_LARGE'
  | 'ADMIN_DAILY_STATUS_PROCESS_ERROR'
  | 'ADMIN_DAILY_STATUS_PROCESS_EXIT'
  | 'ADMIN_DAILY_STATUS_INVALID_RESPONSE'

const ERROR_MESSAGES: Record<AdminDailyUpdateStatusProcessErrorCode, string> = {
  ADMIN_DAILY_STATUS_INVALID_OPTIONS: 'Daily status query options are invalid.',
  ADMIN_DAILY_STATUS_INPUT_TOO_LARGE: 'Daily status query input is too large.',
  ADMIN_DAILY_STATUS_ABORTED: 'Daily status query was aborted.',
  ADMIN_DAILY_STATUS_TIMEOUT: 'Daily status query timed out.',
  ADMIN_DAILY_STATUS_OUTPUT_TOO_LARGE: 'Daily status query output is too large.',
  ADMIN_DAILY_STATUS_PROCESS_ERROR: 'Daily status query process failed.',
  ADMIN_DAILY_STATUS_PROCESS_EXIT: 'Daily status query process exited unsuccessfully.',
  ADMIN_DAILY_STATUS_INVALID_RESPONSE: 'Daily status query returned an invalid response.',
}

export class AdminDailyUpdateStatusProcessError extends Error {
  readonly code: AdminDailyUpdateStatusProcessErrorCode

  constructor(code: AdminDailyUpdateStatusProcessErrorCode) {
    super(ERROR_MESSAGES[code])
    this.name = 'AdminDailyUpdateStatusProcessError'
    this.code = code
  }
}

export interface QueryAdminDailyUpdateStatusAsyncOptions {
  dbPath: string
  targets: readonly AdminAllianceTarget[]
  today?: string
  evidence?: AdminDailyUpdateEvidence
  timeoutMs?: number
  signal?: AbortSignal
}

type SpawnImplementation = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => ChildProcessWithoutNullStreams

export interface AdminDailyUpdateStatusRunnerDependencies {
  /** Test seam; production uses the real Node spawn implementation. */
  spawn?: SpawnImplementation
  /** Test seam; production resolves the bundle sibling or TypeScript source. */
  entryPath?: string
  /** Test seam for spawn errors; production always uses process.execPath. */
  executablePath?: string
}

interface ChildEntry {
  path: string
  isTypeScript: boolean
}

function resolveChildEntry(): ChildEntry {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url))
  const bundledPath = join(moduleDirectory, 'adminDailyUpdateStatusProcess.mjs')
  if (existsSync(bundledPath)) return { path: bundledPath, isTypeScript: false }

  const sourcePath = join(moduleDirectory, 'adminDailyUpdateStatusProcess.ts')
  if (existsSync(sourcePath)) return { path: sourcePath, isTypeScript: true }
  throw new AdminDailyUpdateStatusProcessError('ADMIN_DAILY_STATUS_PROCESS_ERROR')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function validDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function validInput(options: QueryAdminDailyUpdateStatusAsyncOptions): boolean {
  if (!options || typeof options !== 'object') return false
  if (typeof options.dbPath !== 'string' || !options.dbPath.trim() || options.dbPath.length > 32_768) return false
  if (!Array.isArray(options.targets) || options.targets.length > MAX_TARGETS) return false
  if (options.today !== undefined && !validDate(options.today)) return false
  if (options.evidence !== undefined && !isRecord(options.evidence)) return false
  if (options.timeoutMs !== undefined && (
    !Number.isInteger(options.timeoutMs)
    || options.timeoutMs < MIN_TIMEOUT_MS
    || options.timeoutMs > MAX_TIMEOUT_MS
  )) return false

  return options.targets.every((target) => (
    isRecord(target)
    && Number.isInteger(target.regionId)
    && Number(target.regionId) > 0
    && typeof target.unionId === 'string'
    && Boolean(target.unionId.trim())
    && target.unionId.length <= 4_096
    && (target.regionName === undefined || typeof target.regionName === 'string' && target.regionName.length <= 4_096)
    && (target.allianceName === undefined || typeof target.allianceName === 'string' && target.allianceName.length <= 4_096)
  ))
}

function createRequestJson(options: QueryAdminDailyUpdateStatusAsyncOptions): string {
  try {
    const payload = {
      dbPath: options.dbPath,
      targets: options.targets,
      ...(options.today === undefined ? {} : { today: options.today }),
      ...(options.evidence === undefined ? {} : { evidence: options.evidence }),
    }
    const json = JSON.stringify(payload)
    if (typeof json !== 'string') {
      throw new AdminDailyUpdateStatusProcessError('ADMIN_DAILY_STATUS_INVALID_OPTIONS')
    }
    if (Buffer.byteLength(json, 'utf8') > MAX_STDIN_BYTES) {
      throw new AdminDailyUpdateStatusProcessError('ADMIN_DAILY_STATUS_INPUT_TOO_LARGE')
    }
    return json
  } catch (error) {
    if (error instanceof AdminDailyUpdateStatusProcessError) throw error
    throw new AdminDailyUpdateStatusProcessError('ADMIN_DAILY_STATUS_INVALID_OPTIONS')
  }
}

function validMetric(value: unknown): boolean {
  if (!isRecord(value)) return false
  return Number.isFinite(value.updated) && Number(value.updated) >= 0
    && Number.isFinite(value.total) && Number(value.total) >= 0
    && Number.isFinite(value.remaining) && Number(value.remaining) >= 0
    && Number.isFinite(value.percent) && Number(value.percent) >= 0 && Number(value.percent) <= 100
    && (value.lastUpdatedAt === null || typeof value.lastUpdatedAt === 'string')
}

function validFailure(value: unknown): boolean {
  if (!isRecord(value)) return false
  return (value.scope === 'alliance-power' || value.scope === 'member-data')
    && Number.isInteger(value.regionId) && Number(value.regionId) > 0
    && typeof value.regionName === 'string'
    && typeof value.unionId === 'string'
    && typeof value.allianceName === 'string'
    && Number.isInteger(value.missingCount) && Number(value.missingCount) >= 0
    && typeof value.reason === 'string'
    && (value.lastUpdatedAt === null || typeof value.lastUpdatedAt === 'string')
}

function parseStatusResponse(text: string): AdminDailyUpdateStatus {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new AdminDailyUpdateStatusProcessError('ADMIN_DAILY_STATUS_INVALID_RESPONSE')
  }
  if (!isRecord(value)
    || !validDate(value.day)
    || typeof value.generatedAt !== 'string'
    || value.generatedAt.length > 128
    || !validMetric(value.alliances)
    || !validMetric(value.members)
    || !validMetric(value.ratings)
    || !Array.isArray(value.failures)
    || value.failures.length > MAX_TARGETS * 2
    || !value.failures.every(validFailure)) {
    throw new AdminDailyUpdateStatusProcessError('ADMIN_DAILY_STATUS_INVALID_RESPONSE')
  }
  return value as unknown as AdminDailyUpdateStatus
}

function childSpawn(command: string, args: string[], options: SpawnOptions): ChildProcessWithoutNullStreams {
  return nodeSpawn(command, args, options) as ChildProcessWithoutNullStreams
}

function runWithProcess(
  options: QueryAdminDailyUpdateStatusAsyncOptions,
  dependencies: AdminDailyUpdateStatusRunnerDependencies,
): Promise<AdminDailyUpdateStatus> {
  if (options.signal?.aborted) {
    return Promise.reject(new AdminDailyUpdateStatusProcessError('ADMIN_DAILY_STATUS_ABORTED'))
  }
  if (!validInput(options)) {
    return Promise.reject(new AdminDailyUpdateStatusProcessError('ADMIN_DAILY_STATUS_INVALID_OPTIONS'))
  }

  let requestJson: string
  try {
    requestJson = createRequestJson(options)
  } catch (error) {
    return Promise.reject(error)
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let childEntry: ChildEntry
  try {
    if (dependencies.entryPath) {
      childEntry = {
        path: dependencies.entryPath,
        isTypeScript: dependencies.entryPath.toLowerCase().endsWith('.ts'),
      }
    } else {
      childEntry = resolveChildEntry()
    }
  } catch {
    return Promise.reject(new AdminDailyUpdateStatusProcessError('ADMIN_DAILY_STATUS_PROCESS_ERROR'))
  }

  const args = [
    '--max-old-space-size=192',
    ...(childEntry.isTypeScript ? ['--experimental-strip-types'] : []),
    childEntry.path,
  ]
  const command = dependencies.executablePath ?? process.execPath
  const spawnProcess = dependencies.spawn ?? childSpawn

  return new Promise((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawnProcess(command, args, {
        env: { ...process.env },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch {
      reject(new AdminDailyUpdateStatusProcessError('ADMIN_DAILY_STATUS_PROCESS_ERROR'))
      return
    }

    let settled = false
    let stopCode: AdminDailyUpdateStatusProcessErrorCode | null = null
    let stdoutLength = 0
    let stderrLength = 0
    const stdoutChunks: Buffer[] = []
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let forceCloseTimer: ReturnType<typeof setTimeout> | undefined

    const cleanup = () => {
      if (timeoutTimer) clearTimeout(timeoutTimer)
      if (killTimer) clearTimeout(killTimer)
      if (forceCloseTimer) clearTimeout(forceCloseTimer)
      options.signal?.removeEventListener('abort', onAbort)
      child.stdout.off('data', onStdout)
      child.stderr.off('data', onStderr)
      child.stdin.off('error', onStdinError)
      child.off('error', onError)
      child.off('close', onClose)
    }

    const settleError = (code: AdminDailyUpdateStatusProcessErrorCode) => {
      if (settled) return
      settled = true
      cleanup()
      reject(new AdminDailyUpdateStatusProcessError(code))
    }

    const settleSuccess = (status: AdminDailyUpdateStatus) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(status)
    }

    const requestStop = (code: AdminDailyUpdateStatusProcessErrorCode) => {
      if (settled || stopCode) return
      stopCode = code
      try {
        child.kill()
      } catch {
        // A child that exited concurrently is handled by close/error.
      }
      killTimer = setTimeout(() => {
        if (settled) return
        try {
          child.kill('SIGKILL')
        } catch {
          // The close/error event or the final safety timer settles the request.
        }
        forceCloseTimer = setTimeout(() => settleError(code), TERMINATE_GRACE_MS)
      }, TERMINATE_GRACE_MS)
    }

    const onStdout = (chunk: Buffer | string) => {
      if (settled || stopCode) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      stdoutLength += buffer.byteLength
      if (stdoutLength > MAX_STDOUT_BYTES) {
        requestStop('ADMIN_DAILY_STATUS_OUTPUT_TOO_LARGE')
        return
      }
      stdoutChunks.push(buffer)
    }

    const onStderr = (chunk: Buffer | string) => {
      if (settled || stopCode) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      stderrLength += buffer.byteLength
      if (stderrLength > MAX_STDERR_BYTES) {
        requestStop('ADMIN_DAILY_STATUS_OUTPUT_TOO_LARGE')
      }
    }

    const onStdinError = () => requestStop('ADMIN_DAILY_STATUS_PROCESS_ERROR')
    const onAbort = () => requestStop('ADMIN_DAILY_STATUS_ABORTED')
    const onError = () => settleError(stopCode ?? 'ADMIN_DAILY_STATUS_PROCESS_ERROR')
    const onClose = (exitCode: number | null) => {
      if (stopCode) {
        settleError(stopCode)
        return
      }
      if (exitCode !== 0) {
        settleError('ADMIN_DAILY_STATUS_PROCESS_EXIT')
        return
      }
      try {
        const response = Buffer.concat(stdoutChunks, stdoutLength).toString('utf8').trim()
        settleSuccess(parseStatusResponse(response))
      } catch (error) {
        settleError(error instanceof AdminDailyUpdateStatusProcessError
          ? error.code
          : 'ADMIN_DAILY_STATUS_INVALID_RESPONSE')
      }
    }

    child.stdout.on('data', onStdout)
    child.stderr.on('data', onStderr)
    child.stdin.on('error', onStdinError)
    child.once('error', onError)
    child.once('close', onClose)
    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.signal?.aborted) onAbort()
    if (!stopCode) timeoutTimer = setTimeout(() => requestStop('ADMIN_DAILY_STATUS_TIMEOUT'), timeoutMs)

    try {
      child.stdin.end(requestJson, 'utf8')
    } catch {
      requestStop('ADMIN_DAILY_STATUS_PROCESS_ERROR')
    }
  })
}

/** Create the isolated daily-status runner. Dependencies exist for deterministic process-boundary tests. */
export function createAdminDailyUpdateStatusRunner(
  dependencies: AdminDailyUpdateStatusRunnerDependencies = {},
) {
  return (options: QueryAdminDailyUpdateStatusAsyncOptions): Promise<AdminDailyUpdateStatus> => (
    runWithProcess(options, dependencies)
  )
}

export const queryAdminDailyUpdateStatusAsync = createAdminDailyUpdateStatusRunner()
