import { CAPTCHA_APP_ID } from './tencentCaptcha'

export const MANUAL_CAPTCHA_POLL_INTERVAL_MS = 2_000
export const MANUAL_CAPTCHA_IDLE_POLL_INTERVAL_MS = 10_000

export function manualCaptchaPollIntervalMs(challenges: readonly ManualCaptchaChallenge[]): number {
  return challenges.length > 0 ? MANUAL_CAPTCHA_POLL_INTERVAL_MS : MANUAL_CAPTCHA_IDLE_POLL_INTERVAL_MS
}

export interface ManualCaptchaChallenge {
  id: string
  attemptId: string
  appid: typeof CAPTCHA_APP_ID
  accountLabel: string
  source: string
  jobId: string
  createdAt: string
  expiresAt: string
  /** Derived from the list response's serverNow; never copied from an item. */
  serverClockOffsetMs?: number
}

export interface ManualCaptchaProof {
  ret: 0
  errorCode?: 0
  ticket: string
  randstr: string
}

export class ManualCaptchaApiError extends Error {
  readonly status: number

  constructor(status: number) {
    // Never surface a response body here: it may contain private challenge data.
    super('人工验证码请求失败')
    this.name = 'ManualCaptchaApiError'
    this.status = status
  }
}

type UnknownRecord = Record<string, unknown>

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : null
}

function safeIdentifier(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 1 || value.length > 160) return null
  return /^[A-Za-z0-9._:-]+$/.test(value) ? value : null
}

function safeChallengeIdentifier(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value) ? value : null
}

function safeTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 40 || !Number.isFinite(Date.parse(value))) return null
  return value
}

function safeDisplayText(value: unknown, maxLength: number, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const cleaned = value.replace(/\p{Cc}/gu, '').trim().slice(0, maxLength)
  return cleaned || fallback
}

function safeServerClockOffset(value: unknown): number | undefined {
  const serverNow = safeTimestamp(value)
  if (!serverNow) return undefined
  const offset = Date.parse(serverNow) - Date.now()
  return Number.isFinite(offset) && Math.abs(offset) <= 24 * 60 * 60 * 1_000 ? offset : undefined
}

/** Project only the documented, safe challenge fields; never spread API input. */
export function sanitizeManualCaptchaChallenge(value: unknown): ManualCaptchaChallenge | null {
  const raw = asRecord(value)
  if (!raw || raw.appid !== CAPTCHA_APP_ID) return null

  const id = safeChallengeIdentifier(raw.id)
  const attemptId = safeIdentifier(raw.attemptId)
  const jobId = safeIdentifier(raw.jobId)
  const createdAt = safeTimestamp(raw.createdAt)
  const expiresAt = safeTimestamp(raw.expiresAt)
  const accountLabel = safeDisplayText(raw.accountLabel, 80, '游戏账号')
  // The broker only returns labels that visibly contain a masking character.
  // Reject an unexpected unmasked value rather than rendering it in the panel.
  if (!id || !attemptId || !jobId || !createdAt || !expiresAt
    || !/[*•●×…]/u.test(accountLabel)) return null

  return {
    id,
    attemptId,
    appid: CAPTCHA_APP_ID,
    accountLabel,
    source: safeDisplayText(raw.source, 48, '游戏登录任务'),
    jobId,
    createdAt,
    expiresAt,
  }
}

export function sanitizeManualCaptchaList(value: unknown): ManualCaptchaChallenge[] {
  const raw = asRecord(value)
  if (!raw || !Array.isArray(raw.challenges)) return []
  const serverClockOffsetMs = safeServerClockOffset(raw.serverNow)
  return raw.challenges.flatMap((entry) => {
    const challenge = sanitizeManualCaptchaChallenge(entry)
    if (!challenge) return []
    return serverClockOffsetMs === undefined
      ? [challenge]
      : [{ ...challenge, serverClockOffsetMs }]
  })
}

function hasVisibleAsciiWithoutWhitespace(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength
    && /^[\x21-\x7e]+$/.test(value)
}

