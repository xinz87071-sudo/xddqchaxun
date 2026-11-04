import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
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
import { sendAuthError, sendJson } from './http/response.ts'
import {
  createAdminUserPasswordResetRouteHandler,
  type AdminUserPasswordResetAuditDetails,
} from './adminUserPasswordResetRoutes.ts'

const fixturePrefix = 'wendingtai-admin-password-reset-http-'

async function removeFixture(directory: string) {
  if (path.dirname(directory) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith(fixturePrefix)) {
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

async function closeServer(server: Server) {
  if (!server.listening) return
  const closed = new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })
  server.closeAllConnections()
  await closed
}

const alliance = {
  allianceId: 1,
  allianceName: 'Fixture妖盟',
  regionId: 410,
  regionName: 'Fixture区域',
  unionId: 'fixture-union-410',
}

function registerFixtureUser(
  service: SiteAuthService,
  username: string,
  password: string,
  gameRoleId: string,
  gameRoleName: string,
) {
  return service.register({ username, password, gameRoleId, gameRoleName, alliance })
}

function cookieFromSetCookie(value: string | null) {
  const cookie = value?.split(';', 1)[0]
  if (!cookie) throw new Error('fixture login did not issue a session cookie')
  return cookie
}

function tokenFromCookie(cookie: string) {
  const separator = cookie.indexOf('=')
  return separator < 0 ? '' : decodeURIComponent(cookie.slice(separator + 1))
}

/**
 * Confirms the adapter is mounted in the actual website API middleware after
 * the existing cookie lookup, rather than existing only as an unused module.
 */
