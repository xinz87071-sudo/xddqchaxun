import type {
  CompatiblePoolValidationProgress,
  PoolValidationAutomaticRefreshPause,
  PoolValidationSelectionState,
} from '../localData/types'

export type PoolValidationJobStatus = 'running' | 'stopping' | 'stopped' | 'success' | 'failed'

export interface PoolValidationSummaryOptions {
  validation: CompatiblePoolValidationProgress | null | undefined
  jobStatus: PoolValidationJobStatus
  /** Used only for old snapshots that predate selectionState. */
  legacyValidationActive?: boolean
}

const TERMINAL_STATUSES = new Set<PoolValidationJobStatus>(['stopped', 'success', 'failed'])

const REFRESH_PAUSE_MESSAGES: Record<PoolValidationAutomaticRefreshPause, string> = {
  recovery_budget_busy: '自动刷新通道正忙；暂不提交新的刷新请求，继续校验现有登录材料。',
  recovery_budget_state_unavailable: '自动刷新状态暂不可用，已暂停新的自动刷新；仍会校验现有登录材料。',
  recovery_budget_daily_limit: '全池当日自动刷新额度已用完；仍会校验现有登录材料。',
  recovery_budget_account_fallback_used: '该账号当日自动刷新额度已用，继续校验其他账号。',
  recovery_budget_fallback_circuit_open: '自动刷新连续失败，保护策略已暂停新的自动刷新；仍会校验现有登录材料。',
  recovery_budget_blocked: '全池自动刷新已暂停；仍会校验其他账号的现有登录材料。',
  recovery_budget_account_blocked: '该账号自动刷新被保护策略阻止，继续校验其他账号。',
}

function nonNegativeInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.floor(value)
}

function finiteNonNegative(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return value
}

function safeCount(value: number): string {
  return value.toLocaleString('zh-CN')
}

/** Returns null for malformed, negative, NaN, or infinite values. */
export function formatPoolDurationSeconds(value: unknown, roundUp = false): string | null {
  const secondsValue = finiteNonNegative(value)
  if (secondsValue === null) return null

  const seconds = roundUp ? Math.ceil(secondsValue) : Math.floor(secondsValue)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const remainingSeconds = seconds % 60
  const parts: string[] = []

  if (hours > 0) parts.push(`${hours}小时`)
  if (minutes > 0) parts.push(`${minutes}分`)
  if (remainingSeconds > 0 || parts.length === 0) parts.push(`${remainingSeconds}秒`)
  return parts.join('')
}

export function getPoolValidationPauseMessage(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null
  if (Object.prototype.hasOwnProperty.call(REFRESH_PAUSE_MESSAGES, value)) {
    return REFRESH_PAUSE_MESSAGES[value as PoolValidationAutomaticRefreshPause]
  }
  // Do not leak an unrecognized internal enum/error value into the admin UI.
  return '自动刷新受到保护策略限制；具体影响以任务进度为准。'
}

function isSelectionState(value: unknown): value is PoolValidationSelectionState {
  return value === 'selecting' || value === 'ready' || value === 'exhausted'
}

function hasMeaningfulTerminalResult(validation: CompatiblePoolValidationProgress): boolean {
  return [
    validation.target,
    validation.candidateTotal,
    validation.checked,
    validation.accepted,
    validation.rejected,
    validation.refreshAttempted,
    validation.bootstrapCandidates,
  ].some((value) => (nonNegativeInteger(value) ?? 0) > 0)
    || typeof validation.automaticRefreshPause === 'string'
}

/**
 * A ready selection belongs to the following collection stage while the bulk
 * job is still running. Hide it there instead of suggesting validation is
 * still active; terminal jobs may retain the final, meaningful result.
 */
export function shouldShowPoolValidation(options: PoolValidationSummaryOptions): boolean {
  const { validation, jobStatus, legacyValidationActive = false } = options
  if (!validation || typeof validation !== 'object') return false

  const selectionState = isSelectionState(validation.selectionState) ? validation.selectionState : null
  const isActiveJob = jobStatus === 'running' || jobStatus === 'stopping'

  if (isActiveJob) {
    if (selectionState === 'selecting' || selectionState === 'exhausted') return true
    if (selectionState === 'ready') return false
    return legacyValidationActive
  }

  return TERMINAL_STATUSES.has(jobStatus) && hasMeaningfulTerminalResult(validation)
}

