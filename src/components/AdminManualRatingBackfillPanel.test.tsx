// @vitest-environment jsdom
import fs from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  AdminManualRatingBackfillPanel,
} from './AdminManualRatingBackfillPanel'
import {
  buildManualRatingAccountDiagnostics,
  formatManualRatingRanges,
  isManualRatingJobActive,
  mergeManualRatingRanges,
} from './manualRatingBackfillViewModel'
import type { ManualRatingBackfillJob, ManualRatingCoverage } from '../localData/types'

const client = vi.hoisted(() => ({ coverage: vi.fn(), start: vi.fn(), job: vi.fn() }))
vi.mock('../localData/client', () => ({
  fetchManualRatingCoverage: client.coverage,
  startManualRatingBackfill: client.start,
  fetchManualRatingBackfillJob: client.job,
}))

const source = fs.readFileSync(
  path.resolve('src/components/AdminManualRatingBackfillPanel.tsx'),
  'utf8',
)

const runningJob: ManualRatingBackfillJob = {
  schemaVersion: 1,
  type: 'manual-rating-backfill',
  jobId: 'job-safe',
  status: 'running',
  phase: 'collecting',
  createdAt: '2026-09-20T00:00:00Z',
  updatedAt: '2026-09-20T00:01:00Z',
  finishedAt: null,
  message: '正在采集',
  requestedMinSid: 129,
  requestedMaxSid: 160,
  targetSnapshotSha256: 'a'.repeat(64),
  targetMountainTotal: 2,
  targetUnionTotal: 3,
  targetUnionCompleted: 2,
  targetUnionSuccess: 1,
  targetUnionFailed: 1,
  attemptTotal: 4,
  attemptCompleted: 3,
  requestSentCount: 4,
  successWithoutRateCount: 1,
  serverRejectedCount: 1,
  suspectedRateLimitCount: 1,
  notExecutedAfterStopCount: 2,
  loginUnavailableCount: 0,
  validMemberRatingCount: 10,
  persistedMemberRatingCount: 10,
  completeMissingMountainRanges: [{ minSid: 160, maxSid: 160 }],
  noTargetMountainRanges: [{ minSid: 150, maxSid: 151 }],
  unassignedMountainRanges: [],
  participatingAccountCount: 1,
  participatingAccounts: [{
    accountId: 'account-secret-id',
    accountLabel: '昆仑账号',
    homeMountainSid: 129,
    responsibilityMinSid: 129,
    responsibilityMaxSid: 160,
    targetUnionCount: 3,
    attemptCount: 4,
  }],
  stateUpdated: false,
  stateUpdateError: null,
  attempts: [
    {
      attemptSequence: 1,
      accountId: 'account-secret-id',
      accountLabel: '昆仑账号',
      homeMountainSid: 129,
      responsibilityMinSid: 129,
      responsibilityMaxSid: 160,
      targetSid: 129,
      targetRegionId: 88,
      targetUnionId: '10001',
      requestId: 22106,
      responseId: 2106,
      queryMethod: 'union_detail',
      requestSent: true,
      requestCount: 1,
      status: 'success',
      errorCategory: null,
      message: '',
      memberCount: 20,
      validRateCount: 20,
      startedAt: '2026-09-20T00:00:00Z',
      finishedAt: '2026-09-20T00:00:10Z',
    },
    {
      attemptSequence: 2,
      accountId: 'account-secret-id',
      accountLabel: '昆仑账号',
      homeMountainSid: 129,
      responsibilityMinSid: 129,
      responsibilityMaxSid: 160,
      targetSid: 160,
      targetRegionId: 89,
      targetUnionId: '10002',
      requestId: 22106,
      responseId: 2106,
      queryMethod: 'union_detail',
      requestSent: true,
      requestCount: 1,
      status: 'server_rejected',
      errorCategory: 'ret_error',
      message: '上游拒绝',
      memberCount: 0,
      validRateCount: 0,
      startedAt: '2026-09-20T00:00:11Z',
      finishedAt: '2026-09-20T00:00:20Z',
    },
  ],
}

