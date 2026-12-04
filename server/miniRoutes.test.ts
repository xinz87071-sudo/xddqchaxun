import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import type { SiteUser } from './siteAuth.ts'
import { SiteAuthError } from './siteAuth.ts'
import { createMiniRouteHandler, type MiniRouteDependencies } from './miniRoutes.ts'

const user: SiteUser = {
  id: 7,
  username: 'web-user',
  role: 'user',
  role_name: '道友',
  role_id: '31127467000',
  alliance_id: 1575,
  alliance_name: '钱来',
  region_id: 410,
  region_name: '鹿蹄9-朝歌20',
  union_id: '3112702255',
  total_power: '123456',
  parent_alliance: '',
  flagship_active: false,
  flagship_expires_at: null,
}

function request(pathname: string, method = 'GET', headers: Record<string, string> = {}) {
  return {
    req: { method, headers } as unknown as IncomingMessage,
    res: { setHeader: vi.fn(), end: vi.fn() } as unknown as ServerResponse,
    pathname,
    body: Buffer.from('{}'),
  }
}

function dependencies(overrides: Partial<MiniRouteDependencies> = {}) {
  return {
    siteAuth: {
      issueMiniToken: vi.fn(() => ({
        token: 'mini-token',
        expiresAt: '2026-09-17T00:00:00.000Z',
        identity: {
          identityId: 1,
          bound: false,
          miniBoundAt: null,
          unboundAt: null,
          rebindAvailableAt: null,
          siteUsername: null,
          siteUser: null,
          expiresAt: '2026-09-17T00:00:00.000Z',
        },
      })),
      authenticateMiniToken: vi.fn(() => null),
      claimMiniBindingCodeForToken: vi.fn(() => ({ bound: true, boundAt: '2026-08-18T00:00:00.000Z' })),
      createMiniBindingCode: vi.fn(() => ({ code: 'ABCD2345', expiresAt: '2026-08-18T00:10:00.000Z' })),
      getMiniBindingStatus: vi.fn(() => ({
        bound: false,
        miniBoundAt: null,
        unboundAt: null,
        rebindAvailableAt: null,
        siteUsername: null,
      })),
      unbindMiniIdentity: vi.fn(() => ({ rebindAvailableAt: '2026-08-25T00:00:00.000Z' })),
      unbindMiniIdentityForToken: vi.fn(() => ({ rebindAvailableAt: '2026-08-25T00:00:00.000Z' })),
    },
    exchangeWechatCode: vi.fn(async () => ({ openid: 'openid-a' })),
    sendJson: vi.fn(),
    sendAuthError: vi.fn(),
    enforceRateLimit: vi.fn(() => true),
    loginRateLimit: { bucket: 'mini-login', limit: 8, windowMs: 900_000 },
    bindingRateLimit: { bucket: 'mini-binding', limit: 20, windowMs: 600_000 },
    ...overrides,
  } as unknown as MiniRouteDependencies
}

