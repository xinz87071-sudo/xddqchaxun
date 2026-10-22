import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cancelManualCaptchaChallenge,
  createManualCaptchaPoller,
  fetchManualCaptchaChallenges,
  isManualCaptchaAuthenticationFailure,
  manualCaptchaPollIntervalMs,
  ManualCaptchaApiError,
  sanitizeManualCaptchaChallenge,
  sanitizeManualCaptchaList,
  submitManualCaptchaProof,
  type ManualCaptchaChallenge,
} from './manualCaptcha'

const fixture = {
  id: 'challenge_id_1234567890',
  attemptId: 'attempt-123',
  appid: '190330050' as const,
  accountLabel: '账号****42',
  source: 'cross-account-refresh',
  jobId: 'job_123',
  createdAt: '2026-10-22T01:00:00.000Z',
  expiresAt: '2026-10-22T01:03:00.000Z',
}

function response(status: number, body: unknown = { ok: true }) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: vi.fn(async () => body),
  } as unknown as Response
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('manual game-login captcha API', () => {
  it('projects only documented fields and rejects an unexpected unmasked account label', () => {
    const projected = sanitizeManualCaptchaChallenge({
      ...fixture,
      password: 'PRIVATE',
      token: 'PRIVATE',
      rawError: 'PRIVATE',
    })
    expect(projected).toEqual(fixture)
    expect(projected).not.toHaveProperty('password')
    expect(JSON.stringify(projected)).not.toContain('PRIVATE')
    expect(sanitizeManualCaptchaChallenge({ ...fixture, appid: '913' })).toBeNull()
    expect(sanitizeManualCaptchaChallenge({ ...fixture, accountLabel: 'unmasked-account' })).toBeNull()
    expect(sanitizeManualCaptchaList({ challenges: [{ ...fixture }, null, { ...fixture, appid: '913' }] })).toEqual([fixture])
  })

  it('derives clock offset only from the sanitized list-level serverNow field', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-22T01:05:00.000Z'))
    const challengeWithUntrustedOffset = { ...fixture, serverClockOffsetMs: 123_456 }
    const aligned = sanitizeManualCaptchaList({
      challenges: [challengeWithUntrustedOffset],
      serverNow: '2026-10-22T01:00:00.000Z',
      extra: 'PRIVATE',
    })
    expect(aligned[0]?.serverClockOffsetMs).toBe(-5 * 60_000)
    expect(aligned[0]).not.toHaveProperty('extra')
    expect(aligned[0]).not.toHaveProperty('serverNow')
    expect(sanitizeManualCaptchaList({ challenges: [fixture] })[0]).not.toHaveProperty('serverClockOffsetMs')
  })

  it('fetches same-origin pending challenges and strictly sanitizes the response', async () => {
    const fetchMock = vi.fn(async () => response(200, { challenges: [{ ...fixture, proof: 'PRIVATE' }] }))
    vi.stubGlobal('fetch', fetchMock)
    const results = await fetchManualCaptchaChallenges()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/game-login/captchas')
    expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin' })
    expect(results).toEqual([fixture])
    expect(JSON.stringify(results)).not.toContain('PRIVATE')
  })

  it('sends only the proof allowlist and never reflects API error bodies', async () => {
    const fetchMock = vi.fn(async () => response(202, { ok: true, ticket: 'PRIVATE' }))
    vi.stubGlobal('fetch', fetchMock)
    await submitManualCaptchaProof(fixture as ManualCaptchaChallenge, {
      ret: 0,
      ticket: 'opaque-ticket',
      randstr: 'opaque-rand',
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`/api/game-login/captchas/${fixture.id}/proof`)
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' })
    expect(JSON.parse(String(init.body))).toEqual({
      attemptId: fixture.attemptId,
      appid: '190330050',
      ret: 0,
      ticket: 'opaque-ticket',
      randstr: 'opaque-rand',
    })

    const errorResponse = response(403, { message: 'PRIVATE payload' })
    const errorFetch = vi.fn(async () => errorResponse)
    vi.stubGlobal('fetch', errorFetch)
    await expect(fetchManualCaptchaChallenges()).rejects.toMatchObject({ status: 403 })
    expect(errorResponse.json).not.toHaveBeenCalled()
    expect(isManualCaptchaAuthenticationFailure(new ManualCaptchaApiError(403))).toBe(true)
  })

  it('rejects non-visible ASCII, whitespace, or trerror markers in either proof field before sending', async () => {
    const fetchMock = vi.fn(async () => response(202, { ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    for (const proof of [
      { ret: 0 as const, ticket: 'contains space', randstr: 'valid' },
      { ret: 0 as const, ticket: 'é', randstr: 'valid' },
      { ret: 0 as const, ticket: 'valid', randstr: 'contains space' },
      { ret: 0 as const, ticket: 'valid', randstr: 'rand-trerror_123' },
      { ret: 0 as const, ticket: 'ticket-trerror_123', randstr: 'valid' },
    ]) {
      await expect(submitManualCaptchaProof(fixture, proof)).rejects.toThrow('验证码未通过')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('posts cancellation as an empty same-origin JSON request', async () => {
    const fetchMock = vi.fn(async () => response(200))
    vi.stubGlobal('fetch', fetchMock)
    await cancelManualCaptchaChallenge(fixture.id)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`/api/game-login/captchas/${fixture.id}/cancel`)
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', body: '{}' })
  })
})

describe('manual captcha polling', () => {
  it('polls empty lists less often while keeping active tasks at two seconds', () => {
    expect(manualCaptchaPollIntervalMs([])).toBe(10_000)
    expect(manualCaptchaPollIntervalMs([fixture])).toBe(2_000)
  })

  it('uses the idle interval for an empty poll result', async () => {
    const schedule = vi.fn(() => 1 as unknown as ReturnType<typeof setTimeout>)
    const poller = createManualCaptchaPoller({
      fetchChallenges: vi.fn(async () => []),
      onChallenges: vi.fn(),
      onAuthenticationFailure: vi.fn(),
      schedule,
      cancel: vi.fn(),
    })
    await poller.start()
    expect(schedule).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 10_000)
    poller.dispose()
  })

  it('is single-flight and schedules the next poll only after the active request finishes', async () => {
    vi.useFakeTimers()
    let resolveFetch: ((value: ManualCaptchaChallenge[]) => void) | undefined
    const fetchChallenges = vi.fn(() => new Promise<ManualCaptchaChallenge[]>((resolve) => { resolveFetch = resolve }))
    const schedule = vi.fn((callback: () => void, ms: number) => setTimeout(callback, ms))
    const onChallenges = vi.fn()
    const poller = createManualCaptchaPoller({
      fetchChallenges,
      onChallenges,
      onAuthenticationFailure: vi.fn(),
      schedule,
    })

    const first = poller.start()
    const duplicate = poller.poll()
    expect(duplicate).toBe(first)
    expect(fetchChallenges).toHaveBeenCalledTimes(1)
    expect(schedule).not.toHaveBeenCalled()

    resolveFetch?.([fixture])
    await first
    expect(onChallenges).toHaveBeenCalledOnce()
    expect(schedule).toHaveBeenCalledOnce()
    expect(schedule.mock.calls[0]?.[1]).toBe(2_000)

    poller.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops polling after 401/403 until a new identity creates another poller', async () => {
    const fetchChallenges = vi.fn(async () => { throw new ManualCaptchaApiError(403) })
    const onAuthenticationFailure = vi.fn()
    const schedule = vi.fn(() => 1 as unknown as ReturnType<typeof setTimeout>)
    const poller = createManualCaptchaPoller({ fetchChallenges, onChallenges: vi.fn(), onAuthenticationFailure, schedule })

    await poller.start()
    await poller.poll()
    expect(poller.isAuthenticationFailed).toBe(true)
    expect(fetchChallenges).toHaveBeenCalledOnce()
    expect(onAuthenticationFailure).toHaveBeenCalledOnce()
    expect(schedule).not.toHaveBeenCalled()
    poller.dispose()
  })

  it('aborts and suppresses late responses after disposal', async () => {
    let resolveFetch: ((value: ManualCaptchaChallenge[]) => void) | undefined
    let requestSignal: AbortSignal | undefined
    const fetchChallenges = vi.fn((signal: AbortSignal) => {
      requestSignal = signal
      return new Promise<ManualCaptchaChallenge[]>((resolve) => { resolveFetch = resolve })
    })
    const onChallenges = vi.fn()
    const poller = createManualCaptchaPoller({ fetchChallenges, onChallenges, onAuthenticationFailure: vi.fn() })
    const request = poller.start()
    poller.dispose()
    resolveFetch?.([fixture])
    await request

    expect(requestSignal?.aborted).toBe(true)
    expect(onChallenges).not.toHaveBeenCalled()
  })
})
