import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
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

export function createSecurityMiddleware(options: SecurityPluginOptions) {
  return (req: IncomingMessage, res: ServerResponse, next: (error?: Error) => void) => {
    try {
      applySecurityHeaders(req, res, options.config)
      assertAllowedHost(req, options.config)
      const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
      const protectedRequest = isProtectedPath(pathname)
      const allowedOrigin = protectedRequest ? validateOrigin(req, options.config) : null
      if (allowedOrigin) applySecurityHeaders(req, res, options.config, allowedOrigin)
      if (protectedRequest && handleCorsPreflight(req, res, allowedOrigin)) return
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

export function createSecurityPlugin(options: SecurityPluginOptions): Plugin {
  return {
    name: 'wendingtai-security',
    configureServer(server) {
      server.middlewares.use(createSecurityMiddleware(options))
    },
  }
}
