import { createServer, type IncomingMessage, type Server } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { SiteAuthService } from './siteAuth.ts'
import {
  parseJsonBody,
  readLimitedBody,
  requestSessionToken,
  RequestSecurityError,
  sessionCookie,
  type SecurityConfig,
} from './security.ts'
import { createSecurityMiddleware } from './http/securityPlugin.ts'
import { sendJson } from './http/response.ts'
import { createMiniDiscoveryRouteHandler } from './miniDiscoveryRoutes.ts'
import { submitRegistrationDiscovery } from './registrationDiscoverySubmission.ts'

const prefix = 'wendingtai-mini-discovery-http-'

async function removeFixture(directory: string) {
  if (path.dirname(directory) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith(prefix)) {
    throw new Error('Refusing non-fixture cleanup')
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(directory, { recursive: true, force: true })
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if ((code !== 'EBUSY' && code !== 'EPERM') || attempt >= 5) throw error
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)))
    }
  }
}

interface FixtureJob {
  id: string
  unionId: string
  status: string
  phase: string
  adminError: string
}

function publicJob(job: FixtureJob) {
  return Object.fromEntries(Object.entries(job).filter(([key]) => key !== 'adminError'))
}

async function closeServer(server: Server) {
  if (!server.listening) return
  const closed = new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })
  server.closeAllConnections()
  await closed
}

