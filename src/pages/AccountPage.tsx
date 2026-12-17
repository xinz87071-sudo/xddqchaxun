import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  ChartNoAxesCombined, Check, ChevronRight, CircleHelp, Copy, Crown, Forward, Link2, LockKeyhole, LogOut,
  Mountain, RefreshCw, Unlink2, UserRound, X,
} from 'lucide-react'
import { Link } from '../router'
import { SITE_TITLE } from '../brand'
import {
  changePassword, createMiniBindingCode, fetchMiniBindingStatus, fetchPersonalPoints, unbindMiniIdentity,
} from '../api/endpoints'
import { useAuth } from '../auth/AuthContext'
import { hasPremiumAccess, ownGuildPath } from '../auth/access'
import type { MeUser, MiniBindingCode, MiniBindingStatus, PersonalPointsStatus } from '../api/types'
import { AccountAllianceMembershipHistory } from '../components/AccountAllianceMembershipHistory'
import { AccountCommunity } from '../components/AccountCommunity'
import { MembershipDialog } from '../components/MembershipDialog'
import { LogoMark } from '../components/Logo'
import { formatDate } from '../utils/format'
import '../styles/accountPage.css'

function errorText(reason: unknown, fallback: string) {
  return (reason as { response?: { data?: { message?: string } } })?.response?.data?.message || fallback
}

function ShareHome() {
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle')
  const trigger = useRef<HTMLButtonElement>(null)
  const manualLink = useRef<HTMLInputElement>(null)
  function dismiss() {
    setStatus('idle')
    trigger.current?.focus()
  }
  useEffect(() => {
    if (status === 'manual') {
      manualLink.current?.focus()
      manualLink.current?.select()
      return
    }
    if (status !== 'copied') return
    const id = window.setTimeout(() => setStatus('idle'), 2500)
    return () => window.clearTimeout(id)
  }, [status])
  async function share() {
    if (status === 'manual') return dismiss()
    setStatus('idle')
    const url = window.location.origin + '/'
    if (navigator.share) {
      try {
        await navigator.share({ title: SITE_TITLE, url })
        return
      } catch (reason) {
        if (typeof reason === 'object' && reason && 'name' in reason && reason.name === 'AbortError') return
      }
    }
    try {
      await navigator.clipboard.writeText(url)
      setStatus('copied')
    } catch { setStatus('manual') }
  }
  return (
    <div className="account-share">
      <button ref={trigger} className="account-share-trigger" type="button" aria-label="分享问鼎台首页"
        title="分享问鼎台首页" onClick={() => void share()}>
        {status === 'copied' ? <Check size={17} aria-hidden="true" /> : <Forward size={17} aria-hidden="true" />}
        <span role="status">{status === 'copied' ? '已复制' : '分享'}</span>
      </button>
      {status === 'manual' && <div className="account-share-manual"
        onKeyDown={event => { if (event.key === 'Escape') dismiss() }}>
        <label htmlFor="share-home-link">请手动复制首页链接</label>
        <button type="button" className="account-close" aria-label="关闭分享链接" onClick={dismiss}><X size={17} /></button>
        <input ref={manualLink} id="share-home-link" readOnly aria-label="问鼎台首页链接"
          value={window.location.origin + '/'} onClick={event => event.currentTarget.select()} />
      </div>}
    </div>
  )
}

