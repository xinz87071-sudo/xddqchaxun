import { useEffect, useRef, useState, type FormEvent } from 'react'
import { fetchAdminPersonalMembership, fetchAdminUsers, renewAdminPersonalMembership } from '../api/endpoints'
import type { AdminUserListItem, AdminUserListResponse } from '../api/types'
import { formatDate } from '../utils/format'

type Details = Awaited<ReturnType<typeof fetchAdminPersonalMembership>>
type RenewalKind = Parameters<typeof renewAdminPersonalMembership>[1]['kind']
const PAGE_SIZE = 20

function guildKey(guild: { regionId: number; unionId: string } | null) {
  return guild ? `${guild.regionId}:${guild.unionId}` : ''
}

function requestMessage(reason: unknown, fallback: string) {
  const data = (reason as { response?: { data?: { message?: string } } })?.response?.data
  return data?.message || (reason instanceof Error ? reason.message : fallback)
}

export function AdminPersonalMembershipPanel() {
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState({ query: '', page: 1 })
  const [result, setResult] = useState<AdminUserListResponse>({ rows: [], total: 0, page: 1, pageSize: PAGE_SIZE })
  const [searchLoading, setSearchLoading] = useState(true)
  const [searchError, setSearchError] = useState('')
  const [account, setAccount] = useState<AdminUserListItem | null>(null)
  const [details, setDetails] = useState<Details | null>(null)
  const [selectedGuild, setSelectedGuild] = useState('')
  const [detailsLoading, setDetailsLoading] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [days, setDays] = useState(30)
  const [renewing, setRenewing] = useState(false)
  const renewalInFlight = useRef(false)
  const selectionRevision = useRef(0)
  const visibleUsers = result.rows.filter((user) => user.baseRole !== 'admin' && !user.disabled)
  const guild = details?.candidates.find((item) => guildKey(item) === selectedGuild)
  const pages = Math.max(1, Math.ceil(result.total / result.pageSize))
  const validDays = Number.isInteger(days) && days >= 1 && days <= 3650

  useEffect(() => {
    let stale = false
    fetchAdminUsers({ search: search.query || undefined, status: 'active', baseRole: 'user', page: search.page, pageSize: PAGE_SIZE })
      .then((rows) => { if (!stale) setResult(rows) })
      .catch((reason: unknown) => { if (!stale) setSearchError(requestMessage(reason, '个人会员账号查询失败')) })
      .finally(() => { if (!stale) setSearchLoading(false) })
    return () => { stale = true }
  }, [search])

  useEffect(() => () => { selectionRevision.current += 1 }, [])

  function queryPage(queryValue: string, page: number) {
    if (searchLoading || renewalInFlight.current) return
    selectionRevision.current += 1
    setSearchLoading(true)
    setSearchError('')
    setResult({ rows: [], total: 0, page, pageSize: PAGE_SIZE })
    setAccount(null)
    setDetails(null)
    setSelectedGuild('')
    setDetailsLoading(false)
    setError('')
    setMessage('')
    setSearch({ query: queryValue, page })
  }

  function submitSearch(event: FormEvent) {
    event.preventDefault()
    queryPage(query.trim(), 1)
  }

  async function selectAccount(user: AdminUserListItem) {
    if (renewalInFlight.current) return
    const selection = ++selectionRevision.current
    setAccount(user)
    setDetails(null)
    setSelectedGuild('')
    setDetailsLoading(true)
    setError('')
    setMessage('')
    try {
      const next = await fetchAdminPersonalMembership(user.id)
      if (selectionRevision.current !== selection) return
      setDetails(next)
      setSelectedGuild(guildKey(next.defaultGuild))
    } catch (reason) {
      if (selectionRevision.current === selection) setError(requestMessage(reason, '无法读取该账号的妖盟记录'))
    } finally {
      if (selectionRevision.current === selection) setDetailsLoading(false)
    }
  }

  async function renew(kind: RenewalKind) {
    if (!account || !guild || renewalInFlight.current || (kind === 'custom-days' && !validDays)) return
    const selection = selectionRevision.current
    renewalInFlight.current = true
    setRenewing(true)
    setError('')
    setMessage('')
    try {
      const next = await renewAdminPersonalMembership(account.id, {
        kind,
        ...(kind === 'custom-days' ? { days } : {}),
        guild: { regionId: guild.regionId, unionId: guild.unionId },
      })
      if (selectionRevision.current !== selection) return
      setDetails(next)
      setSelectedGuild(guildKey(next.membership ?? next.defaultGuild))
      setMessage(next.membership
        ? `${account.username} 的个人会员已续费至 ${formatDate(next.membership.expiresAt, true)}`
        : '个人会员已更新')
    } catch (reason) {
      if (selectionRevision.current === selection) setError(requestMessage(reason, '个人会员续费失败'))
    } finally {
      renewalInFlight.current = false
      if (selectionRevision.current === selection) setRenewing(false)
    }
  }

  return (
    <section className="section admin-membership" data-membership-panel="personal">
      <div className="toolbar">
        <div>
          <h2>个人会员管理</h2>
          <p className="hint">只对所选网站账号生效，不给整个妖盟开通。绑定后享有普通在盟会员的同等权限。</p>
        </div>
        <form className="admin-membership-search" onSubmit={submitSearch}>
          <input value={query} onChange={(event) => setQuery(event.target.value)} maxLength={100}
            aria-label="搜索个人会员账号" placeholder="网站用户名、角色名或角色 ID" />
          <button className="btn btn-ghost" type="submit" disabled={searchLoading || renewing}>
            {searchLoading ? '查询中…' : '查询'}
          </button>
        </form>
      </div>
      {searchError && <p className="error" role="alert">{searchError}</p>}
      <div className="admin-membership-layout">
        <div>
          <div className="admin-alliance-list" aria-label="选择个人会员账号" role="group">
            {visibleUsers.map((user) => (
              <button key={user.id} type="button" disabled={renewing} aria-pressed={account?.id === user.id}
                className={account?.id === user.id ? 'selected' : ''} onClick={() => void selectAccount(user)}>
                <span>
                  <strong>{user.username}</strong>
                  <small>{user.gameRoleName} · #{user.gameRoleId}</small>
                </span>
              </button>
            ))}
            {!visibleUsers.length && !searchLoading && !searchError && <div className="empty">没有匹配的可续费账号</div>}
          </div>
          {pages > 1 && (
            <div className="toolbar" aria-label="个人账号搜索分页">
              <button className="btn btn-ghost" type="button" disabled={searchLoading || renewing || result.page <= 1}
                onClick={() => queryPage(search.query, result.page - 1)}>上一页</button>
              <span className="hint">{result.page} / {pages}</span>
              <button className="btn btn-ghost" type="button" disabled={searchLoading || renewing || result.page >= pages}
                onClick={() => queryPage(search.query, result.page + 1)}>下一页</button>
            </div>
          )}
        </div>
        <aside className="admin-renew-card">
          {account ? (
            <>
              <span className="muted">续费账号</span>
              <h3>{account.username}</h3>
              <p>{account.gameRoleName} · #{account.gameRoleId}</p>
              {detailsLoading && <p className="hint" aria-busy="true">正在读取妖盟记录…</p>}
              {error && <p className="error" role="alert">{error}</p>}
              {message && <p className="hint" role="status">{message}</p>}
              {details && (
                <>
                  <p>个人会员：{details.membership
                    ? `${details.membership.active ? '有效至' : '已到期于'} ${formatDate(details.membership.expiresAt, true)}`
                    : '未开通'}</p>
                  {details.membership && <p>已绑定：{details.membership.allianceName} · {details.membership.regionName}</p>}
                  <label className="field">
                    <span>本次绑定妖盟</span>
                    <select value={selectedGuild} onChange={(event) => setSelectedGuild(event.target.value)}
                      disabled={renewing || !details.candidates.length}>
                      <option value="" disabled>请选择绑定妖盟</option>
                      {details.candidates.map((item) => (
                        <option key={guildKey(item)} value={guildKey(item)}>
                          {item.allianceName || `妖盟 #${item.unionId}`} · {item.regionName || `跨服 #${item.regionId}`}（{item.current ? '当前在盟' : '曾经在盟'}）
                        </option>
                      ))}
                    </select>
                  </label>
                  {!details.candidates.length
                    ? <p className="hint">暂无可核对的在盟或退盟记录，不能为该账号续费。</p>
                    : !guild && <p className="hint">未能自动确定绑定妖盟，请确认后选择。</p>}
                  <div className="admin-renew-actions">
                    <button className="btn btn-ghost" type="button" disabled={renewing || !guild}
                      onClick={() => void renew('week')}>续一周</button>
                    <button className="btn" type="button" disabled={renewing || !guild}
                      onClick={() => void renew('month')}>续一个月</button>
                    <label>
                      <span>自定义天数</span>
                      <input type="number" min={1} max={3650} step={1} disabled={renewing || !guild}
                        value={days} onChange={(event) => setDays(Number(event.target.value))} />
                    </label>
                    <button className="btn" type="button" disabled={renewing || !guild || !validDays}
                      onClick={() => void renew('custom-days')}>{renewing ? '续费中…' : '按天续费'}</button>
                  </div>
                </>
              )}
            </>
          ) : <div className="empty">从左侧选择网站账号</div>}
        </aside>
      </div>
    </section>
  )
}