/** Exercises real HTTP/security/auth/route/submission code against an isolated in-memory job store. */
it('admits ordinary mini guests, denies cookie/review privilege crossover, and serves only public fixture jobs', async () => {
  const directory = path.resolve(await mkdtemp(path.join(os.tmpdir(), prefix)))
  let auth: SiteAuthService | undefined
  let server: Server | undefined
  try {
    const adminSeedPath = path.join(directory, 'fixture-admin.json')
    await writeFile(adminSeedPath, JSON.stringify({
      username: 'disc_fixture_admin',
      password: 'FixtureAdmin12345',
      displayName: 'fixture管理员',
    }))
    auth = new SiteAuthService({
      authDbPath: ':memory:',
      historyDbPath: path.join(directory, 'unused-history.sqlite3'),
      adminSeedPath,
      miniIdentitySecret: 'fixture-only-mini-discovery-secret',
    })

    const guest = auth.issueMiniToken('fixture-mini-discovery-guest')
    expect(guest.identity.reviewAccess).not.toBe(true)
    const reviewCode = auth.createMiniReviewBindingCode({
      regionId: 1,
      regionName: 'fixture山1-山20',
      unionId: '3100019999',
      allianceName: 'fixture审核妖盟',
    })
    const reviewToken = auth.issueMiniToken('fixture-mini-discovery-review').token
    auth.claimMiniBindingCodeForToken(reviewCode.code, reviewToken)
    expect(auth.authenticateMiniToken(reviewToken)?.reviewAccess).toBe(true)
    const adminLogin = auth.login('disc_fixture_admin', 'FixtureAdmin12345')
    expect(auth.authenticate(adminLogin.token)?.role).toBe('admin')
    const adminCookie = sessionCookie(adminLogin.token, 30 * 24 * 60 * 60, false).split(';')[0]

    // The queue/job store is deterministic and isolated: this fixture never launches collectors or reads runtime data.
    const excluded = new Set(['3100010001'])
    const activeJobs = new Map<string, string>()
    const jobs = new Map<string, FixtureJob>()
    const starts: string[] = []
    let busy = false
    let rateLimited = false
    let rateConsumptions = 0
    let startFailure = false
    let readFailure = false
    let readRateLimited = false
    let readCalls = 0
    const config: SecurityConfig = {
      allowedHosts: new Set(['127.0.0.1']),
      allowedOrigins: new Set(),
      trustProxy: false,
      requireOrigin: true,
      secureCookies: false,
      maxBodyBytes: 65_536,
      allowDevInlineScripts: true,
    }
    const submitSharedRegistrationDiscovery = (unionId: unknown, req: IncomingMessage) => (
      submitRegistrationDiscovery(unionId, req.socket.remoteAddress || 'fixture-client', {
        isExcluded: (id) => excluded.has(id),
        activeJobId: (id) => activeJobs.get(id),
        isBusy: () => busy,
        consumeRate: () => { rateConsumptions += 1; return !rateLimited },
        start: async (id) => {
          if (startFailure) throw new Error('fixture-private-start-stack')
          const jobId = randomUUID()
          starts.push(id)
          activeJobs.set(id, jobId)
          jobs.set(jobId, { id: jobId, unionId: id, status: 'queued', phase: 'fixture-queued', adminError: 'fixture-private-admin-error' })
          return jobId
        },
        read: async (jobId) => jobs.get(jobId) || null,
      })
    )
    const miniDiscoveryRouteHandler = createMiniDiscoveryRouteHandler({
      siteAuth: auth,
      sendJson,
      submit: submitSharedRegistrationDiscovery,
      read: async (jobId) => {
        readCalls += 1
        if (readFailure) throw new Error('fixture-private-read-stack')
        const job = jobs.get(jobId)
        return job ? publicJob(job) : null
      },
      allowRead: (_req, res) => {
        if (!readRateLimited) return true
        sendJson(res, 429, { error: 'mini_discovery_poll_rate_limited' })
        return false
      },
    })
    const securityMiddleware = createSecurityMiddleware({
      config,
      sendJson,
      requestSiteUser: (req) => auth?.authenticate(requestSessionToken(req)) || null,
      auditRequest: () => {},
      securityMonitor: { record: () => {} },
    })

    server = createServer((req, res) => {
      securityMiddleware(req, res, (securityError) => {
        if (securityError) {
          sendJson(res, 500, { error: 'fixture_internal_error' })
          return
        }
        void (async () => {
          try {
            const body = await readLimitedBody(req, config.maxBodyBytes)
            const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
            if (await miniDiscoveryRouteHandler({ req, res, pathname, body })) return
            if (pathname === '/api/registration/discovery' && req.method === 'POST') {
              const input = parseJsonBody(body)
              const result = await submitSharedRegistrationDiscovery(input.unionId, req)
              sendJson(res, result.status, result.body)
              return
            }
            sendJson(res, 404, { error: 'not_found' })
          } catch (error) {
            if (error instanceof RequestSecurityError) {
              sendJson(res, error.status, { error: error.code, message: error.message })
              return
            }
            sendJson(res, 500, { error: 'fixture_internal_error' })
          }
        })()
      })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('fixture server did not bind a TCP port')
    const base = `http://127.0.0.1:${address.port}`
    const request = (route: string, options: {
      method?: string
      token?: string
      cookie?: string
      body?: unknown
      rawBody?: string
      origin?: string
    } = {}) => fetch(`${base}${route}`, {
      method: options.method || 'GET',
      headers: {
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.cookie ? { Cookie: options.cookie } : {}),
        ...(options.body === undefined && options.rawBody === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(options.origin ? { Origin: options.origin } : {}),
      },
      ...(options.body === undefined && options.rawBody === undefined
        ? {}
        : { body: options.rawBody ?? JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(10_000),
    })

    const discoveryPath = '/api/mini/registration/discovery'
    const submit = (unionId: string, token: string | null = guest.token, cookie?: string) => request(discoveryPath, {
      method: 'POST', token: token || undefined, cookie, body: { unionId },
    })

    const missingBearer = await submit('3100010123', null, adminCookie)
    expect(missingBearer.status).toBe(401)
    expect(await missingBearer.json()).toMatchObject({ error: 'mini_auth_required' })
    const forgedBearer = await submit('3100010123', 'forged-mini-token-123', adminCookie)
    expect(forgedBearer.status).toBe(401)
    expect(await forgedBearer.json()).toMatchObject({ error: 'mini_token_expired' })
    const cookieGet = await request(`${discoveryPath}/${randomUUID()}`, { cookie: adminCookie })
    expect(cookieGet.status).toBe(401)
    expect(await cookieGet.json()).toMatchObject({ error: 'mini_auth_required' })

    const startsBeforeWrongMethods = starts.length
    const unsupportedSubmitMethod = await request(discoveryPath, { method: 'GET', token: guest.token })
    expect(unsupportedSubmitMethod.status).toBe(405)
    expect(unsupportedSubmitMethod.headers.get('allow')).toBe('POST')
    expect(await unsupportedSubmitMethod.json()).toMatchObject({ error: 'method_not_allowed' })
    const unsupportedJobMethod = await request(`${discoveryPath}/${randomUUID()}`, { method: 'POST', token: guest.token, origin: base })
    expect(unsupportedJobMethod.status).toBe(405)
    expect(unsupportedJobMethod.headers.get('allow')).toBe('GET')
    expect(await unsupportedJobMethod.json()).toMatchObject({ error: 'method_not_allowed' })
    expect(starts).toHaveLength(startsBeforeWrongMethods)

    const malformedUuid = await request(`${discoveryPath}/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, { token: guest.token })
    expect(malformedUuid.status).toBe(404)
    expect(await malformedUuid.json()).toMatchObject({ error: 'registration_discovery_not_found' })
    expect(jobs.size).toBe(0)

    const startedBeforeReview = starts.length
    const reviewSubmit = await submit('3100010124', reviewToken)
    expect(reviewSubmit.status).toBe(403)
    expect(await reviewSubmit.json()).toMatchObject({ error: 'mini_review_read_only' })
    expect(starts).toHaveLength(startedBeforeReview)

    const invalid = await submit('short')
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ error: 'invalid_union_id' })

    for (const rawBody of ['{', 'null', '[]', '{"unionId":{}}']) {
      const invalidBody = await request(discoveryPath, { method: 'POST', token: guest.token, rawBody })
      expect(invalidBody.status).toBe(400)
      const invalidBodyResult = await invalidBody.json()
      expect(invalidBodyResult).toMatchObject({ error: rawBody === '{' || rawBody === 'null' || rawBody === '[]' ? 'invalid_json' : 'invalid_union_id' })
      expect(JSON.stringify(invalidBodyResult)).not.toContain('stack')
    }
    const excludedSubmit = await submit('3100010001')
    expect(excludedSubmit.status).toBe(403)
    expect(await excludedSubmit.json()).toMatchObject({ error: 'alliance_excluded' })

    busy = true
    const busySubmit = await submit('3100010125')
    expect(busySubmit.status).toBe(409)
    expect(await busySubmit.json()).toMatchObject({ error: 'collection_busy' })
    busy = false

    rateLimited = true
    const limitedSubmit = await submit('3100010126')
    expect(limitedSubmit.status).toBe(429)
    expect(await limitedSubmit.json()).toMatchObject({ error: 'registration_discovery_rate_limited' })
    rateLimited = false

    const accepted = await submit('3100010127')
    expect(accepted.status).toBe(202)
    const acceptedBody = await accepted.json() as { jobId: string; status: string }
    expect(acceptedBody).toMatchObject({ status: 'queued' })
    expect(acceptedBody.jobId).toMatch(/^[0-9a-f-]{36}$/i)
    expect(starts).toEqual(['3100010127'])

    const consumptionsAfterFirstSubmit = rateConsumptions
    const duplicateAccepted = await submit('3100010127')
    expect(duplicateAccepted.status).toBe(202)
    expect(await duplicateAccepted.json()).toEqual(acceptedBody)
    const browserDuplicate = await request('/api/registration/discovery', {
      method: 'POST', body: { unionId: '3100010127' }, origin: base,
    })
    expect(browserDuplicate.status).toBe(202)
    expect(await browserDuplicate.json()).toEqual(acceptedBody)
    expect(starts).toEqual(['3100010127'])
    expect(rateConsumptions).toBe(consumptionsAfterFirstSubmit)

    const queued = await request(`${discoveryPath}/${acceptedBody.jobId}`, { token: guest.token })
    expect(queued.status).toBe(200)
    const queuedBody = await queued.json() as Record<string, unknown>
    expect(queuedBody).toMatchObject({ id: acceptedBody.jobId, status: 'queued' })
    expect(queuedBody).not.toHaveProperty('adminError')
    expect(JSON.stringify(queuedBody)).not.toContain('fixture-private-admin-error')

    const uppercaseId = await request(`${discoveryPath}/${acceptedBody.jobId.toUpperCase()}`, { token: guest.token })
    expect(uppercaseId.status).toBe(200)
    expect(await uppercaseId.json()).toMatchObject({ id: acceptedBody.jobId, status: 'queued' })

    const job = jobs.get(acceptedBody.jobId)!
    jobs.set(acceptedBody.jobId, { ...job, status: 'running', phase: 'fixture-running' })
    const running = await request(`${discoveryPath}/${acceptedBody.jobId}`, { token: guest.token })
    expect(running.status).toBe(200)
    expect(await running.json()).toMatchObject({ id: acceptedBody.jobId, status: 'running', phase: 'fixture-running' })

    jobs.set(acceptedBody.jobId, { ...job, status: 'success', phase: 'fixture-complete' })
    const completed = await request(`${discoveryPath}/${acceptedBody.jobId}`, { token: guest.token })
    expect(completed.status).toBe(200)
    const completedBody = await completed.json() as Record<string, unknown>
    expect(completedBody).toMatchObject({ id: acceptedBody.jobId, status: 'success', phase: 'fixture-complete' })
    expect(completedBody).not.toHaveProperty('adminError')
    expect(JSON.stringify(completedBody)).not.toContain('fixture-private-admin-error')

    jobs.set(acceptedBody.jobId, { ...job, status: 'failed', phase: 'fixture-failed', adminError: 'fixture-private-failure' })
    const failed = await request(`${discoveryPath}/${acceptedBody.jobId}`, { token: guest.token })
    expect(failed.status).toBe(200)
    const failedBody = await failed.json() as Record<string, unknown>
    expect(failedBody).toMatchObject({ id: acceptedBody.jobId, status: 'failed', phase: 'fixture-failed' })
    expect(failedBody).not.toHaveProperty('adminError')
    expect(JSON.stringify(failedBody)).not.toContain('fixture-private-failure')

    const missingJob = await request(`${discoveryPath}/${randomUUID()}`, { token: guest.token })
    expect(missingJob.status).toBe(404)
    expect(await missingJob.json()).toMatchObject({ error: 'registration_discovery_not_found' })

    const readsBeforeLimit = readCalls
    readRateLimited = true
    const limitedPoll = await request(`${discoveryPath}/${acceptedBody.jobId}`, { token: guest.token })
    expect(limitedPoll.status).toBe(429)
    expect(await limitedPoll.json()).toMatchObject({ error: 'mini_discovery_poll_rate_limited' })
    expect(readCalls).toBe(readsBeforeLimit)
    readRateLimited = false

    readFailure = true
    const readFailed = await request(`${discoveryPath}/${acceptedBody.jobId}`, { token: guest.token })
    expect(readFailed.status).toBe(500)
    const readFailedBody = await readFailed.json()
    expect(readFailedBody).toMatchObject({ error: 'internal_error' })
    expect(JSON.stringify(readFailedBody)).not.toContain('fixture-private-read-stack')
    readFailure = false

    startFailure = true
    const startFailed = await submit('3100010130')
    expect(startFailed.status).toBe(500)
    const startFailedBody = await startFailed.json()
    expect(startFailedBody).toMatchObject({ error: 'internal_error' })
    expect(JSON.stringify(startFailedBody)).not.toContain('fixture-private-start-stack')
    startFailure = false

    const browserRegistration = await request('/api/registration/discovery', {
      method: 'POST', body: { unionId: '3100010128' },
    })
    expect(browserRegistration.status).toBe(403)
    expect(await browserRegistration.json()).toMatchObject({ error: 'origin_required' })
    const unknownMiniWrite = await request('/api/mini/unknown/write', {
      method: 'POST', token: guest.token, body: { value: true },
    })
    expect(unknownMiniWrite.status).toBe(403)
    expect(await unknownMiniWrite.json()).toMatchObject({ error: 'origin_required' })
  } finally {
    if (server) await closeServer(server)
    auth?.close()
    await removeFixture(directory)
  }
}, 120_000)
