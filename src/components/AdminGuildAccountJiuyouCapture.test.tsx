import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createJiuyouGroupAccountJobPoller, requestCurrentJsonJiuyouGroupCapture, type JiuyouGroupAccountJobResponse, type JiuyouGroupAccountJobStatus } from './adminGuildAccountJiuyou'
import {
  CrossAccountJiuyouGroupCaptureControl,
} from './AdminGuildAccountPanel'
import type { JiuyouCaptureJob, SafeCrossAccount } from '../localData/types'

const account = {
  id: 'cross/account-a',
  label: '跨服账号甲',
  crossServerName: '跨服甲',
  canUseExistingLoginJson: true,
} as SafeCrossAccount

function findCaptureButton(node: ReactNode): ReactElement<{
  disabled?: boolean
  onClick?: () => void | Promise<void>
}> | null {
  if (Array.isArray(node)) {
    for (const item of node) {
      const match = findCaptureButton(item)
      if (match) return match
    }
    return null
  }
  if (!isValidElement<{ children?: ReactNode; disabled?: boolean; onClick?: () => void | Promise<void> }>(node)) return null
  if (node.type === 'button' && String(node.props.children).includes('当前 JSON 采集九幽分组')) {
    return node as ReactElement<{ disabled?: boolean; onClick?: () => void | Promise<void> }>
  }
  return findCaptureButton(node.props.children)
}

function renderCaptureControl(input: {
  account?: SafeCrossAccount
  busy?: boolean
  starting?: boolean
  running?: boolean
  progress?: number
  result?: Parameters<typeof CrossAccountJiuyouGroupCaptureControl>[0]['result']
  onStart?: (account: SafeCrossAccount) => void | Promise<void>
}) {
  return CrossAccountJiuyouGroupCaptureControl({
    account: input.account || account,
    busy: input.busy ?? false,
    starting: input.starting ?? false,
    running: input.running ?? false,
    progress: input.progress,
    result: input.result,
    onStart: input.onStart || (() => undefined),
  })
}

