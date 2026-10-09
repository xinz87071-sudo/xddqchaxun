import type { JiuyouCaptureJob, SafeCrossAccount } from '../localData/types'

export interface JiuyouGroupAccountJobStatus {
  accountId: string
  status: 'queued' | 'running' | 'success' | 'failed'
  groupCount?: number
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
  if (!options.confirmStart(`仅使用“${name}”当前已有 JSON 采集九幽分组，只采分组、不采战力、不发布。继续吗？`)) return null
  options.onConfirmed?.()
  return options.startRequest(account.id)
}

export function createJiuyouGroupAccountJobPoller(options: {
  accountId: string
  jobId: string
  fetchJob: (jobId: string) => Promise<Pick<JiuyouCaptureJob, 'status' | 'groupCount'>>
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
      options.onStatus({
        accountId: options.accountId,
        status: job.status === 'success' || job.status === 'duplicate' ? 'success' : 'failed',
        groupCount: job.groupCount,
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
