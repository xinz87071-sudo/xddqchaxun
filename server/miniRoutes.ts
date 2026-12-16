import type { IncomingMessage, ServerResponse } from 'node:http'
import { parseJsonBody } from './security.ts'
import { SiteAuthError, type SiteAllianceIdentity, type SiteAuthService, type SiteUser } from './siteAuth.ts'
import type { RequestRateLimitPolicy } from './http/rateLimit.ts'
import { isAttributeTrendColumnKey } from '../src/pages/attributeTrendColumns.ts'

export interface MiniRequest {
  req: IncomingMessage
  res: ServerResponse
  pathname: string
  body?: Buffer
  localUser?: SiteUser | null
}

export interface MiniRouteDependencies {
  siteAuth: Pick<
    SiteAuthService,
    | 'issueMiniToken'
    | 'loginMiniAccount'
    | 'registerMiniAccount'
    | 'verifyRegistrationMember'
    | 'authenticateMiniToken'
    | 'authenticateMiniBoundUser'
    | 'getAttributeTrendColumns'
    | 'setAttributeTrendColumns'
    | 'getMiniGuestAttributeTrendColumns'
    | 'setMiniGuestAttributeTrendColumns'
    | 'changeMiniPassword'
    | 'listMyAllianceMembershipHistory'
    | 'claimMiniBindingCodeForToken'
    | 'createMiniBindingCode'
    | 'getMiniBindingStatus'
    | 'unbindMiniIdentity'
    | 'unbindMiniIdentityForToken'
  >
  exchangeWechatCode: (code: string) => Promise<{ openid: string }>
  sendJson: (res: ServerResponse, status: number, value: unknown) => void
  sendAuthError: (res: ServerResponse, error: unknown) => void
  enforceRateLimit: (request: IncomingMessage, response: ServerResponse, policy: RequestRateLimitPolicy) => boolean
  loginRateLimit: RequestRateLimitPolicy
  accountLoginRateLimit: RequestRateLimitPolicy
  bindingRateLimit: RequestRateLimitPolicy
  registerRateLimit: RequestRateLimitPolicy
  memberVerifyRateLimit: RequestRateLimitPolicy
  findRegistrationAlliance: (regionId: number, unionId: string) => Promise<SiteAllianceIdentity | null>
}

function bearerToken(req: IncomingMessage) {
  const header = typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
  const match = header.match(/^Bearer\s+([A-Za-z0-9._~-]{1,512})$/i)
  return match?.[1] || null
}

function requireMiniIdentity(
  deps: MiniRouteDependencies,
  request: MiniRequest,
) {
  const token = bearerToken(request.req)
  if (!token) {
    deps.sendJson(request.res, 401, {
      ok: false,
      error: 'mini_auth_required',
      message: '请先在小程序中登录',
    })
    return null
  }
  const identity = deps.siteAuth.authenticateMiniToken(token)
  if (!identity) {
    deps.sendJson(request.res, 401, {
      ok: false,
      error: 'mini_token_expired',
      message: '小程序登录已失效，请重新登录',
    })
    return null
  }
  return { identity, token }
}

function requireSiteUser(deps: MiniRouteDependencies, request: MiniRequest) {
  if (request.localUser) return request.localUser
  deps.sendJson(request.res, 401, {
    ok: false,
    error: 'authentication_required',
    message: '请先登录网站账号',
  })
  return null
}

