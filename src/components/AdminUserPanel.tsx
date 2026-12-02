import { Ban, CheckCircle2, KeyRound, LogOut, RefreshCw, Search, ShieldCheck, Trash2, Unlink, UserRound } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { clearAdminMiniBindingCooldown, deleteAdminUser, fetchAdminUsers, forceLogoutAdminUser, resetAdminUserPassword, setAdminUserDisabled } from '../api/endpoints'
import type { AdminUserListItem, AdminUserListResponse, AdminUserStatusFilter, UserRole } from '../api/types'
import { formatDate, formatNumber } from '../utils/format'

type RoleFilter = 'all' | UserRole

const EMPTY_RESULT: AdminUserListResponse = { rows: [], total: 0, page: 1, pageSize: 20 }

function roleLabel(role: UserRole) {
  if (role === 'admin') return '管理员'
  if (role === 'member') return '会员用户'
  return '普通用户'
}

function requestMessage(reason: unknown, fallback: string) {
  const data = (reason as { response?: { data?: { message?: string } } })?.response?.data
  return data?.message || (reason instanceof Error ? reason.message : fallback)
}

export function AdminUserPanel() {
  const [query, setQuery] = useState('')
  const [appliedQuery, setAppliedQuery] = useState('')
  const [role, setRole] = useState<RoleFilter>('all')
  const [status, setStatus] = useState<AdminUserStatusFilter>('all')
  const [page, setPage] = useState(1)
  const [result, setResult] = useState<AdminUserListResponse>(EMPTY_RESULT)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const passwordResetInFlight = useRef(false)
  const deletionInFlight = useRef(false)
  const listRequest = useRef(0)

  const load = useCallback(async () => {
    const request = ++listRequest.current
    setLoading(true)
    setError('')
    try {
      const next = await fetchAdminUsers({
        search: appliedQuery || undefined,
        role,
        status,
        page,
        pageSize: 20,
      })
      if (request !== listRequest.current) return
      const lastPage = Math.max(1, Math.ceil(next.total / next.pageSize))
      if (page > lastPage) {
        setPage(lastPage)
        return
      }
      setResult(next)
      setSelectedId((current) => (
        current != null && next.rows.some((row) => row.id === current)
          ? current
          : next.rows[0]?.id ?? null
      ))
    } catch (reason) {
      if (request === listRequest.current) setError(requestMessage(reason, '加载账号信息失败'))
    } finally {
      if (request === listRequest.current) setLoading(false)
    }
  }, [appliedQuery, page, role, status])

  const invalidateList = useCallback(() => { listRequest.current++ }, [])
  useEffect(() => {
    void load()
    return invalidateList
  }, [invalidateList, load])

  const selected = useMemo(
    () => result.rows.find((row) => row.id === selectedId) || null,
    [result.rows, selectedId],
  )
  const totalPages = Math.max(1, Math.ceil(result.total / result.pageSize))

  function submitSearch(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const next = query.trim()
    setPage(1)
    if (next !== appliedQuery) setAppliedQuery(next)
    else if (page === 1) void load()
  }

  async function toggleDisabled(user: AdminUserListItem) {
    const nextDisabled = !user.disabled
    if (nextDisabled && !window.confirm(`确定禁用账号“${user.username}”并结束其全部登录会话吗？`)) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const response = await setAdminUserDisabled(user.id, nextDisabled)
      setResult((current) => ({
        ...current,
        rows: current.rows.map((row) => row.id === user.id ? response.user : row),
      }))
      setMessage(nextDisabled
        ? `账号 ${user.username} 已禁用，结束 ${response.revokedSessions} 个会话。`
        : `账号 ${user.username} 已启用。`)
    } catch (reason) {
      setError(requestMessage(reason, nextDisabled ? '禁用账号失败' : '启用账号失败'))
    } finally {
      setBusy(false)
    }
  }

  async function revokeSessions(user: AdminUserListItem) {
    if (!window.confirm(`确定强制账号“${user.username}”退出所有设备吗？`)) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const response = await forceLogoutAdminUser(user.id)
      setResult((current) => ({
        ...current,
        rows: current.rows.map((row) => row.id === user.id
          ? { ...row, activeSessionCount: 0, lastSessionAt: null }
          : row),
      }))
      setMessage(`账号 ${user.username} 已强制下线，结束 ${response.revokedSessions} 个会话。`)
    } catch (reason) {
      setError(requestMessage(reason, '强制下线失败'))
    } finally {
      setBusy(false)
    }
  }

  async function resetPassword(user: AdminUserListItem) {
    if (busy || loading || passwordResetInFlight.current) return
    if (!window.confirm(`账号“${user.username}”的密码将重置为用户名“${user.username}”，该账号将退出登录。确认继续吗？`)) return
    passwordResetInFlight.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const response = await resetAdminUserPassword(user.id)
      setResult((current) => ({
        ...current,
        rows: current.rows.map((row) => row.id === user.id ? response.user : row),
      }))
      setMessage(`账号 ${user.username} 的密码已重置为用户名。`)
    } catch (reason) {
      setError(requestMessage(reason, '重置账号密码失败'))
    } finally {
      passwordResetInFlight.current = false
      setBusy(false)
    }
  }

  async function removeUser(user: AdminUserListItem) {
    if (user.baseRole === 'admin' || busy || loading || deletionInFlight.current) return
    if (!window.confirm(
      `确定删除网站账号“${user.username}”（游戏角色 ID：${user.gameRoleId}）吗？\n\n`
      + '删除后无法恢复。旧账号的登录、小程序绑定和个人会员将失效，角色可按原流程重新注册。'
      + '游戏历史和妖盟会员不受影响。',
    )) return
    deletionInFlight.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await deleteAdminUser(user.id)
      setResult((current) => current.rows.some((row) => row.id === user.id)
        ? { ...current, total: Math.max(0, current.total - 1), rows: current.rows.filter((row) => row.id !== user.id) }
        : current)
      setSelectedId((current) => current === user.id ? null : current)
      setMessage(`账号 ${user.username} 已删除，角色 ${user.gameRoleId} 可重新注册。`)
      await load()
    } catch (reason) {
      setError(requestMessage(reason, '删除账号失败'))
    } finally {
      deletionInFlight.current = false
      setBusy(false)
    }
  }

  async function clearMiniCooldown(user: AdminUserListItem) {
    if (!window.confirm(`确定解除账号“${user.username}”的小程序换绑冷却吗？`)) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const response = await clearAdminMiniBindingCooldown(user.id)
      setResult((current) => ({
        ...current,
        rows: current.rows.map((row) => row.id === user.id ? response.user : row),
      }))
      setMessage(response.cleared
        ? `账号 ${user.username} 的小程序换绑冷却已解除。`
        : `账号 ${user.username} 当前没有生效的小程序换绑冷却。`)
    } catch (reason) {
      setError(requestMessage(reason, '解除小程序换绑冷却失败'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="section admin-user-panel" aria-labelledby="admin-user-panel-title">
      <div className="toolbar admin-user-panel__header">
        <div>
          <h2 id="admin-user-panel-title">账号管理</h2>
          <p className="hint">共 {formatNumber(result.total)} 个匹配账号</p>
        </div>
        <button className="btn btn-ghost btn-sm" type="button" onClick={() => void load()} disabled={busy || loading}>
          <RefreshCw size={15} aria-hidden="true" />
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      <form className="admin-user-filters" onSubmit={submitSearch}>
        <label className="admin-user-search">
          <span className="sr-only">查询账号</span>
          <Search size={17} aria-hidden="true" />
          <input
            value={query}
            disabled={busy}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="用户名、角色名、角色 ID、妖盟"
          />
        </label>
        <label>
          <span className="sr-only">按权限筛选</span>
          <select
            aria-label="按权限筛选"
            value={role}
            disabled={busy}
            onChange={(event) => { setRole(event.target.value as RoleFilter); setPage(1) }}
          >
            <option value="all">全部权限</option>
            <option value="admin">管理员</option>
            <option value="member">会员用户</option>
            <option value="user">普通用户</option>
          </select>
        </label>
        <label>
          <span className="sr-only">按状态筛选</span>
          <select
            aria-label="按状态筛选"
            value={status}
            disabled={busy}
            onChange={(event) => { setStatus(event.target.value as AdminUserStatusFilter); setPage(1) }}
          >
            <option value="all">全部状态</option>
            <option value="active">正常</option>
            <option value="disabled">已禁用</option>
          </select>
        </label>
        <button className="btn" type="submit" disabled={busy || loading}>查询</button>
      </form>

      {message && <p className="hint" role="status">{message}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      <div className="admin-user-layout" aria-busy={loading}>
        <div>
          <div className="table-wrap admin-user-table-wrap">
            <table className="data admin-user-table">
              <thead>
                <tr>
                  <th>账号</th>
                  <th>游戏角色</th>
                  <th>妖盟</th>
                  <th>权限</th>
                  <th>状态</th>
                  <th className="num">会话</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row) => (
                  <tr key={row.id} className={selectedId === row.id ? 'is-selected' : undefined}>
                    <td>
                      <button type="button" className="admin-user-select" onClick={() => setSelectedId(row.id)}>
                        <strong>{row.username}</strong>
                        <small>#{row.id}</small>
                      </button>
                    </td>
                    <td><strong>{row.gameRoleName}</strong><small>{row.gameRoleId}</small></td>
                    <td><strong>{row.allianceName || '—'}</strong><small>{row.regionName || '—'}</small></td>
                    <td><span className={`role-badge role-${row.effectiveRole}`}>{roleLabel(row.effectiveRole)}</span></td>
                    <td><span className={`admin-account-status ${row.disabled ? 'is-disabled' : ''}`}>{row.disabled ? '已禁用' : '正常'}</span></td>
                    <td className="num">{row.activeSessionCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!loading && !result.rows.length && <div className="empty">没有匹配账号</div>}
            {loading && !result.rows.length && <div className="empty">加载中…</div>}
          </div>
          <div className="admin-user-pagination">
            <span>第 {result.page} / {totalPages} 页</span>
            <div>
              <button className="btn btn-ghost btn-sm" type="button" disabled={busy || loading || page <= 1} onClick={() => setPage((value) => value - 1)}>上一页</button>
              <button className="btn btn-ghost btn-sm" type="button" disabled={busy || loading || page >= totalPages} onClick={() => setPage((value) => value + 1)}>下一页</button>
            </div>
          </div>
        </div>

        <aside className="admin-user-detail" aria-label="账号详情">
          {selected ? (
            <>
              <header>
                <span className="admin-user-avatar" aria-hidden="true"><UserRound size={20} /></span>
                <div><strong>{selected.username}</strong><small>{selected.gameRoleName}</small></div>
                <span className={`admin-account-status ${selected.disabled ? 'is-disabled' : ''}`}>
                  {selected.disabled ? '已禁用' : '正常'}
                </span>
              </header>
              <dl>
                <div><dt>账号权限</dt><dd>{roleLabel(selected.effectiveRole)}</dd></div>
                <div><dt>游戏角色 ID</dt><dd>{selected.gameRoleId}</dd></div>
                <div><dt>山头</dt><dd>{selected.regionName || '—'}{selected.regionId ? ` · ${selected.regionId}` : ''}</dd></div>
                <div><dt>妖盟</dt><dd>{selected.allianceName || '—'}{selected.unionId ? ` · ${selected.unionId}` : ''}</dd></div>
                <div><dt>会员状态</dt><dd>{selected.membershipActive ? '有效' : '未开通'}{selected.membershipExpiresAt ? ` · ${formatDate(selected.membershipExpiresAt, true)}` : ''}</dd></div>
                <div><dt>有效会话</dt><dd>{selected.activeSessionCount}</dd></div>
                <div><dt>最近登录</dt><dd>{selected.lastSessionAt ? formatDate(selected.lastSessionAt, true) : '—'}</dd></div>
                <div><dt>注册时间</dt><dd>{formatDate(selected.createdAt, true)}</dd></div>
                <div><dt>资料更新</dt><dd>{formatDate(selected.updatedAt, true)}</dd></div>
                <div><dt>小程序绑定</dt><dd>{selected.miniBound ? `已绑定${selected.miniBoundAt ? ` · ${formatDate(selected.miniBoundAt, true)}` : ''}` : '未绑定'}</dd></div>
                <div><dt>换绑冷却</dt><dd>{selected.miniRebindAvailableAt ? `至 ${formatDate(selected.miniRebindAvailableAt, true)}` : '无'}</dd></div>
              </dl>
              {selected.miniRebindAvailableAt && (
                <button
                  type="button"
                  className="btn btn-ghost admin-user-actions__cooldown"
                  disabled={busy}
                  onClick={() => void clearMiniCooldown(selected)}
                >
                  <Unlink size={16} aria-hidden="true" />解除换绑冷却
                </button>
              )}
              {selected.baseRole === 'admin' ? (
                <p className="admin-user-protected"><ShieldCheck size={16} aria-hidden="true" />管理员账号受保护</p>
              ) : (
                <div className="admin-user-actions">
                  <button
                    type="button"
                    className={selected.disabled ? 'btn' : 'btn btn-danger'}
                    disabled={busy}
                    onClick={() => void toggleDisabled(selected)}
                  >
                    {selected.disabled ? <CheckCircle2 size={16} /> : <Ban size={16} />}
                    {selected.disabled ? '启用账号' : '禁用账号'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={busy || selected.activeSessionCount < 1}
                    onClick={() => void revokeSessions(selected)}
                  >
                    <LogOut size={16} aria-hidden="true" />强制下线
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost admin-user-actions__reset"
                    disabled={busy || loading}
                    onClick={() => void resetPassword(selected)}
                  >
                    <KeyRound size={16} aria-hidden="true" />重置密码
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger admin-user-actions__delete"
                    disabled={busy || loading}
                    onClick={() => void removeUser(selected)}
                  >
                    <Trash2 size={16} aria-hidden="true" />删除账号
                  </button>
                </div>
              )}
            </>
          ) : <div className="empty">选择账号查看详情</div>}
        </aside>
      </div>
    </section>
  )
}
