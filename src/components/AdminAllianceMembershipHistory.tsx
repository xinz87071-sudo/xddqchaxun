import { useEffect, useState } from 'react'
import { fetchAllianceMembershipHistory } from '../api/endpoints'
import type { AllianceMembershipHistoryPage } from '../api/types'
import { formatDate } from '../utils/format'

const operationLabels = { open: '开通', renew: '续费', reduce: '扣减' }
const durationLabels = { day: '天', week: '周', month: '个月' }

export function AdminAllianceMembershipHistory({ regionId, unionId }: { regionId: number; unionId: string }) {
  const [cursors, setCursors] = useState<Array<number | null>>([null])
  const [result, setResult] = useState<AllianceMembershipHistoryPage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const cursor = cursors[cursors.length - 1]

  useEffect(() => {
    let stale = false
    fetchAllianceMembershipHistory(regionId, unionId, cursor)
      .then(page => { if (!stale) setResult(page) })
      .catch((reason: unknown) => {
        if (stale) return
        const detail = (reason as { response?: { data?: { message?: string } } } | undefined)?.response?.data?.message
        setError(detail || '续费记录加载失败')
      })
    return () => { stale = true }
  }, [regionId, unionId, cursor, retry])

  function move(next: Array<number | null>) {
    setResult(null)
    setError(null)
    setCursors(next)
  }

  const next = result?.nextBeforeId ?? null
  return (
    <section className="admin-membership-history" aria-label="续费记录">
      <h4>续费记录</h4>
      <p className="hint">仅记录本功能上线后的全盟会员变更。</p>
      {error ? (
        <p role="alert" className="error">{error} <button type="button" className="btn btn-ghost" onClick={() => {
          setError(null)
          setRetry(value => value + 1)
        }}>重试</button></p>
      ) : result === null ? (
        <p role="status" className="hint">正在加载续费记录…</p>
      ) : result.rows.length ? (
        <ol>
          {result.rows.map(record => (
            <li key={record.id}>
              <strong>{operationLabels[record.operation]} {record.operation === 'reduce' ? '−' : '+'}{record.duration} {durationLabels[record.unit]}</strong>
              <div>{formatDate(record.occurredAt, true)} · {record.operator}</div>
              <div>原到期：{record.previousExpiresAt ? formatDate(record.previousExpiresAt, true) : '未开通'}</div>
              <div>变更后：{formatDate(record.expiresAt, true)}</div>
            </li>
          ))}
        </ol>
      ) : <p className="hint">暂无续费记录</p>}
      {(cursors.length > 1 || next !== null) && (
        <div className="admin-membership-history-pages" role="group" aria-label="续费记录分页">
          <button type="button" className="btn btn-ghost" disabled={cursors.length <= 1}
            onClick={() => move(cursors.slice(0, -1))}>较新记录</button>
          <button type="button" className="btn btn-ghost" disabled={next === null}
            onClick={() => { if (next !== null) move([...cursors, next]) }}>更早记录</button>
        </div>
      )}
    </section>
  )
}