export function createMiniRouteHandler(deps: MiniRouteDependencies) {
  return async function handleMiniRoute(request: MiniRequest) {
    if (!request.pathname.startsWith('/api/mini/')) return false

    try {
      if (request.pathname === '/api/mini/auth/login' && request.req.method === 'POST') {
        if (!deps.enforceRateLimit(request.req, request.res, deps.loginRateLimit)) return true
        const input = parseJsonBody(request.body)
        const code = typeof input.code === 'string' ? input.code.trim() : ''
        if (!code) throw new SiteAuthError('invalid_wechat_code', 401, '微信登录凭证无效')
        const wechat = await deps.exchangeWechatCode(code)
        const result = deps.siteAuth.issueMiniToken(wechat.openid)
        deps.sendJson(request.res, 200, {
          ok: true,
          token: result.token,
          expiresAt: result.expiresAt,
          identity: result.identity,
        })
        return true
      }

      if (request.pathname === '/api/mini/auth/login-account' && request.req.method === 'POST') {
        if (!deps.enforceRateLimit(request.req, request.res, deps.accountLoginRateLimit)) return true
        const token = bearerToken(request.req)
        if (!token) throw new SiteAuthError('mini_auth_required', 401, '请先在小程序中登录')
        const input = parseJsonBody(request.body)
        const result = deps.siteAuth.loginMiniAccount(token, input.username, input.password)
        deps.sendJson(request.res, 200, { ok: true, ...result })
        return true
      }

      const registering = request.pathname === '/api/mini/auth/register'
      if (request.req.method === 'POST'
        && (registering || request.pathname === '/api/mini/registration/member/verify')) {
        const rateLimit = registering ? deps.registerRateLimit : deps.memberVerifyRateLimit
        if (!deps.enforceRateLimit(request.req, request.res, rateLimit)) return true
        const current = requireMiniIdentity(deps, request)
        if (!current) return true
        if (current.identity.reviewAccess) {
          throw new SiteAuthError('mini_review_read_only', 403, '审核体验账号不能注册')
        }
        const input = parseJsonBody(request.body)
        const regionId = typeof input.regionId === 'number' || typeof input.regionId === 'string'
          ? Number(input.regionId) : NaN
        const unionId = typeof input.unionId === 'string' ? input.unionId.trim() : ''
        const alliance = Number.isSafeInteger(regionId) && regionId > 0 && unionId
          ? await deps.findRegistrationAlliance(regionId, unionId) : null
        if (!alliance) throw new SiteAuthError('alliance_not_found', 404, '未找到所选妖盟')
        const member = { gameRoleId: input.gameRoleId, gameRoleName: input.gameRoleName, alliance }
        if (!registering) {
          deps.siteAuth.verifyRegistrationMember(member)
          deps.sendJson(request.res, 200, { ok: true })
          return true
        }
        const result = deps.siteAuth.registerMiniAccount(current.token, {
          ...member,
          username: input.username,
          password: input.password,
        })
        deps.sendJson(request.res, 201, { ok: true, ...result })
        return true
      }

      if (request.pathname === '/api/mini/me' && request.req.method === 'GET') {
        const current = requireMiniIdentity(deps, request)
        if (!current) return true
        deps.sendJson(request.res, 200, { ok: true, identity: current.identity })
        return true
      }

      if (request.pathname === '/api/mini/preferences/attribute-trend') {
        request.res.setHeader('Cache-Control', 'no-store')
        const current = requireMiniIdentity(deps, request)
        if (!current) return true
        const { identityId, siteUser, bound, reviewAccess } = current.identity
        if (reviewAccess) throw new SiteAuthError('mini_review_read_only', 403, '当前账号仅支持查看数据')
        if (bound && !siteUser) throw new SiteAuthError('authentication_required', 401, '请重新登录')
        const accountId = siteUser?.id ?? null
        const { siteAuth } = deps
        if (request.req.method === 'GET') {
          const columns = accountId === null
            ? siteAuth.getMiniGuestAttributeTrendColumns(identityId) : siteAuth.getAttributeTrendColumns(accountId)
          deps.sendJson(request.res, 200, { identityId, accountId, columns })
          return true
        }
        if (request.req.method !== 'POST') {
          request.res.setHeader('Allow', 'GET, POST')
          deps.sendJson(request.res, 405, { error: 'method_not_allowed' })
          return true
        }
        const input = parseJsonBody(request.body)
        // Reject a queued write from an earlier login or binding. Never select a row by client-supplied IDs.
        if (input.identityId !== identityId || input.accountId !== accountId) {
          throw new SiteAuthError('account_changed', 409, '登录账号已变化，请重新打开属性提升')
        }
        if (!Array.isArray(input.columns) || !input.columns.every(isAttributeTrendColumnKey)) {
          throw new SiteAuthError('invalid_attribute_trend_columns', 400, '属性提升列设置无效')
        }
        const columns = accountId === null
          ? siteAuth.setMiniGuestAttributeTrendColumns(identityId, input.columns)
          : siteAuth.setAttributeTrendColumns(accountId, input.columns)
        deps.sendJson(request.res, 200, { identityId, accountId, columns })
        return true
      }

      const password = request.pathname === '/api/mini/account/password' && request.req.method === 'POST'
      const history = request.pathname === '/api/mini/account/membership-history' && request.req.method === 'GET'
      if (password || history) {
        request.res.setHeader('Cache-Control', 'no-store')
        const current = requireMiniIdentity(deps, request)
        if (!current) return true
        if (current.identity.reviewAccess) throw new SiteAuthError('mini_review_read_only', 403, '当前账号仅支持查看数据')
        const user = deps.siteAuth.authenticateMiniBoundUser(current.token)
        if (!user) throw new SiteAuthError('mini_binding_required', 403, '请先绑定网站账号')
        if (password) {
          if (!deps.enforceRateLimit(request.req, request.res, deps.accountLoginRateLimit)) return true
          const input = parseJsonBody(request.body)
          deps.siteAuth.changeMiniPassword(current.token, input.currentPassword, input.newPassword)
          deps.sendJson(request.res, 200, { ok: true })
        } else {
          const params = new URL(request.req.url || '/', 'http://localhost').searchParams
          deps.sendJson(request.res, 200, deps.siteAuth.listMyAllianceMembershipHistory(user, params.get('beforeId')))
        }
        return true
      }

      if (request.pathname === '/api/mini/binding/claim' && request.req.method === 'POST') {
        if (!deps.enforceRateLimit(request.req, request.res, deps.bindingRateLimit)) return true
        const current = requireMiniIdentity(deps, request)
        if (!current) return true
        const input = parseJsonBody(request.body)
        const result = deps.siteAuth.claimMiniBindingCodeForToken(input.code, current.token)
        deps.sendJson(request.res, 200, { ok: true, ...result })
        return true
      }

      if (request.pathname === '/api/mini/binding/code' && request.req.method === 'POST') {
        if (!deps.enforceRateLimit(request.req, request.res, deps.bindingRateLimit)) return true
        const user = requireSiteUser(deps, request)
        if (!user) return true
        const result = deps.siteAuth.createMiniBindingCode(user)
        deps.sendJson(request.res, 200, { ok: true, ...result })
        return true
      }

      if (request.pathname === '/api/mini/binding/status' && request.req.method === 'GET') {
        const user = requireSiteUser(deps, request)
        if (!user) return true
        deps.sendJson(request.res, 200, { ok: true, ...deps.siteAuth.getMiniBindingStatus(user) })
        return true
      }

      if (request.pathname === '/api/mini/binding/unbind' && request.req.method === 'POST') {
        if (!deps.enforceRateLimit(request.req, request.res, deps.bindingRateLimit)) return true
        const user = requireSiteUser(deps, request)
        if (!user) return true
        const result = deps.siteAuth.unbindMiniIdentity(user)
        deps.sendJson(request.res, 200, { ok: true, ...result })
        return true
      }

      if (request.pathname === '/api/mini/binding/unbind-self' && request.req.method === 'POST') {
        if (!deps.enforceRateLimit(request.req, request.res, deps.bindingRateLimit)) return true
        const current = requireMiniIdentity(deps, request)
        if (!current) return true
        const result = deps.siteAuth.unbindMiniIdentityForToken(current.token)
        deps.sendJson(request.res, 200, { ok: true, ...result })
        return true
      }

      deps.sendJson(request.res, 404, { ok: false, error: 'mini_endpoint_not_found' })
      return true
    } catch (error) {
      if (error instanceof SiteAuthError) {
        deps.sendAuthError(request.res, error)
        return true
      }
      throw error
    }
  }
}
