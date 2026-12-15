import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), './application.ts'),
  'utf8',
)

function sourceBlock(startMarker: string, endMarker: string) {
  const start = source.indexOf(startMarker)
  const end = source.indexOf(endMarker, start + startMarker.length)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return source.slice(start, end)
}

describe('manual rating backfill administrator routes', () => {
  it('restores the original unthrottled request interval by default', () => {
    const start = source.indexOf('const MANUAL_RATING_REQUEST_SLEEP')
    const end = source.indexOf('\nconst ', start + 1)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const block = source.slice(start, end)
    expect(block).toContain('XDDQ_MANUAL_RATING_REQUEST_SLEEP')
    expect(block).toContain('?? 0')
    expect(block).not.toContain('?? 8')
  })

  it('keeps all three endpoints behind the existing browser-admin gate', () => {
    const adminGate = source.indexOf("if (pathname.startsWith('/local-admin')")
    const coverage = source.indexOf("pathname === '/local-admin/manual-rating/coverage'")
    const start = source.indexOf("pathname === '/local-admin/manual-rating/jobs'")
    const read = source.indexOf("pathname.match(/^\\/local-admin\\/manual-rating\\/jobs")
    expect(adminGate).toBeGreaterThanOrEqual(0)
    expect(coverage).toBeGreaterThan(adminGate)
    expect(start).toBeGreaterThan(adminGate)
    expect(read).toBeGreaterThan(adminGate)
  })

  it('validates live catalog bounds and returns an explicit safe coverage DTO', () => {
    const block = sourceBlock(
      "if (pathname === '/local-admin/manual-rating/coverage'",
      "if (pathname === '/local-admin/manual-rating/jobs'",
    )
    expect(block).toContain('parseManualRatingQueryRange')
    expect(block).toContain('catalog.maxSid')
    expect(block).toContain('buildManualRatingCoverage')
    expect(block).toContain('projectManualRatingCoverage')
    expect(block).toContain('buildManualRatingCurrentStateSummary')
    expect(block).toContain('unconfiguredAccountCount')
    expect(block).toContain("error: 'invalid_manual_rating_range'")
    expect(block).not.toContain('loginMaterialPath')
    expect(block).not.toContain('token')
  })

  it('counts only accounts with a currently readable and complete login material', () => {
    const block = sourceBlock(
      'async function hasUsableManualRatingLoginMaterial',
      '\ninterface RegistrationUnionSource',
    )
    expect(block).toContain("account.tokenStatus !== 'valid'")
    expect(block).toContain('stat.isFile()')
    expect(block).toContain('Array.isArray(document.results)')
    expect(block).toContain('row.ret === 0')
    expect(block).toContain('row.playerId')
    expect(block).toContain('row.token')
    expect(block).toContain('row.wsAddress')
    expect(block).toContain('loadRegistrationAlliances(true)')
    expect(block).toContain('siteAuth.excludedAllianceIds()')
    expect(block).not.toContain('writeJson')
  })

  it('freezes one immutable target snapshot before spawning the independent collector', () => {
    const block = sourceBlock(
      'async function startManualRatingBackfillJob',
      '\nfunction localDataMiddleware',
    )
    expect(block).toContain('buildManualRatingTargetSnapshot')
    expect(block).toContain("'target_snapshot.json'")
    expect(block).toContain("'job.json'")
    expect(block).toContain('writeJsonAtomic(targetSnapshotFile, snapshot)')
    expect(block).toContain('writeJsonAtomic(jobFile, pendingJob)')
    expect(block).toContain('LOCAL_MANUAL_RATING_SCRIPT')
    for (const flag of [
      '--job-id',
      '--target-snapshot',
      '--accounts-file',
      '--db',
      '--output-root',
      '--state-file',
      '--max-account-concurrency',
      '--request-timeout',
      '--request-sleep',
    ]) expect(block).toContain(`'${flag}'`)
    expect(block).toContain('spawnLockedCollection(')
    expect(block).not.toContain('daily_update_cross_regions.py')
    expect(block).not.toContain('--rating-only')
  })

  it('releases the active id and writes a failed terminal task on both child exits and errors', () => {
    const block = sourceBlock(
      'async function startManualRatingBackfillJob',
      '\nfunction localDataMiddleware',
    )
    expect(source).toContain('let activeManualRatingJobId: string | null = null')
    expect(block).toContain('activeManualRatingJobId = jobId')
    expect(block).toContain("child.once('exit'")
    expect(block).toContain("child.once('error'")
    expect(block).toContain('settleManualRatingBackfillProcess')
    expect(block).toContain('buildFailedManualRatingBackfillJob')
    expect(block).toContain('isManualRatingBackfillTerminalStatus')
    expect(block).toContain('activeManualRatingJobIds.delete(jobId)')
    expect(block).toContain('if (activeManualRatingJobId === jobId)')
  })

  it('projects task reads through a whitelist and never returns disk paths or raw artifacts', () => {
    const block = sourceBlock(
      "const manualRatingJobMatch = pathname.match(",
      "const manualRatingScopePostMatch = pathname.match(",
    )
    expect(block).toContain('readManualRatingBackfillJob')
    expect(block).toContain('projectManualRatingBackfillJob')
    expect(block).toContain("error: 'manual_rating_job_not_found'")
    expect(block).not.toContain('targetSnapshotFile')
    expect(block).not.toContain('loginMaterialPath')
    expect(block).not.toContain('LOCAL_MANUAL_RATING_ROOT')
  })

  it('starts one account refresh-and-saved-scope job without changing the old rating route', () => {
    const starter = sourceBlock(
      'async function startCrossAccountManualRatingCollectionJob',
      '\nasync function startManualRatingBackfillJob',
    )
    expect(starter).toContain('manualRatingScope')
    expect(starter).toContain('LOCAL_MANUAL_RATING_ACCOUNT_SCRIPT')
    expect(starter).toContain("'--account-id'")
    expect(starter).toContain('activeCollectionAccounts.set(accountId, jobId)')
    expect(starter).toContain('activeManualRatingJobId = jobId')

    const route = sourceBlock(
      'const manualRatingCollectionMatch = pathname.match(',
      'const collectMatch = pathname.match(',
    )
    expect(route).toContain('/manual-rating-collection')
    expect(route).toContain('startCrossAccountManualRatingCollectionJob(accountId, input)')
    expect(route).toContain("error: 'manual_rating_scope_missing'")

    const oldRoute = sourceBlock(
      'const ratingCollectMatch = pathname.match(',
      'const collectExistingMatch = pathname.match(',
    )
    expect(oldRoute).toContain('startRatingCollectionJob(accountId)')
    expect(oldRoute).toContain("account.ratingAccount !== true")
  })

  it('removes cross-task exclusion without changing the old rating command contract', () => {
    const manual = sourceBlock(
      'async function startManualRatingBackfillJob',
      '\nfunction localDataMiddleware',
    )
    for (const state of [
      'activeJiuyouJobId',
      'jiuyouStartPending',
      'activeCollectionAccounts.size',
      'activeRatingUpdateJobId',
      'activeFullUnionUpdateJobId',
      'activeFullMemberUpdateJobId',
      'isDailyCollectionServiceActive()',
    ]) expect(manual).not.toContain(state)

    const oldStarters = [
      ['function startCollectionJob(', '\nfunction startMumuLoginMaterialJob'],
      ['function startMumuLoginMaterialJob(', '\nasync function startLoginCollectJob'],
      ['async function startLoginCollectJob(', '\nfunction startRefreshLoginMaterialJob'],
      ['function startRefreshLoginMaterialJob(', '\nfunction startRatingCollectionJob'],
      ['function startRatingCollectionJob(', '\nasync function configureRatingAccountForRegion'],
      ['function startRatingMonthlyUpdateJob(', '\nfunction startFullUnionUpdateJob'],
      ['function startFullUnionUpdateJob(', '\nfunction startFullMemberUpdateJob'],
      ['function startFullMemberUpdateJob(', '\nasync function startCrossAccountManualRatingCollectionJob'],
    ] as const
    for (const [start, end] of oldStarters) {
      expect(sourceBlock(start, end)).not.toContain('if (activeManualRatingJobId')
    }

    const oldRating = sourceBlock(
      'function startRatingMonthlyUpdateJob(',
      '\nfunction startFullUnionUpdateJob',
    )
    expect(oldRating).toContain("path.join(LOCAL_SCRIPTS_ROOT, 'daily_update_cross_regions.py')")
    expect(oldRating).toContain("const args = [collector, '--job-id', jobId, '--rating-only']")
    const oldRoute = sourceBlock(
      "if (pathname === '/local-admin/rating-accounts/monthly-update'",
      "if (pathname === '/local-admin/full-union-pool/update'",
    )
    expect(oldRoute).toContain("startRatingMonthlyUpdateJob({ onlyPendingMonth: input.onlyPendingMonth === true, concurrency })")
  })
})
