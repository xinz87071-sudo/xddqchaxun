import { describe, expect, it } from 'vitest'
import type { CollectionJob, SafeCrossAccount } from '../localData/types'
import { loginTaskTarget, matchesLoginTask } from './adminLoginTaskTarget'

const account: SafeCrossAccount = { id: 'row-a', label: '同名', regionId: 4, serverId: 3105596,
  playerId: 12345678, hasToken: false, hasLoginMaterial: false, createdAt: '' }
const job: CollectionJob = { id: 'task', schemaVersion: 2, type: 'login-gateway', accountId: 'row-a',
  regionId: 4, status: 'success', createdAt: '', finishedAt: '', message: '',
  server: { serverId: 3105596, selection: 'known', candidates: [] },
  material: { playerIdMasked: '123***78', materialPathPresent: true } }

describe('administrative receipt identity', () => {
  it('does not confuse equal masked IDs or six- and seven-digit server IDs', () => {
    const target = loginTaskTarget(account)
    expect(matchesLoginTask(job, 'task', target)).toBe(true)
    expect(loginTaskTarget({ ...account, playerId: 12399978 }).key).not.toBe(target.key)
    expect(loginTaskTarget({ ...account, serverId: 310559 }).key).not.toBe(target.key)
    expect(loginTaskTarget({ ...account, label: '改名', hasLoginMaterial: true }).key).toBe(target.key)
  })
  it('does not treat an unrelated task type or a conflicting server as evidence', () => {
    const target = loginTaskTarget(account)
    expect(matchesLoginTask({ ...job, type: 'other' }, job.id, target)).toBe(false)
    expect(matchesLoginTask(job, job.id, target, 310559)).toBe(false)
    expect(matchesLoginTask({ ...job, regionId: 0 }, job.id, target)).toBe(true)
    expect(matchesLoginTask({ ...job, regionId: 5 }, job.id, target)).toBe(false)
  })
})
