import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { normalizeManualRatingScope, resolveAccountHomeMountain } from './manualRatingBackfill.ts'
import { sanitizeCrossAccount } from '../src/localData/normalizers.ts'
import type { StoredCrossAccount } from '../src/localData/types.ts'

const source = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), './application.ts'),
  'utf8',
)

function routeBlock(startMarker: string, endMarker: string) {
  const start = source.indexOf(startMarker)
  const end = source.indexOf(endMarker, start + startMarker.length)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return source.slice(start, end)
}

describe('manual rating account scope', () => {
  it('projects six- and seven-digit account server ids to the current mountain catalog', () => {
    const regions = [
      { id: 1, name: '蓬莱山1-方丈山12', bid: 310001, eid: 310032 },
      { id: 2, name: '七曜山1-玄天山12', bid: 4310001, eid: 4310032 },
    ]
    const mountains = [
      { sid: 1, name: '蓬莱山' },
      { sid: 2, name: '方丈山' },
      { sid: 3, name: '七曜山' },
      { sid: 4, name: '玄天山' },
    ]

    expect(resolveAccountHomeMountain({ serverId: 310001 }, regions, mountains)).toEqual({ sid: 1, name: '蓬莱山' })
    expect(resolveAccountHomeMountain({ serverId: 4310001 }, regions, mountains)).toEqual({ sid: 3, name: '七曜山' })
  })

  it('accepts an account-defined range anywhere inside the maintained mountain catalog', () => {
    expect(normalizeManualRatingScope({ minSid: 1025, maxSid: 1026 }, 1035)).toEqual({
      minSid: 1025,
      maxSid: 1026,
    })
    expect(() => normalizeManualRatingScope({ minSid: 1025, maxSid: 1036 }, 1035)).toThrow(RangeError)
  })

  it('keeps old accounts without a saved scope and never serializes sensitive fields', () => {
    const account: StoredCrossAccount = {
      id: 'old-account',
      label: '旧账号',
      serverId: 310001,
      token: 'secret-token',
      loginMaterialPath: 'C:/private/login.json',
      createdAt: '2026-09-20T00:00:00.000Z',
    }
    const safe = sanitizeCrossAccount(account, { sid: 1, name: '蓬莱山' })

    expect(safe.manualRatingScope).toBeUndefined()
    expect(safe).toMatchObject({ homeMountainSid: 1, homeMountainName: '蓬莱山', hasToken: true, hasLoginMaterial: false })
    expect(safe).not.toHaveProperty('token')
    expect(safe).not.toHaveProperty('loginMaterialPath')
    expect(safe).not.toHaveProperty('ratingReviewStatus')
  })

  it('registers administrator scope routes with mountain-catalog validation', () => {
    const post = routeBlock(
      "const manualRatingScopePostMatch = pathname.match(",
      "const manualRatingScopeDeleteMatch = pathname.match(",
    )
    const remove = routeBlock(
      "const manualRatingScopeDeleteMatch = pathname.match(",
      "const collectMatch = pathname.match(",
    )

    expect(post).toContain("method === 'POST'")
    expect(post).toContain('normalizeManualRatingScope')
    expect(post).toContain('loadManualRatingProjectionContext()')
    expect(post).toContain('normalizeManualRatingScope(input, catalog.maxSid)')
    expect(post).not.toContain('loadAccountCrossRegionMountainRange')
    expect(post).not.toContain('manual_rating_scope_not_canonical')
    expect(post).toContain("error: 'invalid_manual_rating_scope'")
    expect(post).toContain("error: 'cross_account_not_found'")
    expect(post).toContain('当前山头目录')
    expect(post).toContain('writeJsonAtomic(LOCAL_ACCOUNTS_FILE')
    expect(post).not.toContain('writePrivateAccountRows')
    expect(post).not.toContain('runPrivateWorkbookSync')

    expect(remove).toContain("method === 'DELETE'")
    expect(remove).toContain("error: 'cross_account_not_found'")
    expect(remove).toContain('writeJsonAtomic(LOCAL_ACCOUNTS_FILE')
    expect(remove).not.toContain('writePrivateAccountRows')
    expect(remove).not.toContain('runPrivateWorkbookSync')
  })

  it('requires the submitted range to match the saved scope instead of silently replacing it', () => {
    const collect = routeBlock(
      'const manualRatingCollectionMatch = pathname.match(',
      'const collectMatch = pathname.match(',
    )
    const starter = source.indexOf('async function startCrossAccountManualRatingCollectionJob')
    const starterEnd = source.indexOf('\nasync function startManualRatingBackfillJob', starter)
    expect(starter).toBeGreaterThanOrEqual(0)
    expect(starterEnd).toBeGreaterThan(starter)
    const startBlock = source.slice(starter, starterEnd)

    expect(collect).toContain('manual_rating_scope_missing')
    expect(collect).not.toContain('manual_rating_scope_stale')
    expect(collect).not.toContain('loadAccountCrossRegionMountainRange')
    expect(startBlock).not.toContain('loadAccountCrossRegionMountainRange')
    expect(startBlock).not.toContain('manualRatingScopesMatch')
    expect(startBlock).toContain('validateManualRatingCollectionScope(input, account.manualRatingScope, context.catalog.maxSid)')
    expect(collect).toContain('readRequestJson(req)')
    expect(collect).toContain('startCrossAccountManualRatingCollectionJob(accountId, input)')
    expect(collect).toContain('manual_rating_scope_changed')
    expect(collect).toContain('admin_cross_account_manual_rating_collection_rejected')
    expect(startBlock).toContain('requested.minSid')
    expect(startBlock).toContain('requested.maxSid')
  })

  it('returns the safe account projection and current mountain projection for scope writes', () => {
    const post = routeBlock(
      "const manualRatingScopePostMatch = pathname.match(",
      "const manualRatingScopeDeleteMatch = pathname.match(",
    )
    const remove = routeBlock(
      "const manualRatingScopeDeleteMatch = pathname.match(",
      "const collectMatch = pathname.match(",
    )
    expect(post).toContain('account: safeAccount')
    expect(post).toContain('rows: safeRows')
    expect(remove).toContain('rows: safeRows')
    expect(source).toContain('createAccountHomeMountainResolver')
    expect(source).toContain('sanitizeStoredCrossAccounts')
    for (const route of [post, remove]) {
      expect(route).toContain('pendingScopeWrites.run(accountId, scopeBusy')
    }
    expect(post).not.toContain('activeManualRatingJobId')
    const single = routeBlock('async function startCrossAccountManualRatingCollectionJob(', 'async function startManualRatingBackfillJob(')
    expect(single).toContain('pendingScopeWrites.has(accountId)')
    expect(single).toContain('loadManualRatingBackfillPlanningContext(accountId)')
    expect(source).toContain('if (!singleAccountId) await pendingScopeWrites.settled()')
  })
})
