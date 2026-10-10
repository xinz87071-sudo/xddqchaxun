import type { JiuyouAccountOption, JiuyouCapture, JiuyouCaptureJob } from '../localData/types'

/** The configured cross-server pool is preferred; legacy ready options remain valid fallbacks. */
export function buildJiuyouSettlementAccountOptions(
  batchOptions: JiuyouAccountOption[],
  legacyOptions: JiuyouAccountOption[],
) {
  const countIds = (options: JiuyouAccountOption[]) => {
    const counts = new Map<string, number>()
    for (const option of options) {
      if (!option.accountId.trim()) continue
      counts.set(option.accountId, (counts.get(option.accountId) || 0) + 1)
    }
    return counts
  }
  const batchIdCounts = countIds(batchOptions)
  const batchIds = new Set(batchIdCounts.keys())
  const legacyIdCounts = countIds(legacyOptions)

  const readyUniqueBatchOptions = batchOptions.filter((option) => (
    option.accountId.trim().length > 0
      && option.ready
      && batchIdCounts.get(option.accountId) === 1
  ))
  const readyUniqueLegacyOptions = legacyOptions.filter((option) => (
    option.accountId.trim().length > 0
      && option.ready
      && !batchIds.has(option.accountId)
      && legacyIdCounts.get(option.accountId) === 1
  ))

  return [...readyUniqueBatchOptions, ...readyUniqueLegacyOptions]
}

export function jiuyouSettlementAccountLabel(option: JiuyouAccountOption) {
  return option.label || option.crossServerName || '未命名账号'
}

/** Auto-associate only from server-proven pool membership or a legacy direct capture account. */
export function defaultJiuyouSettlementAccountId(
  capture: Pick<JiuyouCapture, 'accountId' | 'settlementAccountIds'>,
  options: JiuyouAccountOption[],
) {
  const readyIds = new Set(options.filter((option) => option.ready).map((option) => option.accountId))
  const fromSettlementPool = [...(capture.settlementAccountIds || [])].reverse().find((accountId) => readyIds.has(accountId))
  if (fromSettlementPool) return fromSettlementPool
  if (capture.settlementAccountIds?.length) return ''
  return capture.accountId && readyIds.has(capture.accountId) ? capture.accountId : ''
}

export function selectedJiuyouSettlementAccountId(
  capture: Pick<JiuyouCapture, 'id' | 'accountId' | 'settlementAccountIds'>,
  selections: Record<string, string>,
  options: JiuyouAccountOption[],
) {
  const selected = Object.prototype.hasOwnProperty.call(selections, capture.id)
    ? selections[capture.id]
    : defaultJiuyouSettlementAccountId(capture, options)
  return options.some((option) => option.ready && option.accountId === selected) ? selected : ''
}

/** Guard the request itself as well as disabling the control so unavailable IDs cannot be submitted. */
export async function requestJiuyouSettlementIfAvailable<T>(
  captureId: string,
  accountId: string,
  options: JiuyouAccountOption[],
  request: (captureId: string, accountId: string) => Promise<T>,
): Promise<T | null> {
  if (!accountId || !options.some((option) => option.ready && option.accountId === accountId)) return null
  return request(captureId, accountId)
}

export function jiuyouSettlementStateLabel(state: JiuyouCaptureJob['settlementState']) {
  switch (state) {
    case 'settled': return '全部分组已结算'
    case 'partial': return '部分结算，仍有分组待结果'
    case 'unsettled': return '待完整数据，尚未完整结算'
    default: return null
  }
}

/** Convert bounded server warning codes to non-sensitive local copy. Unknown codes stay generic. */
export function jiuyouSettlementWarningLabel(code: string) {
  switch (code) {
    case 'incomplete_result':
    case 'incomplete_result_data':
    case 'missing_result_data': return '待完整结果数据'
    case 'partial_final_rank': return '部分结果'
    case 'final_rank_missing': return '待完整结果'
    case 'invalid_final_rank': return '结果需核验'
    case 'missing_baseline': return '缺少结算前基线'
    case 'identity_conflict': return '妖盟身份冲突'
    case 'no_valid_score_delta': return '未形成有效积分增量'
    default: return '分组需核验'
  }
}
