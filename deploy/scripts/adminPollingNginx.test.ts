import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const config = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../nginx/wendingtai.conf'), 'utf8')
function location(marker: string) {
  const start = config.indexOf(marker)
  if (start < 0) throw new Error(`Missing location: ${marker}`)
  return config.slice(start, config.indexOf('\n    }', start))
}

describe('admin requests have no proxy frequency quota', () => {
  it('proxies every admin method without a read or write rate limiter', () => {
    const admin = location('location ^~ /local-admin/')
    expect(admin).toContain('proxy_pass http://127.0.0.1:5199;')
    expect(admin).not.toMatch(/limit_req|limit_conn/)
    expect(config).not.toMatch(/wendingtai_admin_(?:read|write)/)
  })
  it('preserves independent public login, registration, verification, export and data quotas', () => {
    for (const [marker, zone] of [
      ['location = /api/user/login', 'wendingtai_login'],
      ['location = /api/user/register', 'wendingtai_register'],
      ['location = /api/registration/member/verify', 'wendingtai_verify'],
      ['location ~ ^/local-data/cross/', 'wendingtai_export'],
      ['location = /local-data/cross/regions', 'wendingtai_cross_regions'],
      ['location ~ ^/local-data/jiuyou/', 'wendingtai_jiuyou_write'],
    ]) expect(location(marker)).toContain(`limit_req zone=${zone}`)
  })
})