function assertSafeProof(proof: ManualCaptchaProof) {
  if (proof.ret !== 0 || (proof.errorCode !== undefined && proof.errorCode !== 0)) {
    throw new Error('验证码未通过，请重新打开验证。')
  }
  if (!hasVisibleAsciiWithoutWhitespace(proof.ticket, 4096)
    || !hasVisibleAsciiWithoutWhitespace(proof.randstr, 512)
    || /trerror_/i.test(proof.ticket) || /trerror_/i.test(proof.randstr)) {
    throw new Error('验证码未通过，请重新打开验证。')
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

export async function fetchManualCaptchaChallenges(signal?: AbortSignal): Promise<ManualCaptchaChallenge[]> {
  let response: Response
  try {
    response = await fetch('/api/game-login/captchas', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ManualCaptchaApiError(0)
  }
  if (!response.ok) throw new ManualCaptchaApiError(response.status)
  const body = await readJson(response)
  if (!asRecord(body) || !Array.isArray((body as UnknownRecord).challenges)) {
    throw new ManualCaptchaApiError(response.status)
  }
  return sanitizeManualCaptchaList(body)
}

function safeChallengeId(id: string) {
  const safeId = safeChallengeIdentifier(id)
  if (!safeId) throw new Error('无效的验证码任务。')
  return safeId
}

export async function submitManualCaptchaProof(
  challenge: Pick<ManualCaptchaChallenge, 'id' | 'attemptId' | 'appid'>,
  proof: ManualCaptchaProof,
): Promise<void> {
  assertSafeProof(proof)
  const id = safeChallengeId(challenge.id)
  if (!safeIdentifier(challenge.attemptId) || challenge.appid !== CAPTCHA_APP_ID) {
    throw new Error('无效的验证码任务。')
  }

  // Keep the proof in this call's request body only. Do not persist or expose it.
  let response: Response
  try {
    response = await fetch(`/api/game-login/captchas/${encodeURIComponent(id)}/proof`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        attemptId: challenge.attemptId,
        appid: CAPTCHA_APP_ID,
        ret: 0,
        ...(proof.errorCode !== undefined ? { errorCode: 0 } : {}),
        ticket: proof.ticket,
        randstr: proof.randstr,
      }),
    })
  } catch {
    throw new ManualCaptchaApiError(0)
  }
  if (response.status !== 202) throw new ManualCaptchaApiError(response.status)
  const body = await readJson(response)
  if (asRecord(body)?.ok !== true) throw new ManualCaptchaApiError(response.status)
}

export async function cancelManualCaptchaChallenge(id: string): Promise<void> {
  const safeId = safeChallengeId(id)
  let response: Response
  try {
    response = await fetch(`/api/game-login/captchas/${encodeURIComponent(safeId)}/cancel`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: '{}',
    })
  } catch {
    throw new ManualCaptchaApiError(0)
  }
  if (response.status !== 200) throw new ManualCaptchaApiError(response.status)
}

export function isManualCaptchaAuthenticationFailure(error: unknown): boolean {
  return error instanceof ManualCaptchaApiError && (error.status === 401 || error.status === 403)
}

export function isAbortError(error: unknown): boolean {
  return error !== null && typeof error === 'object' && 'name' in error
    && (error as { name?: unknown }).name === 'AbortError'
}

export interface ManualCaptchaPollerOptions {
  fetchChallenges: (signal: AbortSignal) => Promise<ManualCaptchaChallenge[]>
  onChallenges: (challenges: ManualCaptchaChallenge[]) => void
  onAuthenticationFailure: () => void
  onError?: () => void
  intervalMs?: number | ((challenges: ManualCaptchaChallenge[]) => number)
  schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>
  cancel?: (timer: ReturnType<typeof setTimeout>) => void
}

/** A single-flight, completion-relative poller. It stops after 401/403 until disposed. */
export function createManualCaptchaPoller(options: ManualCaptchaPollerOptions) {
  const controller = new AbortController()
  const schedule = options.schedule || ((callback, delayMs) => setTimeout(callback, delayMs))
  const cancel = options.cancel || ((timer) => clearTimeout(timer))
  let nextIntervalMs = MANUAL_CAPTCHA_IDLE_POLL_INTERVAL_MS
  let disposed = false
  let authenticationFailed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: Promise<void> | null = null

  const dispose = () => {
    if (disposed) return
    disposed = true
    if (timer !== undefined) cancel(timer)
    timer = undefined
    controller.abort()
  }

  const poll = (): Promise<void> => {
    if (disposed || authenticationFailed) return Promise.resolve()
    if (inFlight) return inFlight

    inFlight = (async () => {
      try {
        const challenges = await options.fetchChallenges(controller.signal)
        if (!disposed) {
          options.onChallenges(challenges)
          nextIntervalMs = typeof options.intervalMs === 'function'
            ? options.intervalMs(challenges)
            : options.intervalMs ?? manualCaptchaPollIntervalMs(challenges)
        }
      } catch (error) {
        if (disposed || isAbortError(error)) return
        if (isManualCaptchaAuthenticationFailure(error)) {
          authenticationFailed = true
          options.onAuthenticationFailure()
        } else {
          options.onError?.()
        }
      } finally {
        inFlight = null
        if (!disposed && !authenticationFailed) {
          timer = schedule(() => {
            timer = undefined
            void poll()
          }, nextIntervalMs)
        }
      }
    })()
    return inFlight
  }

  return {
    start() {
      return poll()
    },
    poll,
    dispose,
    get isAuthenticationFailed() {
      return authenticationFailed
    },
  }
}
