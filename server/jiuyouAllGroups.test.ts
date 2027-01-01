import { describe, expect, it } from 'vitest'
import { buildJiuyouAllGroupsPlan, buildJiuyouPoolAccountOptions, failInterruptedJiuyouAllGroupsJob, resolveJiuyouBlockCapturePlan, sanitizeJiuyouAllGroupsJob, selectJiuyouBlockCaptureAccounts } from './jiuyouAllGroups.ts'

it('projects bounded full-data coverage and settlement fields without leaking capture or login payloads', () => {
  const safe = sanitizeJiuyouAllGroupsJob({ status: 'success',
    powerCollectedCount: 4, powerMissingCount: 0, missingRankCount: 0, updatedCount: 1,
    settlementState: 'settled', fullySettledGroupCount: 1, pendingSettlementGroupCount: 0,
    settlementWarnings: [{ gameType: 2, groupId: 100001, code: 'missing_baseline', token: 'secret' }],
    accounts: [{ index: 1, status: 'success', powerCollectedCount: 4, powerMissingCount: 0,
      partial: false, settlementState: 'settled', loginJson: { token: 'secret' }, capture: { accountId: 'private-id' } }],
    capture: { accountId: 'private-id' }, loginJson: { token: 'secret' },
  })
  expect(safe).toMatchObject({ powerCollectedCount: 4, powerMissingCount: 0, updatedCount: 1,
    settlementState: 'settled', fullySettledGroupCount: 1,
    accounts: [{ powerCollectedCount: 4, powerMissingCount: 0, partial: false, settlementState: 'settled' }],
    settlementWarnings: [{ gameType: 2, groupId: 100001, code: 'missing_baseline' }],
  })
  expect(JSON.stringify(safe)).not.toMatch(/secret|private-id|loginJson|capture/)
  expect(sanitizeJiuyouAllGroupsJob({ powerMissingCount: -1, updatedCount: 1.5,
    accounts: [{ index: 1, status: 'success', powerCollectedCount: NaN, settlementState: 'forged' }],
  })).not.toHaveProperty('updatedCount')
})

function runtime(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    regionId: 1,
    crossServerName: '运行态跨服',
    serverStart: 310001,
    serverEnd: 310099,
    serverRange: '310001-310099',
    ...overrides,
  }
}

function credential(id: string, overrides: Record<string, unknown> = {}) {
  return {
    account_id: id,
    region_id: 1,
    cross_server_name: '私密表旧名称',
    server_range: '310001-310099',
    account: `fixture-login-${id}`,
    password: `fixture-password-${id}`,
    ...overrides,
  }
}

const regions = [
  { id: 1, name: '区域表跨服', display_name: '区域表跨服', bid: 310001, eid: 310099 },
  { id: 2, name: '另一个跨服', display_name: '另一个跨服', bid: 320001, eid: 320099 },
]