async function inspectCompletedJob(job: ManualRatingBackfillJob, check: (host: HTMLElement) => void,
  coverageOverrides: Partial<ManualRatingCoverage> = {}) {
  const coverage: ManualRatingCoverage = {
    schemaVersion: 1, requestedMinSid: 1, requestedMaxSid: 1035, catalogMaxSid: 1035,
    targetMountainTotal: 2, targetUnionTotal: job.targetUnionTotal, participatingAccountCount: 1,
    unconfiguredAccountCount: 0, accounts: [], coveredRanges: [], unassignedRanges: [], noTargetRanges: [],
    currentCompleteMissingRanges: [], currentNoTargetRanges: [], uncheckedRanges: [], lastCheckedAt: null,
    ratingMonth: '2026-09',
    ...coverageOverrides,
  }
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  client.coverage.mockResolvedValue(coverage)
  client.start.mockResolvedValue({ jobId: job.jobId, status: 'pending' })
  client.job.mockResolvedValue(job)
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(<AdminManualRatingBackfillPanel />))
    await act(async () => { await vi.advanceTimersByTimeAsync(160) })
    const button = [...host.querySelectorAll('button')].find(element => element.textContent === '开始手动补评级')
    expect(button?.disabled).toBe(false)
    await act(async () => button!.click())
    expect(client.job).toHaveBeenCalledWith(job.jobId)
    check(host)
  } finally {
    await act(async () => root.unmount())
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  }
}

