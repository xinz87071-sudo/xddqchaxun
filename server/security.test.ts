import { describe, expect, it } from 'vitest'
import type { IncomingMessage } from 'node:http'
import {
  applySecurityHeaders,
  expiredSessionCookie,
  InMemoryRateLimiter,
  loadSecurityConfig,
  parseCookies,
  requestIp,
  requestSessionToken,
  sessionCookie,
} from './security.ts'

describe('request security', () => {
  it('creates an HttpOnly session cookie and an immediate expiry cookie', () => {
    const value = sessionCookie('abc-token', 3600, true)
    expect(value).toContain('wendingtai_session=abc-token')
    expect(value).toContain('HttpOnly')
    expect(value).toContain('Secure')
    expect(value).toContain('SameSite=Lax')
    expect(expiredSessionCookie(true)).toContain('Max-Age=0')
  })

  it('parses cookies without exposing unrelated values', () => {
    expect(parseCookies('a=1; wendingtai_session=abc%2D123')).toEqual({
      a: '1',
      wendingtai_session: 'abc-123',
    })
  })

  it('blocks requests after the configured limit and resets by window', () => {
    const limiter = new InMemoryRateLimiter()
    expect(limiter.check('login:ip', 2, 1000, 100).allowed).toBe(true)
    expect(limiter.check('login:ip', 2, 1000, 200).allowed).toBe(true)
    expect(limiter.check('login:ip', 2, 1000, 300).allowed).toBe(false)
    expect(limiter.check('login:ip', 2, 1000, 1200).allowed).toBe(true)
  })

  it('loads restrictive production defaults', () => {
    const config = loadSecurityConfig({ NODE_ENV: 'production' })
    expect(config.secureCookies).toBe(true)
    expect(config.requireOrigin).toBe(true)
    expect(config.allowedHosts.has('localhost')).toBe(true)
    expect(config.allowDevInlineScripts).toBe(false)
  })

  it('allows Vite refresh inline scripts only outside production', () => {
    expect(loadSecurityConfig({ NODE_ENV: 'development' }).allowDevInlineScripts).toBe(true)
    expect(loadSecurityConfig({ NODE_ENV: 'production' }).allowDevInlineScripts).toBe(false)
  })

  it('sets strict production browser headers and HSTS behind the trusted proxy', () => {
    const request = {
      headers: { host: 'wendingtai.example.com', 'x-forwarded-proto': 'https' },
      socket: {},
    } as unknown as IncomingMessage
    const headers = new Map<string, string>()
    const response = {
      setHeader(name: string, value: string) { headers.set(name, value) },
    }
    const config = loadSecurityConfig({
      NODE_ENV: 'production',
      WENDINGTAI_ALLOWED_HOSTS: 'wendingtai.example.com',
      WENDINGTAI_TRUST_PROXY: 'true',
    })
    applySecurityHeaders(request, response as never, config)
    expect(headers.get('Content-Security-Policy')).toContain("script-src 'self'")
    expect(headers.get('Content-Security-Policy')).not.toContain("script-src 'self' 'unsafe-inline'")
    expect(headers.get('Content-Security-Policy')).toContain('https://turing.captcha.qcloud.com')
    expect(headers.get('Content-Security-Policy')).toContain("img-src 'self' data: blob:")
    expect(headers.get('Content-Security-Policy')).toContain("frame-src 'self'")
    expect(headers.get('Content-Security-Policy')).not.toContain('unsafe-eval')
    expect(headers.get('Content-Security-Policy')).not.toContain('*.')
    expect(headers.get('Strict-Transport-Security')).toContain('max-age=31536000')
    expect(headers.get('X-Frame-Options')).toBe('DENY')
  })

  it('uses the proxy-appended client address instead of a spoofed first hop', () => {
    const request = {
      headers: { 'x-forwarded-for': '198.51.100.10, 203.0.113.8' },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage
    const config = loadSecurityConfig({ WENDINGTAI_TRUST_PROXY: 'true' })
    expect(requestIp(request, config)).toBe('203.0.113.8')
  })

  it('accepts the session cookie and ignores bearer credentials', () => {
    const cookieRequest = {
      headers: { cookie: 'wendingtai_session=cookie-token', authorization: 'Bearer header-token' },
    } as IncomingMessage
    const bearerRequest = {
      headers: { authorization: 'Bearer header-token' },
    } as IncomingMessage
    expect(requestSessionToken(cookieRequest)).toBe('cookie-token')
    expect(requestSessionToken(bearerRequest)).toBeNull()
  })
})