describe('configured-pool Jiuyou account options', () => {
  it('uses the runtime pool as the sole denominator for 75 runtime and 673 private rows', () => {
    const privateRows = Array.from({ length: 673 }, (_, index) => {
      const accountId = index < 75 ? `pool-${String(index).padStart(2, '0')}` : `catalog-only-${index}`
      return credential(accountId, index >= 69 && index < 75 ? { password: '' } : {})
    })
    const runtimeAccounts = Array.from({ length: 75 }, (_, index) => runtime(`pool-${String(index).padStart(2, '0')}`))
    const options = buildJiuyouPoolAccountOptions(privateRows, runtimeAccounts, regions)
    const plan = buildJiuyouAllGroupsPlan(options)

    expect(options).toHaveLength(75)
    expect(options.filter((row) => row.ready)).toHaveLength(69)
    expect(plan.accounts).toHaveLength(75)
    expect(plan.accounts.filter((row) => row.status === 'queued')).toHaveLength(69)
    expect(plan.accounts.some((row) => row.accountId.startsWith('catalog-only-'))).toBe(false)
    expect(new Set(plan.accounts.map((row) => row.accountId)).size).toBe(75)
    expect(JSON.stringify(plan)).not.toMatch(/fixture-login|fixture-password/)
  })

  it('returns an empty pool even when private catalog rows exist', () => {
    expect(buildJiuyouPoolAccountOptions([credential('catalog-only')], [], regions)).toEqual([])
    expect(buildJiuyouAllGroupsPlan([])).toEqual({ version: 1, accounts: [] })
  })

  it('keeps same-region runtime IDs independent and never borrows a blank-ID credential by region', () => {
    const options = buildJiuyouPoolAccountOptions([
      credential('pool-alpha', { account: 'LOGIN-A' }),
      credential('pool-beta', { account: 'LOGIN-B' }),
      credential('', { account: 'LEGACY-REGION-LOGIN', password: 'legacy-password' }),
    ], [
      runtime('pool-alpha', { crossServerName: '运行态同跨服', serverRange: '310001-310099' }),
      runtime('pool-beta', { crossServerName: '运行态同跨服', serverRange: '310001-310099' }),
      runtime('pool-legacy', { crossServerName: '运行态同跨服', serverRange: '310001-310099' }),
    ], regions)
    const byId = new Map(options.map((row) => [row.accountId, row]))

    expect(options).toHaveLength(3)
    expect(byId.get('pool-alpha')).toMatchObject({ ready: true, maskedAccount: 'LO***-A' })
    expect(byId.get('pool-beta')).toMatchObject({ ready: true, maskedAccount: 'LO***-B' })
    expect(byId.get('pool-legacy')).toMatchObject({ ready: false, status: 'missing_private_config', maskedAccount: '' })
  })

  it('fails closed on duplicate pool IDs and duplicate exact credential IDs', () => {
    const duplicateRuntime = buildJiuyouPoolAccountOptions(
      [credential('same-pool-id')],
      [runtime('same-pool-id'), runtime('same-pool-id')],
      regions,
    )
    expect(duplicateRuntime).toHaveLength(1)
    expect(duplicateRuntime[0]).toMatchObject({ ready: false, status: 'duplicate_config' })

    const duplicateCredentials = buildJiuyouPoolAccountOptions(
      [credential('same-credential-id'), credential('same-credential-id', { account: 'other-login' })],
      [runtime('same-credential-id')],
      regions,
    )
    expect(duplicateCredentials).toHaveLength(1)
    expect(duplicateCredentials[0]).toMatchObject({ ready: false, status: 'duplicate_config', maskedAccount: '' })
  })

  it('hard-skips explicit disabled accounts while allowing credential-backed historical error rows to refresh', () => {
    const options = buildJiuyouPoolAccountOptions([
      credential('disabled-pool', { token_status: 'disabled' }),
      credential('runtime-disabled-pool'),
      credential('error-pool', { token_status: 'error' }),
    ], [
      runtime('disabled-pool'),
      runtime('runtime-disabled-pool', { tokenStatus: 'disabled' }),
      runtime('error-pool', { tokenStatus: 'error', lastError: 'historical fixture error' }),
    ], regions)
    const byId = new Map(options.map((row) => [row.accountId, row]))

    expect(byId.get('disabled-pool')).toMatchObject({ ready: false, status: 'disabled' })
    expect(byId.get('runtime-disabled-pool')).toMatchObject({ ready: false, status: 'disabled' })
    expect(byId.get('error-pool')).toMatchObject({ ready: true, status: 'ready' })
  })

  it('uses runtime routing metadata first, accepts differing merge ranges, and never marks region-only bounds ready', () => {
    const options = buildJiuyouPoolAccountOptions([
      credential('route-conflict', {
        region_id: 2,
        cross_server_name: '私密旧跨服名',
        server_range: '320001-320099',
      }),
      credential('runtime-range-bad', { server_range: '310001-310099' }),
      credential('credential-range-fallback'),
      credential('region-only-range', { server_range: '' }),
      credential('runtime-bid-pair', { server_range: '320001-320099' }),
      credential('runtime-min-pair', { server_range: '320001-320099' }),
      credential('runtime-string-range', { server_range: 'not-a-range' }),
    ], [
      runtime('route-conflict', {
        regionId: 1,
        crossServerName: '运行态权威跨服名',
        serverStart: 310001,
        serverEnd: 310099,
        serverRange: 'not-a-range',
      }),
      runtime('runtime-range-bad', { serverRange: 'not-a-range', serverStart: null, serverEnd: null }),
      runtime('credential-range-fallback', { serverStart: null, serverEnd: null, serverRange: '' }),
      runtime('region-only-range', { serverStart: null, serverEnd: null, serverRange: '' }),
      runtime('runtime-bid-pair', {
        serverStart: null, serverEnd: null, bid: 310001, eid: 310099,
        serverRange: 'not-a-range',
      }),
      runtime('runtime-min-pair', {
        serverStart: null, serverEnd: null, bid: null, eid: null,
        min_sid: 310001, max_sid: 310099, serverRange: 'not-a-range',
      }),
      runtime('runtime-string-range', {
        serverStart: null, serverEnd: null, bid: null, eid: null,
        min_sid: null, max_sid: null, serverRange: '310001-310099',
      }),
    ], regions)
    const byId = new Map(options.map((row) => [row.accountId, row]))

    expect(byId.get('route-conflict')).toMatchObject({
      ready: true,
      status: 'ready',
      regionId: 1,
      crossServerName: '运行态权威跨服名',
    })
    expect(byId.get('runtime-range-bad')).toMatchObject({ ready: false, status: 'missing_server_range' })
    expect(byId.get('credential-range-fallback')).toMatchObject({ ready: true, status: 'ready' })
    expect(byId.get('region-only-range')).toMatchObject({ ready: false, status: 'missing_server_range' })
    expect(byId.get('runtime-bid-pair')).toMatchObject({ ready: true, status: 'ready' })
    expect(byId.get('runtime-min-pair')).toMatchObject({ ready: true, status: 'ready' })
    expect(byId.get('runtime-string-range')).toMatchObject({ ready: true, status: 'ready' })
  })

  it('preserves capture usage while planning only the supplied pool snapshot', () => {
    const options = buildJiuyouPoolAccountOptions([credential('pool-a')], [runtime('pool-a')], regions, [
      { accountId: 'pool-a', type: 'jiuyou-group-capture', status: 'success', finishedAt: '2026-10-08T12:00:00Z' },
      { accountId: 'pool-a', type: 'jiuyou-group-capture', status: 'failed', finishedAt: '2026-10-09T12:00:00Z' },
    ])
    const plan = buildJiuyouAllGroupsPlan(options)

    expect(options[0]).toMatchObject({ captureCount: 1, lastCaptureAt: '2026-10-08T12:00:00Z' })
    expect(plan.accounts.map((row) => row.accountId)).toEqual(['pool-a'])
  })

  it('returns genuine mountain/server ordering metadata without treating region IDs as mountain SIDs', () => {
    const options = buildJiuyouPoolAccountOptions([
      credential('pool-seven-digit'),
      credential('pool-unknown', { server_range: '' }),
    ], [
      runtime('pool-seven-digit', { regionId: 7001, serverStart: 7_234_567, serverEnd: 7_234_599 }),
      runtime('pool-unknown', { regionId: 9003, serverStart: null, serverEnd: null, serverRange: '' }),
    ], [
      { id: 7001, name: '后序山跨服', min_sid: 12, bid: 7_234_567, eid: 7_234_599 },
      { id: 9003, name: '无山头数据' },
    ])
    const byId = new Map(options.map((row) => [row.accountId, row]))

    expect(byId.get('pool-seven-digit')).toMatchObject({ minSid: 12, serverStart: 7_234_567 })
    expect(byId.get('pool-unknown')).toMatchObject({ minSid: null, serverStart: null })
    expect(byId.get('pool-unknown')?.minSid).not.toBe(9003)
  })
})

