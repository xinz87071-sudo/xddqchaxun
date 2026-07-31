import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { BrandLockup } from './Logo'

export function Layout() {
  const { user, logout, loading } = useAuth()
  const location = useLocation()
  const mainClassName = location.pathname.startsWith('/admin') ? 'main main-admin' : 'main'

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
          <NavLink
            to="/cross-servers"
            className={({ isActive }) => (isActive ? 'active' : undefined)}
          >
            跨服
          </NavLink>
          <NavLink to="/search" className={({ isActive }) => (isActive ? 'active' : undefined)}>
            搜索
          </NavLink>
          {user?.alliance_id != null && user.alliance_id > 0 && (
            <NavLink
              to={`/guild/${user.alliance_id}`}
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
          {loading ? (
            <span className="muted">…</span>
          ) : user ? (
            <>
              <span title={user.username}>
                {user.role_name}
                <span className="muted"> · {user.alliance_name}</span>
              </span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => logout()}>
                退出
              </button>
            </>
          ) : (
            <NavLink to="/login" className="btn btn-sm">
              登录
            </NavLink>
          )}
        </div>
      </header>
      <main className={mainClassName}>
        <Outlet />
      </main>
    </div>
  )
}
