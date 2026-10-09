import type { IncomingMessage, ServerResponse } from 'node:http'
import { parseJsonBody, RequestSecurityError } from './security.ts'
import type { SiteAuthService } from './siteAuth.ts'

const DISCOVERY_PATH = '/api/mini/registration/discovery'
const DISCOVERY_JOB_PATH = /^\/api\/mini\/registration\/discovery\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i

function sendInternalError(sendJson: MiniDiscoveryDependencies['sendJson'], res: ServerResponse) {
  sendJson(res, 500, { ok: false, error: 'internal_error', message: '服务器暂时无法处理该请求' })
}

export interface MiniDiscoveryDependencies {
  siteAuth: Pick<SiteAuthService, 'authenticateMiniToken'>
  submit: (unionId: unknown, req: IncomingMessage) => Promise<{ status: number; body: unknown }>
  read: (jobId: string) => Promise<unknown | null>
  allowRead: (req: IncomingMessage, res: ServerResponse) => boolean
  sendJson: (res: ServerResponse, status: number, value: unknown) => void
}

/** Narrow bearer-only adapter; it never inherits a browser cookie's privileges. */
export function createMiniDiscoveryRouteHandler(deps: MiniDiscoveryDependencies) {
  return async function handleMiniDiscovery(request: {
    req: IncomingMessage
    res: ServerResponse
    pathname: string
    body?: Buffer
  }) {
    const { req, res, pathname } = request
    const match = pathname.match(DISCOVERY_JOB_PATH)
    const isBaseRoute = pathname === DISCOVERY_PATH
    const isJobRoute = pathname.startsWith(`${DISCOVERY_PATH}/`)
    if (!isBaseRoute && !isJobRoute) return false
    if (isJobRoute && !match) {
      deps.sendJson(res, 404, { error: 'registration_discovery_not_found', message: '未找到该补录任务' })
      return true
    }

    const allowedMethod = isBaseRoute ? 'POST' : 'GET'
    if (req.method !== allowedMethod) {
      res.setHeader('Allow', allowedMethod)
      deps.sendJson(res, 405, { ok: false, error: 'method_not_allowed', message: '不支持该请求方法' })
      return true
    }

    const authorization = typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
    const token = authorization.match(/^Bearer\s+([A-Za-z0-9._~-]{1,512})$/i)?.[1]
    let identity
    try {
      identity = token ? deps.siteAuth.authenticateMiniToken(token) : null
    } catch {
      sendInternalError(deps.sendJson, res)
      return true
    }
    if (!identity) {
      deps.sendJson(res, 401, { ok: false, error: token ? 'mini_token_expired' : 'mini_auth_required', message: '请先在小程序中登录' })
      return true
    }
    if (isBaseRoute) {
      if (identity.reviewAccess) {
        deps.sendJson(res, 403, { ok: false, error: 'mini_review_read_only', message: '当前账号仅支持查看数据' })
        return true
      }
      let input: Record<string, unknown>
      try {
        input = parseJsonBody(request.body)
      } catch (error) {
        if (error instanceof RequestSecurityError) {
          deps.sendJson(res, error.status, { ok: false, error: error.code, message: error.message })
        } else {
          sendInternalError(deps.sendJson, res)
        }
        return true
      }
      let result: { status: number; body: unknown }
      try {
        result = await deps.submit(input.unionId, req)
      } catch {
        sendInternalError(deps.sendJson, res)
        return true
      }
      deps.sendJson(res, result.status, result.body)
    } else {
      try {
        if (!deps.allowRead(req, res)) return true
      } catch {
        sendInternalError(deps.sendJson, res)
        return true
      }
      let job: unknown | null
      try {
        job = await deps.read(match![1].toLowerCase())
      } catch {
        sendInternalError(deps.sendJson, res)
        return true
      }
      if (!job) deps.sendJson(res, 404, { error: 'registration_discovery_not_found', message: '未找到该补录任务' })
      else deps.sendJson(res, 200, job)
    }
    return true
  }
}
