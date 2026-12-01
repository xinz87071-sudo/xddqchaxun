import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import type { SupremeDailyRecalculationState } from '../../shared/supremeDailyRecalculation'
import { fetchSupremeDailyRecalculation, startSupremeDailyRecalculation } from '../localData/client'

const POLL_MS = 5_000
const shanghaiTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit',
})

export function AdminSupremeDailyRecalculation() {
  const [state, setState] = useState<SupremeDailyRecalculationState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const submission = useRef<AbortController | null>(null)
  const statusId = useId()
  const running = state?.enabled === true && state.status === 'running'

  useEffect(() => {
    const controller = new AbortController()
    void fetchSupremeDailyRecalculation(controller.signal)
      .then((result) => { if (!controller.signal.aborted) setState(result) })
      .catch(() => { if (!controller.signal.aborted) setError('无法读取至尊线重算状态，请刷新页面后重试。') })
    return () => {
      controller.abort()
      submission.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (!running) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const result = await fetchSupremeDailyRecalculation(controller.signal)
        if (controller.signal.aborted) return
        setState(result)
        setError(null)
        if (!result.enabled || result.status !== 'running') return
      } catch {
        if (controller.signal.aborted) return
        setError('暂时无法读取重算进度，正在重新连接。')
      }
      timer = setTimeout(poll, POLL_MS)
    }
    timer = setTimeout(poll, POLL_MS)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [running])

  async function start() {
    if (!state?.enabled || running || submission.current) return
    const request = new AbortController()
    submission.current = request
    setSubmitting(true)
    setError(null)
    try {
      const result = await startSupremeDailyRecalculation(request.signal)
      if (!request.signal.aborted) setState(result)
    } catch {
      if (!request.signal.aborted) setError('无法确认重算请求是否已提交，请稍后重试。')
    } finally {
      submission.current = null
      if (!request.signal.aborted) setSubmitting(false)
    }
  }

  let statusText: ReactNode
  if (submitting) statusText = '正在提交重算请求…'
  else if (!state) statusText = '正在读取重算状态…'
  else if (!state.enabled) statusText = '未启用每日发布模式，无法手动重算。'
  else if (running) statusText = '正在计算今日至尊线，发布前继续显示原有结果。'
  else if (state.status === 'failed') statusText = '重算失败，原有结果未更改。'
  else if (state.status === 'complete') {
    const finishedAt = state.finishedAt
    statusText = <>重算完成{finishedAt && Number.isFinite(Date.parse(finishedAt)) && (
      <> · {state.day} <time dateTime={finishedAt}>{shanghaiTime.format(new Date(finishedAt))}</time>（北京时间）</>
    )}</>
  } else statusText = '补采入库后可更新今日与下月预测，不会启动采集。'

  const failed = !submitting && (error !== null || state?.status === 'failed')
  return (
    <div className="arm-recalculation">
      <button
        className="arm-action arm-action--refresh"
        type="button"
        disabled={!state?.enabled || running || submitting}
        aria-describedby={statusId}
        onClick={() => void start()}
      >
        <RefreshCw size={15} aria-hidden="true" className={running || submitting ? 'arm-spinning' : undefined} />
        重新计算今日至尊线
      </button>
      <p id={statusId} className={`arm-recalculation-status${failed ? ' is-error' : ''}`} role={failed ? 'alert' : 'status'}>
        {error ?? statusText}
      </p>
    </div>
  )
}
