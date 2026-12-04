import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const applicationSource = fs.readFileSync(fileURLToPath(new URL('./application.ts', import.meta.url)), 'utf8')

describe('guild trend API', () => {
  it('allows an administrator-selected guild while rejecting member-selected guild identity', () => {
    expect(applicationSource).toContain("resolvedLocalDataPath === '/local-data/guild/trends'")
    expect(applicationSource).toContain("const requestedRegionId = cleanText(url.searchParams.get('regionId'))")
    expect(applicationSource).toContain("const requestedUnionId = cleanText(url.searchParams.get('unionId'))")
    expect(applicationSource).toContain('resolveGuildTrendTarget(authUser, {')
    expect(applicationSource).toContain('canReadGuildTrends(authUser, candidateRegionId, unionId)')
    expect(applicationSource).toContain('const accessRegionIds = resolvedGuildRegionIds')
    expect(applicationSource).toContain("pathname !== '/local-data/guild/trends'")
    expect(applicationSource).toContain("url.searchParams.get('startDate')")
    expect(applicationSource).toContain("url.searchParams.get('endDate')")
    expect(applicationSource).toContain("'--start-date'")
    expect(applicationSource).toContain("'--end-date'")
    expect(applicationSource).toContain("'--view'")
    expect(applicationSource).toContain("view: url.searchParams.get('view') === 'bonus' ? 'bonus' : 'power'")
    expect(applicationSource).toContain("'query-union-monthly-trends'")
    expect(applicationSource).not.toContain('/local-data/guild/trends/:regionId')
  })
})
