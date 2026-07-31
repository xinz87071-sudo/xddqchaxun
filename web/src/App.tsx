import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { AuthProvider, useAuth } from './auth/AuthContext'
import { Layout } from './components/Layout'
import { AdminPage } from './pages/AdminPage'
import { CrossServersPage } from './pages/CrossServersPage'
import { GuildPage } from './pages/GuildPage'
import { HomePage } from './pages/HomePage'
import { LoginPage } from './pages/LoginPage'
import { RankingsPage } from './pages/RankingsPage'
import { SearchPage } from './pages/SearchPage'

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <div className="empty">加载中…</div>
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  return children
}

function MeRedirect() {
  const { user } = useAuth()
  if (!user) return <Navigate to="/login" replace />
  if (!user.alliance_id) return <Navigate to="/guild/local" replace />
  return <Navigate to={`/guild/${user.alliance_id}`} replace />
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<HomePage />} />
            <Route path="login" element={<LoginPage />} />
            <Route path="rankings" element={<RankingsPage />} />
            <Route path="search" element={<SearchPage />} />
            <Route path="cross-servers" element={<CrossServersPage />} />
            <Route path="cross-servers/:id" element={<CrossServersPage />} />
            <Route path="guild/cross/:regionId/:unionId" element={<GuildPage />} />
            <Route path="guild/:id" element={<GuildPage />} />
            <Route path="admin" element={<AdminPage />} />
            <Route
              path="me"
              element={
                <RequireAuth>
                  <MeRedirect />
                </RequireAuth>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}
