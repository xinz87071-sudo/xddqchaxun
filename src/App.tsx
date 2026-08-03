import { BrowserRouter, Navigate, Route, Routes, useLocation } from './router'
import { AuthProvider, useAuth } from './auth/AuthContext'
import { hasPremiumAccess, ownGuildPath } from './auth/access'
import { Layout } from './components/Layout'
import { AdminPage } from './pages/AdminPage'
import { AccountPage } from './pages/AccountPage'
import { CrossServersPage } from './pages/CrossServersPage'
import { GuildPage } from './pages/GuildPage'
import { HomePage } from './pages/HomePage'
import { LoginPage } from './pages/LoginPage'
import { RankingsPage } from './pages/RankingsPage'
import { RegisterPage } from './pages/RegisterPage'
import { SearchPage } from './pages/SearchPage'

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <div className="empty">加载中…</div>
  if (!user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />
  return children
}

function RequireAdmin({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <div className="empty">加载中…</div>
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (user.role !== 'admin') return <Navigate to="/me" replace />
  return children
}

function RequireMember({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <div className="empty">加载中…</div>
  if (!user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />
  if (!hasPremiumAccess(user.role)) return <Navigate to="/rankings" replace />
  return children
}

function OwnGuildRedirect() {
  const { user } = useAuth()
  return <Navigate to={ownGuildPath(user)} replace />
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Layout>
          <Routes>
            <Route path="/"><HomePage /></Route>
            <Route path="/login"><LoginPage /></Route>
            <Route path="/register"><RegisterPage /></Route>
            <Route path="/rankings"><RankingsPage /></Route>
            <Route path="/search"><RequireMember><SearchPage /></RequireMember></Route>
            <Route path="/cross-servers"><RequireMember><CrossServersPage /></RequireMember></Route>
            <Route path="/cross-servers/:id"><RequireMember><CrossServersPage /></RequireMember></Route>
            <Route path="/guild/self"><RequireAuth><OwnGuildRedirect /></RequireAuth></Route>
            <Route path="/guild/local"><RequireAuth><OwnGuildRedirect /></RequireAuth></Route>
            <Route path="/guild/cross/:regionId/:unionId"><RequireAuth><GuildPage /></RequireAuth></Route>
            <Route path="/guild/:id"><RequireAuth><GuildPage /></RequireAuth></Route>
            <Route path="/admin"><RequireAdmin><AdminPage /></RequireAdmin></Route>
            <Route path="/me"><RequireAuth><AccountPage /></RequireAuth></Route>
            <Route><Navigate to="/" replace /></Route>
          </Routes>
        </Layout>
      </AuthProvider>
    </BrowserRouter>
  )
}
