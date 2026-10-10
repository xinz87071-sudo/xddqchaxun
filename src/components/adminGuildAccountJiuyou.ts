import type { JiuyouCaptureJob, SafeCrossAccount } from '../localData/types'

export interface JiuyouGroupAccountJobStatus {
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
> & {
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
  if (!options.confirmStart(`优先使用“${name}”当前已有 JSON 采集九幽分组；会话失效时仅重新登录一次，验证码立即停止。只采分组、不采战力、不发布。继续吗？`)) return null
  options.onConfirmed?.()
  return options.startRequest(account.id)
}

export function createJiuyouGroupAccountJobPoller(options: {
  accountId: string
  jobId: string
  fetchJob: (jobId: string) => Promise<JiuyouGroupAccountJobResponse>
  onStatus: (status: JiuyouGroupAccountJobStatus) => void
  schedule?: (callback: () => Promise<void>, intervalMs: number) => unknown
  cancel?: (timer: unknown) => void
}) {
  let disposed = false
  let finished = false
  let timer: unknown
  const schedule = options.schedule || ((callback, intervalMs) => window.setInterval(callback, intervalMs))
  const cancel = options.cancel || ((handle) => window.clearInterval(handle as number))
  const dispose = () => {
    if (disposed) return
    disposed = true
    if (timer !== undefined) cancel(timer)
  }
  const poll = async () => {
    if (disposed || finished) return
    try {
      const job = await options.fetchJob(options.jobId)
      if (disposed || finished) return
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
      })
      dispose()
    } catch {
      if (disposed || finished) return
      finished = true
      options.onStatus({ accountId: options.accountId, status: 'failed' })
      dispose()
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
