import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

export const SESSION_COOKIE_NAME = 'wendingtai_session'

export class RequestSecurityError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'RequestSecurityError'
    this.status = status
    this.code = code
  }
}

export interface SecurityConfig {
  allowedHosts: Set<string>
  allowedOrigins: Set<string>
  trustProxy: boolean
  requireOrigin: boolean
  secureCookies: boolean
  maxBodyBytes: number
  allowDevInlineScripts: boolean
}

function csvValues(value: string | undefined) {
  return (value || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
}

export function loadSecurityConfig(env: NodeJS.ProcessEnv = process.env): SecurityConfig {
  const production = env.NODE_ENV === 'production'
  const maxBodyBytes = Number(env.WENDINGTAI_MAX_BODY_BYTES || 65_536)
  return {
    allowedHosts: new Set(csvValues(env.WENDINGTAI_ALLOWED_HOSTS || '127.0.0.1,localhost')),
    allowedOrigins: new Set(csvValues(env.WENDINGTAI_ALLOWED_ORIGINS)),
    trustProxy: env.WENDINGTAI_TRUST_PROXY === 'true',
    requireOrigin: env.WENDINGTAI_REQUIRE_ORIGIN === 'true' || production,
    secureCookies: env.WENDINGTAI_COOKIE_SECURE === 'true' || production,
    allowDevInlineScripts: !production,
    maxBodyBytes: Number.isInteger(maxBodyBytes) && maxBodyBytes >= 1_024
      ? Math.min(maxBodyBytes, 1_048_576)
      : 65_536,
  }
}

function normalizedHostname(value: string | undefined) {
  if (!value) return ''
  try {
    return new URL(`http://${value}`).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function normalizedOrigin(value: string | undefined) {
  if (!value) return ''
  try {
    const url = new URL(value)
    return `${url.protocol}//${url.host}`.toLowerCase()
  } catch {
    return ''
  }
}

export function requestIsHttps(req: IncomingMessage, config: SecurityConfig) {
  if ((req.socket as { encrypted?: boolean }).encrypted) return true
  if (!config.trustProxy) return false
  return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https'
}

export function requestIp(req: IncomingMessage, config: SecurityConfig) {
  if (config.trustProxy) {
    const forwardedChain = String(req.headers['x-forwarded-for'] || '').split(',')
    const forwarded = forwardedChain.at(-1)?.trim() || ''
    if (forwarded) return forwarded.slice(0, 80)
  }
  return (req.socket.remoteAddress || 'unknown').slice(0, 80)
}

export function assertAllowedHost(req: IncomingMessage, config: SecurityConfig) {
  const hostname = normalizedHostname(req.headers.host)
  if (!hostname || !config.allowedHosts.has(hostname)) {
    throw new RequestSecurityError(421, 'host_not_allowed', '请求域名不在允许列表中')
  }
}

export function validateOrigin(req: IncomingMessage, config: SecurityConfig) {
  const method = (req.method || 'GET').toUpperCase()
  const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(method)
  const origin = normalizedOrigin(typeof req.headers.origin === 'string' ? req.headers.origin : undefined)
  const host = String(req.headers.host || '').toLowerCase()
  const scheme = requestIsHttps(req, config) ? 'https' : 'http'
  const sameOrigin = origin === `${scheme}://${host}`
  const explicitlyAllowed = Boolean(origin && config.allowedOrigins.has(origin))

  if (origin && !sameOrigin && !explicitlyAllowed) {
    throw new RequestSecurityError(403, 'origin_not_allowed', '请求来源不在允许列表中')
  }
  if (unsafe && config.requireOrigin && !origin) {
    throw new RequestSecurityError(403, 'origin_required', '缺少请求来源信息')
  }
  return origin && (sameOrigin || explicitlyAllowed) ? origin : null
}

export function applySecurityHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  config: SecurityConfig,
  allowedOrigin: string | null = null,
) {
  const scriptSource = config.allowDevInlineScripts ? "'self' 'unsafe-inline'" : "'self'"
  // Explicit hosts in the official dynamically loaded TCaptcha SDK (2026-10-22).
  // Do not relax to https: / wildcards / unsafe-eval for a login popup.
  const captchaSources = 'https://turing.captcha.qcloud.com https://ca.turing.captcha.qcloud.com https://turing.captcha.gtimg.com https://global.turing.captcha.gtimg.com https://cloudcache.tencentcs.com'
  const requestIdValue = String(req.headers['x-request-id'] || '')
  const requestId = /^[A-Za-z0-9._-]{8,80}$/.test(requestIdValue) ? requestIdValue : randomUUID()
  req.headers['x-request-id'] = requestId
  res.setHeader('X-Request-Id', requestId)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()')
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src ${scriptSource} ${captchaSources}; frame-src 'self' ${captchaSources}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: ${captchaSources}; font-src 'self' data:; connect-src 'self' ws: wss: ${captchaSources} https://rce.tencentrio.com`,
  )
  if (requestIsHttps(req, config)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
  if (allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin)
    res.setHeader('Access-Control-Allow-Credentials', 'true')
    res.setHeader('Vary', 'Origin')
  }
}

export function handleCorsPreflight(req: IncomingMessage, res: ServerResponse, allowedOrigin: string | null) {
  if ((req.method || '').toUpperCase() !== 'OPTIONS') return false
  if (!allowedOrigin) {
    throw new RequestSecurityError(403, 'origin_not_allowed', '预检请求来源不在允许列表中')
  }
  res.statusCode = 204
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Request-Id')
  res.setHeader('Access-Control-Max-Age', '600')
  res.end()
  return true
}

export function parseCookies(value: string | undefined) {
  const result: Record<string, string> = {}
  for (const part of (value || '').split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    const key = part.slice(0, index).trim()
    const raw = part.slice(index + 1).trim()
    try {
      result[key] = decodeURIComponent(raw)
    } catch {
      result[key] = raw
    }
  }
  return result
}

export function requestSessionToken(req: IncomingMessage) {
  return parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME] || null
}

