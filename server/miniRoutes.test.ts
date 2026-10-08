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