export function getPoolValidationStateLabel(
  selectionState: unknown,
  jobStatus: PoolValidationJobStatus,
  validation?: CompatiblePoolValidationProgress,
): string {
  if (jobStatus === 'stopping') return '停止请求已接收，等待后台任务退出'
  if (jobStatus === 'stopped') return '任务已停止'
  if (jobStatus === 'success') return '任务已完成'
  if (jobStatus === 'failed') return '任务已失败'
  if (selectionState === 'ready') return '账号池已就绪'
  if (selectionState === 'exhausted') return '候选账号已耗尽'
  const accepted = nonNegativeInteger(validation?.accepted)
  const target = nonNegativeInteger(validation?.target)
  if (accepted !== null && target !== null && target > 0 && accepted >= target) {
    return validation?.refreshInFlight === true
      ? '账号已凑齐，正在等待已启动的刷新收尾'
      : '账号已凑齐，正在确认剩余校验任务退出'
  }
  return '正在校验账号池'
}

export function getPoolValidationProgressText(
  validation: CompatiblePoolValidationProgress,
): string[] {
  const text: string[] = []
  const accepted = nonNegativeInteger(validation.accepted)
  const target = nonNegativeInteger(validation.target)
  const checked = nonNegativeInteger(validation.checked)
  const candidateTotal = nonNegativeInteger(validation.candidateTotal)
  const active = nonNegativeInteger(validation.validationActive)
  const pending = nonNegativeInteger(validation.validationPending)
  const refreshQueued = nonNegativeInteger(validation.refreshQueued)
  const refreshCompleted = nonNegativeInteger(validation.refreshCompleted)
  const refreshDecisionCount = nonNegativeInteger(validation.refreshAttempted)
  const rejected = nonNegativeInteger(validation.rejected)
  const bootstrapCandidates = nonNegativeInteger(validation.bootstrapCandidates)

  if (accepted !== null) {
    text.push(target === null
      ? `已就绪${safeCount(accepted)}`
      : `已就绪${safeCount(accepted)}/${safeCount(target)}`)
  }
  if (checked !== null) {
    text.push(candidateTotal === null
      ? `已检查${safeCount(checked)}`
      : `已检查${safeCount(checked)}/${safeCount(candidateTotal)}`)
  }
  if (active !== null) text.push(`正在校验${safeCount(active)}`)
  if (pending !== null) text.push(`等待校验${safeCount(pending)}`)
  if (refreshQueued !== null) {
    const serialState = validation.refreshInFlight === true ? '（刷新串行处理中）' : '（刷新串行）'
    text.push(`等待刷新${safeCount(refreshQueued)}${serialState}`)
  } else if (validation.refreshInFlight === true) {
    text.push('刷新串行处理中')
  }
  if (refreshCompleted !== null && refreshCompleted > 0) text.push(`已处理刷新候选${safeCount(refreshCompleted)}`)
  if (refreshDecisionCount !== null && refreshDecisionCount > 0) text.push(`刷新判定${safeCount(refreshDecisionCount)}`)
  if (rejected !== null && rejected > 0) text.push(`未通过${safeCount(rejected)}`)
  if (bootstrapCandidates !== null && bootstrapCandidates > 0) text.push(`待准备材料${safeCount(bootstrapCandidates)}`)
  return text
}

export function getPoolValidationTimingText(
  validation: CompatiblePoolValidationProgress,
  jobStatus: PoolValidationJobStatus,
): string | null {
  const elapsed = formatPoolDurationSeconds(validation.elapsedSeconds)
  const parts: string[] = []
  if (elapsed !== null) parts.push(`已耗时${elapsed}`)

  if (jobStatus === 'stopping' || jobStatus === 'stopped') {
    if (parts.length > 0) parts.push(jobStatus === 'stopping' ? '停止确认中' : '停止后不再估算剩余时间')
    return parts.length > 0 ? parts.join(' · ') : null
  }
  if (jobStatus === 'success' || jobStatus === 'failed' || validation.estimateBasis === 'finished') {
    return parts.length > 0 ? parts.join(' · ') : null
  }

  const accepted = nonNegativeInteger(validation.accepted)
  if (accepted === 0) {
    parts.push('尚无可用样本，暂无法估算')
    return parts.join(' · ')
  }
  if (validation.estimateBasis === 'warming_up') {
    parts.push('正在积累可用样本，暂无法估算')
    return parts.join(' · ')
  }
  if (accepted === null) return parts.length > 0 ? parts.join(' · ') : null

  const estimate = finiteNonNegative(validation.estimatedRemainingSeconds)
  if (validation.estimateBasis === 'observed_ready_rate' && estimate !== null && estimate > 0) {
    const duration = formatPoolDurationSeconds(estimate, true)
    if (duration) parts.push(`预计还需约${duration}（按当前成功速度估算，可能变化）`)
  } else if (validation.estimateBasis === 'observed_ready_rate' && estimate === 0) {
    // A zero-duration estimate is easy to mistake for a static placeholder.
    parts.push('剩余时间暂无法估算')
  }

  return parts.length > 0 ? parts.join(' · ') : null
}