export function sessionCookie(token: string, maxAgeSeconds: number, secure: boolean) {
  return [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    secure ? 'Secure' : '',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ].filter(Boolean).join('; ')
}

export function expiredSessionCookie(secure: boolean) {
  return sessionCookie('', 0, secure)
}

export async function readLimitedBody(req: IncomingMessage, maxBytes: number) {
  const declared = Number(req.headers['content-length'] || 0)
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new RequestSecurityError(413, 'request_too_large', `请求体不能超过 ${maxBytes} 字节`)
  }
  const chunks: Buffer[] = []
  let size = 0
  await new Promise<void>((resolve, reject) => {
    const onData = (chunk: Buffer | string) => {
      const buffer = Buffer.from(chunk)
      size += buffer.length
      if (size > maxBytes) {
        cleanup()
        req.resume()
        reject(new RequestSecurityError(413, 'request_too_large', `请求体不能超过 ${maxBytes} 字节`))
        return
      }
      chunks.push(buffer)
    }
    const onEnd = () => { cleanup(); resolve() }
    const onError = (error: Error) => { cleanup(); reject(error) }
    const cleanup = () => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
    }
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
  })
  return chunks.length ? Buffer.concat(chunks) : undefined
}

export function parseJsonBody(body: Buffer | undefined) {
  if (!body?.length) return {} as Record<string, unknown>
  try {
    const value = JSON.parse(body.toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('body must be an object')
    }
    return value as Record<string, unknown>
  } catch {
    throw new RequestSecurityError(400, 'invalid_json', '请求体必须是有效的 JSON 对象')
  }
}

interface RateBucket {
  count: number
  resetAt: number
}

export class InMemoryRateLimiter {
  private readonly buckets = new Map<string, RateBucket>()

  check(key: string, limit: number, windowMs: number, now = Date.now()) {
    const current = this.buckets.get(key)
    const bucket = !current || current.resetAt <= now
      ? { count: 0, resetAt: now + windowMs }
      : current
    bucket.count += 1
    this.buckets.set(key, bucket)
    if (this.buckets.size > 10_000) this.prune(now)
    return {
      allowed: bucket.count <= limit,
      remaining: Math.max(0, limit - bucket.count),
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1_000)),
    }
  }

  prune(now = Date.now()) {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key)
    }
  }
}