describe('current-JSON Jiuyou group capture on cross-account cards', () => {
  it('reports full data and persisted settlement coverage rather than treating group success as completion', async () => {
    const statuses: JiuyouGroupAccountJobStatus[] = []
    const poller = createJiuyouGroupAccountJobPoller({
      accountId: account.id, jobId: 'full-data-fixture',
      fetchJob: async () => ({ status: 'success', groupCount: 1, partial: true,
        powerCollectedCount: 3, powerMissingCount: 1, missingRankCount: 2,
        updatedCount: 1, settlementState: 'unsettled' }),
      onStatus: status => statuses.push(status), schedule: () => 'timer', cancel: vi.fn(),
    })
    await poller.start()
    expect(statuses[0]).toMatchObject({ partial: true, powerCollectedCount: 3,
      powerMissingCount: 1, missingRankCount: 2, updatedCount: 1, settlementState: 'unsettled' })
    const incomplete = renderToStaticMarkup(renderCaptureControl({ result: { ...statuses[0], success: true } }))
    expect(incomplete).toContain('部分数据未齐')
    expect(incomplete).toContain('已读取妖盟战力 3 项')
    expect(incomplete).toContain('战力缺失 1 项')
    expect(incomplete).toContain('积分/排名缺失 2 项')
    expect(incomplete).toContain('已更新已有记录 1 条')
    expect(incomplete).not.toContain('可在九幽管理中审核发布')
    expect(incomplete).not.toContain('全部分组已结算')
    const complete = renderToStaticMarkup(renderCaptureControl({ result: {
      success: true, partial: false, powerCollectedCount: 4, powerMissingCount: 0,
      missingRankCount: 0, settlementState: 'settled',
    } }))
    expect(complete).toContain('可在九幽管理中审核发布')
    expect(complete).toContain('全部分组已结算')
    expect(complete).not.toContain('部分数据未齐')
  })
  it('fails closed when eligibility is missing or false, and when another account job is busy', async () => {
    const startRequest = vi.fn(async () => ({ ok: true as const, jobId: 'should-not-start', status: 'queued' as const }))

    for (const eligibleAccount of [
      { ...account, canUseExistingLoginJson: undefined },
      { ...account, canUseExistingLoginJson: false },
    ] as SafeCrossAccount[]) {
      const control = renderCaptureControl({ account: eligibleAccount })
      const button = findCaptureButton(control)
      expect(button?.props.disabled).toBe(true)
      expect(renderToStaticMarkup(control)).toContain('disabled=""')
      await expect(requestCurrentJsonJiuyouGroupCapture(eligibleAccount, {
        busy: false,
        startRequest,
      })).resolves.toBeNull()
    }

    const busyControl = renderCaptureControl({ busy: true })
    expect(findCaptureButton(busyControl)?.props.disabled).toBe(true)
    await expect(requestCurrentJsonJiuyouGroupCapture(account, {
      busy: true,
      startRequest,
    })).resolves.toBeNull()
    expect(startRequest).not.toHaveBeenCalled()
  })

  it('starts the clicked account immediately without a confirmation dialog', async () => {
    const startRequest = vi.fn(async (_accountId: string) => ({
      ok: true as const,
      jobId: 'jiuyou-job-current-account',
      status: 'queued' as const,
    }))
    const onConfirmed = vi.fn()
    const onStart = async (clickedAccount: SafeCrossAccount) => {
      await requestCurrentJsonJiuyouGroupCapture(clickedAccount, {
        busy: false,
        startRequest,
        onConfirmed,
      })
    }
    const control = renderCaptureControl({ onStart })
    const button = findCaptureButton(control)

    expect(button?.props.disabled).toBe(false)
    await button?.props.onClick?.()

    expect(startRequest).toHaveBeenCalledExactlyOnceWith('cross/account-a')
    expect(onConfirmed).toHaveBeenCalledOnce()

    startRequest.mockClear()
    await requestCurrentJsonJiuyouGroupCapture(account, {
      busy: false,
      startRequest,
    })
    expect(startRequest).toHaveBeenCalledExactlyOnceWith('cross/account-a')
  })

  it('shows a small running progress bar and ignores non-numeric progress updates', async () => {
    const statuses: JiuyouGroupAccountJobStatus[] = []
    const runningPoller = createJiuyouGroupAccountJobPoller({
      accountId: account.id,
      jobId: 'running-progress-job',
      fetchJob: async () => ({ status: 'running' as const, progress: 42.6 }),
      onStatus: status => statuses.push(status),
      schedule: () => 'running-timer',
      cancel: vi.fn(),
    })
    await runningPoller.start()
    expect(statuses).toEqual([{ accountId: account.id, status: 'running', progress: 43 }])
    const running = renderToStaticMarkup(renderCaptureControl({ running: true, progress: statuses[0].progress }))
    expect(running).toContain('九幽分组采集进度')
    expect(running).toContain('value="43"')
    expect(running).toContain('43%')
    expect(running).toContain('九幽分组采集中')

    const clamped = renderToStaticMarkup(renderCaptureControl({ running: true, progress: 140 }))
    expect(clamped).toContain('value="100"')
    expect(clamped).toContain('100%')
    const idle = renderToStaticMarkup(renderCaptureControl({ running: true }))
    expect(idle).toContain('value="0"')

    const noisy: JiuyouGroupAccountJobStatus[] = []
    const noisyPoller = createJiuyouGroupAccountJobPoller({
      accountId: account.id,
      jobId: 'noisy-progress-job',
      fetchJob: async () => ({ status: 'running' as const, progress: '42' as unknown as number }),
      onStatus: status => noisy.push(status),
      schedule: () => 'noisy-timer',
      cancel: vi.fn(),
    })
    await noisyPoller.start()
    expect(noisy).toEqual([{ accountId: account.id, status: 'running' }])
  })

  it('independently polls queued and running Jiuyou status, then displays this account group count', async () => {
    const responses: JiuyouGroupAccountJobResponse[] = [
      { status: 'queued' },
      { status: 'running' },
      {
        status: 'success',
        groupCount: 11,
        addedGroupCount: 0,
        accounts: [{ sessionRefreshAttempted: true, sessionRefreshRecovered: true, originalWSFailureReason: 'login_no_response' }],
      },
    ]
    const statuses: JiuyouGroupAccountJobStatus[] = []
    let timerTick: (() => Promise<void>) | undefined
    const fetchJob = vi.fn(async (jobId: string) => {
      expect(jobId).toBe('jiuyou-job-current-account')
      return responses.shift()!
    })
    const schedule = vi.fn((callback: () => Promise<void>, _intervalMs: number) => {
      timerTick = callback
      return 'jiuyou-timer'
    })
    const cancel = vi.fn()
    const poller = createJiuyouGroupAccountJobPoller({
      accountId: account.id,
      jobId: 'jiuyou-job-current-account',
      fetchJob,
      onStatus: (status) => statuses.push(status),
      schedule,
      cancel,
    })

    await poller.start()
    expect(statuses).toEqual([{ accountId: account.id, status: 'queued' }])
    await timerTick?.()
    expect(statuses.at(-1)).toEqual({ accountId: account.id, status: 'running' })
    await timerTick?.()

    expect(statuses.at(-1)).toEqual({ accountId: account.id, status: 'success', groupCount: 11, addedGroupCount: 0, sessionRefreshAttempted: true, sessionRefreshRecovered: true, originalWSFailureReason: 'login_no_response' })
    expect(fetchJob).toHaveBeenCalledTimes(3)
    expect(schedule).toHaveBeenCalledWith(expect.any(Function), 2000)
    expect(cancel).toHaveBeenCalledExactlyOnceWith('jiuyou-timer')
    const completedStatus = statuses.at(-1)!
    const completed = renderToStaticMarkup(renderCaptureControl({ result: {
      success: completedStatus.status === 'success',
      groupCount: completedStatus.groupCount,
      addedGroupCount: completedStatus.addedGroupCount,
      sessionRefreshAttempted: completedStatus.sessionRefreshAttempted,
      sessionRefreshRecovered: completedStatus.sessionRefreshRecovered,
      originalWSFailureReason: completedStatus.originalWSFailureReason,
    } }))
    expect(completed).toContain('九幽分组采集成功')
    expect(completed).toContain('11 个分组')
    expect(completed).toContain('新增入库 0 个')
    expect(completed).toContain('分组已存在')
    expect(completed).toContain('已有会话无响应')
    expect(completed).toContain('已尝试重新登录')
    expect(completed).toContain('重新登录后已恢复')
  })

  it('shows a failed terminal job and treats only defined successful statuses as success', async () => {
    expectTypeOf<JiuyouCaptureJob['status']>().toEqualTypeOf<'queued' | 'running' | 'success' | 'duplicate' | 'failed'>()
    const statuses: JiuyouGroupAccountJobStatus[] = []
    const failedPoller = createJiuyouGroupAccountJobPoller({
      accountId: account.id,
      jobId: 'failed-jiuyou-job',
      fetchJob: vi.fn(async () => ({
        status: 'failed' as const,
        groupCount: 2,
        addedGroupCount: 0,
        accounts: [{ sessionRefreshAttempted: true, sessionRefreshRecovered: false, originalWSFailureReason: 'session_expired' as const }],
      })),
      onStatus: (status) => statuses.push(status),
      schedule: () => 'failed-timer',
      cancel: vi.fn(),
    })
    await failedPoller.start()
    expect(statuses).toEqual([{ accountId: account.id, status: 'failed', groupCount: 2, addedGroupCount: 0, sessionRefreshAttempted: true, sessionRefreshRecovered: false, originalWSFailureReason: 'session_expired' }])
    const failedStatus = statuses[0]!
    const failed = renderToStaticMarkup(renderCaptureControl({ result: {
      success: failedStatus.status === 'success',
      groupCount: failedStatus.groupCount,
      addedGroupCount: failedStatus.addedGroupCount,
      sessionRefreshAttempted: failedStatus.sessionRefreshAttempted,
      sessionRefreshRecovered: failedStatus.sessionRefreshRecovered,
      originalWSFailureReason: failedStatus.originalWSFailureReason,
    } }))
    expect(failed).toContain('九幽分组采集失败')
    expect(failed).toContain('2 个分组')
    expect(failed).toContain('已有会话已失效')
    expect(failed).toContain('已尝试重新登录')
    expect(failed).not.toContain('重新登录后已恢复')
    expect(failed).not.toContain('新增入库')
    expect(failed).not.toContain('分组已存在')

    const duplicateStatuses: JiuyouGroupAccountJobStatus[] = []
    const duplicatePoller = createJiuyouGroupAccountJobPoller({
      accountId: account.id,
      jobId: 'duplicate-jiuyou-job',
      fetchJob: vi.fn(async () => ({ status: 'duplicate' as const, groupCount: 12 })),
      onStatus: (status) => duplicateStatuses.push(status),
      schedule: () => 'duplicate-timer',
      cancel: vi.fn(),
    })
    await duplicatePoller.start()
    expect(duplicateStatuses).toEqual([{ accountId: account.id, status: 'success', groupCount: 12 }])
  })

  it('prefers valid top-level recovery fields, including false, over the first batch-account row', async () => {
    const statuses: JiuyouGroupAccountJobStatus[] = []
    const poller = createJiuyouGroupAccountJobPoller({
      accountId: account.id,
      jobId: 'top-level-recovery-job',
      fetchJob: vi.fn(async () => ({
        status: 'failed' as const,
        sessionRefreshAttempted: false,
        sessionRefreshRecovered: false,
        originalWSFailureReason: 'session_expired' as const,
        accounts: [{ sessionRefreshAttempted: true, sessionRefreshRecovered: true, originalWSFailureReason: 'login_no_response' as const }],
      })),
      onStatus: (status) => statuses.push(status),
      schedule: () => 'top-level-timer',
      cancel: vi.fn(),
    })
    await poller.start()

    expect(statuses).toEqual([{
      accountId: account.id,
      status: 'failed',
      sessionRefreshAttempted: false,
      sessionRefreshRecovered: false,
      originalWSFailureReason: 'session_expired',
    }])
  })

  it('omits added-group counts that are not safe non-negative integers', async () => {
    for (const invalidCount of ['0', -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      const statuses: JiuyouGroupAccountJobStatus[] = []
      const poller = createJiuyouGroupAccountJobPoller({
        accountId: account.id,
        jobId: `invalid-added-count-${String(invalidCount)}`,
        fetchJob: vi.fn(async () => ({
          status: 'success' as const,
          addedGroupCount: invalidCount as number,
        })),
        onStatus: (status) => statuses.push(status),
        schedule: () => 'invalid-added-count-timer',
        cancel: vi.fn(),
      })
      await poller.start()

      expect(statuses).toEqual([{ accountId: account.id, status: 'success' }])
    }
  })

  it('clears its own polling timer when the account card unmounts', async () => {
    const fetchJob = vi.fn(async () => ({ status: 'queued' as const }))
    const cancel = vi.fn()
    const poller = createJiuyouGroupAccountJobPoller({
      accountId: account.id,
      jobId: 'pending-jiuyou-job',
      fetchJob,
      onStatus: vi.fn(),
      schedule: vi.fn((_callback: () => Promise<void>, _intervalMs: number) => 'pending-timer'),
      cancel,
    })
    await poller.start()
    poller.dispose()
    await poller.poll()

    expect(cancel).toHaveBeenCalledExactlyOnceWith('pending-timer')
    expect(fetchJob).toHaveBeenCalledOnce()
  })
})
