import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { sendJson, sendPrivateJson } from './response.ts'

function createResponse(initialHeaders: Record<string, string> = {}) {
  const headers = new Map(Object.entries(initialHeaders))
  let body = ''
  let statusCode = 0
  const response = {
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value)
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase())
    },
    end(value?: Buffer) {
      body = value?.toString('utf8') || ''
    },
    set statusCode(value: number) {
      statusCode = value
    },
    get statusCode() {
      return statusCode
    },
  }
  return {
    response: response as unknown as ServerResponse,
    headers,
    body: () => Buffer.from(body),
    status: () => statusCode,
  }
}

describe('HTTP response helpers', () => {
  it('keeps mutation and error responses out of browser caches by default', () => {
    const result = createResponse()

    sendJson(result.response, 202, { ok: true })

    expect(result.status()).toBe(202)
    expect(result.headers.get('cache-control')).toBe('no-store')
    expect(JSON.parse(result.body().toString('utf8'))).toEqual({ ok: true })
  })

  it('marks member-scoped GET data as private and varies on Cookie without removing Origin', () => {
    const result = createResponse({ vary: 'Origin' })
    const request = { method: 'GET' } as IncomingMessage

    sendPrivateJson(request, result.response, 200, { rows: [] })

    expect(result.status()).toBe(200)
    expect(result.headers.get('cache-control')).toBe('private, max-age=30, stale-while-revalidate=30')
    expect(result.headers.get('vary')).toBe('Origin, Cookie')
  })

  it('does not apply cache headers to unsafe requests', () => {
    const result = createResponse()
    const request = { method: 'POST' } as IncomingMessage

    sendPrivateJson(request, result.response, 200, { ok: true })

    expect(result.headers.get('cache-control')).toBe('no-store')
    expect(result.headers.get('vary')).toBeUndefined()
  })
})