describe('AdminManualRatingBackfillPanel', () => {
  it('explains unavailable quota checks while preserving pending targets and known member progress', async () => {
    await inspectCompletedJob({ ...runningJob, status: 'completed' }, host => {
      expect(host.querySelector('[role="status"]')?.textContent)
        .toBe('名额补全状态暂未核验，目标仍保留为待补全')
      const rows = [...host.querySelectorAll('.admin-manual-rating-range-row')]
      expect(rows.find(row => row.textContent?.includes('待评级补全范围'))?.textContent)
        .toBe('2026-09 待评级补全范围1–3 山头')
      expect(rows.find(row => row.textContent?.includes('未完整覆盖评级山头'))?.textContent)
        .toBe('2026-09 未完整覆盖评级山头无')
      expect(host.textContent).not.toContain('无目标山头')
    }, { backfillDataAvailable: false,
      pendingBackfillRanges: [{ minSid: 1, maxSid: 1 }, { minSid: 3, maxSid: 3 }],
      currentCompleteMissingRanges: [], currentNoTargetRanges: [{ minSid: 2, maxSid: 2 }],
    })
  })

  it('joins no-target gaps into displayed pending coverage and does not list them separately', async () => {
    await inspectCompletedJob({ ...runningJob, status: 'completed' }, host => {
      const pending = [...host.querySelectorAll('.admin-manual-rating-range-row')]
        .find(row => row.textContent?.includes('待评级补全范围'))
      expect(pending?.textContent).toBe('2026-09 待评级补全范围1–3 山头')
      expect(host.textContent).not.toContain('无目标山头')
    }, {
      pendingBackfillRanges: [{ minSid: 1, maxSid: 1 }, { minSid: 3, maxSid: 3 }],
      currentCompleteMissingRanges: [{ minSid: 1, maxSid: 1 }, { minSid: 3, maxSid: 3 }],
      currentNoTargetRanges: [{ minSid: 2, maxSid: 2 }],
    })
  })

  it('joins no-target gaps into the current incomplete range without a separate row', async () => {
    await inspectCompletedJob({ ...runningJob, status: 'completed' }, host => {
      const incomplete = [...host.querySelectorAll('.admin-manual-rating-range-row')]
        .find(row => row.textContent?.includes('未完整覆盖评级山头'))
      expect(incomplete?.textContent).toBe('2026-09 未完整覆盖评级山头1–3 山头')
      expect(host.textContent).not.toContain('无目标山头')
    }, {
      currentCompleteMissingRanges: [{ minSid: 1, maxSid: 1 }, { minSid: 3, maxSid: 3 }],
      currentNoTargetRanges: [{ minSid: 2, maxSid: 2 }],
    })
  })

  it('joins no-target gaps into the current job range without a separate row', async () => {
    await inspectCompletedJob({
      ...runningJob,
      status: 'completed_with_failures',
      completeMissingMountainRanges: [{ minSid: 700, maxSid: 701 }, { minSid: 703, maxSid: 703 }],
      noTargetMountainRanges: [{ minSid: 702, maxSid: 702 }],
    }, host => {
      const incomplete = [...host.querySelectorAll('.admin-manual-rating-range-row')]
        .find(row => row.textContent?.includes('本轮未完整覆盖山头'))
      expect(incomplete?.textContent).toBe('本轮未完整覆盖山头700–703 山头')
      expect(host.textContent).not.toContain('本轮无目标')
    })
  })

  it('formats compact mountain ranges without inventing a partial state', () => {
    expect(formatManualRatingRanges([{ minSid: 129, maxSid: 149 }, { minSid: 210, maxSid: 210 }]))
      .toBe('129–149、210 山头')
    expect(formatManualRatingRanges([])).toBe('无')
  })

  it('does not visually split a pending span at a no-target mountain', () => {
    expect(formatManualRatingRanges(mergeManualRatingRanges(
      [{ minSid: 700, maxSid: 701 }, { minSid: 703, maxSid: 703 }],
      [{ minSid: 702, maxSid: 702 }],
    ))).toBe('700–703 山头')
  })

  it('does not count an unchecked range as missing ratings', () => {
    const pending = mergeManualRatingRanges(
      [{ minSid: 700, maxSid: 701 }, { minSid: 703, maxSid: 703 }],
      [{ minSid: 702, maxSid: 702 }],
    )
    const unchecked = [{ minSid: 1, maxSid: 699 }]
    expect(formatManualRatingRanges(pending)).toBe('700–703 山头')
    expect(formatManualRatingRanges(unchecked)).toBe('1–699 山头')
  })

  it('polls only pending or running jobs', () => {
    expect(isManualRatingJobActive('pending')).toBe(true)
    expect(isManualRatingJobActive('running')).toBe(true)
    expect(isManualRatingJobActive('completed')).toBe(false)
    expect(isManualRatingJobActive('completed_with_failures')).toBe(false)
    expect(isManualRatingJobActive('failed')).toBe(false)
  })

  it('separates unique target progress from account attempts and exposes only safe diagnostics', () => {
    expect(buildManualRatingAccountDiagnostics(runningJob)).toEqual([{
      accountLabel: '昆仑账号',
      homeMountainSid: 129,
      responsibilityMinSid: 129,
      responsibilityMaxSid: 160,
      successCount: 1,
      failedCount: 1,
      errorCategories: ['ret_error'],
    }])
  })

  it('renders the independent panel heading and never labels partial missing coverage', () => {
    const markup = renderToStaticMarkup(<AdminManualRatingBackfillPanel />)
    expect(markup).toContain('手动补采游戏评级')
    expect(markup).toContain('目标妖盟数')
    expect(source).toContain('实际请求数')
    expect(source).toContain('有成员但无评级')
    expect(source).toContain('服务端拒绝')
    expect(source).toContain('疑似限流')
    expect(source).toContain('停止后未执行')
    expect(source).toContain('登录失败')
    expect(markup).not.toContain('部分缺失')
  })

  it('shows unique guild completion separately from overlapping account attempts', async () => {
    await inspectCompletedJob({
      ...runningJob, status: 'completed_with_failures',
      targetUnionTotal: 8, targetUnionCompleted: 8, attemptTotal: 20, attemptCompleted: 18,
      backfillCounts: { complete: 2, rating_missing: 1, quota_missing: 2, both_missing: 1, unknown: 1 },
    }, (host) => {
      const guilds = host.querySelector('[aria-label="妖盟补全结果"]')
      expect(guilds?.textContent || '').toContain('评级和名额均齐2')
      expect(guilds?.textContent).toContain('只缺成员评级1')
      expect(guilds?.textContent).toContain('只缺名额2')
      expect(guilds?.textContent).toContain('两项均缺1')
      expect(guilds?.textContent).toContain('待核查1')
      expect(guilds?.textContent).not.toContain('18')
      const attempts = host.querySelector('[aria-label="账号尝试统计"]')
      expect(attempts?.textContent).toContain('已处理账号尝试18 / 20')
    })
  })

  it('keeps historical jobs visible without inventing a zero quota deficit', async () => {
    await inspectCompletedJob({ ...runningJob, status: 'completed' }, (host) => {
      expect(host.querySelector('[aria-label="妖盟补全结果"]')).toBeNull()
      expect(host.textContent).toContain('未记录名额补全统计')
      expect(host.textContent).toContain('评级成功1')
    })
  })

  it('loads coverage on range changes, starts a job, and polls until a terminal state', () => {
    expect(source).toContain('fetchManualRatingCoverage')
    expect(source).toContain('startManualRatingBackfill')
    expect(source).toContain('fetchManualRatingBackfillJob')
    expect(source).toContain('window.setInterval')
    expect(source).toContain('isManualRatingJobActive')
    expect(source).toContain('currentCompleteMissingRanges')
    expect(source).toContain('currentNoTargetRanges')
    expect(source).toContain('uncheckedRanges')
    expect(source).toContain('unassignedRanges')
    expect(source).toContain('!coverage?.targetUnionTotal')
    expect(source).toContain('当前网站目录未找到可采集的妖盟目标，任务不会启动')
    expect(source).toContain('coverage.requestedMinSid')
    expect(source).toContain('coverage.requestedMaxSid')
    expect(source).not.toContain('部分缺失')
  })
})
