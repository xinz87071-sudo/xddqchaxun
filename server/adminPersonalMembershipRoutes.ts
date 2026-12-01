import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SiteAuthService, SiteUser } from './siteAuth.ts'

type Options = {
  siteAuth: Pick<SiteAuthService, 'personalMembershipDetails' | 'renewPersonalMembership'>
  sendJson: (res: ServerResponse, status: number, value: unknown) => void
  sendAuthError: (res: ServerResponse, error: unknown) => void
  audit: (req: IncomingMessage, admin: SiteUser, details: {
    targetUserId: number; regionId: number; unionId: string; expiresAt: string
  }) => void
}

type Request = {
  req: IncomingMessage
  res: ServerResponse
  pathname: string
  localUser: SiteUser | null
  body: unknown
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {}
}

export function createAdminPersonalMembershipRouteHandler(options: Options) {
  return ({ req, res, pathname, localUser, body }: Request): boolean => {
    const match = pathname.match(/^\/api\/admin\/users\/(\d+)\/personal-membership$/)
    if (!match) return false
    res.setHeader('Cache-Control', 'no-store')
    const reply = (status: number, value: unknown) => {
      options.sendJson(res, status, value)
      return true
    }
    if (localUser?.role !== 'admin') {
      return reply(403, { error: 'admin_required', message: '需要管理员权限' })
    }
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST')
      return reply(405, { error: 'method_not_allowed', message: '该接口只支持 GET 和 POST 请求' })
    }
    const userId = Number(match[1])
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return reply(400, { error: 'invalid_user_id', message: '账号编号无效' })
    }
    try {
      if (req.method === 'GET') {
        return reply(200, options.siteAuth.personalMembershipDetails(localUser, userId))
      }
      const input = record(body)
      const { kind, days } = input
      if ((kind !== 'week' && kind !== 'month' && kind !== 'custom-days') ||
        (kind === 'custom-days' && (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 3650))) {
        return reply(400, { error: 'invalid_membership_duration', message: '续费时长无效，自定义天数须为 1–3650 的整数' })
      }
      let guild: { regionId: number; unionId: string } | undefined
      if (input.guild !== undefined) {
        const { regionId, unionId } = record(input.guild)
        if (typeof regionId !== 'number' || !Number.isSafeInteger(regionId) || regionId <= 0 ||
          typeof unionId !== 'string' || !/^\d{6,20}$/.test(unionId)) {
          return reply(400, { error: 'invalid_guild_target', message: '请选择有效的妖盟' })
        }
        guild = { regionId, unionId }
      }
      const result = options.siteAuth.renewPersonalMembership(localUser, userId,
        kind === 'custom-days' ? { kind, days: days as number } : { kind }, guild)
      if (result.membership) {
        const { regionId, unionId, expiresAt } = result.membership
        options.audit(req, localUser, { targetUserId: userId, regionId, unionId, expiresAt })
      }
      return reply(200, result)
    } catch (error) {
      options.sendAuthError(res, error)
      return true
    }
  }
}