function AccountPoints({ available, premium, cooldown, onBind }: {
  available: boolean; premium: boolean; cooldown: boolean; onBind: () => void
}) {
  const [points, setPoints] = useState<PersonalPointsStatus | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [rules, setRules] = useState(false)

  useEffect(() => {
    if (!available || premium) return
    let current = 0
    function load() {
      const id = ++current
      void fetchPersonalPoints().then(value => {
        if (id !== current) return
        setPoints(value)
        setFailed(!value)
      }).catch(() => { if (id === current) setFailed(true) })
    }
    load()
    window.addEventListener('focus', load)
    return () => { current++; window.removeEventListener('focus', load) }
  }, [available, premium, attempt])

  const unlimited = premium || points?.unlimited
  const rewards = !unlimited && available && points?.adEnabled && !failed
  return (
    <article className="account-points" aria-label="个人积分">
      <div className="account-art">
        <button className="account-points-label" type="button" aria-label="查看个人积分规则"
          aria-expanded={rules} aria-controls="points-rules" onClick={() => setRules(!rules)}>
          个人积分 <CircleHelp size={16} aria-hidden="true" />
        </button>
        {unlimited ? <>
          <strong className="account-points-message">免扣积分</strong>
          <span className="account-caption">当前账号享受不限次访问</span>
        </> : !available ? <>
          <strong className="account-points-message">{cooldown ? '微信换绑冷却中' : '绑定微信，启用积分'}</strong>
          <button className="account-art-action" type="button" onClick={onBind}>
            {cooldown ? '查看可绑定时间' : '去绑定微信'} <ChevronRight size={15} />
          </button>
        </> : failed ? <>
          <strong className="account-points-message" role="alert">积分暂时无法读取</strong>
          <button className="account-art-action" type="button" onClick={() => { setFailed(false); setAttempt(value => value + 1) }}>
            <RefreshCw size={14} />重新加载
          </button>
        </> : points ? <>
          <div className="account-total"><strong className="account-balance">{points.remaining}</strong>今日可用</div>
          <div className="account-caption account-breakdown">
            <span>基础 {points.base}</span><span>已用 {points.spent}</span>
            {points.adClaims > 0 && <span>奖励 +{points.adClaims * points.adReward}</span>}
          </div>
        </> : <span className="account-caption" role="status">正在读取积分…</span>}
      </div>
      <div className="account-rules" id="points-rules" hidden={!rules}>
        <p>与小程序共用积分，北京时间每日 0 点重置。同一内容 5 分钟内重复查看不再扣分，失败或无结果不扣分。</p>
        {rewards && points && <p>
          视频奖励仅限在小程序「我的」领取，完整观看一次视频可得 {points.adReward} 分。
          {points.adClaims >= points.adLimit ? '今日已领完。' : `今日已领 ${points.adClaims} / ${points.adLimit} 次。`}
        </p>}
        {!available && !unlimited && !cooldown && <p>在微信小程序登录此网站账号即可绑定，也可以使用下方「微信绑定」中的一次性绑定码。</p>}
      </div>
    </article>
  )
}

