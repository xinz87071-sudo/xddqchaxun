import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  sanitizeJiuyouSettlementSummary,
  selectJiuyouSettlementAccount,
} from './jiuyouSettlement.ts'

const applicationSource = fs.readFileSync(fileURLToPath(new URL('./application.ts', import.meta.url)), 'utf8')

describe('Jiuyou settlement account selection', () => {
  it('starts from an explicitly selected ready runtime pool account without requiring a legacy catalog row', () => {
    expect(selectJiuyouSettlementAccount({
      body: { accountId: 'pool-runtime-id' },
      poolAccountOptions: [{ accountId: 'pool-runtime-id', ready: true }],
      legacyAccountOptions: [],
    })).toEqual({ ok: true, accountId: 'pool-runtime-id', source: 'pool' })
  })

  it('uses the newest available verified source and ignores an unavailable source without guessing', () => {
    expect(selectJiuyouSettlementAccount({
      body: {},
      settlementAccountIds: ['stale-source', 'latest-source'],
      captureAccountId: 'unrelated-legacy-id',
      poolAccountOptions: [
        { accountId: 'stale-source', ready: false },
        { accountId: 'latest-source', ready: true },
      ],
      legacyAccountOptions: [{ accountId: 'unrelated-legacy-id', ready: true }],
    })).toEqual({ ok: true, accountId: 'latest-source', source: 'pool' })

    expect(selectJiuyouSettlementAccount({
      body: {},
      settlementAccountIds: ['old-ready', 'new-ready'],
      poolAccountOptions: [
        { accountId: 'old-ready', ready: true },
        { accountId: 'new-ready', ready: true },
      ],
      legacyAccountOptions: [],
    })).toEqual({ ok: true, accountId: 'new-ready', source: 'pool' })
  })

  it('does not fall back to an unrelated legacy capture account when a verified source link is bad', () => {
    expect(selectJiuyouSettlementAccount({
      body: {},
      settlementAccountIds: ['unknown-source'],
      captureAccountId: 'legacy-id',
      poolAccountOptions: [],
      legacyAccountOptions: [{ accountId: 'legacy-id', ready: true }],
    })).toMatchObject({ ok: false, status: 409, error: 'jiuyou_settlement_account_unavailable' })
  })

  it('preserves the legacy direct account path when no settlement source metadata exists', () => {
    expect(selectJiuyouSettlementAccount({
      body: {},
      captureAccountId: 'legacy-id',
      poolAccountOptions: [],
      legacyAccountOptions: [{ accountId: 'legacy-id', ready: true }],
    })).toEqual({ ok: true, accountId: 'legacy-id', source: 'legacy' })
  })

  it('rejects unknown, unready, and credential-bearing requests before a job can start', () => {
    const common = { poolAccountOptions: [{ accountId: 'disabled-id', ready: false }], legacyAccountOptions: [] }
    expect(selectJiuyouSettlementAccount({ ...common, body: { accountId: 'unknown-id' } }))
      .toMatchObject({ ok: false, status: 400, error: 'jiuyou_settlement_account_unknown' })
    expect(selectJiuyouSettlementAccount({ ...common, body: { accountId: 'disabled-id' } }))
      .toMatchObject({ ok: false, status: 409, error: 'jiuyou_settlement_account_unavailable' })
    expect(selectJiuyouSettlementAccount({
      ...common,
      body: { accountId: 'disabled-id', account: 'should-not-echo', password: 'should-not-echo' },
    })).toMatchObject({ ok: false, status: 400, error: 'invalid_jiuyou_settlement_request' })
  })

  it('does not let a legacy-ready row override a disabled or duplicate pool row', () => {
    expect(selectJiuyouSettlementAccount({
      body: { accountId: 'same-id' },
      poolAccountOptions: [
        { accountId: 'same-id', ready: true },
        { accountId: 'same-id', ready: false },
      ],
      legacyAccountOptions: [{ accountId: 'same-id', ready: true }],
    })).toMatchObject({ ok: false, status: 409 })
  })
})

describe('Jiuyou settlement summary sanitizer', () => {
  it('passes only enum state, counts, and bounded warning codes', () => {
    expect(sanitizeJiuyouSettlementSummary({
      settlementState: 'partial',
      fullySettledGroupCount: 2,
      partialSettlementGroupCount: 1,
      pendingSettlementGroupCount: 3,
      settlementWarnings: [
        { gameType: 2, groupId: 100001, code: 'identity_conflict', message: 'do not forward' },
        { gameType: 2, groupId: 100002, code: 'unknown_raw_message', message: 'secret' },
        { gameType: '4', groupId: 100003, code: 'missing_baseline' },
      ],
      accountId: 'private-id',
      settlementAccountIds: ['private-id'],
      password: 'private-password',
      session: { token: 'private-token' },
    })).toEqual({
      settlementState: 'partial',
      fullySettledGroupCount: 2,
      partialSettlementGroupCount: 1,
      pendingSettlementGroupCount: 3,
      settlementWarnings: [{ gameType: 2, groupId: 100001, code: 'identity_conflict' }],
    })
  })
})

describe('Jiuyou settlement HTTP contract', () => {
  it('resolves and rejects the account before reserving, backing up, or spawning a worker', () => {
    const routeStart = applicationSource.indexOf("const jiuyouSettlementMatch = pathname.match(")
    const routeEnd = applicationSource.indexOf('const jiuyouJobMatch = pathname.match(', routeStart)
    const route = applicationSource.slice(routeStart, routeEnd)
    expect(route).toContain('selectJiuyouSettlementAccount({')
    expect(route).toContain('buildJiuyouPoolAccountOptions(')
    expect(route).toContain('buildJiuyouAccountOptions(')
    expect(route.indexOf('if (!selection.ok)')).toBeLessThan(route.indexOf('reserveJiuyouStart()'))
    expect(route.indexOf('reserveJiuyouStart()')).toBeLessThan(route.indexOf('backupJiuyouCaptureStoreForSettlement()'))
    expect(route.indexOf('backupJiuyouCaptureStoreForSettlement()')).toBeLessThan(route.indexOf('startJiuyouSettlementJob('))
    expect(applicationSource).toContain('sanitizeJiuyouRegularCaptureJob(job)')
  })
})
