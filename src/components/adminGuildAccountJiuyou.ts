import type { JiuyouCaptureJob, SafeCrossAccount } from '../localData/types'

export type JiuyouGroupAccountData = Pick<JiuyouCaptureJob,
  'partial' | 'powerCollectedCount' | 'powerMissingCount' | 'missingRankCount' | 'updatedCount' | 'settlementState'>

export function projectJiuyouGroupAccountData(job: JiuyouGroupAccountData): JiuyouGroupAccountData {
  const data: JiuyouGroupAccountData = {}
  for (const key of ['powerCollectedCount', 'powerMissingCount', 'missingRankCount', 'updatedCount'] as const) {
    const value = job[key]
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) data[key] = value
  }
  if (typeof job.partial === 'boolean') data.partial = job.partial
  if (job.settlementState === 'settled' || job.settlementState === 'partial' || job.settlementState === 'unsettled') {
    data.settlementState = job.settlementState
  }
  return data
}

export interface JiuyouGroupAccountJobStatus extends JiuyouGroupAccountData {
  accountId: string
  status: 'queued' | 'running' | 'success' | 'failed'
  groupCount?: number
  addedGroupCount?: number
  sessionRefreshAttempted?: boolean
  sessionRefreshRecovered?: boolean
  originalWSFailureReason?: 'login_no_response' | 'session_expired'
}

type JiuyouGroupAccountRecoveryFields = Pick<
  NonNullable<NonNullable<JiuyouCaptureJob['accounts']>[number]>,
  'sessionRefreshAttempted' | 'sessionRefreshRecovered' | 'originalWSFailureReason'
>

export type JiuyouGroupAccountJobResponse = Pick<
  JiuyouCaptureJob,
  'status' | 'groupCount' | 'addedGroupCount' | 'sessionRefreshAttempted' | 'sessionRefreshRecovered' | 'originalWSFailureReason'
> & JiuyouGroupAccountData & {
  id?: string
  accounts?: JiuyouGroupAccountRecoveryFields[]
}

export async function requestCurrentJsonJiuyouGroupCapture(
  account: Pick<SafeCrossAccount, 'id' | 'label' | 'crossServerName' | 'canUseExistingLoginJson'>,
  options: {
    busy: boolean
    confirmStart: (message: string) => boolean
    startRequest: (accountId: string) => Promise<{ ok: true; jobId: string; status: 'queued' }>
    onConfirmed?: () => void
  },
) {
  if (account.canUseExistingLoginJson !== true || options.busy) return null
  const name = account.crossServerName || account.label
  if (!options.confirmStart(`优先使用“${name}”当前已有 JSON 采集九幽分组、积分排名与妖盟战力，链路与本地 MuMu 一致；会话失效时仅重新登录一次，渠道要求验证码时自动处理；验证码处理失败、超时或取消即停止。采集后入库并补齐已有分组，结果齐全时结算，可由管理员审核发布，不自动发布。继续吗？`)) return null
  options.onConfirmed?.()
  return options.startRequest(account.id)
}

export function createJiuyouGroupAccountJobPoller(options: {
  accountId: string
  jobId: string
  fetchJob: (jobId: string) => Promise<JiuyouGroupAccountJobResponse>
  onStatus: (status: JiuyouGroupAccountJobStatus) => void
  onQueryError?: (message: string) => void
  schedule?: (callback: () => Promise<void>, intervalMs: number) => unknown
  cancel?: (timer: unknown) => void
}) {
  let disposed = false
  let finished = false
  let polling = false
  let timer: unknown
  const schedule = options.schedule || ((callback, intervalMs) => window.setInterval(callback, intervalMs))
  const cancel = options.cancel || ((handle) => window.clearInterval(handle as number))
  const dispose = () => {
    if (disposed) return
    disposed = true
    if (timer !== undefined) cancel(timer)
  }
  const poll = async () => {
    if (disposed || finished || polling) return
    polling = true
    try {
      const job = await options.fetchJob(options.jobId)
      if (disposed || finished) return
      if (job.id != null && job.id !== options.jobId) throw new Error('采集任务编号不匹配')
      if (job.status === 'queued' || job.status === 'running') {
        options.onStatus({ accountId: options.accountId, status: job.status })
        return
      }
      finished = true
      const accountResult = Array.isArray(job.accounts) ? job.accounts[0] : undefined
      const sessionRefreshAttempted = typeof job.sessionRefreshAttempted === 'boolean'
        ? job.sessionRefreshAttempted
        : accountResult?.sessionRefreshAttempted
      const sessionRefreshRecovered = typeof job.sessionRefreshRecovered === 'boolean'
        ? job.sessionRefreshRecovered
        : accountResult?.sessionRefreshRecovered
      const originalWSFailureReason = job.originalWSFailureReason === 'login_no_response' || job.originalWSFailureReason === 'session_expired'
        ? job.originalWSFailureReason
        : accountResult?.originalWSFailureReason === 'login_no_response' || accountResult?.originalWSFailureReason === 'session_expired'
          ? accountResult.originalWSFailureReason
          : undefined
      const addedGroupCount = typeof job.addedGroupCount === 'number'
        && Number.isSafeInteger(job.addedGroupCount)
        && job.addedGroupCount >= 0
        ? job.addedGroupCount
        : undefined
      options.onStatus({
        accountId: options.accountId,
        status: job.status === 'success' || job.status === 'duplicate' ? 'success' : 'failed',
        groupCount: job.groupCount,
        ...(addedGroupCount != null ? { addedGroupCount } : {}),
        ...(typeof sessionRefreshAttempted === 'boolean' ? { sessionRefreshAttempted } : {}),
        ...(typeof sessionRefreshRecovered === 'boolean' ? { sessionRefreshRecovered } : {}),
        ...(originalWSFailureReason ? { originalWSFailureReason } : {}),
        ...projectJiuyouGroupAccountData(job),
      })
      dispose()
    } catch (reason) {
      if (disposed || finished) return
      // A failed status GET is not a failed capture: retain this job and its account reservation.
      options.onQueryError?.(reason instanceof Error ? reason.message : '网络异常')
    } finally {
      polling = false
    }
  }
  return {
    start: async () => {
      if (disposed || timer !== undefined) return
      timer = schedule(poll, 2000)
      await poll()
    },
    poll,
    dispose,
  }
}
