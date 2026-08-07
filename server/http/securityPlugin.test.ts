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
})
