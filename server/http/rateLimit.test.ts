import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { InMemoryRateLimiter, loadSecurityConfig } from '../security.ts'
import {
  REQUEST_RATE_LIMITS,
  enforceRequestRateLimit,
} from './rateLimit.ts'

const applicationSource = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../application.ts'),
  'utf8',
)

describe('request rate-limit policies', () => {
  it('does not consume a quota for an authenticated admin route', () => {
    const limiter = new InMemoryRateLimiter()
    const response = { setHeader: vi.fn() } as unknown as ServerResponse
    const options = {
      request: { headers: {}, socket: { remoteAddress: '198.51.100.8' } } as unknown as IncomingMessage,
      response, limiter,
      policy: { bucket: 'admin-fixture', limit: 1, windowMs: 60_000 },
      config: loadSecurityConfig({ WENDINGTAI_TRUST_PROXY: 'false' }),
      sendJson: vi.fn(), record: vi.fn(), authenticatedAdmin: true,
    }
    for (let i = 0; i < 100; i += 1) expect(enforceRequestRateLimit(options)).toBe(true)
    expect(response.setHeader).not.toHaveBeenCalled()
    expect(options.sendJson).not.toHaveBeenCalled()
    expect(enforceRequestRateLimit({ ...options, authenticatedAdmin: false })).toBe(true)
    expect(enforceRequestRateLimit({ ...options, authenticatedAdmin: false })).toBe(false)
  })
  it('keeps expensive reads and Jiuyou writes in separate buckets', () => {
    expect(REQUEST_RATE_LIMITS.crossRegionsFull).toMatchObject({
      bucket: 'cross-regions-full',
      limit: 12,
      windowMs: 60_000,
    })
    expect(REQUEST_RATE_LIMITS.crossMemberExport).toMatchObject({
      bucket: 'cross-member-export',
      limit: 4,
      windowMs: 10 * 60_000,
    })
    expect(REQUEST_RATE_LIMITS.jiuyouPrediction.bucket).toBe('jiuyou-prediction')
    expect(REQUEST_RATE_LIMITS.jiuyouDiscussionReply.bucket).toBe('jiuyou-discussion-reply')
    expect(REQUEST_RATE_LIMITS.jiuyouImport).toMatchObject({
      bucket: 'jiuyou-import',
      limit: 12,
      windowMs: 10 * 60_000,
    })
    expect(REQUEST_RATE_LIMITS).not.toHaveProperty('jiuyouLocalExport')
  })

  it('responds with retry information without invoking a protected handler', () => {
    const limiter = new InMemoryRateLimiter()
    const headers = new Map<string, string>()
    const response = {
      setHeader: vi.fn((name: string, value: string) => headers.set(name, value)),
    } as unknown as ServerResponse
    const sendJson = vi.fn()
    const record = vi.fn()
    const request = {
      headers: {},
      socket: { remoteAddress: '198.51.100.8' },
    } as unknown as IncomingMessage
    const policy = { bucket: 'test-expensive-read', limit: 1, windowMs: 60_000 }
    const config = loadSecurityConfig({ WENDINGTAI_TRUST_PROXY: 'false' })

    expect(enforceRequestRateLimit({ request, response, limiter, policy, config, sendJson, record })).toBe(true)
    expect(enforceRequestRateLimit({ request, response, limiter, policy, config, sendJson, record })).toBe(false)
    expect(headers.get('X-RateLimit-Remaining')).toBe('0')
    expect(headers.get('Retry-After')).toBe('60')
    expect(record).toHaveBeenCalledWith('rate_limited', {
      bucket: 'test-expensive-read',
      ip: '198.51.100.8',
    })
    expect(sendJson).toHaveBeenCalledWith(response, 429, {
      error: 'rate_limited',
      message: '请求过于频繁，请稍后再试',
    })
  })

  it('uses dedicated policies before complete cross reads, exports, and Jiuyou writes', () => {
    for (const policy of [
      'REQUEST_RATE_LIMITS.crossRegionsFull',
      'REQUEST_RATE_LIMITS.crossMemberExport',
      'REQUEST_RATE_LIMITS.jiuyouPrediction',
      'REQUEST_RATE_LIMITS.jiuyouDiscussionTopic',
      'REQUEST_RATE_LIMITS.jiuyouDiscussionReply',
      'REQUEST_RATE_LIMITS.jiuyouImport',
    ]) {
      expect(applicationSource).toContain(policy)
    }
    expect(applicationSource).not.toContain('REQUEST_RATE_LIMITS.jiuyouLocalExport')
  })
})
