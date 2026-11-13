import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchCollectionJob, refreshLoginMaterialCrossAccount } from '../localData/client'
import { loginServerCandidates } from '../localData/loginGateway'

type Selection = { serverId: number; selectionJobId: string }
export interface AccountJsonRefreshState {
  status: 'starting' | 'running' | 'success' | 'failed' | 'needs_selection'
  jobId?: string
  message: string
  candidates?: number[]
  chosen?: string
  captchaMode?: 'auto' | 'manual'
}

function runningMessage(mode: 'auto' | 'manual' | undefined, message?: string) {
  const text = message || '正在重新获取登录 JSON…'
  return mode === 'manual' ? `${text} 如要求验证码，请在“待处理的游戏验证码”面板手动完成；完成登录后才会保存 JSON。` : text
}

/** Own jobs above the filtered card list; never retry a login POST automatically. */
export function useAccountJsonRefreshJobs(onFinished: () => Promise<void>) {
  const [states, setStates] = useState<Record<string, AccountJsonRefreshState>>({})
  const current = useRef<Record<string, AccountJsonRefreshState>>({})
  const mounted = useRef(true)
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const finished = useRef(onFinished)
  useEffect(() => { finished.current = onFinished }, [onFinished])
  useEffect(() => {
    mounted.current = true
    const pending = timers.current
    return () => {
      mounted.current = false
      for (const timer of pending.values()) clearTimeout(timer)
      pending.clear()
    }
  }, [])

  const update = useCallback((accountId: string, next: AccountJsonRefreshState) => {
    current.current = { ...current.current, [accountId]: {
      ...next, captchaMode: next.captchaMode ?? current.current[accountId]?.captchaMode ?? 'auto',
    } }
    if (mounted.current) setStates(current.current)
  }, [])
  const isBusy = useCallback((accountId: string) => {
    const status = current.current[accountId]?.status
    return status === 'starting' || status === 'running'
  }, [])

  const poll = useCallback(async function pollJob(accountId: string, jobId: string) {
    if (!mounted.current || current.current[accountId]?.jobId !== jobId) return
    timers.current.delete(accountId)
    const stillCurrent = () => mounted.current && current.current[accountId]?.jobId === jobId
    const again = () => {
      if (stillCurrent()) timers.current.set(accountId, setTimeout(() => { void pollJob(accountId, jobId) }, 2000))
    }
    try {
      const job = await fetchCollectionJob(jobId)
      if (!stillCurrent()) return
      if ((job.id && job.id !== jobId) || (job.accountId && job.accountId !== accountId)) {
        throw new Error('任务返回的账号或编号不匹配')
      }
      if (job.status === 'running') {
        update(accountId, { status: 'running', jobId,
          message: runningMessage(current.current[accountId]?.captchaMode, job.message) })
        again()
        return
      }
      const candidates = job.errorCode === 'server_selection_required' ? loginServerCandidates(job.serverCandidates) : []
      update(accountId, {
        status: job.status === 'success' ? 'success' : candidates.length ? 'needs_selection' : 'failed',
        jobId, candidates, chosen: '',
        message: job.status === 'success' ? '登录 JSON 已重新获取；游戏 WSS 尚未验证' : job.message || '登录 JSON 获取失败，请查看分阶段诊断',
      })
      // A list refresh failure must not turn a completed login into a failed login.
      void finished.current().catch(() => {})
    } catch (reason) {
      if (!stillCurrent()) return
      update(accountId, { status: 'running', jobId,
        message: `进度读取暂时失败，将继续查询（不会重新登录）：${reason instanceof Error ? reason.message : '网络异常'}` })
      again()
    }
  }, [update])

  const start = useCallback(async (accountId: string, selection?: Selection, captchaMode?: 'auto' | 'manual') => {
    // Reserve synchronously, before the POST resolves or React renders disabled buttons.
    if (isBusy(accountId)) return
    if (selection) {
      const previous = current.current[accountId]
      if (previous?.status !== 'needs_selection' || previous.jobId !== selection.selectionJobId
        || !previous.candidates?.includes(selection.serverId)) return
    }
    const mode = captchaMode ?? (selection ? current.current[accountId]?.captchaMode : 'auto') ?? 'auto'
    update(accountId, { status: 'starting', captchaMode: mode,
      message: runningMessage(mode, '正在启动登录 JSON 获取…') })
    try {
      const result = mode === 'manual'
        ? await refreshLoginMaterialCrossAccount(accountId, selection, { captchaMode: 'manual' })
        : await refreshLoginMaterialCrossAccount(accountId, selection)
      if (!mounted.current) return
      if (!result.jobId) throw new Error('服务端未返回登录任务编号')
      update(accountId, { status: 'running', jobId: result.jobId, message: runningMessage(mode) })
      void poll(accountId, result.jobId)
    } catch (reason) {
      if (mounted.current) update(accountId, { status: 'failed',
        message: reason instanceof Error ? reason.message : '启动登录 JSON 获取失败' })
    }
  }, [isBusy, poll, update])

  const choose = useCallback((accountId: string, chosen: string) => {
    const previous = current.current[accountId]
    if (previous?.status === 'needs_selection') update(accountId, { ...previous, chosen })
  }, [update])
  return { states, start, choose, isBusy }
}