describe('batch job public projection and interrupted process', () => {
  it('drops nested and top-level credential/identifier/path fields, including objects smuggled as labels', () => {
    const safe = sanitizeJiuyouAllGroupsJob({
      id: 'fixture-id', type: 'jiuyou-all-group-capture', status: 'running', accountTotal: 2, progress: 50,
      concurrency: 16, activeAccountCount: 2,
      accountId: 'private-id', password: 'fixture-password', planFile: 'private-path',
      accounts: [
        { index: 1, label: 'Fixture山', status: 'success', groupCount: 2, accountId: 'private-id', password: 'fixture-password', details: { token: 'fixture-token' }, sessionRefreshAttempted: false, sessionRefreshRecovered: true, originalWSFailureReason: 'session_expired', loginJson: 'fixture-session-json' },
        { index: 2, label: { token: 'fixture-token' }, status: 'queued', sessionRefreshAttempted: 'false', sessionRefreshRecovered: { value: true }, originalWSFailureReason: 'fixture-password' }, null,
      ],
    })
    expect(safe.accounts).toEqual([
      { index: 1, label: 'Fixture山', status: 'success', groupCount: 2, sessionRefreshAttempted: false, sessionRefreshRecovered: true, originalWSFailureReason: 'session_expired' },
      { index: 2, status: 'queued' },
    ])
    expect(safe).toMatchObject({ concurrency: 16, activeAccountCount: 2 })
    expect(JSON.stringify(safe)).not.toMatch(/private-id|fixture-password|fixture-token|private-path|fixture-session-json/)
  })

  it('aggregates scopes only from successful account rows, even when the batch is failed and partial', () => {
    const safe = sanitizeJiuyouAllGroupsJob({
      id: 'fixture-id', type: 'jiuyou-all-group-capture', status: 'failed', partial: true,
      concurrency: 3, intervalSeconds: 1.5,
      capturedScopes: [
            { zone: 20, half: 'lower', secret: 'top-level-forgery' },
        { zone: 2, half: 'lower', secret: 'fixture-token' },
      ],
      accounts: [
        {
          index: 1, label: '安全跨服名', status: 'success',
          capturedScopes: [
            { zone: 4, half: 'upper' },
            { zone: 4, half: 'upper', loginMaterialPath: 'private/path' },
            { zone: -1, half: 'lower' },
            { zone: 20, half: 'final' },
          ],
        },
        { index: 2, label: '重复跨服', status: 'duplicate', capturedScopes: [{ zone: 2, half: 'lower' }] },
        { index: 3, label: '失败跨服', status: 'failed', capturedScopes: [{ zone: 5, half: 'upper' }] },
        { index: 4, label: '跳过跨服', status: 'skipped', capturedScopes: [{ zone: 6, half: 'final' }] },
        { index: 5, label: '排队跨服', status: 'queued', capturedScopes: [{ zone: 7, half: 'lower' }] },
      ],
      planFile: 'private/path', password: 'fixture-password',
    })

    expect(safe).toMatchObject({
      status: 'failed',
      partial: true,
      concurrency: 3,
      intervalSeconds: 1.5,
      capturedScopes: [
        { zone: 2, half: 'lower' },
        { zone: 4, half: 'upper' },
        { zone: 20, half: 'final' },
      ],
      accounts: [
        { index: 1, status: 'success', capturedScopes: [{ zone: 4, half: 'upper' }, { zone: 20, half: 'final' }] },
        { index: 2, status: 'duplicate', capturedScopes: [{ zone: 2, half: 'lower' }] },
        { index: 3, status: 'failed' },
        { index: 4, status: 'skipped' },
        { index: 5, status: 'queued' },
      ],
    })
    expect(safe).not.toHaveProperty('accounts.2.capturedScopes')
    expect(safe).not.toHaveProperty('accounts.3.capturedScopes')
    expect(safe).not.toHaveProperty('accounts.4.capturedScopes')
    expect(JSON.stringify(safe)).not.toMatch(/top-level-forgery|fixture-token|private\/path|fixture-password/)
    expect(sanitizeJiuyouAllGroupsJob({
      status: 'success',
      capturedScopes: [{ zone: 7, half: 'upper' }],
      accounts: [{ index: 1, status: 'failed', capturedScopes: [{ zone: 8, half: 'lower' }] }],
    })).not.toHaveProperty('capturedScopes')
    expect(sanitizeJiuyouAllGroupsJob({ concurrency: 0, intervalSeconds: 301 })).not.toHaveProperty('concurrency')
    expect(sanitizeJiuyouAllGroupsJob({ concurrency: 0, intervalSeconds: 301 })).not.toHaveProperty('intervalSeconds')
  })

  it('retains a later successful scope after hundreds of repeated account scopes', () => {
    const safe = sanitizeJiuyouAllGroupsJob({
      status: 'success',
      accounts: [
        ...Array.from({ length: 673 }, (_, index) => ({
          index: index + 1, status: 'success', capturedScopes: [{ zone: 1, half: 'upper' }],
        })),
        { index: 674, status: 'success', capturedScopes: [{ zone: 12, half: 'lower' }] },
      ],
    })
    expect(safe.capturedScopes).toEqual([{ zone: 1, half: 'upper' }, { zone: 12, half: 'lower' }])
  })

  it('terminates pending rows but preserves successful counters and completed account results', () => {
    const stopped = failInterruptedJiuyouAllGroupsJob({
      status: 'running', accountTotal: 3, accountSuccess: 1, groupCount: 4, addedGroupCount: 2,
      concurrency: 16, activeAccountCount: 1,
      accounts: [{ index: 1, status: 'success' }, { index: 2, status: 'running' }, { index: 3, status: 'queued' }],
    }, 'fixture-finish')
    expect(stopped).toMatchObject({ status: 'failed', finishedAt: 'fixture-finish', accountCompleted: 3, accountSuccess: 1, accountSkipped: 2, groupCount: 4, addedGroupCount: 2, partial: true })
    expect(stopped?.accounts[0]).toEqual({ index: 1, status: 'success' })
    expect(stopped).toMatchObject({ concurrency: 16, activeAccountCount: 0 })
    expect(stopped?.accounts[1]).toMatchObject({ status: 'skipped', failureCode: 'collector_interrupted' })
  })

  it('never replaces an authoritative completed child job', () => {
    for (const status of ['success', 'failed', 'duplicate']) expect(failInterruptedJiuyouAllGroupsJob({ status }, 'later')).toBeNull()
  })

  it('does not treat an invalid child status as an authoritative terminal success', () => {
    expect(failInterruptedJiuyouAllGroupsJob({ status: 'bogus' }, 'later')).toMatchObject({ status: 'failed', failureCode: 'collector_interrupted' })
  })
})


