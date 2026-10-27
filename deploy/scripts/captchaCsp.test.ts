import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { applySecurityHeaders, loadSecurityConfig } from '../../server/security.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function applicationPolicy() {
  const headers = new Map<string, string>()
  applySecurityHeaders(
    { headers: {}, socket: {} } as IncomingMessage,
    { setHeader: (name: string, value: string) => headers.set(name, value) } as unknown as ServerResponse,
    loadSecurityConfig({ NODE_ENV: 'production' }),
  )
  return headers.get('Content-Security-Policy')!
}

function directives(policy: string) {
  return Object.fromEntries(policy.split(';').map((part) => part.trim().split(/\s+/))
    .filter(([name]) => name).map(([name, ...sources]) => [name, sources]))
}

describe('public CAPTCHA CSP at the edge proxy', () => {
  it.each(['deploy/nginx/wendingtai.conf', 'deploy/caddy/Caddyfile'])(
    '%s does not override the application with a stale self-only policy', (file) => {
      const config = fs.readFileSync(path.join(root, file), 'utf8')
      const policies = [...config.matchAll(/Content-Security-Policy "([^"\r\n]+)"/g)]
      expect(policies).toHaveLength(1)
      const edge = directives(policies[0][1])
      const app = directives(applicationPolicy())

      for (const directive of ['script-src', 'frame-src', 'img-src', 'connect-src']) {
        // Existing direct-app WebSocket allowances are not needed at the edge.
        const expected = app[directive].filter((value) => value !== 'ws:' && value !== 'wss:')
        expect(edge[directive], `${file}: ${directive}`).toEqual(expected)
        expect(edge[directive]).toContain('https://turing.captcha.qcloud.com')
        for (const forbidden of ['*', 'https:', 'http:', "'unsafe-eval'"]) {
          expect(edge[directive]).not.toContain(forbidden)
        }
      }
      expect(edge['img-src'], `${file}: image export blob source`).toContain('blob:')
      expect(edge['script-src']).not.toContain("'unsafe-inline'")
      for (const directive of ['default-src', 'base-uri', 'object-src', 'frame-ancestors', 'form-action', 'style-src', 'font-src']) {
        expect(edge[directive], `${file}: preserve ${directive}`).toEqual(app[directive])
      }
    },
  )

  it('keeps the edge as the single public CSP owner rather than intersecting duplicate policies', () => {
    const nginx = fs.readFileSync(path.join(root, 'deploy/nginx/wendingtai-proxy.conf'), 'utf8')
    const caddy = fs.readFileSync(path.join(root, 'deploy/caddy/Caddyfile'), 'utf8')
    expect(nginx).toContain('proxy_hide_header Content-Security-Policy;')
    expect(caddy).toContain('header_down -Content-Security-Policy')
  })
})
