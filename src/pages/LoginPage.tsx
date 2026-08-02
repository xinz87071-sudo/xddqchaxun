import { useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { SITE_NAME, SITE_SLOGAN } from '../brand'
import { LogoMark } from '../components/Logo'

export function LoginPage() {
  const { user, login } = useAuth()
  const nav = useNavigate()
  const loc = useLocation()
  const from = (loc.state as { from?: string } | null)?.from || '/'

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (user) return <Navigate to={from} replace />

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      await login(username.trim(), password)
      nav(from, { replace: true })
    } catch (err: unknown) {
      const msg =
        // axios
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        (err as Error)?.message ||
        '登录失败'
      const map: Record<string, string> = {
        invalid_credentials: '账号或密码错误',
        account_disabled: '账号已禁用',
      }
      setError(map[msg] || msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-wrap">
      <div className="login-card">
        <div className="login-brand">
          <LogoMark size={48} />
          <div>
            <h1 style={{ margin: 0 }}>{SITE_NAME}</h1>
            <p className="muted" style={{ margin: '0.2rem 0 0', fontSize: '0.85rem' }}>
              {SITE_SLOGAN}
            </p>
          </div>
        </div>
        <p className="page-sub" style={{ marginBottom: '1.25rem' }}>
          登录后查看完整榜单与妖盟数据
        </p>
        <form className="form" onSubmit={onSubmit}>
          <div className="field">
            <label htmlFor="username">用户名</label>
            <input
              id="username"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="password">密码</label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          {error && <div className="error">{error}</div>}
          <button className="btn hero-search-btn" type="submit" disabled={busy}>
            {busy ? '登台中…' : '登台问鼎'}
          </button>
        </form>
        <p className="auth-switch">还没有账号？ <Link to="/register">验证游戏角色并注册</Link></p>
      </div>
    </div>
  )
}
