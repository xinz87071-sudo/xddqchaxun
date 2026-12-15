import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchCollectionJob, refreshLoginMaterialCrossAccount } from '../localData/client'
import { loginServerCandidates, reportedLoginProvider } from '../localData/loginGateway'
import type { CollectionJob, JiuyouScheduleAccount, SafeCrossAccount } from '../localData/types'
import { loginTaskTarget, matchesLoginTask, type LoginTaskTarget } from './adminLoginTaskTarget'

type Account = SafeCrossAccount | JiuyouScheduleAccount

type Selection = { serverId: number; selectionJobId: string }
export interface AccountJsonRefreshState {
  target: LoginTaskTarget
  selectedServerId?: number
  configuredMethod?: 'legacy' | 'ni'
  verificationFailed?: boolean
  loginProvider?: CollectionJob['loginProvider']
  sessionResumed?: boolean
  status: 'starting' | 'running' | 'success' | 'failed' | 'needs_selection' | 'unverified'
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
export function useAccountJsonRefreshJobs(onFinished: (target: LoginTaskTarget) => Promise<void>) {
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
    current.current = { ...current.current, [accountId]: next }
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
      const previous = current.current[accountId]
      if (!matchesLoginTask(job, jobId, previous.target, previous.selectedServerId)) {
        update(accountId, { status: 'unverified', jobId, target: previous.target,
          message: '任务信息与当前账号或角色不符，已停止显示该任务的结果。' })
        return
      }
      const loginProvider = reportedLoginProvider(job.loginProvider) ?? previous.loginProvider
      const sessionResumed = loginProvider === 'ni'
        ? (typeof job.sessionResumed === 'boolean' ? job.sessionResumed : previous.sessionResumed)
        : undefined
      if (job.status === 'running') {
        update(accountId, { ...previous, loginProvider, sessionResumed,
          message: runningMessage(previous.captchaMode, job.message) })
        again()
        return
      }
      const candidates = job.errorCode === 'server_selection_required' ? loginServerCandidates(job.serverCandidates) : []
      update(accountId, {
        ...previous, loginProvider, sessionResumed,
        verificationFailed: job.status === 'failed' && (
          job.loginDiagnostics?.lastFailure?.phase === 'captcha' || job.errorCode === 'captcha_failed'
        ),
        status: job.status === 'success' ? 'success' : candidates.length ? 'needs_selection' : 'failed',
        jobId, candidates, chosen: '',
        message: job.status === 'success' ? '登录 JSON 已重新获取；游戏 WSS 尚未验证' : job.message || '登录 JSON 获取失败，请查看分阶段诊断',
      })
      // A list refresh failure must not turn a completed login into a failed login.
      void finished.current(previous.target).catch(() => {})
    } catch (reason) {
      if (!stillCurrent()) return
      update(accountId, { ...current.current[accountId],
        message: `进度读取暂时失败，将继续查询（不会重新登录）：${reason instanceof Error ? reason.message : '网络异常'}` })
      again()
    }
  }, [update])

  const start = useCallback(async (account: Account, selection?: Selection, captchaMode?: 'auto' | 'manual') => {
    const target = loginTaskTarget(account)
    const { accountId } = target
    // Reserve synchronously, before the POST resolves or React renders disabled buttons.
    if (isBusy(accountId)) return
    if (selection) {
      const previous = current.current[accountId]
      if (previous?.status !== 'needs_selection' || previous.target.key !== target.key || previous.jobId !== selection.selectionJobId
        || !previous.candidates?.includes(selection.serverId)) return
    }
    const mode = captchaMode ?? (selection ? current.current[accountId]?.captchaMode : 'auto') ?? 'auto'
    // New task, new receipt: never carry a previous provider, choice or result across jobs.
    const configuredMethod = 'loginMethod' in account ? account.loginMethod : undefined
    const startState = { target, selectedServerId: selection?.serverId, captchaMode: mode, configuredMethod }
    update(accountId, { ...startState, status: 'starting', message: runningMessage(mode, '正在启动登录 JSON 获取…') })
    try {
      const result = mode === 'manual'
        ? await refreshLoginMaterialCrossAccount(accountId, selection, { captchaMode: 'manual' })
        : await refreshLoginMaterialCrossAccount(accountId, selection)
      if (!mounted.current) return
      if (!result.jobId) throw new Error('服务端未返回登录任务编号')
      update(accountId, { ...startState, status: 'running', jobId: result.jobId, message: runningMessage(mode) })
      void poll(accountId, result.jobId)
    } catch (reason) {
      if (mounted.current) update(accountId, { ...startState, status: 'failed',
        message: reason instanceof Error ? reason.message : '启动登录 JSON 获取失败' })
    }
  }, [isBusy, poll, update])

  const choose = useCallback((accountId: string, chosen: string) => {
    const previous = current.current[accountId]
    if (previous?.status === 'needs_selection') update(accountId, { ...previous, chosen })
  }, [update])
  function stateFor(account: Account) {
    const target = loginTaskTarget(account)
    const state = states[target.accountId]
    return state?.target?.key === target.key ? state : undefined
  }
  return { stateFor, start, choose, isBusy }
}
