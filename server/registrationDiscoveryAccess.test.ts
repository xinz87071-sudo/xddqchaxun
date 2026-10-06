import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const applicationSource = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), './application.ts'),
  'utf8',
)

function sourceBlock(startMarker: string, endMarker: string) {
  const start = applicationSource.indexOf(startMarker)
  const end = applicationSource.indexOf(endMarker, start + startMarker.length)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return applicationSource.slice(start, end)
}

describe('public registration discovery access', () => {
  it('rejects excluded alliances before active-job lookup, rate consumption, or job creation', () => {
    const block = sourceBlock(
      "if (pathname === '/api/registration/discovery' && req.method === 'POST')",
      'const registrationDiscoveryJobMatch',
    )
    const guard = block.indexOf('siteAuth.excludedAllianceIds().has(unionId)')
    const activeJobLookup = block.indexOf('activeRegistrationDiscoveries.get(unionId)')
    const rateConsumption = block.indexOf('consumeRegistrationDiscoveryRate(')
    const jobCreation = block.indexOf('startRegistrationDiscoveryJob(unionId)')

    expect(guard).toBeGreaterThanOrEqual(0)
    expect(activeJobLookup).toBeGreaterThan(guard)
    expect(rateConsumption).toBeGreaterThan(activeJobLookup)
    expect(jobCreation).toBeGreaterThan(rateConsumption)
    expect(block).toContain("error: 'alliance_excluded'")
    expect(block).toContain('该妖盟已被管理员暂停收录，请联系管理员恢复')
    expect(block).toContain('return sendJson(res, 403')
  })

  it('keeps the guard on the public discovery path and leaves admin management routes separate', () => {
    const publicPath = applicationSource.indexOf(
      "pathname === '/api/registration/discovery' && req.method === 'POST'",
    )
    const adminPath = applicationSource.indexOf(
      "pathname === '/api/admin/managed-alliances' && req.method === 'POST'",
    )

    expect(publicPath).toBeGreaterThanOrEqual(0)
    expect(adminPath).toBeGreaterThan(publicPath)
    expect(applicationSource.slice(publicPath, adminPath)).toContain(
      'siteAuth.excludedAllianceIds().has(unionId)',
    )
    expect(applicationSource.slice(adminPath)).toContain('siteAuth.setManagedAlliance')
  })
})
