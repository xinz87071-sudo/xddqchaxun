import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AuditLogger, SecurityMonitor } from './auditLog.ts'

const roots: string[] = []

afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

describe('security audit', () => {
  it('writes JSON lines while removing sensitive detail fields', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-audit-'))
    roots.push(root)
    const logger = new AuditLogger(root)
    logger.log({
      event: 'login',
      success: false,
      username: 'demo',
      detail: { password: 'must-not-appear', reason: 'invalid_credentials' },
    })
    const file = path.join(root, fs.readdirSync(root)[0])
    const text = fs.readFileSync(file, 'utf8')
    expect(text).toContain('invalid_credentials')
    expect(text).not.toContain('must-not-appear')
  })

  it('tracks alert counters without requiring a webhook', () => {
    const monitor = new SecurityMonitor()
    monitor.record('login_failed', { ip: '127.0.0.1' })
    monitor.record('rate_limited', { route: '/api/user/login' })
    expect(monitor.status().counters).toEqual({ login_failed: 1, rate_limited: 1 })
    expect(monitor.status().webhookConfigured).toBe(false)
  })
})