it('keeps the password-reset route wired into the existing application middleware chain', async () => {
  const application = await readFile(new URL('./application.ts', import.meta.url), 'utf8')
  const assembly = await readFile(new URL('./http/pluginAssembly.ts', import.meta.url), 'utf8')
  const declaration = application.match(
    /const\s+([A-Za-z_$][\w$]*)\s*=\s*createAdminUserPasswordResetRouteHandler\s*\(\s*\{/,
  )

  expect(application).toMatch(/import\s*\{\s*createAdminUserPasswordResetRouteHandler\s*\}\s*from\s*['"]\.\/adminUserPasswordResetRoutes\.ts['"]/)
  expect(declaration).not.toBeNull()
  if (!declaration) throw new Error('application.ts does not initialize the password-reset route handler')

  const handlerName = declaration[1]
  const registrationStart = declaration.index || 0
  const registration = application.slice(registrationStart, registrationStart + 900)
  expect(registration).toMatch(/\bsiteAuth\b/)
  expect(registration).toMatch(/\bsendJson\b/)
  expect(registration).toMatch(/\bsendAuthError\b/)
  expect(registration).toMatch(/\baudit\s*:/)

  const apiStart = application.indexOf('function apiMiddleware()')
  expect(apiStart).toBeGreaterThanOrEqual(0)
  const apiMiddleware = application.slice(apiStart)
  const localUserLookup = apiMiddleware.indexOf('const localUser = siteAuth.authenticate(sessionToken)')
  const routeCall = new RegExp(
    `if\\s*\\(\\s*await\\s+${handlerName}\\s*\\(\\s*\\{\\s*req\\s*,\\s*res\\s*,\\s*pathname\\s*,\\s*localUser\\s*\\}\\s*\\)\\s*\\)\\s*return`,
  )
  const routeCallIndex = apiMiddleware.search(routeCall)
  expect(localUserLookup).toBeGreaterThanOrEqual(0)
  expect(routeCallIndex).toBeGreaterThan(localUserLookup)

  expect(application).toMatch(/createSecurityMiddleware\(/)
  expect(application).toMatch(/createHttpMiddlewareAssembly\(\s*securityMiddleware\(\)\s*,\s*localDataMiddleware\(plannerHandler\)\s*,\s*apiMiddleware\(\)/)
  expect(assembly).toMatch(/return\s*\[\s*security\s*,\s*localData\s*,\s*api\s*\]/)
})

/**
 * Exercises the real route adapter, security middleware, website session cookie,
 * SiteAuthService, and its temporary SQLite state end-to-end over local HTTP.
 */
it('requires an Origin-protected admin session and resets only the URL-selected user to its username', async () => {
  const directory = path.resolve(await mkdtemp(path.join(os.tmpdir(), fixturePrefix)))
  let auth: SiteAuthService | undefined
  let server: Server | undefined
  try {
    const historyPath = path.join(directory, 'history.sqlite3')
    const history = new DatabaseSync(historyPath)
    history.exec(`
      create table member_union_status (
        region_id integer, union_id text, player_id text, player_name text, departed_at text
      );
      create table union_power_history (
        region_id integer, union_id text, total_power text, recorded_at text
      );
      insert into member_union_status values
        (410, 'fixture-union-410', '31127460001', '目标角色', null),
        (410, 'fixture-union-410', '31127460002', '诱饵角色', null),
        (410, 'fixture-union-410', '31127460003', '普通角色', null);
      insert into union_power_history values
        (410, 'fixture-union-410', '123456', '2026-10-09T00:00:00Z');
    `)
    history.close()

    const adminSeedPath = path.join(directory, 'fixture-admin.json')
    await writeFile(adminSeedPath, JSON.stringify({
      username: 'fixture_admin',
      password: 'FixtureAdmin12345',
      displayName: 'Fixture管理员',
    }))
    auth = new SiteAuthService({
      authDbPath: path.join(directory, 'auth.sqlite3'),
      historyDbPath: historyPath,
      adminSeedPath,
      miniIdentitySecret: 'isolated-fixture-only-mini-secret',
    })

    const targetPassword = 'TargetOldPassword123'
    const decoyPassword = 'DecoyOldPassword123'
    const target = registerFixtureUser(auth, 'fixture_target', targetPassword, '31127460001', '目标角色')
    const targetSecondSession = auth.login('fixture_target', targetPassword)
    const decoy = registerFixtureUser(auth, 'fixture_decoy', decoyPassword, '31127460002', '诱饵角色')
    registerFixtureUser(auth, 'fixture_operator', 'OperatorOldPassword123', '31127460003', '普通角色')

    const bindingCode = auth.createMiniBindingCode(target.user)
    const miniSession = auth.issueMiniToken('fixture-password-reset-openid')
    auth.claimMiniBindingCodeForToken(bindingCode.code, miniSession.token)
    expect(auth.authenticateMiniBoundUser(miniSession.token)?.id).toBe(target.user.id)

    const auditEvents: Array<{ adminId: number; details: AdminUserPasswordResetAuditDetails }> = []
    const routeHandler = createAdminUserPasswordResetRouteHandler({
      siteAuth: auth,
      sendJson,
      sendAuthError,
      audit: (_req, admin, details) => {
        auditEvents.push({ adminId: admin.id, details })
      },
    })

    const config: SecurityConfig = {
      allowedHosts: new Set(['127.0.0.1']),
      allowedOrigins: new Set(),
      trustProxy: false,
      requireOrigin: true,
      secureCookies: false,
      maxBodyBytes: 65_536,
      allowDevInlineScripts: true,
    }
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
          sendJson(res, 500, { ok: false, error: 'fixture_internal_error' })
          return
        }
        void (async () => {
          try {
            const body = await readLimitedBody(req, config.maxBodyBytes)
            const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname

            // Use the real SiteAuthService login and website cookie format so
            // the reset request enters the handler through real session lookup.
            if (pathname === '/api/user/login' && req.method === 'POST') {
              const input = parseJsonBody(body)
              const login = auth!.login(input.username, input.password)
              res.setHeader('Set-Cookie', sessionCookie(login.token, 30 * 24 * 60 * 60, false))
              sendJson(res, 200, { ok: true, user: login.user })
              return
            }

            const localUser = auth!.authenticate(requestSessionToken(req))
            if (await routeHandler({ req, res, pathname, localUser })) return
            sendJson(res, 404, { ok: false, error: 'not_found' })
          } catch (error) {
            if (error instanceof RequestSecurityError) {
              sendJson(res, error.status, { ok: false, error: error.code, message: error.message })
              return
            }
            try {
              sendAuthError(res, error)
            } catch {
              sendJson(res, 500, { ok: false, error: 'fixture_internal_error' })
            }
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
      cookie?: string
      origin?: string
      body?: unknown
    } = {}) => fetch(`${base}${route}`, {
      method: options.method || 'GET',
      headers: {
        ...(options.cookie ? { Cookie: options.cookie } : {}),
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(options.origin === undefined ? {} : { Origin: options.origin }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(10_000),
    })

    const login = async (username: string, password: string) => {
      const response = await request('/api/user/login', {
        method: 'POST',
        origin: base,
        body: { username, password },
      })
      expect(response.status).toBe(200)
      return {
        cookie: cookieFromSetCookie(response.headers.get('set-cookie')),
        body: await response.json() as { user: { id: number; username: string; role: string } },
      }
    }

    const adminLogin = await login('fixture_admin', 'FixtureAdmin12345')
    const ordinaryLogin = await login('fixture_operator', 'OperatorOldPassword123')
    const adminCookie = adminLogin.cookie
    const adminToken = tokenFromCookie(adminCookie)
    const resetPath = `/api/admin/users/${target.user.id}/reset-password`

    const assertTargetStillUnaffected = () => {
      expect(auth!.authenticate(target.token)?.id).toBe(target.user.id)
      expect(auth!.authenticate(targetSecondSession.token)?.id).toBe(target.user.id)
      expect(auth!.authenticateMiniToken(miniSession.token)).not.toBeNull()
      const passwordProbe = auth!.login(target.user.username, targetPassword)
      expect(passwordProbe.user.id).toBe(target.user.id)
      auth!.logout(passwordProbe.token)
    }

    expect(adminLogin.body.user).toMatchObject({ username: 'fixture_admin', role: 'admin' })
    expect(ordinaryLogin.body.user).toMatchObject({ username: 'fixture_operator', role: 'user' })

    const anonymousAttempt = await request(resetPath, {
      method: 'POST',
      origin: base,
      body: {},
    })
    expect(anonymousAttempt.status).toBe(403)
    expect(await anonymousAttempt.json()).toMatchObject({ error: 'admin_required' })

    const ordinaryAttempt = await request(resetPath, {
      method: 'POST',
      cookie: ordinaryLogin.cookie,
      origin: base,
      body: {},
    })
    expect(ordinaryAttempt.status).toBe(403)
    expect(await ordinaryAttempt.json()).toMatchObject({ error: 'admin_required' })
    assertTargetStillUnaffected()

    const missingOrigin = await request(resetPath, { method: 'POST', cookie: adminCookie, body: {} })
    expect(missingOrigin.status).toBe(403)
    expect(await missingOrigin.json()).toMatchObject({ error: 'origin_required' })
    const badOrigin = await request(resetPath, {
      method: 'POST',
      cookie: adminCookie,
      origin: 'https://attacker.invalid',
      body: {},
    })
    expect(badOrigin.status).toBe(403)
    expect(await badOrigin.json()).toMatchObject({ error: 'origin_not_allowed' })
    assertTargetStillUnaffected()

    const wrongMethod = await request(resetPath, { method: 'GET', cookie: adminCookie, origin: base })
    expect(wrongMethod.status).toBe(405)
    expect(wrongMethod.headers.get('allow')).toBe('POST')
    expect(await wrongMethod.json()).toMatchObject({ error: 'method_not_allowed' })

    const malformedId = await request('/api/admin/users/not-a-number/reset-password', {
      method: 'POST', cookie: adminCookie, origin: base, body: {},
    })
    expect(malformedId.status).toBe(404)
    expect(await malformedId.json()).toMatchObject({ error: 'not_found' })

    const unknownPath = await request(`${resetPath}/extra`, {
      method: 'POST', cookie: adminCookie, origin: base, body: {},
    })
    expect(unknownPath.status).toBe(404)
    expect(await unknownPath.json()).toMatchObject({ error: 'not_found' })

    const nonexistentUser = await request('/api/admin/users/99999999/reset-password', {
      method: 'POST', cookie: adminCookie, origin: base, body: {},
    })
    expect(nonexistentUser.status).toBe(404)
    expect(await nonexistentUser.json()).toMatchObject({ error: 'user_not_found' })
    assertTargetStillUnaffected()

    const protectedAdminTarget = await request(`/api/admin/users/${adminLogin.body.user.id}/reset-password`, {
      method: 'POST', cookie: adminCookie, origin: base, body: {},
    })
    expect(protectedAdminTarget.status).toBe(403)
    expect(await protectedAdminTarget.json()).toMatchObject({ error: 'admin_account_protected' })
    expect(auth.authenticate(adminToken)?.id).toBe(adminLogin.body.user.id)
    expect(auth.login('fixture_admin', 'FixtureAdmin12345').user.role).toBe('admin')

    expect(auditEvents).toHaveLength(0)
    assertTargetStillUnaffected()

    const attackerChosenPassword = 'AttackerChosenPassword789'
    const success = await request(resetPath, {
      method: 'POST',
      cookie: adminCookie,
      origin: base,
      body: {
        newPassword: attackerChosenPassword,
        username: decoy.user.username,
      },
    })
    expect(success.status).toBe(200)
    const result = await success.json() as {
      ok: boolean
      user: Record<string, unknown>
      revokedSessions: number
      revokedMiniSessions: number
    }
    expect(result).toMatchObject({
      ok: true,
      user: { id: target.user.id, username: target.user.username },
      revokedSessions: 2,
      revokedMiniSessions: 1,
    })
    expect(result).not.toHaveProperty('password')
    expect(result).not.toHaveProperty('passwordHash')
    expect(result).not.toHaveProperty('password_hash')
    expect(result.user).not.toHaveProperty('password')
    expect(result.user).not.toHaveProperty('passwordHash')
    expect(result.user).not.toHaveProperty('password_hash')
    expect(JSON.stringify(result)).not.toMatch(/password_hash|passwordHash|scrypt\$/i)

    expect(auth.authenticate(target.token)).toBeNull()
    expect(auth.authenticate(targetSecondSession.token)).toBeNull()
    expect(auth.authenticateMiniToken(miniSession.token)).toBeNull()
    expect(auth.authenticateMiniBoundUser(miniSession.token)).toBeNull()
    expect(auth.authenticate(adminToken)?.id).toBe(adminLogin.body.user.id)
    expect(() => auth!.login(target.user.username, targetPassword)).toThrow()
    expect(() => auth!.login(target.user.username, attackerChosenPassword)).toThrow()
    expect(auth.login(target.user.username, target.user.username).user.id).toBe(target.user.id)
    expect(auth.login(decoy.user.username, decoyPassword).user.id).toBe(decoy.user.id)

    expect(auditEvents).toHaveLength(1)
    const audit = auditEvents[0]
    expect(audit.adminId).toBe(adminLogin.body.user.id)
    expect(audit.details).toEqual({
      targetUserId: target.user.id,
      revokedSessions: 2,
      revokedMiniSessions: 1,
    })
    expect(Object.keys(audit.details).some((key) => /password|hash/i.test(key))).toBe(false)
    expect(JSON.stringify(audit)).not.toMatch(/password|hash|AttackerChosenPassword789|TargetOldPassword123|DecoyOldPassword123/i)
  } finally {
    if (server) await closeServer(server)
    auth?.close()
    await removeFixture(directory)
  }
}, 120_000)
