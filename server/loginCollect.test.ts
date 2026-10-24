import { describe, expect, it } from 'vitest'
import {
  buildLoginCollectChildArgs,
  buildLoginCollectRunningJob,
  parseLoginCollectRegionId,
  terminalizeLoginCollectJob,
  validateLoginCollectMetadata,
} from './loginCollect.ts'

const validMeta = {
  crossServerName: '金星5-泰威16',
  serverRange: '311185-311216',
  serverStart: 311185,
  serverEnd: 311216,
}

describe('login collect request validation', () => {
  it('accepts only positive safe-integer numeric route ids', () => {
    expect(parseLoginCollectRegionId('408')).toBe(408)
    for (const value of ['', '0', '-1', '+1', '1.5', '1e2', '9007199254740992', 'Infinity', 408, null]) {
      expect(parseLoginCollectRegionId(value)).toBeNull()
    }
  })

  it('requires exact six or seven digit server range metadata before any save', () => {
    expect(validateLoginCollectMetadata(validMeta)).toEqual({ ok: true, value: validMeta })
    expect(validateLoginCollectMetadata({ ...validMeta, serverStart: 100000, serverEnd: 9999999,
      serverRange: '100000-9999999' })).toMatchObject({ ok: true })

    const invalid = [
      { ...validMeta, serverStart: '311185' },
      { ...validMeta, serverEnd: 311216.5 },
      { ...validMeta, serverStart: 99999, serverRange: '99999-311216' },
      { ...validMeta, serverEnd: 10000000, serverRange: '311185-10000000' },
      { ...validMeta, serverStart: 311217, serverEnd: 311216 },
      { ...validMeta, serverRange: '311184-311216' },
      { ...validMeta, serverRange: '311185–311216' },
      { ...validMeta, serverRange: '311185-311216-311217' },
      { ...validMeta, serverRange: '0311185-311216' },
      { ...validMeta, serverRange: '311185 -311216' },
      { ...validMeta, serverRange: ' 311185-311216 ' },
      { ...validMeta, serverStart: Number.NaN },
    ]
    for (const input of invalid) {
      const result = validateLoginCollectMetadata(input)
      expect(result).toMatchObject({ ok: false, error: 'invalid_server_range' })
      expect(result).not.toHaveProperty('message', expect.stringContaining('311185'))
    }
  })

  it('preserves the missing-meta error and validates optional serverId against the range', () => {
    expect(validateLoginCollectMetadata({ ...validMeta, crossServerName: '' }))
      .toMatchObject({ ok: false, error: 'missing_region_meta' })
    expect(validateLoginCollectMetadata({ ...validMeta, serverRange: '' }))
      .toMatchObject({ ok: false, error: 'missing_region_meta' })
    expect(validateLoginCollectMetadata(validMeta)).toEqual({ ok: true, value: validMeta })
    expect(validateLoginCollectMetadata({ ...validMeta, serverId: 311185 }))
      .toEqual({ ok: true, value: { ...validMeta, serverId: 311185 } })
    expect(validateLoginCollectMetadata({ ...validMeta, serverId: 311216 }))
      .toEqual({ ok: true, value: { ...validMeta, serverId: 311216 } })
    for (const serverId of [311184, 311217, 311185.5, '311185', true, 0, 10000000]) {
      expect(validateLoginCollectMetadata({ ...validMeta, serverId }))
        .toMatchObject({ ok: false, error: 'invalid_server_id' })
    }
  })
})

describe('login collect parent-job lifecycle', () => {
  const running = buildLoginCollectRunningJob({
    jobId: 'job-1', accountId: 'cross-account-1', regionId: 408, createdAt: '2026-10-24T00:00:00Z',
  })

  it('builds a running record without credential material', () => {
    expect(running).toMatchObject({
      id: 'job-1', accountId: 'cross-account-1', regionId: 408, status: 'running',
      createdAt: '2026-10-24T00:00:00Z', finishedAt: null,
      progress: {
        phase: 'automatic-login-collect', current: 0, total: 2, percent: 0,
        message: '正在启动自动登录采集器',
      },
    })
    expect(running).not.toHaveProperty('account')
    expect(running).not.toHaveProperty('password')
    expect(running).not.toHaveProperty('ticket')
  })

  it('synthesizes a fixed failed terminal state when collector output is missing or still running', () => {
    for (const current of [null, undefined, running]) {
      expect(terminalizeLoginCollectJob(current, running, '2026-10-24T00:01:00Z')).toMatchObject({
        id: 'job-1', status: 'failed', finishedAt: '2026-10-24T00:01:00Z',
        progress: {
          phase: 'automatic-login-collect', current: 0, total: 2, percent: 0,
          message: '自动登录采集器未能完成任务，已停止',
        },
      })
    }
    const partiallyComplete = terminalizeLoginCollectJob({
      ...running,
      progress: {
        phase: 'automatic-login-collect', current: 1, total: 2, percent: 50, message: '处理中',
      },
    }, running, '2026-10-24T00:01:00Z')
    expect(partiallyComplete?.progress).toEqual({
      phase: 'automatic-login-collect', current: 1, total: 2, percent: 50,
      message: '自动登录采集器未能完成任务，已停止',
    })
    const neverCompleted = terminalizeLoginCollectJob({
      ...running,
      progress: {
        phase: 'automatic-login-collect', current: 2, total: 2, percent: 100, message: '处理中',
      },
    }, running, '2026-10-24T00:01:00Z')
    expect(neverCompleted?.progress).toMatchObject({ current: 2, total: 2, percent: 99 })
    const failed = terminalizeLoginCollectJob(null, running, '2026-10-24T00:01:00Z')
    expect(failed?.message).not.toContain('provider-secret')
  })

  it('never overwrites collector success/failed state or another job id', () => {
    expect(terminalizeLoginCollectJob({ ...running, status: 'success' }, running,
      '2026-10-24T00:01:00Z')).toBeNull()
    expect(terminalizeLoginCollectJob({ ...running, status: 'failed' }, running,
      '2026-10-24T00:01:00Z')).toBeNull()
    expect(terminalizeLoginCollectJob({ ...running, id: 'other-job' }, running,
      '2026-10-24T00:01:00Z')).toBeNull()
  })

  it('appends the selected server id without placing credentials in child argv', () => {
    expect(buildLoginCollectChildArgs('/scripts/login_and_collect_cross_region.py',
      'cross-account-1', 'job-1', 311216)).toEqual([
      '/scripts/login_and_collect_cross_region.py', '--account-id', 'cross-account-1',
      '--job-id', 'job-1', '--server-id', '311216',
    ])
    expect(buildLoginCollectChildArgs('/scripts/login_and_collect_cross_region.py',
      'cross-account-1', 'job-1')).toEqual([
      '/scripts/login_and_collect_cross_region.py', '--account-id', 'cross-account-1', '--job-id', 'job-1',
    ])
  })
})
