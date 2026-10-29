import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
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
import type { ManualRatingBackfillJob } from '../localData/types'

const source = fs.readFileSync(
  fileURLToPath(new URL('./AdminManualRatingBackfillPanel.tsx', import.meta.url)),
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

describe('AdminManualRatingBackfillPanel', () => {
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
