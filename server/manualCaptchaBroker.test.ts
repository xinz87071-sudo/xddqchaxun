import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MANUAL_CAPTCHA_BROKER_TOKEN_ENV,
  MANUAL_CAPTCHA_BROKER_URL_ENV,
  MANUAL_CAPTCHA_APP_ID,
  ManualCaptchaBroker,
  ManualCaptchaError,
  type ManualCaptchaChallenge,
} from './manualCaptchaBroker.ts'

interface HttpResult {
  status: number
  body: Record<string, unknown>
}

function requestJson(
  url: string,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const request = http.request(new URL(pathname, url), {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
    }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
      response.once('end', () => {
        try {
          resolve({
            status: response.statusCode || 0,
            body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
          })
        } catch (error) {
          reject(error)
        }
      })
    })
    request.once('error', reject)
    if (body !== undefined) request.write(JSON.stringify(body))
    request.end()
  })
}

function challengeRequest(overrides: Record<string, unknown> = {}) {
  return {
    attemptId: 'attempt-7f436',
    appid: MANUAL_CAPTCHA_APP_ID,
    accountLabel: '测***号',
    timeoutSeconds: 30,
    ...overrides,
  }
}

function proof(overrides: Record<string, unknown> = {}) {
  return {
    attemptId: 'attempt-7f436',
    appid: MANUAL_CAPTCHA_APP_ID,
    ret: 0,
    ticket: 'captcha-ticket-safe',
    randstr: 'rand-safe-123',
    ...overrides,
  }
}

function challengeId(body: Record<string, unknown>): string {
  return String(body.id || '')
}

