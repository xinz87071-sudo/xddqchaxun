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

describe('cross-server rating account pool', () => {
  it('saves member-submitted rating accounts without a review state', () => {
    const block = sourceBlock(
      'async function configureRatingAccountForRegion',
      '\nfunction startRatingMonthlyUpdateJob',
    )
    expect(block).toContain('ratingAccount: true')
    expect(block).toContain("status: 'saved'")
    expect(block).not.toContain("ratingReviewStatus: 'pending'")
    expect(block).not.toContain('pending_review')
  })

  it('does not block a configured guild on the legacy review field', () => {
    const block = sourceBlock(
      'async function loadOwnedCrossGuild',
      '\nasync function loadHistoryUnionMembers',
    )
    expect(block).not.toContain('ratingReviewStatus')
  })

  it('starts administrator rating collection without approving the account first', () => {
    const block = sourceBlock(
      'const ratingCollectMatch = pathname.match(',
      'const collectExistingMatch = pathname.match(',
    )
    expect(block).toContain('startRatingCollectionJob(accountId)')
    expect(block).not.toContain('ratingReviewStatus')
    expect(block).not.toContain('writeJson(LOCAL_ACCOUNTS_FILE')
  })

  it('keeps manual responsibility scope separate from legacy rating-account setup', () => {
    const block = sourceBlock(
      'async function configureRatingAccountForRegion',
      '\nfunction startRatingMonthlyUpdateJob',
    )
    expect(block).not.toContain('manualRatingScope')
    expect(block).not.toContain('manual-rating-scope')
  })
})
