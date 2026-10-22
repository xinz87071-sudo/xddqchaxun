import type { IncomingMessage, ServerResponse } from 'node:http'
import { ManualCaptchaBroker, ManualCaptchaError } from './manualCaptchaBroker.ts'
import { requestIsHttps, type SecurityConfig } from './security.ts'
import type { GameLoginActor } from './manualCaptchaRuntime.ts'

export function createManualCaptchaRouteHandler(options: {
  broker: ManualCaptchaBroker
  config: SecurityConfig
  sendJson: (res: ServerResponse, status: number, value: unknown) => void
}) {
  return ({ req, res, pathname, user, body }: {
    req: IncomingMessage; res: ServerResponse; pathname: string; user: GameLoginActor | null; body: Buffer | undefined
  }): boolean => {
    const base = '/api/game-login/captchas'
    if (pathname !== base && !pathname.startsWith(`${base}/`)) return false
    const send = (status: number, value: unknown) => options.sendJson(res, status, value)
    try {
      if (!user) throw new ManualCaptchaError(401, 'authentication_required', '请登录后处理验证码')
      if (user.role !== 'admin' && user.role !== 'member') {
        throw new ManualCaptchaError(403, 'membership_required', '仅会员和管理员可处理游戏登录验证码')
      }
      // Browser cookie only. Do not grant this capability to miniapp/API bearers.
      if (req.headers.authorization) throw new ManualCaptchaError(403, 'browser_session_required', '请使用网站登录会话')
      const origin = req.headers.origin
      const expected = `${requestIsHttps(req, options.config) ? 'https' : 'http'}://${req.headers.host}`
      const unsafe = req.method !== 'GET'
      const fetchSite = req.headers['sec-fetch-site']
      if ((origin && origin !== expected) || (unsafe && origin !== expected)
        || (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
        throw new ManualCaptchaError(403, 'same_origin_required', '验证码操作必须来自本站页面')
      }
      res.setHeader('Cache-Control', 'no-store')
      if (pathname === base && req.method === 'GET') {
        send(200, { challenges: options.broker.list(user), serverNow: new Date().toISOString() })
        return true
      }
      const match = pathname.match(/^\/api\/game-login\/captchas\/([A-Za-z0-9_-]{16,128})\/(proof|cancel)$/)
      if (!match || req.method !== 'POST') {
        send(405, { ok: false, error: 'method_not_allowed', message: '验证码接口或方法无效' })
        return true
      }
      if (body && body.byteLength > 12 * 1024) throw new ManualCaptchaError(413, 'body_too_large', '验证码回调数据过大')
      let input: unknown
      try { input = JSON.parse(body?.toString('utf8') ?? '{}') } catch {
        throw new ManualCaptchaError(400, 'invalid_json', '验证码回调格式无效')
      }
      if (match[2] === 'proof') options.broker.submit(match[1], user, input)
      else options.broker.cancel(match[1], user)
      send(match[2] === 'proof' ? 202 : 200, { ok: true })
    } catch (error) {
      const known = error instanceof ManualCaptchaError ? error
        : new ManualCaptchaError(503, 'captcha_unavailable', '验证码等待服务暂不可用')
      // Never echo callback bodies, SDK messages, tokens or unexpected errors.
      send(known.status, { ok: false, error: known.code, message: known.message })
    }
    return true
  }
}