describe('mini route handler', () => {
  it('logs a WeChat code in and returns a visitor bearer token', async () => {
    const deps = dependencies()
    const handle = createMiniRouteHandler(deps)
    const input = request('/api/mini/auth/login', 'POST')
    input.body = Buffer.from(JSON.stringify({ code: 'wx-code' }))

    expect(await handle(input)).toBe(true)
    expect(deps.exchangeWechatCode).toHaveBeenCalledWith('wx-code')
    expect(deps.sendJson).toHaveBeenCalledWith(input.res, 200, expect.objectContaining({
      ok: true,
      token: 'mini-token',
    }))
  })

  it('requires the current WeChat session before looking up a registration alliance', async () => {
    const lookup = vi.fn()
    const deps = dependencies()
    const handle = createMiniRouteHandler({ ...deps, findRegistrationAlliance: lookup, registerRateLimit: deps.loginRateLimit })
    const input = request('/api/mini/auth/register', 'POST')
    await handle(input)
    expect(deps.sendJson).toHaveBeenCalledWith(input.res, 401, expect.objectContaining({ error: 'mini_auth_required' }))
    expect(lookup).not.toHaveBeenCalled()
  })

  it('creates the shared account for the authenticated WeChat session and returns the rotated session', async () => {
    const identity = { identityId: 1, bound: true }
    const deps = dependencies()
    const alliance = { regionId: 410, regionName: '测试区', unionId: '3112702255', allianceName: '测试盟', allianceId: 1575 }
    const findRegistrationAlliance = vi.fn(async () => alliance)
    const registerMiniAccount = vi.fn(() => ({ token: 'new-token', expiresAt: 'later', identity }))
    const siteAuth = { ...deps.siteAuth, authenticateMiniToken: vi.fn(() => ({ ...identity, bound: false })), registerMiniAccount } as unknown as MiniRouteDependencies['siteAuth']
    const handle = createMiniRouteHandler({ ...deps, siteAuth, findRegistrationAlliance, registerRateLimit: deps.loginRateLimit })
    const input = request('/api/mini/auth/register', 'POST', { authorization: 'Bearer visitor-token' })
    const fields = { username: 'fixture-user', password: 'FixturePass1', gameRoleId: '123456789', gameRoleName: '测试道友' }
    input.body = Buffer.from(JSON.stringify({ ...fields, regionId: alliance.regionId, unionId: alliance.unionId }))
    await handle(input)
    expect(findRegistrationAlliance).toHaveBeenCalledWith(410, '3112702255')
    expect(registerMiniAccount).toHaveBeenCalledWith('visitor-token', { ...fields, alliance })
    expect(deps.sendJson).toHaveBeenCalledWith(input.res, 201, { ok: true, token: 'new-token', expiresAt: 'later', identity })
    expect(input.res.setHeader).not.toHaveBeenCalledWith('Set-Cookie', expect.anything())
  })

  it('checks the role against the selected alliance with a WeChat session without creating an account', async () => {
    const base = dependencies()
    const identity = base.siteAuth.issueMiniToken('fixture-wechat').identity
    const alliance = { regionId: 410, regionName: '测试山头', unionId: '3112702255', allianceName: '测试盟', allianceId: 1575 }
    const findRegistrationAlliance = vi.fn(async () => alliance)
    const verifyRegistrationMember = vi.fn(() => ({ gameRoleId: '123456789', gameRoleName: '测试道友' }))
    const registerMiniAccount = vi.fn()
    const deps = dependencies({
      siteAuth: {
        ...base.siteAuth, authenticateMiniToken: vi.fn(() => identity), verifyRegistrationMember, registerMiniAccount,
      } as MiniRouteDependencies['siteAuth'],
      findRegistrationAlliance,
      memberVerifyRateLimit: { bucket: 'member-verify', limit: 30, windowMs: 600_000 },
    })
    const handle = createMiniRouteHandler(deps)
    const pathname = '/api/mini/registration/member/verify'
    const missing = request(pathname, 'POST')
    await handle(missing)
    expect(deps.sendJson).toHaveBeenCalledWith(missing.res, 401, expect.objectContaining({ error: 'mini_auth_required' }))
    expect(findRegistrationAlliance).not.toHaveBeenCalled()

    const input = request(pathname, 'POST', { authorization: 'Bearer fixture-guest' })
    const fields = { gameRoleId: '123456789', gameRoleName: '测试道友' }
    input.body = Buffer.from(JSON.stringify({ ...fields, regionId: alliance.regionId, unionId: alliance.unionId }))
    await handle(input)
    expect(deps.enforceRateLimit).toHaveBeenCalledWith(input.req, input.res, deps.memberVerifyRateLimit)
    expect(findRegistrationAlliance).toHaveBeenCalledWith(410, '3112702255')
    expect(verifyRegistrationMember).toHaveBeenCalledWith({ ...fields, alliance })
    expect(registerMiniAccount).not.toHaveBeenCalled()
    expect(deps.sendJson).toHaveBeenCalledWith(input.res, 200, { ok: true })
  })

  it('rejects missing bearer tokens and protects website binding routes by site session', async () => {
    const deps = dependencies()
    const handle = createMiniRouteHandler(deps)
    const missing = request('/api/mini/me')

    await handle(missing)
    expect(deps.sendJson).toHaveBeenCalledWith(missing.res, 401, expect.objectContaining({
      error: 'mini_auth_required',
    }))

    const website = request('/api/mini/binding/code', 'POST')
    await handle({ ...website, localUser: null })
    expect(deps.sendJson).toHaveBeenCalledWith(website.res, 401, expect.objectContaining({
      error: 'authentication_required',
    }))
  })

  it('routes claim and unbind operations to the domain service', async () => {
    const deps = dependencies({
      siteAuth: {
        ...dependencies().siteAuth,
        authenticateMiniToken: vi.fn(() => ({
          identityId: 1,
          bound: false,
          miniBoundAt: null,
          unboundAt: null,
          rebindAvailableAt: null,
          siteUsername: null,
          siteUser: null,
          expiresAt: '2026-09-17T00:00:00.000Z',
        })),
      },
    })
    const handle = createMiniRouteHandler(deps)
    const claim = request('/api/mini/binding/claim', 'POST', { authorization: 'Bearer mini-token' })
    claim.body = Buffer.from(JSON.stringify({ code: 'ABCD2345' }))
    await handle(claim)
    expect(deps.siteAuth.claimMiniBindingCodeForToken).toHaveBeenCalledWith('ABCD2345', 'mini-token')

    const unbind = request('/api/mini/binding/unbind', 'POST')
    await handle({ ...unbind, localUser: user })
    expect(deps.siteAuth.unbindMiniIdentity).toHaveBeenCalledWith(user)

    const miniUnbind = request('/api/mini/binding/unbind-self', 'POST', { authorization: 'Bearer mini-token' })
    await handle(miniUnbind)
    expect(deps.siteAuth.unbindMiniIdentityForToken).toHaveBeenCalledWith('mini-token')
  })

  it('rate limits binding-code claims before authenticating or mutating the domain', async () => {
    const base = dependencies()
    const enforceRateLimit = vi.fn(() => false)
    const deps = dependencies({
      ...base,
      enforceRateLimit,
    })
    const handle = createMiniRouteHandler(deps)
    const claim = request('/api/mini/binding/claim', 'POST', { authorization: 'Bearer mini-token' })
    claim.body = Buffer.from(JSON.stringify({ code: 'ABCD2345' }))

    expect(await handle(claim)).toBe(true)
    expect(enforceRateLimit).toHaveBeenCalledWith(claim.req, claim.res, deps.bindingRateLimit)
    expect(deps.siteAuth.authenticateMiniToken).not.toHaveBeenCalled()
    expect(deps.siteAuth.claimMiniBindingCodeForToken).not.toHaveBeenCalled()
  })

  it('maps domain errors through the shared auth error sender', async () => {
    const deps = dependencies({
      exchangeWechatCode: vi.fn(async () => { throw new SiteAuthError('invalid_wechat_code', 401, '微信登录凭证无效') }),
    })
    const handle = createMiniRouteHandler(deps)
    const input = request('/api/mini/auth/login', 'POST')
    input.body = Buffer.from(JSON.stringify({ code: 'bad-code' }))

    await handle(input)
    expect(deps.sendAuthError).toHaveBeenCalledWith(input.res, expect.objectContaining({ code: 'invalid_wechat_code' }))
  })
})
