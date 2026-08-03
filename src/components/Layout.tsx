import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Crown } from 'lucide-react'
import { NavLink, useLocation } from '../router'
import { useAuth } from '../auth/AuthContext'
import { hasPremiumAccess } from '../auth/access'
import { useTheme } from '../hooks/useTheme'
import { useSiteActivity } from '../hooks/useSiteActivity'
import { BrandLockup } from './Logo'
import { MembershipDialog } from './MembershipDialog'
import { getMainClassName } from './layoutClassName'
import { markMembershipIntroSeen, shouldShowMembershipIntro } from './membershipIntro'

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout, loading } = useAuth()
  const { theme, toggleTheme } = useTheme()
  const location = useLocation()
  useSiteActivity(`${location.pathname}${location.search}`)
  const mainClassName = getMainClassName(location.pathname)
  const premiumAllowed = hasPremiumAccess(user?.role)
  const [membershipOpen, setMembershipOpen] = useState(false)
  const closeMembership = useCallback(() => setMembershipOpen(false), [])
  const guildPath = user?.region_id && user.union_id
    ? `/guild/cross/${user.region_id}/${user.union_id}`
    : null

  useEffect(() => {
    if (loading || !user || !shouldShowMembershipIntro(user.id)) return
    markMembershipIntroSeen(user.id)
    setMembershipOpen(true)
  }, [loading, user])

  return (
    <div className="app-shell">
      <header className="topbar">
        <NavLink to="/" className="brand" aria-label="问鼎台 首页">
          <BrandLockup compact />
        </NavLink>
        <nav className="nav">
          <NavLink to="/" end className={({ isActive }) => (isActive ? 'active' : undefined)}>
            首页
          </NavLink>
          <NavLink to="/rankings" className={({ isActive }) => (isActive ? 'active' : undefined)}>
            排行榜
          </NavLink>
          {premiumAllowed && (
            <>
              <NavLink
                to="/cross-servers"
                className={({ isActive }) => (isActive ? 'active' : undefined)}
              >
                跨服
              </NavLink>
              <NavLink to="/search" className={({ isActive }) => (isActive ? 'active' : undefined)}>
                搜索
              </NavLink>
            </>
          )}
          {guildPath && (
            <NavLink
              to={guildPath}
              className={({ isActive }) => (isActive ? 'active' : undefined)}
            >
              我的妖盟
            </NavLink>
          )}
          {user?.role === 'admin' && (
            <NavLink to="/admin" className={({ isActive }) => (isActive ? 'active' : undefined)}>
              管理
            </NavLink>
          )}
        </nav>
        <div className="topbar-right">
          <button
            type="button"
            className="membership-nav-button"
            onClick={() => setMembershipOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={membershipOpen}
            title="会员功能"
          >
            <Crown size={16} aria-hidden="true" />
            <span>会员</span>
          </button>
          <button
            type="button"
            className="theme-toggle"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
            title={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
          >
            <span aria-hidden="true">{theme === 'dark' ? '☀' : '☾'}</span>
          </button>
          {loading ? (
            <span className="muted">…</span>
          ) : user ? (
            <>
              <NavLink to="/me" className="account-link" title={user.username}>
                <span>{user.role_name}</span>
                <span className={`role-badge role-${user.role || 'user'}`}>
                  {user.role === 'admin' ? '管理' : user.role === 'member' ? '会员' : '用户'}
                </span>
              </NavLink>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => logout()}>
                退出
              </button>
            </>
          ) : (
            <div className="guest-actions">
              <NavLink to="/login" className="btn btn-ghost btn-sm">登录</NavLink>
              <NavLink to="/register" className="btn btn-sm">注册</NavLink>
            </div>
          )}
        </div>
      </header>
      <main className={mainClassName}>
        {children}
      </main>
      {membershipOpen && (
        <MembershipDialog active={premiumAllowed} onClose={closeMembership} />
      )}
    </div>
  )
}
