import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { loadSecurityConfig } from '../security.ts'
import { createSecurityMiddleware } from './securityPlugin.ts'

describe('security Connect plugin', () => {
  it('owns the health route before downstream local-data and API middleware', () => {
    const sendJson = vi.fn()
    const middleware = createSecurityMiddleware({
      config: loadSecurityConfig({ WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1' }),
      sendJson,
      requestSiteUser: () => null,
      auditRequest: vi.fn(),
      securityMonitor: { record: vi.fn() },
    })
    const next = vi.fn()
    middleware(
      { method: 'GET', url: '/healthz', headers: { host: '127.0.0.1' }, socket: {} } as IncomingMessage,
      { once: vi.fn(), setHeader: vi.fn() } as unknown as ServerResponse,
      next,
    )

    expect(sendJson).toHaveBeenCalledWith(expect.anything(), 200, expect.objectContaining({
      ok: true,
      service: 'wendingtai',
    }))
    expect(next).not.toHaveBeenCalled()
  })

  it('lets the bearer-token mini route reach downstream without browser Origin', () => {
    const sendJson = vi.fn()
    const middleware = createSecurityMiddleware({
      config: loadSecurityConfig({
        NODE_ENV: 'production',
        WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1',
      }),
      sendJson,
      requestSiteUser: () => null,
      auditRequest: vi.fn(),
      securityMonitor: { record: vi.fn() },
    })
    const next = vi.fn()
    middleware(
      { method: 'POST', url: '/api/mini/auth/login', headers: { host: '127.0.0.1' }, socket: {} } as IncomingMessage,
      { once: vi.fn(), setHeader: vi.fn() } as unknown as ServerResponse,
      next,
    )

    expect(sendJson).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledWith()
  })

  it('keeps website Cookie binding actions behind the browser Origin check', () => {
    const sendJson = vi.fn()
    const middleware = createSecurityMiddleware({
      config: loadSecurityConfig({
        NODE_ENV: 'production',
        WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1',
      }),
      sendJson,
      requestSiteUser: () => null,
      auditRequest: vi.fn(),
      securityMonitor: { record: vi.fn() },
    })
    const next = vi.fn()
    middleware(
      { method: 'POST', url: '/api/mini/binding/unbind', headers: { host: '127.0.0.1' }, socket: {} } as IncomingMessage,
      { once: vi.fn(), setHeader: vi.fn() } as unknown as ServerResponse,
      next,
    )

    expect(sendJson).toHaveBeenCalledWith(expect.anything(), 403, expect.objectContaining({ error: 'origin_required' }))
    expect(next).not.toHaveBeenCalled()
  })

  it.each([
    '/api/mini/auth/register',
    '/api/mini/registration/member/verify',
    '/api/mini/preferences/attribute-trend',
    '/api/user/preferences/attribute-trend',
    '/api/user/register',
    '/api/registration/member/verify',
  ])('applies browser Origin checks only to the website POST: %s', (url) => {
    const sendJson = vi.fn()
    const middleware = createSecurityMiddleware({
      config: loadSecurityConfig({ NODE_ENV: 'production', WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1' }),
      sendJson,
      requestSiteUser: () => null,
      auditRequest: vi.fn(),
      securityMonitor: { record: vi.fn() },
    })
    const next = vi.fn()
    middleware(
      {
        method: 'POST',
        url,
        headers: { host: '127.0.0.1', authorization: 'Bearer fixture-mini-token' },
        socket: {},
      } as IncomingMessage,
      { once: vi.fn(), setHeader: vi.fn() } as unknown as ServerResponse,
      next,
    )
    if (url.startsWith('/api/mini/')) {
      expect(sendJson).not.toHaveBeenCalled()
      expect(next).toHaveBeenCalledWith()
    } else {
      expect(sendJson).toHaveBeenCalledWith(expect.anything(), 403, expect.objectContaining({ error: 'origin_required' }))
      expect(next).not.toHaveBeenCalled()
    }
  })

  it('allows the mini rating-account POST with a bearer token without browser Origin', () => {
    const sendJson = vi.fn()
    const middleware = createSecurityMiddleware({
      config: loadSecurityConfig({ NODE_ENV: 'production', WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1' }),
      sendJson,
      requestSiteUser: () => null,
      auditRequest: vi.fn(),
      securityMonitor: { record: vi.fn() },
    })
    const next = vi.fn()
    middleware(
      {
        method: 'POST',
        url: '/api/mini/data/cross/408/union/4081001/rating-account',
        headers: { host: '127.0.0.1', authorization: 'Bearer fixture-mini-token' },
        socket: {},
      } as IncomingMessage,
      { once: vi.fn(), setHeader: vi.fn() } as unknown as ServerResponse,
      next,
    )
    expect(sendJson).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledWith()

    const websiteNext = vi.fn()
    middleware(
      {
        method: 'POST',
        url: '/local-data/cross/408/union/4081001/rating-account',
        headers: { host: '127.0.0.1' },
        socket: {},
      } as IncomingMessage,
      { once: vi.fn(), setHeader: vi.fn() } as unknown as ServerResponse,
      websiteNext,
    )
    expect(sendJson).toHaveBeenCalledWith(expect.anything(), 403, expect.objectContaining({ error: 'origin_required' }))
    expect(websiteNext).not.toHaveBeenCalled()
  })

  it('allows the mini self-unbind route with a bearer token without browser Origin', () => {
    const sendJson = vi.fn()
    const middleware = createSecurityMiddleware({
      config: loadSecurityConfig({
        NODE_ENV: 'production',
        WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1',
      }),
      sendJson,
      requestSiteUser: () => null,
      auditRequest: vi.fn(),
      securityMonitor: { record: vi.fn() },
    })
    const next = vi.fn()
    middleware(
      {
        method: 'POST',
        url: '/api/mini/binding/unbind-self',
        headers: { host: '127.0.0.1', authorization: 'Bearer mini-token' },
        socket: {},
      } as IncomingMessage,
      { once: vi.fn(), setHeader: vi.fn() } as unknown as ServerResponse,
      next,
    )

    expect(sendJson).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledWith()
  })

  it('allows read-only local data requests with a mini bearer token without browser Origin', () => {
    const sendJson = vi.fn()
    const middleware = createSecurityMiddleware({
      config: loadSecurityConfig({ NODE_ENV: 'production', WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1' }),
      sendJson,
      requestSiteUser: () => null,
      auditRequest: vi.fn(),
      securityMonitor: { record: vi.fn() },
    })
    const next = vi.fn()
    middleware(
      {
        method: 'GET',
        url: '/local-data/search?q=钱来',
        headers: { host: '127.0.0.1', authorization: 'Bearer mini-token' },
        socket: {},
      } as IncomingMessage,
      { once: vi.fn(), setHeader: vi.fn() } as unknown as ServerResponse,
      next,
    )

    expect(sendJson).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledWith()
  })

  it('allows the mini database Jiuyou route with a bearer token without browser Origin', () => {
    const sendJson = vi.fn()
    const middleware = createSecurityMiddleware({
      config: loadSecurityConfig({ NODE_ENV: 'production', WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1' }),
      sendJson,
      requestSiteUser: () => null,
      auditRequest: vi.fn(),
      securityMonitor: { record: vi.fn() },
    })
    const next = vi.fn()
    middleware(
      {
        method: 'GET',
        url: '/api/mini/data/jiuyou',
        headers: { host: '127.0.0.1', authorization: 'Bearer mini-token' },
        socket: {},
      } as IncomingMessage,
      { once: vi.fn(), setHeader: vi.fn() } as unknown as ServerResponse,
      next,
    )

    expect(sendJson).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledWith()
  })

  it('keeps write local data requests behind the browser Origin check', () => {
    const sendJson = vi.fn()
    const middleware = createSecurityMiddleware({
      config: loadSecurityConfig({ NODE_ENV: 'production', WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1' }),
      sendJson,
      requestSiteUser: () => null,
      auditRequest: vi.fn(),
      securityMonitor: { record: vi.fn() },
    })
    const next = vi.fn()
    middleware(
      {
        method: 'POST',
        url: '/local-data/jiuyou/discussions/topics',
        headers: { host: '127.0.0.1', authorization: 'Bearer mini-token' },
        socket: {},
      } as IncomingMessage,
      { once: vi.fn(), setHeader: vi.fn() } as unknown as ServerResponse,
      next,
    )

    expect(sendJson).toHaveBeenCalledWith(expect.anything(), 403, expect.objectContaining({ error: 'origin_required' }))
    expect(next).not.toHaveBeenCalled()
  })
})
