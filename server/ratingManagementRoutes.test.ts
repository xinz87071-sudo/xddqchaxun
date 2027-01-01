import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./application.ts', import.meta.url)), 'utf8')

describe('current-month rating management integration', () => {
  it('uses the existing admin gate and refuses historical-month parameters', () => {
    const gate = source.indexOf("if (pathname.startsWith('/local-admin')")
    const start = source.indexOf("if (pathname === '/local-admin/rating-management'")
    const end = source.indexOf("if (pathname === '/local-admin/manual-rating/coverage'", start)
    expect(start).toBeGreaterThan(gate)
    const route = source.slice(start, end)
    expect(route).toContain("url.searchParams.has('month')")
    expect(route).toContain("url.searchParams.has('ratingMonth')")
    expect(route).toContain('() => loadAdminRatingManagement()')
    expect(route).toContain('ratingManagementSnapshot.get(')
    expect(route).not.toContain('writeJson')
  })
  it('joins targets to the complete current catalog and uses an asynchronous read-only query', () => {
    const start = source.indexOf('async function loadAdminRatingManagement(')
    const end = source.indexOf('\ninterface RegistrationUnionSource', start)
    const integration = source.slice(start, end)
    expect(integration).toContain('createCurrentRegionGuildResolver(catalog)')
    expect(integration).toContain('current.sourceRegionIds')
    expect(integration).toContain('queryAdminRatingManagementCoverage')
    expect(integration).toContain('currentManualRatingMonth()')
    expect(integration).toContain('evidenceRoot: LOCAL_OUTPUTS_ROOT')
    expect(integration).not.toContain('DatabaseSync')
    expect(integration).not.toContain('token')
  })
  it('does not turn a database failure into latest-attempt monthly missing evidence', () => {
    const start = source.indexOf("if (pathname === '/local-admin/manual-rating/coverage'")
    const end = source.indexOf("if (pathname === '/local-admin/manual-rating/jobs'", start)
    const coverage = source.slice(start, end)
    expect(coverage).toContain('projectMonthlyRatingKeys')
    expect(coverage).toContain('buildManualRatingCurrentStateSummary(')
    expect(coverage).not.toContain('readJson<unknown>(LOCAL_MANUAL_RATING_STATE_FILE')
  })
})
