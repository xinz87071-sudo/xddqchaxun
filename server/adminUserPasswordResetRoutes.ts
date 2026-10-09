import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SiteAuthService, SiteUser } from './siteAuth.ts'

export interface AdminUserPasswordResetAuditDetails {
  targetUserId: number
  revokedSessions: number
  revokedMiniSessions: number
}

export interface AdminUserPasswordResetRouteHandlerOptions {
  siteAuth: Pick<SiteAuthService, 'resetAdminUserPassword'>
  sendJson: (res: ServerResponse, status: number, value: unknown) => void
  sendAuthError: (res: ServerResponse, error: unknown) => void
  audit: (
    req: IncomingMessage,
    admin: SiteUser,
    details: AdminUserPasswordResetAuditDetails,
  ) => void
}

export interface AdminUserPasswordResetRouteRequest {
  req: IncomingMessage
  res: ServerResponse
  pathname: string
  localUser: SiteUser | null
}

/**
 * Narrow HTTP adapter for administrator-initiated account password resets.
 * The endpoint deliberately does not accept or inspect a request-body password.
 */
export function createAdminUserPasswordResetRouteHandler(options: AdminUserPasswordResetRouteHandlerOptions) {
  return async ({ req, res, pathname, localUser }: AdminUserPasswordResetRouteRequest): Promise<boolean> => {
    const match = pathname.match(/^\/api\/admin\/users\/(\d+)\/reset-password$/)
    if (!match) return false

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      options.sendJson(res, 405, {
        ok: false,
        error: 'method_not_allowed',
        message: '该接口只支持 POST 请求',
      })
      return true
    }

    if (localUser?.role !== 'admin') {
      options.sendJson(res, 403, { ok: false, error: 'admin_required', message: '需要管理员权限' })
      return true
    }

    try {
      const result = options.siteAuth.resetAdminUserPassword(localUser, match[1])
      const details = {
        targetUserId: result.user.id,
        revokedSessions: result.revokedSessions,
        revokedMiniSessions: result.revokedMiniSessions,
      }
      options.audit(req, localUser, details)
      options.sendJson(res, 200, { ok: true, ...result })
    } catch (error) {
      options.sendAuthError(res, error)
    }
    return true
  }
}
