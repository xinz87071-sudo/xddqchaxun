import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { AuthProvider, useAuth } from './auth/AuthContext'
import { hasPremiumAccess } from './auth/access'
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

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<RequireAuth><HomePage /></RequireAuth>} />
            <Route path="login" element={<LoginPage />} />
            <Route path="register" element={<RegisterPage />} />
            <Route path="rankings" element={<RankingsPage />} />
            <Route path="search" element={<RequireMember><SearchPage /></RequireMember>} />
            <Route path="cross-servers" element={<RequireMember><CrossServersPage /></RequireMember>} />
            <Route path="cross-servers/:id" element={<RequireMember><CrossServersPage /></RequireMember>} />
            <Route path="guild/cross/:regionId/:unionId" element={<RequireAuth><GuildPage /></RequireAuth>} />
            <Route path="guild/:id" element={<RequireAuth><GuildPage /></RequireAuth>} />
            <Route path="admin" element={<RequireAdmin><AdminPage /></RequireAdmin>} />
            <Route path="me" element={<RequireAuth><AccountPage /></RequireAuth>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}
