import { spawn, type ChildProcess } from 'node:child_process'

const MAX_STDOUT_BYTES = 1024 * 1024
const MAX_STDERR_BYTES = 16 * 1024
const MAX_KEYS = 20_000
const DEFAULT_TIMEOUT_MS = 8_000
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 15_000

export interface QueryAdminMonthlyRatingKeysOptions {
  pythonCommand: string
  scriptPath: string
  dbPath: string
  ratingMonth: string
  timeoutMs?: number
  signal?: AbortSignal
}

export interface QueryAdminMonthlyRatingKeysResult {
  dataAvailable: boolean
  message: string | null
  keys: string[]
}

function unavailable(message: string): QueryAdminMonthlyRatingKeysResult {
  return { dataAvailable: false, message, keys: [] }
}

function validMonth(value: string): boolean {
  const match = /^(\d{4})-(\d{2})$/u.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  return year >= 1 && month >= 1 && month <= 12
}

function validKey(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const separator = value.indexOf(':')
  if (separator <= 0 || separator !== value.lastIndexOf(':')) return false
  const regionText = value.slice(0, separator)
  const unionId = value.slice(separator + 1)
  const regionId = Number(regionText)
  return /^[1-9]\d*$/u.test(regionText)
    && Number.isSafeInteger(regionId)
    && String(regionId) === regionText
    && /^[^\s:]{1,32}$/u.test(unionId)
    && [...unionId].every((character) => character.codePointAt(0)! >= 32 && character.codePointAt(0)! !== 127)
}

function readKeys(value: unknown): string[] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (Object.keys(record).length !== 1 || !Object.hasOwn(record, 'keys')) return null
  if (!Array.isArray(record.keys) || record.keys.length > MAX_KEYS) return null
  if (!record.keys.every(validKey)) return null
  const keys = record.keys as string[]
  return new Set(keys).size === keys.length ? keys : null
}

/** Run the read-only monthly identity query without blocking the Node event loop. */
export function queryAdminMonthlyRatingKeys(
  options: QueryAdminMonthlyRatingKeysOptions,
): Promise<QueryAdminMonthlyRatingKeysResult> {
  const { pythonCommand, scriptPath, dbPath, ratingMonth, signal } = options
  if (
    !pythonCommand.trim()
    || !scriptPath.trim()
    || !dbPath.trim()
    || !validMonth(ratingMonth)
  ) return Promise.resolve(unavailable('rating_keys_invalid_request'))
  if (signal?.aborted) return Promise.resolve(unavailable('rating_keys_cancelled'))

  const requestedTimeout = options.timeoutMs
  const timeoutMs = Math.min(
    MAX_TIMEOUT_MS,
    Math.max(
      MIN_TIMEOUT_MS,
      Number.isFinite(requestedTimeout) ? Math.floor(requestedTimeout as number) : DEFAULT_TIMEOUT_MS,
    ),
  )

  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      child = spawn(pythonCommand, [
        scriptPath,
        '--db-path', dbPath,
        'query-rating-keys',
        '--rating-month', ratingMonth,
      ], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      })
    } catch {
      resolve(unavailable('rating_keys_spawn_failed'))
      return
    }

    let settled = false
    let stdoutBytes = 0
    let stderrBytes = 0
    const stdout: Buffer[] = []
    let timeout: ReturnType<typeof setTimeout> | undefined
    let forceKill: ReturnType<typeof setTimeout> | undefined

    const cleanupRequest = () => {
      if (timeout) clearTimeout(timeout)
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (result: QueryAdminMonthlyRatingKeysResult) => {
      if (settled) return
      settled = true
      cleanupRequest()
      resolve(result)
    }
    const stop = (message: string) => {
      if (settled) return
      try {
        child.kill()
      } catch {
        // Return a safe unavailable result even if the OS rejects the first kill.
      }
      forceKill = setTimeout(() => {
        if (child.exitCode == null && child.signalCode == null) {
          try {
            child.kill('SIGKILL')
          } catch {
            // The caller is already released; this is only a final cleanup attempt.
          }
        }
      }, 1_000)
      forceKill.unref()
      finish(unavailable(message))
    }
    const onAbort = () => stop('rating_keys_cancelled')

    child.once('error', () => finish(unavailable('rating_keys_spawn_failed')))
    child.once('close', (code) => {
      if (forceKill) clearTimeout(forceKill)
      if (settled) return
      if (code !== 0) {
        finish(unavailable('rating_keys_unavailable'))
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(Buffer.concat(stdout).toString('utf8'))
      } catch {
        finish(unavailable('rating_keys_invalid_response'))
        return
      }
      const keys = readKeys(parsed)
      if (!keys) {
        finish(unavailable('rating_keys_invalid_response'))
        return
      }
      finish({ dataAvailable: true, message: null, keys })
    })

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (settled) return
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      stdoutBytes += part.length
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        stop('rating_keys_output_too_large')
        return
      }
      stdout.push(part)
    })
    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (settled) return
      const length = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk)
      stderrBytes += length
      if (stderrBytes > MAX_STDERR_BYTES) stop('rating_keys_output_too_large')
    })

    timeout = setTimeout(() => stop('rating_keys_timeout'), timeoutMs)
    timeout.unref()
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
  })
}
