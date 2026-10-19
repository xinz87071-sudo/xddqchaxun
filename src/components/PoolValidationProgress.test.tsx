import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { CompatiblePoolValidationProgress } from '../localData/types'
import { PoolValidationProgress } from './PoolValidationProgress'
import {
  formatPoolDurationSeconds,
  getPoolValidationPauseMessage,
} from './poolValidationFormat'

const selectingValidation: CompatiblePoolValidationProgress = {
  target: 6,
  checked: 12,
  accepted: 3,
  refreshAttempted: 1,
  rejected: 2,
  lastAccountId: 'account-1',
  lastResult: 'accepted',
  bootstrapCandidates: 4,
  automaticRefreshPause: null,
  candidateTotal: 79,
  validationActive: 4,
  validationPending: 5,
  refreshQueued: 2,
  refreshInFlight: true,
  refreshCompleted: 1,
  elapsedSeconds: 127,
  estimatedRemainingSeconds: 87,
  estimateBasis: 'observed_ready_rate',
  selectionState: 'selecting',
}

function markup(validation: CompatiblePoolValidationProgress | null | undefined, jobStatus: 'running' | 'stopping' | 'stopped' | 'success' | 'failed' = 'running', legacyValidationActive = false) {
  return renderToStaticMarkup(
    <PoolValidationProgress
      validation={validation}
      jobStatus={jobStatus}
      legacyValidationActive={legacyValidationActive}
    />,
  )
}

describe('PoolValidationProgress', () => {
  it('shows elapsed time and a positive estimate based on the observed ready rate', () => {
    const html = markup(selectingValidation)
    expect(html).toContain('账号校验')
    expect(html).toContain('已就绪3/6')
    expect(html).toContain('已检查12/79')
    expect(html).toContain('正在校验4')
    expect(html).toContain('等待校验5')
    expect(html).toContain('等待刷新2（刷新串行处理中）')
    expect(html).toContain('刷新判定1')
    expect(html).toContain('已耗时2分7秒')
    expect(html).toContain('预计还需约1分27秒（按当前成功速度估算，可能变化）')
    expect(html).not.toContain('account-1')
  })

  it('does not invent an ETA without a successful sample or render invalid numeric values', () => {
    const html = markup({
      ...selectingValidation,
      accepted: 0,
      elapsedSeconds: Number.NaN,
      estimatedRemainingSeconds: null,
      estimateBasis: 'warming_up',
      validationActive: -3,
      validationPending: Number.POSITIVE_INFINITY,
      refreshQueued: -1,
    })
    expect(html).toContain('尚无可用样本，暂无法估算')
    expect(html).not.toContain('预计还需')
    expect(html).not.toContain('0秒')
    expect(html).not.toContain('NaN')
    expect(html).not.toContain('Infinity')
    expect(html).not.toContain('-3')
    expect(html).not.toContain('-1')
  })

  it('does not trust an ETA without an accepted-count sample or show a static zero estimate', () => {
    const noAcceptedCount = markup({
      ...selectingValidation,
      accepted: undefined,
      estimatedRemainingSeconds: 120,
    })
    expect(noAcceptedCount).not.toContain('预计还需')

    const zeroEstimate = markup({
      ...selectingValidation,
      estimatedRemainingSeconds: 0,
    })
    expect(zeroEstimate).toContain('剩余时间暂无法估算')
    expect(zeroEstimate).not.toContain('还需约0秒')
  })

  it('handles missing validation and legacy snapshots with no newly added fields', () => {
    expect(markup(undefined)).toBe('')
    const html = markup({
      target: 6,
      checked: 12,
      accepted: 2,
      refreshAttempted: 1,
      rejected: 0,
      bootstrapCandidates: 3,
      automaticRefreshPause: null,
    }, 'running', true)
    expect(html).toContain('已就绪2/6')
    expect(html).toContain('已检查12')
    expect(html).toContain('刷新判定1')
    expect(html).not.toContain('预计还需')
    expect(html).not.toContain('NaN')
    expect(html).not.toContain('Infinity')
  })

  it('translates account-scoped and pool-wide refresh pause reasons safely', () => {
    expect(getPoolValidationPauseMessage('recovery_budget_account_fallback_used'))
      .toBe('该账号当日自动刷新额度已用，继续校验其他账号。')
    expect(getPoolValidationPauseMessage('recovery_budget_blocked'))
      .toBe('全池自动刷新已暂停；仍会校验其他账号的现有登录材料。')
    expect(getPoolValidationPauseMessage('recovery_budget_daily_limit'))
      .toContain('全池当日自动刷新额度已用完')
    expect(getPoolValidationPauseMessage('future_internal_reason'))
      .not.toContain('future_internal_reason')
  })

  it('explains in-flight cleanup without calling decisions successful refreshes', () => {
    const html = markup({ ...selectingValidation, accepted: 6, estimatedRemainingSeconds: 0 })
    expect(html).toContain('账号已凑齐，正在等待已启动的刷新收尾')
    expect(html).toContain('已处理刷新候选1')
    expect(html).not.toContain('已完成刷新')
    expect(html).not.toContain('预计还需约0秒')
  })

  it('formats stopping and stopped jobs without a stale ETA or active-check wording', () => {
    const stopping = markup(selectingValidation, 'stopping')
    expect(stopping).toContain('停止请求已接收，等待后台任务退出')
    expect(stopping).toContain('停止确认中')
    expect(stopping).not.toContain('预计还需')

    const stopped = markup(selectingValidation, 'stopped')
    expect(stopped).toContain('任务已停止')
    expect(stopped).not.toContain('正在校验账号池')
    expect(stopped).not.toContain('预计还需')
  })

  it('hides a ready pool during downstream collection but keeps its terminal summary', () => {
    const ready = { ...selectingValidation, selectionState: 'ready' as const }
    expect(markup(ready, 'running')).toBe('')
    expect(markup(ready, 'success')).toContain('任务已完成')
  })
})

describe('pool validation duration formatting', () => {
  it('formats finite non-negative durations and rejects invalid values', () => {
    expect(formatPoolDurationSeconds(127)).toBe('2分7秒')
    expect(formatPoolDurationSeconds(87, true)).toBe('1分27秒')
    expect(formatPoolDurationSeconds(0)).toBe('0秒')
    expect(formatPoolDurationSeconds(-1)).toBeNull()
    expect(formatPoolDurationSeconds(Number.NaN)).toBeNull()
    expect(formatPoolDurationSeconds(Number.POSITIVE_INFINITY)).toBeNull()
  })
})
