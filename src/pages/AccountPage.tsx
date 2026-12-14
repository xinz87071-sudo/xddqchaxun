import { useEffect, useState, type FormEvent } from 'react'
import { Copy, Link2, Unlink2 } from 'lucide-react'
import { Link } from '../router'
import {
  changePassword,
  createMiniBindingCode,
  fetchMiniBindingStatus,
  fetchPersonalPoints,
  unbindMiniIdentity,
} from '../api/endpoints'
import { useAuth } from '../auth/AuthContext'
import type { MiniBindingStatus, PersonalPointsStatus } from '../api/types'
import { AccountAllianceMembershipHistory } from '../components/AccountAllianceMembershipHistory'
import { formatDate } from '../utils/format'

export function AccountPage() {
  const { user, logout, refresh } = useAuth()
  const [points, setPoints] = useState<PersonalPointsStatus | null>(null)
  const [pointsError, setPointsError] = useState(false)
  useEffect(() => {
    setPoints(null)
    setPointsError(false)
    if (!user?.personalPointsAvailable) return
    let active = true
    function load() {
      void fetchPersonalPoints().then(value => { if (active) { setPoints(value); setPointsError(false) } })
        .catch(() => { if (active) setPointsError(true) })
    }
    load()
    window.addEventListener('focus', load)
    return () => { active = false; window.removeEventListener('focus', load) }
  }, [user?.id, user?.personalPointsAvailable])
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [miniStatus, setMiniStatus] = useState<MiniBindingStatus | null>(null)
  const [miniLoading, setMiniLoading] = useState(true)
  const [miniActionLoading, setMiniActionLoading] = useState(false)
  const [miniCode, setMiniCode] = useState<string | null>(null)
  const [miniCodeExpiresAt, setMiniCodeExpiresAt] = useState<string | null>(null)
  const [miniMessage, setMiniMessage] = useState<string | null>(null)
  const [miniError, setMiniError] = useState<string | null>(null)

  useEffect(() => {
    if (!user) {
      setMiniLoading(false)
      return
    }
    let active = true
    setMiniLoading(true)
    fetchMiniBindingStatus()
      .then((status) => {
        if (active) setMiniStatus(status)
      })
      .catch((reason) => {
        if (!active) return
        const data = (reason as { response?: { data?: { message?: string } } })?.response?.data
        setMiniError(data?.message || '小程序绑定状态暂不可用')
      })
      .finally(() => {
        if (active) setMiniLoading(false)
      })
    return () => {
      active = false
    }
  }, [user])

  if (!user) return null

  const guildPath = user.region_id && user.union_id
    ? `/guild/cross/${user.region_id}/${user.union_id}`
    : null
  const personalMembership = user.personal_membership

  async function submit(event: FormEvent) {
    event.preventDefault()
    setMessage(null)
    setError(null)
    try {
      await changePassword(currentPassword, newPassword)
      setCurrentPassword('')
      setNewPassword('')
      setMessage('密码已更新')
    } catch (reason) {
      const data = (reason as { response?: { data?: { message?: string } } })?.response?.data
      setError(data?.message || '修改密码失败')
    }
  }

  async function generateMiniCode() {
    setMiniActionLoading(true)
    setMiniMessage(null)
    setMiniError(null)
    setMiniCode(null)
    setMiniCodeExpiresAt(null)
    try {
      const result = await createMiniBindingCode()
      setMiniCode(result.code)
      setMiniCodeExpiresAt(result.expiresAt)
      setMiniMessage('绑定码已生成，请在小程序中输入')
      const status = await fetchMiniBindingStatus()
      setMiniStatus(status)
    } catch (reason) {
      const data = (reason as { response?: { data?: { message?: string } } })?.response?.data
      setMiniError(data?.message || '生成绑定码失败')
    } finally {
      setMiniActionLoading(false)
    }
  }

  async function unbindMini() {
    if (!window.confirm('确定解绑小程序吗？解绑后 1 小时内不能换绑。')) return
    setMiniActionLoading(true)
    setMiniMessage(null)
    setMiniError(null)
    try {
      const result = await unbindMiniIdentity()
      setMiniCode(null)
      setMiniCodeExpiresAt(null)
      setMiniStatus({
        bound: false,
        miniBoundAt: null,
        unboundAt: new Date().toISOString(),
        rebindAvailableAt: result.rebindAvailableAt,
        siteUsername: null,
      })
      setMiniMessage('小程序已解绑，1 小时后可换绑')
      setPoints(null)
      await refresh()
    } catch (reason) {
      const data = (reason as { response?: { data?: { message?: string } } })?.response?.data
      setMiniError(data?.message || '解绑小程序失败')
    } finally {
      setMiniActionLoading(false)
    }
  }

  async function copyMiniCode() {
    if (!miniCode || !navigator.clipboard) return
    await navigator.clipboard.writeText(miniCode)
    setMiniMessage('绑定码已复制')
  }

  const miniCooldownActive = Boolean(
    miniStatus?.rebindAvailableAt && new Date(miniStatus.rebindAvailableAt).getTime() > Date.now(),
  )

  return (
    <section className="account-page">
      <h1 className="page-title">个人中心</h1>
      <div className="account-grid">
        <article className="card account-panel">
          <h2>账号信息</h2>
          <dl>
            <dt>用户名</dt><dd>{user.username}</dd>
            <dt>角色名</dt><dd>{user.role_name}</dd>
            <dt>角色 ID</dt><dd className="num">{user.role_id}</dd>
            <dt>权限</dt><dd><span className={`role-badge role-${user.role}`}>{user.role === 'admin' ? '管理员' : user.role === 'member' ? '会员' : '普通用户'}</span></dd>
          </dl>
        </article>
        <article className="card account-panel">
          <h2>绑定妖盟</h2>
          <dl>
            <dt>山头</dt><dd>{user.region_name || '—'}</dd>
            <dt>妖盟</dt><dd>{guildPath ? <Link to={guildPath}>{user.alliance_name}</Link> : user.alliance_name}</dd>
            <dt>会员状态</dt><dd>{user.flagship_active ? '有效' : '未开通'}</dd>
            <dt>到期时间</dt><dd>{user.flagship_expires_at ? formatDate(user.flagship_expires_at, true) : '—'}</dd>
            {personalMembership && (
              <>
                <dt>个人会员状态</dt><dd>{personalMembership.active ? '有效' : '已到期'}</dd>
                <dt>个人会员到期</dt><dd>{formatDate(personalMembership.expires_at, true)}</dd>
                <dt>个人会员绑定妖盟</dt><dd>{personalMembership.alliance_name || '—'}</dd>
              </>
            )}
          </dl>
          <AccountAllianceMembershipHistory key={user.id} />
        </article>
      </div>
      <article className="card account-panel account-mini-binding">
        <h2>个人积分</h2>
        {pointsError ? <p className="error">积分暂时无法读取，请刷新页面。</p>
          : points?.unlimited || user.role === 'member' || user.role === 'admin' ? <p className="hint">会员访问免扣积分。</p>
          : points ? <>
            <dl>
              <dt>今日剩余</dt><dd className="num">{points.remaining} 分</dd>
              <dt>基础额度</dt><dd>{points.base} 分</dd>
              {points.adEnabled && <><dt>视频奖励</dt><dd>{points.adClaims} / {points.adLimit} 次</dd></>}
            </dl>
            <p className="hint">与小程序共用积分，北京时间每日 0 点重置。同一内容 5 分钟内重复查看不再扣分。</p>
            {points.adEnabled && points.adClaims < points.adLimit && <p className="hint">在小程序「我的」完整观看一次视频可得 {points.adReward} 分。</p>}
          </> : <p className="hint">{user.personalPointsAvailable ? '正在读取积分…' : '在小程序登录并绑定此账号后，就能在网页使用积分。'}</p>}
      </article>
      <article className="card account-panel account-mini-binding">
        <div className="account-mini-binding__heading">
          <div>
            <h2>微信小程序</h2>
            <p className="account-mini-binding__summary">微信登录后默认游客访问，网站或小程序均可解除绑定。</p>
          </div>
          <Link2 aria-hidden="true" size={20} strokeWidth={1.8} />
        </div>
        {miniLoading ? (
          <p className="hint" aria-busy="true">正在读取小程序绑定状态…</p>
        ) : miniStatus?.bound ? (
          <div className="account-mini-binding__state account-mini-binding__state--bound">
            <p><span className="status-dot status-dot--success" />当前已绑定一个小程序</p>
            <button className="btn btn-danger" type="button" disabled={miniActionLoading} onClick={() => void unbindMini()}>
              <Unlink2 aria-hidden="true" size={16} />
              {miniActionLoading ? '处理中…' : '解绑小程序'}
            </button>
          </div>
        ) : miniCooldownActive ? (
          <div className="account-mini-binding__state">
            <p className="hint">本次解绑后的冷却期至 {formatDate(miniStatus?.rebindAvailableAt || '', true)}，期间不能换绑。</p>
          </div>
        ) : (
          <div className="account-mini-binding__state">
            <p className="hint">当前未绑定小程序，可以生成一次性绑定码。</p>
            <button className="btn" type="button" disabled={miniActionLoading} onClick={() => void generateMiniCode()}>
              <Link2 aria-hidden="true" size={16} />
              {miniActionLoading ? '生成中…' : '生成绑定码'}
            </button>
          </div>
        )}
        {miniCode && (
          <div className="account-mini-binding__code-wrap">
            <div className="account-mini-binding__code" aria-label="小程序绑定码">{miniCode}</div>
            <button className="btn btn-compact" type="button" onClick={() => void copyMiniCode()} title="复制绑定码">
              <Copy aria-hidden="true" size={15} />
              复制
            </button>
            <p className="hint">绑定码只显示一次，绑定码有效期：{miniCodeExpiresAt ? formatDate(miniCodeExpiresAt, true) : '请尽快使用'}。</p>
          </div>
        )}
        {miniMessage && <p className="hint">{miniMessage}</p>}
        {miniError && <p className="error">{miniError}</p>}
      </article>
      <article className="card account-password">
        <h2>修改密码</h2>
        <form className="form form-inline" onSubmit={submit}>
          <label className="field"><span>当前密码</span><input type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required /></label>
          <label className="field"><span>新密码</span><input type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required /></label>
          <button className="btn" type="submit">保存密码</button>
        </form>
        {message && <p className="hint">{message}</p>}
        {error && <p className="error">{error}</p>}
      </article>
      <button className="btn btn-danger" type="button" onClick={() => void logout()}>退出登录</button>
    </section>
  )
}
