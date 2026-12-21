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
  progress?: number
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
  progress?: number
  accounts?: JiuyouGroupAccountRecoveryFields[]
}

/** Keep a rendered progress bar inside 0..100 and drop non-numeric poll noise. */
export function normalizeJiuyouCaptureProgress(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.min(100, Math.max(0, Math.round(value)))
}

export async function requestCurrentJsonJiuyouGroupCapture(
  account: Pick<SafeCrossAccount, 'id' | 'label' | 'crossServerName' | 'canUseExistingLoginJson'>,
  options: {
    busy: boolean
    startRequest: (accountId: string) => Promise<{ ok: true; jobId: string; status: 'queued' }>
    onConfirmed?: () => void
  },
) {
  if (account.canUseExistingLoginJson !== true || options.busy) return null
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
        const progress = normalizeJiuyouCaptureProgress(job.progress)
        options.onStatus({
          accountId: options.accountId,
          status: job.status,
          ...(progress != null ? { progress } : {}),
        })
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
