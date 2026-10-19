import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const nginxConfig = fs.readFileSync(path.join(projectRoot, 'deploy/nginx/wendingtai.conf'), 'utf8')

function blockAfter(header: string) {
  const start = nginxConfig.indexOf(header)
  expect(start, `missing nginx block: ${header}`).toBeGreaterThanOrEqual(0)
  const open = nginxConfig.indexOf('{', start)
  const close = nginxConfig.indexOf('\n}', open)
  expect(open, `missing opening brace: ${header}`).toBeGreaterThan(start)
  expect(close, `missing closing brace: ${header}`).toBeGreaterThan(open)
  return nginxConfig.slice(open + 1, close)
}

const adminReadMap = blockAfter('map "$request_method:$uri" $wendingtai_admin_read_key')
const adminWriteMap = blockAfter('map $wendingtai_admin_read_key $wendingtai_admin_write_key')
const adminReadDefault = nginxMapValue(adminReadMap, /^\s*default\s+("[^"]*"|\S+)\s*;/m)
const adminWriteDefault = nginxMapValue(adminWriteMap, /^\s*default\s+("[^"]*"|\S+)\s*;/m)
const adminWriteEmptyValue = nginxMapValue(adminWriteMap, /^\s*""\s+("[^"]*"|\S+)\s*;/m)
const adminReadMappings = [...adminReadMap.matchAll(/^\s*"(~[^"]+)"\s+("[^"]*"|\S+)\s*;/gm)]
  .map(([ , pattern, value ]) => ({ pattern: new RegExp(pattern.slice(1)), value: nginxValue(value) }))

function nginxMapValue(body: string, entryPattern: RegExp) {
  const entry = body.match(entryPattern)
  expect(entry, `missing map entry ${entryPattern} in:\n${body}`).not.toBeNull()
  return nginxValue(entry![1])
}

function nginxValue(value: string) {
  if (value === '""') return ''
  if (value === '$binary_remote_addr') return 'client-ip'
  return value.replace(/^"|"$/g, '')
}

function selectedAdminKeys(method: string, requestTarget: string) {
  // Nginx $uri excludes the query string.
  const uri = requestTarget.split('?', 1)[0]
  const requestKey = `${method}:${uri}`
  const matchingReadMapping = adminReadMappings.find(({ pattern }) => pattern.test(requestKey))
  const readKey = matchingReadMapping?.value ?? adminReadDefault
  const writeKey = readKey === '' ? adminWriteEmptyValue : adminWriteDefault
  return { readKey, writeKey }
}

describe('Nginx admin polling rate-limit split', () => {
  it('routes only the intended read-only GET coverage and job-status paths to the read bucket', () => {
    const allowedGetPaths = [
      '/local-admin/cross/coverage',
      '/local-admin/full-pool/active',
      '/local-admin/full-union-pool/jobs/job-123',
      '/local-admin/full-member-pool/jobs/job_456',
      '/local-admin/manual-rating/coverage',
      '/local-admin/manual-rating/jobs/job-789',
    ]

    for (const path of allowedGetPaths) {
      expect(selectedAdminKeys('GET', path), path).toEqual({ readKey: 'client-ip', writeKey: '' })
    }
    expect(selectedAdminKeys('GET', '/local-admin/manual-rating/coverage?minSid=1&maxSid=20'))
      .toEqual({ readKey: 'client-ip', writeKey: '' })
  })

  it('keeps non-GET methods, sensitive admin reads, exports, and near-match paths in their existing buckets', () => {
    const stillWriteLimited = [
      ['POST', '/local-admin/cross/coverage'],
      ['POST', '/local-admin/full-pool/active'],
      ['DELETE', '/local-admin/full-union-pool/jobs/job-123'],
      ['GET', '/local-admin/cross-accounts/private'],
      ['GET', '/local-admin/rating-management'],
      ['GET', '/local-admin/jiuyou/captures'],
      ['GET', '/local-admin/manual-rating/jobs'],
      ['POST', '/local-admin/manual-rating/jobs/job-789'],
      ['GET', '/local-admin/full-union-pool/jobs/job-123/stop'],
      ['GET', '/local-admin/cross/coverage/extra'],
      ['GET', '/local-admin/cross/coverage-extra'],
      ['GET', '/local-admin/full-pool/active/extra'],
      ['GET', '/local-admin/full-union-pool/jobs/job-123/extra'],
      ['GET', '/local-admin/manual-rating/jobs/job-789/extra'],
      ['GET', '/local-admin/full-union-pool/jobs/job.bad'],
      ['GET', '/local-admin/full-member-pool/jobs/job%2Fbad'],
      ['GET', `/local-admin/manual-rating/jobs/${'a'.repeat(129)}`],
    ] as const

    for (const [method, path] of stillWriteLimited) {
      expect(selectedAdminKeys(method, path), `${method} ${path}`)
        .toEqual({ readKey: '', writeKey: 'client-ip' })
    }

    expect(nginxConfig).toMatch(/location ~ \^\/local-data\/cross\/\\d\+\/union\/\[\^\/\]\+\/export\$\s*\{[\s\S]*?limit_req zone=wendingtai_export burst=2 nodelay;/)
  })

  it('keeps the read and write zones independently bounded at their intended thresholds', () => {
    expect(nginxConfig).toContain(
      'limit_req_zone $wendingtai_admin_write_key zone=wendingtai_admin_write:10m rate=30r/m;',
    )
    expect(nginxConfig).toContain(
      'limit_req_zone $wendingtai_admin_read_key zone=wendingtai_admin_read:10m rate=120r/m;',
    )
    expect(nginxConfig).not.toMatch(/zone=wendingtai_admin:10m/)

    const adminLocation = blockAfter('location ^~ /local-admin/')
    expect(adminLocation).toContain('limit_req zone=wendingtai_admin_write burst=20 nodelay;')
    expect(adminLocation).toContain('limit_req zone=wendingtai_admin_read burst=30 nodelay;')
    expect(adminLocation).toContain('proxy_pass http://127.0.0.1:5199;')
    expect(adminLocation).toContain('include /etc/nginx/snippets/wendingtai-proxy.conf;')
    expect(adminLocation).not.toMatch(/limit_except\b/)
    expect(nginxConfig).toContain('limit_req_status 429;')

    expect(adminReadDefault).toBe('')
    expect(adminWriteDefault).toBe('')
    expect(adminWriteEmptyValue).toBe('client-ip')
  })
})
