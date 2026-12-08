import { useEffect, useState, type FormEvent } from 'react'
import { fetchAllianceMemberships, reduceAllianceMembership, renewAllianceMembership } from '../api/endpoints'
import { Minus } from 'lucide-react'
import type { AllianceMembershipRow } from '../api/types'
import { PowerText } from './PowerText'
import { formatDate } from '../utils/format'
import { AdminPersonalMembershipPanel } from './AdminPersonalMembershipPanel'
import { AdminAllianceMembershipHistory } from './AdminAllianceMembershipHistory'
import { AdminAllianceMembershipBulkRenewal } from './AdminAllianceMembershipBulkRenewal'

export function AdminMembershipPanel() {
  const [mode, setMode] = useState<'alliance' | 'personal'>('alliance')
  const [personalOpened, setPersonalOpened] = useState(false)

  return (
    <div>
      <div className="tabs" role="group" aria-label="会员管理类型">
        <button className={`tab${mode === 'alliance' ? ' active' : ''}`} type="button"
          aria-pressed={mode === 'alliance'} onClick={() => setMode('alliance')}>妖盟会员</button>
        <button className={`tab${mode === 'personal' ? ' active' : ''}`} type="button"
          aria-pressed={mode === 'personal'} onClick={() => {
            setPersonalOpened(true)
            setMode('personal')
          }}>个人会员</button>
      </div>
      <div hidden={mode !== 'alliance'}><AdminAllianceMembershipPanel /></div>
      {personalOpened && <div hidden={mode !== 'personal'}><AdminPersonalMembershipPanel /></div>}
    </div>
  )
}

function AdminAllianceMembershipPanel() {
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<AllianceMembershipRow[]>([])
  const [selected, setSelected] = useState<AllianceMembershipRow | null>(null)
  const [days, setDays] = useState(30)
  const [loading, setLoading] = useState(false)
  const [singleBusy, setBusy] = useState(false)
  const [batchBusy, setBatchBusy] = useState(false)
  const busy = singleBusy || batchBusy
  const [historyRevision, setHistoryRevision] = useState(0)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const validDays = Number.isInteger(days) && days >= 1 && days <= 3650

  async function load(search = query) {
    setLoading(true)
    setError(null)
    try {
      const nextRows = await fetchAllianceMemberships(search.trim())
      setRows(nextRows)
      setSelected(current => current ? nextRows.find(row => row.regionId === current.regionId && row.unionId === current.unionId) || null : null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '加载会员妖盟失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load('') }, [])

  async function search(event: FormEvent) {
    event.preventDefault()
    if (busy || loading) return
    await load()
  }

  async function renew(kind: 'week' | 'month' | 'custom-days' | 'reduce-days') {
    if (!selected || busy || ((kind === 'custom-days' || kind === 'reduce-days') && !validDays)) return
    const reducing = kind === 'reduce-days'
    if (reducing) {
      if (!selected.expiresAt || !Number.isFinite(Date.parse(selected.expiresAt))) return
      const target = new Date(Date.parse(selected.expiresAt) - days * 86400000).toISOString()
      if (!window.confirm(`确认扣减“${selected.allianceName}” ${days} 天会员时长？\n当前到期：${formatDate(selected.expiresAt, true)}\n调整后到期：${formatDate(target, true)}${Date.parse(target) <= Date.now() ? '\n调整后会员将立即失效。' : ''}`)) return
    }
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const result = reducing ? await reduceAllianceMembership({
        regionId: selected.regionId,
        unionId: selected.unionId,
        days,
        expectedExpiresAt: selected.expiresAt!,
      }) : await renewAllianceMembership({
        regionId: selected.regionId,
        unionId: selected.unionId,
        kind,
        ...(kind === 'custom-days' ? { days } : {}),
      })
      const updated = { ...selected, active: Date.parse(result.expiresAt) > Date.now(), expiresAt: result.expiresAt }
      setSelected(updated)
      setHistoryRevision(current => current + 1)
      setRows((current) => current.map((row) => (
        row.regionId === updated.regionId && row.unionId === updated.unionId ? updated : row
      )))
      setMessage(`${selected.allianceName} ${reducing ? `已扣减 ${days} 天，到期时间：` : '已续费至 '}${formatDate(result.expiresAt, true)}${updated.active ? '' : '（已到期）'}`)
    } catch (reason) {
      const data = (reason as { response?: { data?: { message?: string } } })?.response?.data
      setError(data?.message || (reason instanceof Error ? reason.message : '调整会员时长失败'))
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
          <input value={query} disabled={busy} onChange={(event) => setQuery(event.target.value)} placeholder="妖盟、山头或 union_id" />
          <button className="btn btn-ghost" type="submit" disabled={loading || busy}>{loading ? '查询中…' : '查询'}</button>
        </form>
      </div>
      <AdminAllianceMembershipBulkRenewal
        disabled={loading || singleBusy}
        onPendingChange={setBatchBusy}
        onApplied={async () => {
          setMessage(null)
          await load()
          setHistoryRevision(current => current + 1)
        }}
      />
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
                disabled={busy}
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
                    {row.expiresAt ? `${row.active ? '至' : '已到期'} ${formatDate(row.expiresAt)}` : '未开通'}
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
                  <input type="number" min={1} max={3650} step={1} disabled={busy} value={days} onChange={(event) => setDays(Number(event.target.value))} />
                </label>
                <button className="btn" type="button" disabled={busy || !validDays} onClick={() => void renew('custom-days')}>按天续费</button>
                <button className="btn btn-ghost" type="button" disabled={busy || !validDays || !selected.expiresAt} onClick={() => void renew('reduce-days')}><Minus size={16} aria-hidden="true" />扣减天数</button>
              </div>
              <AdminAllianceMembershipHistory
                key={`${selected.regionId}:${selected.unionId}:${historyRevision}`}
                regionId={selected.regionId}
                unionId={selected.unionId}
              />
            </>
          ) : <div className="empty">从左侧选择妖盟</div>}
        </aside>
      </div>
    </section>
  )
}