function expectBrokerErrorStatus(operation: () => void, status: number) {
  let caught: unknown
  try {
    operation()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(ManualCaptchaError)
  expect((caught as ManualCaptchaError).status).toBe(status)
}

describe('ManualCaptchaBroker', () => {
  let broker: ManualCaptchaBroker | null = null
  let sessions: Array<{ close(): void }> = []

  afterEach(async () => {
    for (const session of sessions) session.close()
    sessions = []
    await broker?.close()
    broker = null
  })

  async function startBroker() {
    broker = new ManualCaptchaBroker()
    await broker.start()
    const session = broker.createSession({ ownerUserId: 42, source: 'guild-overview', jobId: 'job-123' })
    sessions.push(session)
    const url = session.environment[MANUAL_CAPTCHA_BROKER_URL_ENV]!
    const token = session.environment[MANUAL_CAPTCHA_BROKER_TOKEN_ENV]!
    return { broker, session, url, token }
  }

  async function createChallenge(url: string, token: string, body = challengeRequest()) {
    return await requestJson(url, token, 'POST', '/challenge', body)
  }

  it('binds the listener to IPv4 loopback and emits a private per-child session token', async () => {
    const { broker: activeBroker, session, url, token } = await startBroker()
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(Buffer.from(token, 'base64url')).toHaveLength(32)
    expect(activeBroker.createSession({ ownerUserId: 43, source: 'other', jobId: 'job-456' }).environment)
      .toHaveProperty(MANUAL_CAPTCHA_BROKER_TOKEN_ENV)
    expect(session.environment[MANUAL_CAPTCHA_BROKER_URL_ENV]).toBe(url)
    await activeBroker.start()
  })

  it('keeps metadata bound to the creating session and exposes only masked metadata', async () => {
    const { broker: activeBroker, url, token } = await startBroker()
    const response = await createChallenge(url, token, challengeRequest({
      source: 'spoofed-source',
      jobId: 'spoofed-job',
      password: 'private-password-must-not-leak',
    }))
    expect(response.status).toBe(201)
    expect(response.body).toMatchObject({
      attemptId: 'attempt-7f436',
      appid: MANUAL_CAPTCHA_APP_ID,
      accountLabel: '测***号',
      source: 'guild-overview',
      jobId: 'job-123',
    })
    expect(JSON.stringify(response.body)).not.toContain('private-password-must-not-leak')
    expect(JSON.stringify(activeBroker.list({ id: 42, role: 'member' }))).not.toContain(token)
    expect(JSON.stringify(activeBroker.list({ id: 42, role: 'member' }))).not.toContain('private-password-must-not-leak')
    expect(activeBroker.list({ id: 42, role: 'member' })).toHaveLength(1)
    expect(activeBroker.list({ id: 99, role: 'member' })).toEqual([])
    expect(activeBroker.list({ id: 5, role: 'admin' })).toHaveLength(1)
  })

  it('limits system-owner challenges to admins while preserving positive website-user identities', async () => {
    const { broker: activeBroker } = await startBroker()
    const systemSession = activeBroker.createSession({
      ownerUserId: 0,
      source: 'registration-discovery',
      jobId: 'system-discovery-1',
    })
    sessions.push(systemSession)
    const url = systemSession.environment[MANUAL_CAPTCHA_BROKER_URL_ENV]!
    const token = systemSession.environment[MANUAL_CAPTCHA_BROKER_TOKEN_ENV]!

    const first = await createChallenge(url, token, challengeRequest({ attemptId: 'system-attempt-cancel' }))
    expect(first.status).toBe(201)
    const firstId = challengeId(first.body)
    expect(activeBroker.list({ id: 42, role: 'member' })).toEqual([])
    expect(activeBroker.list({ id: 5, role: 'admin' })).toHaveLength(1)

    expectBrokerErrorStatus(
      () => activeBroker.list({ id: 0, role: 'member' }),
      401,
    )
    expectBrokerErrorStatus(
      () => activeBroker.submit(firstId, { id: 42, role: 'member' }, proof({ attemptId: 'system-attempt-cancel' })),
      403,
    )
    expectBrokerErrorStatus(
      () => activeBroker.cancel(firstId, { id: 42, role: 'member' }),
      403,
    )
    expectBrokerErrorStatus(
      () => activeBroker.submit(firstId, { id: 0, role: 'member' }, proof({ attemptId: 'system-attempt-cancel' })),
      401,
    )
    expectBrokerErrorStatus(
      () => activeBroker.cancel(firstId, { id: 0, role: 'member' }),
      401,
    )

    activeBroker.cancel(firstId, { id: 5, role: 'admin' })
    expect((await requestJson(url, token, 'GET', '/challenge/' + firstId)).body)
      .toEqual({ state: 'cancelled' })

    const second = await createChallenge(url, token, challengeRequest({ attemptId: 'system-attempt-submit' }))
    expect(second.status).toBe(201)
    const secondId = challengeId(second.body)
    activeBroker.submit(secondId, { id: 5, role: 'admin' }, proof({ attemptId: 'system-attempt-submit' }))
    expect(activeBroker.list({ id: 5, role: 'admin' })).toEqual([])
    expect(activeBroker.list({ id: 42, role: 'member' })).toEqual([])
    expect((await requestJson(url, token, 'GET', '/challenge/' + secondId)).body).toEqual({
      state: 'submitted',
      proof: {
        attemptId: 'system-attempt-submit',
        appid: MANUAL_CAPTCHA_APP_ID,
        ret: 0,
        ticket: 'captcha-ticket-safe',
        randstr: 'rand-safe-123',
      },
    })
  })

  it('authorizes owner/admin and permits exactly one proof submission and one internal proof take', async () => {
    const { broker: activeBroker, url, token } = await startBroker()
    const response = await createChallenge(url, token)
    const id = challengeId(response.body)
    const record = activeBroker.list({ id: 42, role: 'member' })[0] as ManualCaptchaChallenge
    expect(record.id).toBe(id)

    expect(() => activeBroker.submit(id, { id: 99, role: 'member' }, proof())).toThrowError(ManualCaptchaError)
    expect(activeBroker.list({ id: 42, role: 'member' })).toHaveLength(1)
    activeBroker.submit(id, { id: 5, role: 'admin' }, proof({ errorCode: 0 }))
    expect(activeBroker.list({ id: 42, role: 'member' })).toEqual([])
    expect(activeBroker.list({ id: 5, role: 'admin' })).toEqual([])

    const firstTake = await requestJson(url, token, 'GET', `/challenge/${id}`)
    expect(firstTake).toEqual({
      status: 200,
      body: {
        state: 'submitted',
        proof: {
          attemptId: 'attempt-7f436',
          appid: MANUAL_CAPTCHA_APP_ID,
          ret: 0,
          errorCode: 0,
          ticket: 'captcha-ticket-safe',
          randstr: 'rand-safe-123',
        },
      },
    })
    expect(await requestJson(url, token, 'GET', `/challenge/${id}`)).toEqual({
      status: 200,
      body: { state: 'submitted' },
    })
    expect(() => activeBroker.submit(id, { id: 42, role: 'member' }, proof())).toThrowError(ManualCaptchaError)

    const next = await createChallenge(url, token, challengeRequest({ attemptId: 'attempt-next' }))
    expect(next.status).toBe(201)
  })

  it('rejects mismatched or malformed proof without completing the pending challenge', async () => {
    const { broker: activeBroker, url, token } = await startBroker()
    const response = await createChallenge(url, token)
    const id = challengeId(response.body)
    const invalidProofs = [
      proof({ attemptId: 'another-attempt' }),
      proof({ appid: 'wrong-app' }),
      proof({ ret: 1 }),
      proof({ errorCode: 1 }),
      proof({ ticket: 'contains space' }),
      proof({ randstr: 'trerror_1001' }),
      proof({ secret: 'unexpected-field' }),
    ]
    for (const invalid of invalidProofs) {
      expect(() => activeBroker.submit(id, { id: 42, role: 'member' }, invalid))
        .toThrowError(ManualCaptchaError)
    }
    expect(activeBroker.list({ id: 42, role: 'member' })).toHaveLength(1)
    expect((await requestJson(url, token, 'GET', `/challenge/${id}`)).body).toEqual({ state: 'waiting' })
  })

  it('enforces the loopback Host and rejects every browser Origin header', async () => {
    const { url, token } = await startBroker()
    expect((await requestJson(url, token, 'POST', '/challenge', challengeRequest(), {
      Origin: 'http://127.0.0.1',
    })).status).toBe(403)
    expect((await requestJson(url, token, 'POST', '/challenge', challengeRequest(), {
      Host: 'localhost:1',
    })).status).toBe(403)
    expect((await createChallenge(url, token)).status).toBe(201)
  })

  it('expires by monotonic timeout, returns no proof, and refuses late submit', async () => {
    const { broker: activeBroker, url, token } = await startBroker()
    const response = await createChallenge(url, token, challengeRequest({ timeoutSeconds: 1 }))
    const id = challengeId(response.body)
    await new Promise(resolve => setTimeout(resolve, 1_050))
    expect(activeBroker.list({ id: 42, role: 'member' })).toEqual([])
    expect(await requestJson(url, token, 'GET', `/challenge/${id}`)).toEqual({
      status: 200,
      body: { state: 'expired' },
    })
    expect(() => activeBroker.submit(id, { id: 42, role: 'member' }, proof()))
      .toThrowError(ManualCaptchaError)
  })

  it('supports public cancellation, internal DELETE cleanup, and session-exit cleanup', async () => {
    const { broker: activeBroker, session, url, token } = await startBroker()
    const first = await createChallenge(url, token)
    const firstId = challengeId(first.body)
    activeBroker.submit(firstId, { id: 42, role: 'member' }, proof())
    activeBroker.cancel(firstId, { id: 42, role: 'member' })
    expect(await requestJson(url, token, 'GET', `/challenge/${firstId}`)).toEqual({
      status: 200,
      body: { state: 'cancelled' },
    })

    const second = await createChallenge(url, token, challengeRequest({ attemptId: 'attempt-delete' }))
    const secondId = challengeId(second.body)
    expect(await requestJson(url, token, 'DELETE', `/challenge/${secondId}`)).toEqual({
      status: 200,
      body: { state: 'cancelled' },
    })

    const third = await createChallenge(url, token, challengeRequest({ attemptId: 'attempt-exit' }))
    session.close()
    expect(activeBroker.list({ id: 42, role: 'member' })).toEqual([])
    expect((await requestJson(url, token, 'GET', `/challenge/${challengeId(third.body)}`)).status).toBe(401)
  })

  it('fails closed on body overflow, missing tokens, and a closed broker', async () => {
    const { broker: activeBroker, url, token } = await startBroker()
    expect((await requestJson(url, 'invalid-token', 'GET', '/challenge/00000000-0000-4000-8000-000000000000')).status)
      .toBe(401)
    const largeBody = { ...challengeRequest(), padding: 'x'.repeat(13 * 1024) }
    expect((await requestJson(url, token, 'POST', '/challenge', largeBody)).status).toBe(413)
    await activeBroker.close()
    expect(() => activeBroker.createSession({ ownerUserId: 42, source: 'guild-overview', jobId: 'job-closed' }))
      .toThrowError(ManualCaptchaError)
  })
})