describe('eight-block all-zone account selection', () => {
  const option = (accountId: string, ready = true) => ({
    accountId, regionId: 1, crossServerName: `跨服-${accountId}`, maskedAccount: '',
    label: `账号-${accountId}`, ready, status: ready ? 'ready' : 'disabled',
    lastVerifiedAt: null, captureCount: 0, lastCaptureAt: null,
  })

  it('picks the newest ready, unique account for each two-zone block and falls back from unavailable captures', () => {
    const captures = [
      { zone: 1, half: 'upper', accountId: 'shared', createdAt: '2026-12-22T01:00:00Z' },
      { zone: 3, half: 'upper', accountId: 'shared', createdAt: '2026-12-22T02:00:00Z' },
      { zone: 3, half: 'upper', accountId: 'b2', createdAt: '2026-12-21T02:00:00Z' },
      ...Array.from({ length: 5 }, (_, index) => ({
        zone: (index + 2) * 2 + 1, half: 'upper', accountId: `a${index + 3}`, createdAt: '2026-12-21T00:00:00Z',
      })),
      { zone: 15, half: 'upper', accountId: 'not-ready', createdAt: '2026-12-22T03:00:00Z' },
      { zone: 15, half: 'upper', accountId: 'a8', createdAt: '2026-12-21T00:00:00Z' },
      { zone: 1, half: 'final', accountId: 'final-only', createdAt: '2026-12-22T04:00:00Z' },
    ]
    const options = [
      ...['shared', 'b2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'final-only'].map(id => option(id)),
      option('not-ready', false),
    ]
    const result = selectJiuyouBlockCaptureAccounts(captures, options)
    expect(result.missingBlocks).toEqual([])
    expect(result.accounts.map(row => [row.block, row.accountId])).toEqual([
      [1, 'shared'], [2, 'b2'], [3, 'a3'], [4, 'a4'], [5, 'a5'], [6, 'a6'], [7, 'a7'], [8, 'a8'],
    ])
  })

  it('reserves a shared login identity for constrained blocks and prefers distinct logins elsewhere', () => {
    const captures = [
      { zone: 1, half: 'upper', accountId: 'a1', createdAt: '2026-12-21T00:00:00Z' },
      { zone: 3, half: 'upper', accountId: 'a2', createdAt: '2026-12-21T00:00:00Z' },
      { zone: 5, half: 'upper', accountId: 'a3', createdAt: '2026-12-21T00:00:00Z' },
      { zone: 7, half: 'upper', accountId: 'shared4', createdAt: '2026-12-22T09:00:00Z' },
      { zone: 8, half: 'upper', accountId: 'shared4', createdAt: '2026-12-22T09:00:00Z' },
      { zone: 7, half: 'upper', accountId: 'alt4', createdAt: '2026-12-20T09:00:00Z' },
      { zone: 9, half: 'upper', accountId: 's5', createdAt: '2026-12-21T00:00:00Z' },
      { zone: 11, half: 'upper', accountId: 's6', createdAt: '2026-12-21T00:00:00Z' },
      { zone: 13, half: 'upper', accountId: 's7', createdAt: '2026-12-21T00:00:00Z' },
      { zone: 15, half: 'upper', accountId: 's8', createdAt: '2026-12-21T00:00:00Z' },
    ]
    const options = ['a1', 'a2', 'a3', 'shared4', 'alt4', 's5', 's6', 's7', 's8'].map(id => option(id))
    const loginKeys = new Map<string, string>([
      ['shared4', 'login:shared'], ['s5', 'login:shared'], ['s6', 'login:shared'],
      ['s7', 'login:shared'], ['s8', 'login:shared'], ['alt4', 'login:alt'],
      ['a1', 'login:1'], ['a2', 'login:2'], ['a3', 'login:3'],
    ])
    const result = selectJiuyouBlockCaptureAccounts(captures, options, 8, loginKeys)
    expect(result.missingBlocks).toEqual([])
    expect(result.accounts.map(row => [row.block, row.accountId])).toEqual([
      [1, 'a1'], [2, 'a2'], [3, 'a3'], [4, 'alt4'],
      [5, 's5'], [6, 's6'], [7, 's7'], [8, 's8'],
    ])
  })

  it('reports blocks without any ready captured account instead of reusing an account', () => {
    const result = selectJiuyouBlockCaptureAccounts(
      [{ zone: 1, half: 'upper', accountId: 'only', createdAt: '2026-12-22T00:00:00Z' }],
      [option('only')],
    )
    expect(result.accounts.map(row => row.block)).toEqual([1])
    expect(result.missingBlocks).toEqual([2, 3, 4, 5, 6, 7, 8])
  })
})

it('derives the weekly block capture plan from the newest month open zones', () => {
  // 2027-01 opens 12 warzones => 6 two-zone blocks instead of the legacy 8/16.
  expect(resolveJiuyouBlockCapturePlan([
    { eventMonth: '2026-12', zone: 16, half: 'upper' },
    { eventMonth: '2027-01', zone: 12, half: 'upper' },
    { eventMonth: '2027-01', zone: 16, half: 'final' },
    { eventMonth: '2027-01', zone: 2, half: 'lower' },
  ])).toEqual({ blockCount: 6, zoneCount: 12 })
  // Historical months alone keep the legacy 16-zone layout.
  expect(resolveJiuyouBlockCapturePlan([
    { eventMonth: '2026-12', zone: 16, half: 'upper' },
    { eventMonth: '2026-12', zone: 9, half: 'lower' },
  ])).toEqual({ blockCount: 8, zoneCount: 16 })
  // Odd max zone rounds up to a complete two-zone block; empty stores fall back to 16.
  expect(resolveJiuyouBlockCapturePlan([
    { eventMonth: '2027-02', zone: 9, half: 'upper' },
  ])).toEqual({ blockCount: 5, zoneCount: 10 })
  expect(resolveJiuyouBlockCapturePlan([])).toEqual({ blockCount: 8, zoneCount: 16 })
})

it('keeps the final-block mode marker on the public batch job', () => {
  expect(sanitizeJiuyouAllGroupsJob({ blockMode: true, finalBlockMode: true, accounts: [] }))
    .toMatchObject({ blockMode: true, finalBlockMode: true, accounts: [] })
})
