import { isMiniAllowedLocalDataPath, miniDatabaseDataPath } from '../miniDataPaths.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  applySecurityHeaders,
  assertAllowedHost,
  handleCorsPreflight,
  type SecurityConfig,
  RequestSecurityError,
  validateOrigin,
} from '../security.ts'

type AuditUser = { id?: number; username?: string; role?: string } | null | undefined

export interface SecurityPluginOptions {
  config: SecurityConfig
  sendJson: (res: ServerResponse, status: number, value: unknown) => void
  requestSiteUser: (req: IncomingMessage) => AuditUser
  auditRequest: (
    req: IncomingMessage,
    event: string,
    success: boolean,
    detail?: Record<string, unknown>,
    user?: AuditUser,
  ) => void
  securityMonitor: {
    record: (event: 'server_error', detail: Record<string, unknown>) => void
  }
}

function isProtectedPath(pathname: string) {
  return pathname.startsWith('/api/')
    || pathname.startsWith('/local-data/')
    || pathname.startsWith('/local-admin/')
}

function isMiniBearerPath(req: IncomingMessage, pathname: string) {
  if ((req.method === 'POST' && (
    pathname === '/api/mini/auth/register'
    || pathname === '/api/mini/auth/login-account'
    || pathname === '/api/mini/account/password'
    || pathname === '/api/mini/preferences/attribute-trend'
    || pathname === '/api/mini/points/ad/start'
    || pathname === '/api/mini/points/ad/complete'
    || pathname === '/api/mini/registration/member/verify'
    || pathname === '/api/mini/registration/discovery'
  ))
    || (/^\/api\/mini\/registration\/discovery\/[0-9a-f-]{36}$/i.test(pathname) && req.method === 'GET')) {
    return true // The route authenticates its own bearer; website routes remain Origin-protected.
  }
  if (pathname.startsWith('/local-data/') && req.method === 'GET') {
    return /^Bearer\s+[A-Za-z0-9._~-]{1,512}$/i.test(
      typeof req.headers.authorization === 'string' ? req.headers.authorization : '',
    )
  }
  if (pathname.startsWith('/api/mini/data/')) {
    const localPath = miniDatabaseDataPath(pathname)
    if (req.method === 'GET'
      || (localPath && isMiniAllowedLocalDataPath(localPath, req.method))) {
      return /^Bearer\s+[A-Za-z0-9._~-]{1,512}$/i.test(
        typeof req.headers.authorization === 'string' ? req.headers.authorization : '',
      )
    }
  }
  return pathname === '/api/mini/me'
    || pathname === '/api/mini/auth/login'
    || pathname === '/api/mini/binding/claim'
    || pathname === '/api/mini/binding/unbind-self'
}

export function createSecurityMiddleware(options: SecurityPluginOptions) {
  return (req: IncomingMessage, res: ServerResponse, next: (error?: Error) => void) => {
    try {
      applySecurityHeaders(req, res, options.config)
      assertAllowedHost(req, options.config)
      const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
      const protectedRequest = isProtectedPath(pathname)
      const browserOriginProtected = protectedRequest && !isMiniBearerPath(req, pathname)
      const allowedOrigin = browserOriginProtected ? validateOrigin(req, options.config) : null
      if (allowedOrigin) applySecurityHeaders(req, res, options.config, allowedOrigin)
      if (browserOriginProtected && handleCorsPreflight(req, res, allowedOrigin)) return
      if (protectedRequest) {
        res.once('finish', () => {
          if ((req.method || 'GET') !== 'GET' || res.statusCode >= 400) {
            options.auditRequest(req, `http_${(req.method || 'GET').toLowerCase()}`, res.statusCode < 400, {
              statusCode: res.statusCode,
            }, options.requestSiteUser(req))
          }
          if (res.statusCode >= 500) {
            options.securityMonitor.record('server_error', {
              route: pathname,
              statusCode: res.statusCode,
              requestId: req.headers['x-request-id'],
            })
          }
        })
      }
      if (pathname === '/healthz') {
        return options.sendJson(res, 200, {
          ok: true,
          service: 'wendingtai',
          timestamp: new Date().toISOString(),
        })
      }
      next()
    } catch (error) {
      if (error instanceof RequestSecurityError) {
        return options.sendJson(res, error.status, {
          ok: false,
          error: error.code,
          message: error.message,
        })
      }
      next(error as Error)
    }
  }
}
