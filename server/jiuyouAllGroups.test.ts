import { describe, expect, it } from 'vitest'
import { buildJiuyouAccountOptions } from './jiuyou.ts'
import { buildJiuyouAllGroupsPlan, failInterruptedJiuyouAllGroupsJob, sanitizeJiuyouAllGroupsJob } from './jiuyouAllGroups.ts'

describe('complete Jiuyou grouping catalog plan', () => {
  it('uses every main-catalog account once and keeps unavailable rows as explicit skips', () => {
    const privateRows = [
      { account_id: 'first', region_id: '1', account: 'fixture-login-a', password: 'fixture-password', server_range: '310001-310032' },
      { account_id: 'second', region_id: '1', account: 'fixture-login-b', password: 'fixture-password', server_range: '310001-310032' },
      { account_id: 'no-password', region_id: '1', account: 'fixture-login-c', password: '', server_range: '310001-310032' },
      { account_id: 'ambiguous', region_id: '1', account: 'fixture-login-d', password: 'fixture-password', server_range: '310001-310032' },
      { account_id: 'ambiguous', region_id: '1', account: 'fixture-login-e', password: 'fixture-password', server_range: '310001-310032' },
    ]
    const runtime = [{ id: 'first' }, { id: 'runtime-only', regionId: 1, crossServerName: 'Fixture山' }]
    const options = buildJiuyouAccountOptions(privateRows, runtime, [{ id: 1, name: 'Fixture山', bid: 310001, eid: 310032 }])
    const plan = buildJiuyouAllGroupsPlan(options, runtime)
    expect(plan.version).toBe(1)
    expect(plan.accounts).toHaveLength(5)
    expect(plan.accounts.filter(row => row.status === 'queued').map(row => row.accountId).sort()).toEqual(['first', 'second'])
    expect(plan.accounts.find(row => row.accountId === 'no-password')?.reasonCode).toBe('missing_password')
    expect(plan.accounts.find(row => row.accountId === 'ambiguous')?.reasonCode).toBe('duplicate_config')
    expect(plan.accounts.find(row => row.accountId === 'runtime-only')?.reasonCode).toBe('missing_private_config')
    expect(plan.accounts.map(row => row.index)).toEqual([1, 2, 3, 4, 5])
    expect(JSON.stringify(plan)).not.toMatch(/fixture-login|fixture-password/)
  })

  it('does not hide accounts from the same region or overwrite IDs from duplicate runtime rows', () => {
    const option = (accountId: string) => ({ accountId, label: 'same', crossServerName: 'same', regionId: 1, maskedAccount: '**', ready: true, lastVerifiedAt: null, captureCount: 0, lastCaptureAt: null })
    const plan = buildJiuyouAllGroupsPlan([option('a'), option('b'), option('a')], [{ id: 'b' }, { id: 'c' }, { id: 'c' }])
    expect(plan.accounts.map(row => row.accountId)).toEqual(['a', 'b', 'c'])
  })
})

describe('batch job public projection and interrupted process', () => {
  it('drops nested and top-level credential/identifier/path fields, including objects smuggled as labels', () => {
    const safe = sanitizeJiuyouAllGroupsJob({
      id: 'fixture-id', type: 'jiuyou-all-group-capture', status: 'running', accountTotal: 2, progress: 50,
      concurrency: 16, activeAccountCount: 2,
      accountId: 'private-id', password: 'fixture-password', planFile: 'private-path',
      accounts: [
        { index: 1, label: 'Fixture山', status: 'success', groupCount: 2, accountId: 'private-id', password: 'fixture-password', details: { token: 'fixture-token' } },
        { index: 2, label: { token: 'fixture-token' }, status: 'queued' }, null,
      ],
    })
    expect(safe.accounts).toEqual([{ index: 1, label: 'Fixture山', status: 'success', groupCount: 2 }, { index: 2, status: 'queued' }])
    expect(safe).toMatchObject({ concurrency: 16, activeAccountCount: 2 })
    expect(JSON.stringify(safe)).not.toMatch(/private-id|fixture-password|fixture-token|private-path/)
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
