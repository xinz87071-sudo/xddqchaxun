import { isAxiosError } from 'axios'
import { ChevronRight, History } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { fetchUserAllianceMembershipHistory } from '../api/endpoints'
import type { UserAllianceMembershipHistoryPage } from '../api/types'
import { formatDate } from '../utils/format'

const operationLabels = { open: '开通', renew: '续费', reduce: '扣减' }
const durationLabels = { day: '天', week: '周', month: '个月' }

type HistoryState =
  | { status: 'loading' }
  | { status: 'ready'; page: UserAllianceMembershipHistoryPage }
  | { status: 'no-alliance' | 'error'; message: string }

function HistoryContent({ id }: { id: string }) {
  const [state, setState] = useState<HistoryState>({ status: 'loading' })
  const [cursors, setCursors] = useState<Array<number | null>>([null])
  const [retry, setRetry] = useState(0)
  const cursor = cursors[cursors.length - 1]

  useEffect(() => {
    const request = new AbortController()
    fetchUserAllianceMembershipHistory(cursor, request.signal)
      .then((page) => {
        if (!request.signal.aborted) setState({ status: 'ready', page })
      })
      .catch((reason: unknown) => {
        if (request.signal.aborted) return
        const response = isAxiosError<{ error?: string; message?: string }>(reason) ? reason.response : undefined
        if (cursor !== null && response?.status === 400 && response.data?.error === 'invalid_history_cursor') {
          setCursors([null])
          return
        }
        if (response?.status === 404 && response.data?.error === 'current_alliance_not_found') {
          setState({ status: 'no-alliance', message: response.data.message || '暂无法确认你当前所在的妖盟。' })
          return
        }
        setState({ status: 'error', message: response?.data?.message || '续费记录加载失败，请稍后重试。' })
      })
    return () => request.abort()
  }, [cursor, retry])

  const page = state.status === 'ready' ? state.page : null
  const next = page?.nextBeforeId ?? null

  function move(nextCursors: Array<number | null>) {
    setState({ status: 'loading' })
    setCursors(nextCursors)
  }

  return (
    <section id={id} className="account-membership-history" aria-label="妖盟会员续费记录">
      <h3>妖盟会员续费记录</h3>
      <p className="hint">仅记录功能上线后的全盟会员变更，不含个人会员。</p>
      {state.status === 'loading' && <p className="hint" role="status">正在加载续费记录…</p>}
      {state.status === 'no-alliance' && <p className="hint" role="status">{state.message}</p>}
      {state.status === 'error' && (
        <div>
          <p className="error" role="alert">{state.message}</p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
            setState({ status: 'loading' })
            setRetry(value => value + 1)
          }}>重试</button>
        </div>
      )}
      {page && (
        <>
          <p className="hint">当前妖盟：<strong>{page.allianceName}</strong></p>
          {page.rows.length > 0 ? (
            <ol>
              {page.rows.map(record => (
                <li key={record.id}>
                  <strong>{operationLabels[record.operation]} {record.operation === 'reduce' ? '−' : '+'}{record.duration} {durationLabels[record.unit]}</strong>
                  <div>操作时间：{formatDate(record.occurredAt, true)}</div>
                  <div>原到期：{record.previousExpiresAt ? formatDate(record.previousExpiresAt, true) : '未开通'}</div>
                  <div>变更后到期：{formatDate(record.expiresAt, true)}</div>
                </li>
              ))}
            </ol>
          ) : <p className="hint">暂无续费记录</p>}
        </>
      )}
      {(state.status === 'ready' || state.status === 'error') && (cursors.length > 1 || next !== null) && (
        <div className="account-membership-history__pages" role="group" aria-label="续费记录分页">
          <button type="button" className="btn btn-ghost btn-sm" disabled={cursors.length <= 1}
            onClick={() => move(cursors.slice(0, -1))}>较新记录</button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={next === null}
            onClick={() => { if (next !== null) move([...cursors, next]) }}>更早记录</button>
        </div>
      )}
    </section>
  )
}

export function AccountAllianceMembershipHistory() {
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="account-row account-membership-history__toggle"
        aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        <History aria-hidden="true" />
        {open ? '收起妖盟续费记录' : '查看妖盟续费记录'}
        <ChevronRight aria-hidden="true" />
      </button>
      {open && <HistoryContent id={id} />}
    </>
  )
}
