import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate } from '../router'
import {
  fetchRegistrationAlliances,
  fetchRegistrationRegions,
  verifyRegistrationMember,
} from '../api/endpoints'
import type { RegistrationAlliance, RegistrationRegion } from '../api/types'
import { useAuth } from '../auth/AuthContext'
import { LogoMark } from '../components/Logo'
import { RegistrationDiscoveryDialog } from '../components/RegistrationDiscoveryDialog'

export function RegisterPage() {
  const { user, register } = useAuth()
  const navigate = useNavigate()
  const [step, setStep] = useState(1)
  const [query, setQuery] = useState('')
  const [regions, setRegions] = useState<RegistrationRegion[]>([])
  const [alliances, setAlliances] = useState<RegistrationAlliance[]>([])
  const [region, setRegion] = useState<RegistrationRegion | null>(null)
  const [alliance, setAlliance] = useState<RegistrationAlliance | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [gameRoleId, setGameRoleId] = useState('')
  const [gameRoleName, setGameRoleName] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [discoveryOpen, setDiscoveryOpen] = useState(false)

  async function reloadRegistrationCatalog() {
    setLoading(true)
    setError(null)
    try {
      setRegions(await fetchRegistrationRegions())
      setRegion(null)
      setAlliance(null)
      setAlliances([])
      setQuery('')
      setStep(1)
      setDiscoveryOpen(false)
    } catch {
      setError('山头数据刷新失败，请稍后重试')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let active = true
    setLoading(true)
    void fetchRegistrationRegions().then((rows) => {
      if (active) setRegions(rows)
    }).catch(() => {
      if (active) setError('山头数据加载失败')
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!region) return
    let active = true
    setLoading(true)
    void fetchRegistrationAlliances(region.id).then((rows) => {
      if (active) setAlliances(rows)
    }).catch(() => {
      if (active) setError('妖盟数据加载失败')
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [region])

  const filteredRegions = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase()
    return keyword
      ? regions.filter((row) => `${row.name} ${row.id}`.toLocaleLowerCase().includes(keyword))
      : regions
  }, [query, regions])
  const filteredAlliances = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase()
    return keyword
      ? alliances.filter((row) => `${row.allianceName} ${row.unionId}`.toLocaleLowerCase().includes(keyword))
      : alliances
  }, [alliances, query])

  if (user) return <Navigate to="/me" replace />

  function chooseRegion(row: RegistrationRegion) {
    setRegion(row)
    setAlliance(null)
    setQuery('')
    setError(null)
    setStep(2)
  }

  function chooseAlliance(row: RegistrationAlliance) {
    setAlliance(row)
    setQuery('')
    setError(null)
    setStep(3)
  }

  async function verifyRole(event: FormEvent) {
    event.preventDefault()
    if (!region || !alliance) return
    setBusy(true)
    setError(null)
    try {
      await verifyRegistrationMember({
        gameRoleId,
        gameRoleName,
        regionId: region.id,
        unionId: alliance.unionId,
      })
      setStep(4)
    } catch (reason) {
      const data = (reason as { response?: { data?: { message?: string; error?: string } } })?.response?.data
      setError(data?.message || data?.error || (reason instanceof Error ? reason.message : '角色验证失败'))
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!region || !alliance) return
    if (password !== confirmPassword) {
      setError('两次输入的密码不一致')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await register({ username, password, gameRoleId, gameRoleName, regionId: region.id, unionId: alliance.unionId })
      navigate('/me', { replace: true })
    } catch (reason) {
      const data = (reason as { response?: { data?: { message?: string; error?: string } } })?.response?.data
      setError(data?.message || data?.error || (reason instanceof Error ? reason.message : '注册失败'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="auth-flow">
      <header className="auth-flow__header">
        <LogoMark size={42} />
        <div>
          <h1>成员注册</h1>
          <p>使用当前妖盟内的真实角色完成绑定</p>
        </div>
      </header>
      <div className="auth-steps" aria-label={`注册步骤 ${step}/4`}>
        {[1, 2, 3, 4].map((value) => <span key={value} className={value <= step ? 'active' : ''} />)}
      </div>
      <div className="auth-card register-card">
        {step < 3 && (
          <label className="auth-search">
            <span className="sr-only">搜索</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={step === 1 ? '搜索山头或跨服编号…' : '搜索妖盟名或 union_id…'}
              autoFocus
            />
          </label>
        )}
        {step === 1 && (
          <>
            <div className="auth-choice-list" aria-label="选择山头">
              {filteredRegions.map((row) => (
                <button key={row.id} type="button" onClick={() => chooseRegion(row)}>
                  <strong>{row.name}</strong>
                  <span>{row.allianceCount} 个可注册妖盟</span>
                </button>
              ))}
            </div>
            <button className="auth-missing-action" type="button" onClick={() => setDiscoveryOpen(true)}>
              <span aria-hidden="true">＋</span>
              <span><strong>未找到自己的山头？</strong><small>输入妖盟 ID 自动定位并添加</small></span>
            </button>
          </>
        )}
        {step === 2 && (
          <>
            <div className="auth-selection-bar">
              <span>{region?.name}</span>
              <button type="button" onClick={() => { setStep(1); setQuery(''); setError(null) }}>更换山头</button>
            </div>
            <div className="auth-choice-list" aria-label="选择妖盟">
              {filteredAlliances.map((row) => (
                <button key={row.unionId} type="button" onClick={() => chooseAlliance(row)}>
                  <span><strong>{row.allianceName}</strong><small>#{row.unionId}</small></span>
                  <span>选择</span>
                </button>
              ))}
            </div>
            <button className="auth-missing-action" type="button" onClick={() => setDiscoveryOpen(true)}>
              <span aria-hidden="true">＋</span>
              <span><strong>未找到自己的妖盟？</strong><small>输入妖盟 ID 自动抓取并添加</small></span>
            </button>
          </>
        )}
        {step === 3 && (
          <form className="form register-form" onSubmit={verifyRole}>
            <div className="auth-bound-alliance">
              <span>{region?.name}</span>
              <strong>{alliance?.allianceName}</strong>
              <button type="button" onClick={() => { setStep(2); setError(null) }}>重新选择</button>
            </div>
            <div className="form-grid">
              <label className="field"><span>游戏角色 ID</span><input inputMode="numeric" value={gameRoleId} onChange={(e) => setGameRoleId(e.target.value.replace(/\D/g, ''))} required /></label>
              <label className="field"><span>游戏角色名称</span><input value={gameRoleName} onChange={(e) => setGameRoleName(e.target.value)} required /></label>
            </div>
            <p className="hint">角色 ID、名称与所选妖盟必须和最新成员数据完全一致。</p>
            <button className="btn" type="submit" disabled={busy}>{busy ? '正在验证…' : '验证角色并继续'}</button>
          </form>
        )}
        {step === 4 && (
          <form className="form register-form" onSubmit={submit}>
            <div className="auth-bound-alliance auth-verified-role">
              <span>{region?.name} · {alliance?.allianceName}</span>
              <strong>{gameRoleName} · #{gameRoleId}</strong>
              <button type="button" onClick={() => { setStep(3); setError(null) }}>修改角色</button>
            </div>
            <div className="form-grid">
              <label className="field field-span"><span>用户名</span><input autoComplete="username" minLength={1} maxLength={24} value={username} onChange={(e) => setUsername(e.target.value)} required /></label>
              <label className="field"><span>密码</span><input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
              <label className="field"><span>确认密码</span><input type="password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required /></label>
            </div>
            <p className="hint">用户名可使用 1-24 位汉字、字母、数字或下划线；密码至少 8 位并包含字母和数字。</p>
            <button className="btn" type="submit" disabled={busy}>{busy ? '正在注册…' : '创建账号'}</button>
          </form>
        )}
        {loading && <div className="auth-loading">加载中…</div>}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <p className="auth-switch">已有账号？ <Link to="/login">返回登录</Link></p>
      {discoveryOpen && (
        <RegistrationDiscoveryDialog
          onClose={() => setDiscoveryOpen(false)}
          onRestart={reloadRegistrationCatalog}
        />
      )}
    </section>
  )
}
