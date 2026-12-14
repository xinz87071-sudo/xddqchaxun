import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Crown } from 'lucide-react'
import { NavLink, useLocation } from '../router'
import { useAuth } from '../auth/AuthContext'
import { hasPremiumAccess } from '../auth/access'
import { useTheme } from '../hooks/useTheme'
import { useSiteActivity } from '../hooks/useSiteActivity'
import { BrandLockup } from './Logo'
import { MembershipDialog } from './MembershipDialog'
import { GameLoginCaptchaPanel } from './GameLoginCaptchaPanel'
import { getMainClassName } from './layoutClassName'
import { markMembershipIntroSeen, shouldShowMembershipIntro } from './membershipIntro'
import { preloadIdleRoutes, preloadRoute } from '../routePreload'

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout, loading } = useAuth()
  const { theme, toggleTheme } = useTheme()
  const location = useLocation()
  useSiteActivity(`${location.pathname}${location.search}`)
  const mainClassName = getMainClassName(location.pathname)
  const premiumAllowed = hasPremiumAccess(user?.role)
  const playerCompareAllowed = premiumAllowed || user?.personalPointsAvailable === true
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

  useEffect(() => {
    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    if (idleWindow.requestIdleCallback) {
      const idleId = idleWindow.requestIdleCallback(() => preloadIdleRoutes(premiumAllowed), { timeout: 1_500 })
      return () => idleWindow.cancelIdleCallback?.(idleId)
    }
    const timeoutId = window.setTimeout(() => preloadIdleRoutes(premiumAllowed), 1_500)
    return () => window.clearTimeout(timeoutId)
  }, [premiumAllowed])

  return (
    <div className="app-shell">
      <header className="topbar">
        <NavLink to="/" className="brand" aria-label="问鼎台 首页">
          <BrandLockup compact showName={false} />
        </NavLink>
        <nav className="nav">
          <NavLink to="/" end className={({ isActive }) => (isActive ? 'active' : undefined)}>
            首页
          </NavLink>
          <NavLink
            to="/rankings"
            className={({ isActive }) => (isActive ? 'active' : undefined)}
            onMouseEnter={() => preloadRoute('/rankings')}
            onFocus={() => preloadRoute('/rankings')}
          >
            排行榜
          </NavLink>
          {playerCompareAllowed && (
            <>
              <NavLink
                to="/cross-servers"
                className={({ isActive }) => (isActive ? 'active' : undefined)}
                onMouseEnter={() => preloadRoute('/cross-servers')}
                onFocus={() => preloadRoute('/cross-servers')}
              >
                跨服
              </NavLink>
              <NavLink
                to="/jiuyou"
                className={({ isActive }) => (isActive ? 'active' : undefined)}
                onMouseEnter={() => preloadRoute('/jiuyou')}
                onFocus={() => preloadRoute('/jiuyou')}
              >
                九幽
              </NavLink>
              {user?.role === 'admin' && <NavLink
                to="/alliance-planner"
                className={({ isActive }) => (isActive ? 'active' : undefined)}
                onMouseEnter={() => preloadRoute('/alliance-planner')}
                onFocus={() => preloadRoute('/alliance-planner')}
              >
                合盟规划
              </NavLink>}
              <NavLink
                to="/search"
                className={({ isActive }) => (isActive ? 'active' : undefined)}
                onMouseEnter={() => preloadRoute('/search')}
                onFocus={() => preloadRoute('/search')}
              >
                搜索
              </NavLink>
            </>
          )}
          {playerCompareAllowed && (
            <NavLink
              to="/player-compare"
              className={({ isActive }) => (isActive ? 'active' : undefined)}
              onMouseEnter={() => preloadRoute('/player-compare')}
              onFocus={() => preloadRoute('/player-compare')}
            >
              玩家属性对比
            </NavLink>
          )}
          {guildPath && (
            <NavLink
              to={guildPath}
              className={({ isActive }) => (isActive ? 'active' : undefined)}
              onMouseEnter={() => preloadRoute(guildPath)}
              onFocus={() => preloadRoute(guildPath)}
            >
              我的妖盟
            </NavLink>
          )}
          {user?.role === 'admin' && (
            <NavLink
              to="/admin"
              className={({ isActive }) => (isActive ? 'active' : undefined)}
              onMouseEnter={() => preloadRoute('/admin')}
              onFocus={() => preloadRoute('/admin')}
            >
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
              <NavLink
                to="/me"
                className="account-link"
                title={user.username}
                aria-label="个人中心"
                onMouseEnter={() => preloadRoute('/me')}
                onFocus={() => preloadRoute('/me')}
              >
                <span>个人中心</span>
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
      <GameLoginCaptchaPanel />
      {membershipOpen && (
        <MembershipDialog active={premiumAllowed} onClose={closeMembership} />
      )}
    </div>
  )
}
