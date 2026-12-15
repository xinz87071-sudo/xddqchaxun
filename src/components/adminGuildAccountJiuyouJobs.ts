import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchJiuyouCaptureJob, startCrossAccountJiuyouGroupCapture } from '../localData/client'
import type { SafeCrossAccount } from '../localData/types'
import { loginTaskTarget } from './adminLoginTaskTarget'
import {
  createJiuyouGroupAccountJobPoller,
  requestCurrentJsonJiuyouGroupCapture,
  type JiuyouGroupAccountJobStatus,
} from './adminGuildAccountJiuyou'

export interface JiuyouGroupAccountJobState extends Omit<JiuyouGroupAccountJobStatus, 'status'> {
  status: JiuyouGroupAccountJobStatus['status'] | 'starting'
  jobId?: string
  targetKey: string
  queryError?: string
}

const isActive = (state?: JiuyouGroupAccountJobState) =>
  state?.status === 'starting' || state?.status === 'queued' || state?.status === 'running'

/** Keep account reservations and pollers above the filtered card list. Never repeat a capture POST. */
export function useAccountJiuyouGroupJobs(onFinished: () => Promise<void>) {
  const [states, setStates] = useState<Record<string, JiuyouGroupAccountJobState>>({})
  const current = useRef<Record<string, JiuyouGroupAccountJobState>>({})
  const pollers = useRef(new Map<string, ReturnType<typeof createJiuyouGroupAccountJobPoller>>())
  const mounted = useRef(true)
  const finished = useRef(onFinished)
  useEffect(() => { finished.current = onFinished }, [onFinished])
  useEffect(() => {
    mounted.current = true
    const pending = pollers.current
    return () => {
      mounted.current = false
      for (const poller of pending.values()) poller.dispose()
      pending.clear()
    }
  }, [])

  const update = useCallback((accountId: string, state?: JiuyouGroupAccountJobState) => {
    const next = { ...current.current }
    if (state) next[accountId] = state
    else delete next[accountId]
    current.current = next
    if (mounted.current) setStates(next)
  }, [])
  const isBusy = useCallback((accountId: string) => isActive(current.current[accountId]), [])

  const start = useCallback(async (account: SafeCrossAccount, options: {
    busy: boolean
    confirmStart: (message: string) => boolean
    onConfirmed?: () => void
  }) => {
    if (!mounted.current) return
    const targetKey = loginTaskTarget(account).key
    let reserved = false
    try {
      const result = await requestCurrentJsonJiuyouGroupCapture(account, {
        busy: options.busy || isBusy(account.id),
        confirmStart: options.confirmStart,
        startRequest: startCrossAccountJiuyouGroupCapture,
        onConfirmed: () => {
          // Reserve before POST or a React render, so same-tick clicks share the same guard.
          reserved = true
          update(account.id, { accountId: account.id, targetKey, status: 'starting' })
          options.onConfirmed?.()
        },
      })
      if (!result || !mounted.current) return
      if (!result.jobId) throw new Error('服务端未返回九幽采集任务编号')
      const jobId = result.jobId
      update(account.id, { accountId: account.id, targetKey, jobId, status: 'queued' })
      const stillCurrent = () => mounted.current && current.current[account.id]?.jobId === jobId
      const poller = createJiuyouGroupAccountJobPoller({
        accountId: account.id,
        jobId,
        fetchJob: fetchJiuyouCaptureJob,
        onStatus: (jobStatus) => {
          if (!stillCurrent()) return
          update(account.id, { ...jobStatus, targetKey, jobId })
          if (jobStatus.status === 'queued' || jobStatus.status === 'running') return
          pollers.current.delete(account.id)
          // Reload failures must not turn a completed capture into a failed job.
          void finished.current().catch(() => {})
        },
        onQueryError: (message) => {
          if (!stillCurrent()) return
          update(account.id, { ...current.current[account.id], queryError: message })
        },
      })
      pollers.current.set(account.id, poller)
      void poller.start()
    } catch (reason) {
      if (reserved && mounted.current) update(account.id)
      throw reason
    }
  }, [isBusy, update])

  function stateFor(account: SafeCrossAccount) {
    const state = states[account.id]
    return state?.targetKey === loginTaskTarget(account).key ? state : undefined
  }
  return { stateFor, start, isBusy }
}
