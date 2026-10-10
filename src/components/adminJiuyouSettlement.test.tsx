import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { JiuyouAccountOption, JiuyouCaptureJob } from '../localData/types'
import { AdminJiuyouCaptureJobSummary, AdminJiuyouSettlementJobSummary, displayJiuyouFailureStage } from './AdminJiuyouPanel'
import {
  buildJiuyouSettlementAccountOptions,
  defaultJiuyouSettlementAccountId,
  jiuyouSettlementAccountLabel,
  requestJiuyouSettlementIfAvailable,
  selectedJiuyouSettlementAccountId,
} from './adminJiuyouSettlement'

function account(accountId: string, options: Partial<JiuyouAccountOption> = {}): JiuyouAccountOption {
  return {
    accountId,
    label: `账号 ${accountId}`,
    crossServerName: '',
    regionId: null,
    maskedAccount: '不应展示',
    ready: true,
    lastVerifiedAt: null,
    captureCount: 0,
    lastCaptureAt: null,
    ...options,
  }
}

describe('admin Jiuyou settlement selection', () => {
  it('distinguishes settlement validation from the member-power collection stage', () => {
    expect(displayJiuyouFailureStage('settlement')).toBe('结算校验')
    expect(displayJiuyouFailureStage('member_power')).toBe('妖盟战力汇总')
  })
  it('keeps settlement failures visible instead of presenting failure defaults as pending result coverage', () => {
    const job: JiuyouCaptureJob = {
      id: 'failed-settlement', type: 'jiuyou-settlement', status: 'failed', progress: 100,
      createdAt: '2026-10-10T14:00:00Z', finishedAt: '2026-10-10T14:00:01Z',
      message: '采集结果周与要结算记录的赛程周不一致', settlementState: 'unsettled',
      fullySettledGroupCount: 0, partialSettlementGroupCount: 0, pendingSettlementGroupCount: 0,
    }
    expect(renderToStaticMarkup(<AdminJiuyouSettlementJobSummary job={job} />)).toBe('')
    const markup = renderToStaticMarkup(<AdminJiuyouCaptureJobSummary job={job} />)
    expect(markup).toContain(job.message)
    expect(markup).not.toContain('待完整数据')
  })
  it('combines ready server pool accounts before ready legacy accounts and deduplicates by stable ID', () => {
    const options = buildJiuyouSettlementAccountOptions(
      [account('pool-first'), account('pool-disabled', { ready: false })],
      [account('pool-first', { label: 'legacy duplicate' }), account('legacy-ready')],
    )

    expect(options.map(({ accountId }) => accountId)).toEqual(['pool-first', 'legacy-ready'])
  })

  it('treats every pool ID as authoritative and rejects duplicate IDs in either source', () => {
    const options = buildJiuyouSettlementAccountOptions(
      [
        account('pool-single-ready'),
        account('pool-unavailable', { ready: false }),
        account('pool-duplicate'),
        account('pool-duplicate', { ready: false }),
      ],
      [
        account('pool-unavailable'),
        account('pool-duplicate'),
        account('legacy-duplicate'),
        account('legacy-duplicate'),
        account('legacy-single'),
      ],
    )

    expect(options.map(({ accountId }) => accountId)).toEqual(['pool-single-ready', 'legacy-single'])
    expect(defaultJiuyouSettlementAccountId({ accountId: 'pool-unavailable', settlementAccountIds: ['pool-unavailable'] }, options)).toBe('')
    expect(defaultJiuyouSettlementAccountId({ accountId: 'pool-duplicate', settlementAccountIds: ['pool-duplicate'] }, options)).toBe('')
  })

  it('displays only the safe account label or cross-server name, never the masked account', () => {
    expect(jiuyouSettlementAccountLabel(account('safe-id', { label: '展示名称' }))).toBe('展示名称')
    expect(jiuyouSettlementAccountLabel(account('safe-id', { label: '', crossServerName: '跨服显示名' }))).toBe('跨服显示名')
    expect(jiuyouSettlementAccountLabel(account('safe-id', { label: '', crossServerName: '', maskedAccount: 'masked-secret' }))).toBe('未命名账号')
  })

  it('auto-associates only an available proven settlement account, otherwise leaves imports blank', () => {
    const options = [account('pool-old'), account('pool-current'), account('direct-legacy')]
    expect(defaultJiuyouSettlementAccountId({ settlementAccountIds: ['pool-old', 'unavailable', 'pool-current'] }, options)).toBe('pool-current')
    expect(defaultJiuyouSettlementAccountId({ accountId: 'direct-legacy' }, options)).toBe('direct-legacy')
    expect(defaultJiuyouSettlementAccountId({ accountId: 'direct-legacy', settlementAccountIds: ['unavailable'] }, options)).toBe('')
    expect(defaultJiuyouSettlementAccountId({}, options)).toBe('')
  })

  it('lets an explicit per-capture selection override auto-association, including an explicit clear', () => {
    const capture = { id: 'import-1', settlementAccountIds: ['pool-auto'] }
    const options = [account('pool-auto'), account('pool-manual')]
    expect(selectedJiuyouSettlementAccountId(capture, {}, options)).toBe('pool-auto')
    expect(selectedJiuyouSettlementAccountId(capture, { 'import-1': 'pool-manual' }, options)).toBe('pool-manual')
    expect(selectedJiuyouSettlementAccountId(capture, { 'import-1': '' }, options)).toBe('')
  })

  it('does not send a request for an empty or unavailable selection but submits a ready selection', async () => {
    const request = vi.fn(async (captureId: string, accountId: string) => ({ captureId, accountId }))
    const options = [account('available'), account('disabled', { ready: false })]

    await expect(requestJiuyouSettlementIfAvailable('imported', '', options, request)).resolves.toBeNull()
    await expect(requestJiuyouSettlementIfAvailable('imported', 'disabled', options, request)).resolves.toBeNull()
    expect(request).not.toHaveBeenCalled()

    const authoritativePoolOptions = buildJiuyouSettlementAccountOptions(
      [account('pool-disabled', { ready: false })],
      [account('pool-disabled')],
    )
    await expect(requestJiuyouSettlementIfAvailable('imported', 'pool-disabled', authoritativePoolOptions, request)).resolves.toBeNull()
    expect(request).not.toHaveBeenCalled()

    await expect(requestJiuyouSettlementIfAvailable('imported', 'available', options, request)).resolves.toEqual({
      captureId: 'imported',
      accountId: 'available',
    })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('shows partial settlement coverage and safe reasons instead of claiming full completion', () => {
    const job: JiuyouCaptureJob = {
      id: 'job-partial',
      type: 'jiuyou-settlement',
      status: 'success',
      createdAt: '2026-10-09T00:00:00.000Z',
      finishedAt: '2026-10-09T00:01:00.000Z',
      message: '已读取赛后积分',
      progress: 100,
      settlementState: 'partial',
      fullySettledGroupCount: 1,
      partialSettlementGroupCount: 2,
      pendingSettlementGroupCount: 3,
      settlementWarnings: [
        { code: 'missing_baseline', gameType: 2, groupId: 101 },
        { code: 'identity_conflict', gameType: 3, groupId: 202 },
        { code: 'no_valid_score_delta', gameType: 4, groupId: 303 },
        { code: 'arbitrary-server-text' as never, gameType: 5, groupId: 404 },
      ],
    }
    const markup = renderToStaticMarkup(<AdminJiuyouSettlementJobSummary job={job} />)

    expect(markup).toContain('部分结算，仍有分组待结果')
    expect(markup).toContain('完整 1')
    expect(markup).toContain('部分 2')
    expect(markup).toContain('待结果 3')
    expect(markup).toContain('缺少结算前基线')
    expect(markup).toContain('妖盟身份冲突')
    expect(markup).toContain('未形成有效积分增量')
    expect(markup).toContain('分组需核验')
    expect(markup).not.toContain('全部分组已结算')
    expect(markup).not.toContain('arbitrary-server-text')
    expect(markup).not.toContain('gameType')
  })
})