function PasswordForm({ onClose }: { onClose: (saved: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const data = new FormData(form)
    const next = String(data.get('next'))
    if (next !== data.get('confirm')) return setError('两次输入的新密码不一致')
    setBusy(true)
    setError('')
    try {
      await changePassword(String(data.get('current')), next)
      if (form.isConnected) onClose(true)
    } catch (reason) {
      setError(errorText(reason, '修改密码失败'))
      setBusy(false)
    }
  }

  return (
    <form className="account-password account-inset" onSubmit={submit}>
      <label className="field">当前密码<input name="current" type="password" autoComplete="current-password" required /></label>
      <label className="field">新密码<input name="next" type="password" autoComplete="new-password" minLength={8} maxLength={72} placeholder="8–72 位，包含字母和数字" required /></label>
      <label className="field">再次输入新密码<input name="confirm" type="password" autoComplete="new-password" required /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="account-actions">
        <button className="btn btn-ghost" type="button" disabled={busy} onClick={() => onClose(false)}>取消</button>
        <button className="btn" type="submit" disabled={busy}>{busy ? '保存中…' : '保存密码'}</button>
      </div>
    </form>
  )
}

export function AccountPage() {
  const { user, refresh, logout } = useAuth()
  if (!user) return null
  return <AccountProfile key={user.id} user={user} refresh={refresh} logout={logout} />
}

type ProfileSection = 'info' | 'password' | 'binding'
function AccountProfile({ user, refresh, logout }: {
  user: MeUser; refresh: () => Promise<void>; logout: () => Promise<void>
}) {
  const [section, setSection] = useState<ProfileSection | null>(null)
  const [saved, setSaved] = useState(false)
  const [membershipOpen, setMembershipOpen] = useState(false)
  const closeMembership = useCallback(() => setMembershipOpen(false), [])
  const [miniStatus, setMiniStatus] = useState<MiniBindingStatus | null>(null)
  const [miniLoading, setMiniLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [miniCode, setMiniCode] = useState<MiniBindingCode | null>(null)
  const [miniMessage, setMiniMessage] = useState('')
  const [miniError, setMiniError] = useState('')
  const bindingButton = useRef<HTMLButtonElement>(null)
  const passwordButton = useRef<HTMLButtonElement>(null)
  const guildPath = ownGuildPath(user)
  const personalMembership = user.personal_membership
  const premium = hasPremiumAccess(user.role)
  const role = user.role === 'admin' ? '管理员' : user.role === 'member' ? '会员' : '普通用户'
  const cooldown = !!miniStatus?.rebindAvailableAt && new Date(miniStatus.rebindAvailableAt).getTime() > Date.now()

  const [bindingAttempt, setBindingAttempt] = useState(0)
  const reloadBinding = useCallback(() => setBindingAttempt(attempt => attempt + 1), [])
  useEffect(() => {
    let current = true
    setMiniLoading(true)
    setMiniError('')
    void fetchMiniBindingStatus().then(async status => {
      if (!current) return
      setMiniStatus(status)
      if (status.bound || (status.rebindAvailableAt && Date.parse(status.rebindAvailableAt) > Date.now())) {
        setMiniCode(null)
        setMiniMessage('')
      }
      if (status.bound !== !!user.personalPointsAvailable) await refresh()
    }).catch(reason => {
      if (current) setMiniError(errorText(reason, '小程序绑定状态暂不可用'))
    }).finally(() => { if (current) setMiniLoading(false) })
    return () => { current = false }
  }, [bindingAttempt, user.personalPointsAvailable, refresh])

  useEffect(() => {
    if (!miniCode) return
    window.addEventListener('focus', reloadBinding)
    return () => window.removeEventListener('focus', reloadBinding)
  }, [miniCode, reloadBinding])

  function toggle(next: ProfileSection) {
    setSaved(false)
    setSection(section === next ? null : next)
  }

  async function generateMiniCode() {
    setBusy(true)
    setMiniError('')
    setMiniMessage('')
    setMiniCode(null)
    try {
      setMiniCode(await createMiniBindingCode())
    } catch (reason) {
      setMiniError(errorText(reason, '生成绑定码失败'))
    } finally { setBusy(false) }
  }

  async function unbindMini() {
    if (!window.confirm('确定解绑小程序吗？解绑后 1 小时内不能换绑。')) return
    setBusy(true)
    setMiniMessage('')
    setMiniError('')
    try {
      const result = await unbindMiniIdentity()
      setMiniCode(null)
      setMiniStatus({ bound: false, miniBoundAt: null, unboundAt: new Date().toISOString(),
        rebindAvailableAt: result.rebindAvailableAt, siteUsername: null })
      await refresh()
    } catch (reason) {
      setMiniError(errorText(reason, '解绑小程序失败'))
    } finally { setBusy(false) }
  }

  async function copyMiniCode() {
    if (!miniCode) return
    try {
      await navigator.clipboard.writeText(miniCode.code)
      setMiniMessage('绑定码已复制')
    } catch { setMiniMessage('复制失败，请手动复制绑定码') }
  }

  const miniLabel = miniLoading ? '读取中…' : !miniStatus ? '暂不可用' : miniStatus.bound ? '已绑定' : cooldown ? '换绑冷却中' : '未绑定'
  const canUsePoints = !!user.personalPointsAvailable && (miniStatus?.bound ?? true)
  return (
    <section className="account-page" aria-label="个人中心">
      <header className="account-head">
        <LogoMark size={68} />
        <div className="account-identity">
          <div><h1 title={user.role_name || user.username}>{user.role_name || user.username}</h1>
            <span className={'account-tag account-tag--' + user.role}>{role}</span>
          </div>
          <p>{user.role_id ? 'ID ' + user.role_id : user.username}</p>
        </div>
        <ShareHome />
      </header>
      <AccountPoints key={String(canUsePoints)} available={canUsePoints} premium={premium} cooldown={cooldown} onBind={() => {
        setSaved(false)
        setSection('binding')
        bindingButton.current?.focus()
      }} />

      <div className="account-grid">
        <article className="account-sheet" aria-label="绑定妖盟">
          <div className="account-guild">
            <Mountain aria-hidden="true" />
            <div>
              <h2><span className="sr-only">绑定妖盟：</span>{guildPath !== '/me'
                ? <Link to={guildPath}>{user.alliance_name || '我的妖盟'}</Link> : user.alliance_name || '未绑定妖盟'}</h2>
              <p>{user.region_name || '未选择山头'}</p>
            </div>
            {guildPath !== '/me' && (premium || canUsePoints) &&
              <Link className="account-trend" to="/guild/trends"><ChartNoAxesCombined size={16} aria-hidden="true" />本盟趋势</Link>}
          </div>
          <button type="button" className="account-row" aria-haspopup="dialog" onClick={() => setMembershipOpen(true)}>
            <Crown className="account-crown" aria-hidden="true" />
            <span>查看会员权益</span>
            <span className={user.flagship_active || personalMembership?.active ? 'account-value account-gold' : 'account-value'}>
              {user.flagship_active ? '妖盟会员' : personalMembership?.active ? '个人会员' : '妖盟未开通'}
            </span>
            <ChevronRight aria-hidden="true" />
          </button>
          {(user.flagship_expires_at || personalMembership?.active) && <div className="account-expiry">
            {user.flagship_expires_at && <div>妖盟{user.flagship_active ? '到期' : '已到期'} · {formatDate(user.flagship_expires_at, true)}</div>}
            {personalMembership?.active && <div>个人到期 · {formatDate(personalMembership.expires_at, true)}</div>}
          </div>}
          <AccountAllianceMembershipHistory />
        </article>

        <article className="account-sheet account-settings" aria-label="账号管理">
          <button type="button" className="account-row" aria-expanded={section === 'info'} aria-controls="account-info" onClick={() => toggle('info')}>
            <UserRound aria-hidden="true" />账号信息<span className="account-value" title={user.username}>{user.username}</span><ChevronRight aria-hidden="true" />
          </button>
          <div id="account-info" className="account-inset" hidden={section !== 'info'}>
            <dl>
              <dt>用户名</dt><dd>{user.username}</dd>
              <dt>角色名</dt><dd>{user.role_name || '—'}</dd>
              <dt>角色 ID</dt><dd>{user.role_id || '—'}</dd>
              <dt>权限</dt><dd>{role}</dd>
              <dt>山头</dt><dd>{user.region_name || '—'}</dd>
              <dt>妖盟</dt><dd>{user.alliance_name || '—'}</dd>
              <dt>会员状态</dt><dd>{user.flagship_active ? '有效' : '未开通'}</dd>
              <dt>到期时间</dt><dd>{user.flagship_expires_at ? formatDate(user.flagship_expires_at, true) : '—'}</dd>
              {personalMembership && <>
                <dt>个人会员状态</dt><dd>{personalMembership.active ? '有效' : '已到期'}</dd>
                <dt>个人会员到期</dt><dd>{formatDate(personalMembership.expires_at, true)}</dd>
                <dt>个人会员绑定妖盟</dt><dd>{personalMembership.alliance_name || '—'}</dd>
              </>}
            </dl>
            <button type="button" className="account-exit" onClick={() => void logout()}>
              <LogOut size={16} aria-hidden="true" />退出登录
            </button>
          </div>
          <button type="button" className="account-row" ref={passwordButton} aria-expanded={section === 'password'}
            aria-controls="account-password" onClick={() => toggle('password')}>
            <LockKeyhole aria-hidden="true" />修改密码
            {saved && <span role="status" className="account-value account-green">密码已更新</span>}<ChevronRight aria-hidden="true" />
          </button>
          <div id="account-password" hidden={section !== 'password'}>
            {section === 'password' && <PasswordForm onClose={done => {
              setSaved(done)
              setSection(null)
              passwordButton.current?.focus()
            }} />}
          </div>
          <button className="account-row" type="button" ref={bindingButton} aria-expanded={section === 'binding'}
            aria-controls="account-binding" onClick={() => toggle('binding')}>
            <Link2 aria-hidden="true" />微信绑定
            <span className={'account-value' + (miniStatus?.bound ? ' account-green' : '')}>{miniLabel}</span><ChevronRight aria-hidden="true" />
          </button>
          <div className="account-mini-binding account-inset" id="account-binding" hidden={section !== 'binding'}>
            {miniLoading ? <p role="status">正在读取小程序绑定状态…</p> : miniStatus?.bound ? <>
              <dl>
                <dt>绑定时间</dt><dd>{miniStatus.miniBoundAt ? formatDate(miniStatus.miniBoundAt, true) : '—'}</dd>
                <dt>换绑冷却</dt><dd>解除绑定后 1 小时</dd>
              </dl>
              <p>网站或小程序均可解除绑定。</p>
              <button type="button" className="account-unbind" disabled={busy} onClick={() => void unbindMini()}>
                <Unlink2 size={15} aria-hidden="true" />{busy ? '处理中…' : '解绑小程序'}
              </button>
            </> : cooldown ? <p>换绑冷却中，{formatDate(miniStatus?.rebindAvailableAt || '', true)} 后可重新绑定。</p>
              : miniStatus && <>
                <p>在微信小程序中登录此账号即可自动绑定，也可以生成一次性绑定码。</p>
                {!miniCode && <button className="btn btn-sm" type="button" disabled={busy} onClick={() => void generateMiniCode()}>
                  <Link2 size={15} aria-hidden="true" />{busy ? '生成中…' : '生成绑定码'}
                </button>}
              </>}
            {miniCode && !miniLoading && <div className="account-mini-binding__code-wrap">
              <strong className="account-mini-binding__code" aria-label="小程序绑定码">{miniCode.code}</strong>
              <button className="btn btn-ghost btn-sm" type="button" aria-label="复制绑定码" onClick={() => void copyMiniCode()}><Copy size={15} />复制</button>
              <p>绑定码只显示一次，绑定码有效期至 {formatDate(miniCode.expiresAt, true)}。</p>
              <button className="account-text-action" type="button" disabled={busy} onClick={() => void generateMiniCode()}>重新生成</button>
            </div>}
            {miniMessage && <p role="status">{miniMessage}</p>}
            {miniError && <p className="error" role="alert">{miniError}</p>}
            {!miniLoading && !miniStatus?.bound && <button className="account-text-action" type="button" disabled={busy}
              onClick={reloadBinding}><RefreshCw size={14} />刷新绑定状态</button>}
          </div>
          <AccountCommunity />
        </article>
      </div>
      {membershipOpen && <MembershipDialog active={user.flagship_active} onClose={closeMembership} />}
    </section>
  )
}
