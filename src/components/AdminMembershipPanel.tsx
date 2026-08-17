import { useEffect, useState, type FormEvent } from 'react'
import { fetchAllianceMemberships, renewAllianceMembership } from '../api/endpoints'
import type { AllianceMembershipRow } from '../api/types'
import { PowerText } from './PowerText'
import { formatDate } from '../utils/format'

export function AdminMembershipPanel() {
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<AllianceMembershipRow[]>([])
  const [selected, setSelected] = useState<AllianceMembershipRow | null>(null)
  const [days, setDays] = useState(30)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function load(search = query) {
    setLoading(true)
    setError(null)
    try {
      setRows(await fetchAllianceMemberships(search.trim()))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '加载会员妖盟失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load('') }, [])

  async function search(event: FormEvent) {
    event.preventDefault()
    await load()
  }

  async function renew(kind: 'week' | 'month' | 'custom-days') {
    if (!selected) return
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const result = await renewAllianceMembership({
        regionId: selected.regionId,
        unionId: selected.unionId,
        kind,
        ...(kind === 'custom-days' ? { days } : {}),
      })
      const updated = { ...selected, active: true, expiresAt: result.expiresAt }
      setSelected(updated)
      setRows((current) => current.map((row) => (
        row.regionId === updated.regionId && row.unionId === updated.unionId ? updated : row
      )))
      setMessage(`${selected.allianceName} 已续费至 ${formatDate(result.expiresAt, true)}`)
    } catch (reason) {
      const data = (reason as { response?: { data?: { message?: string } } })?.response?.data
      setError(data?.message || (reason instanceof Error ? reason.message : '续费失败'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="section admin-membership">
      <div className="toolbar">
        <div>
          <h2>妖盟会员管理</h2>
          <p className="hint">会员资格按妖盟生效，盟内已验证账号自动继承。</p>
        </div>
        <form className="admin-membership-search" onSubmit={search}>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="妖盟、山头或 union_id" />
          <button className="btn btn-ghost" type="submit" disabled={loading}>{loading ? '查询中…' : '查询'}</button>
        </form>
      </div>
      {error && <p className="error">{error}</p>}
      {message && <p className="hint">{message}</p>}
      <div className="admin-membership-layout">
        <div className="admin-alliance-list" role="listbox" aria-label="选择续费妖盟">
          {rows.map((row) => {
            const active = selected?.regionId === row.regionId && selected.unionId === row.unionId
            return (
              <button
                key={`${row.regionId}-${row.unionId}`}
                type="button"
                className={active ? 'selected' : ''}
                onClick={() => setSelected(row)}
                role="option"
                aria-selected={active}
              >
                <span>
                  <strong>{row.allianceName}</strong>
                  <small>{row.regionName} · #{row.unionId}</small>
                </span>
                <span className="admin-alliance-meta">
                  <PowerText value={row.totalPower} />
                  <em className={row.active ? 'membership-active' : ''}>
                    {row.active && row.expiresAt ? `至 ${formatDate(row.expiresAt)}` : '未开通'}
                  </em>
                </span>
              </button>
            )
          })}
          {!rows.length && !loading && <div className="empty">没有匹配的妖盟</div>}
        </div>
        <aside className="admin-renew-card">
          {selected ? (
            <>
              <span className="muted">当前选择</span>
              <h3>{selected.allianceName}</h3>
              <p>{selected.regionName}</p>
              <p>当前到期：{selected.expiresAt ? formatDate(selected.expiresAt, true) : '未开通'}</p>
              <div className="admin-renew-actions">
                <button className="btn btn-ghost" type="button" disabled={busy} onClick={() => void renew('week')}>续一周</button>
                <button className="btn" type="button" disabled={busy} onClick={() => void renew('month')}>续一个月</button>
                <label>
                  <span>自定义天数</span>
                  <input type="number" min={1} max={3650} value={days} onChange={(event) => setDays(Number(event.target.value))} />
                </label>
                <button className="btn" type="button" disabled={busy || days < 1 || days > 3650} onClick={() => void renew('custom-days')}>按天续费</button>
              </div>
            </>
          ) : <div className="empty">从左侧选择妖盟</div>}
        </aside>
      </div>
    </section>
  )
}
