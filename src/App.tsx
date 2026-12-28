import { lazy, Suspense, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from './router'
import { AuthProvider, useAuth } from './auth/AuthContext'
import { hasPremiumAccess, ownGuildPath } from './auth/access'
import { Layout } from './components/Layout'
import { PointsFeedback } from './components/PointsFeedback'
import { SiteAnnouncements } from './components/SiteAnnouncements'
import { HomePage } from './pages/HomePage'
import { LoginPage } from './pages/LoginPage'
import {
  loadAlliancePlannerPage,
  loadAccountPage,
  loadAdminPage,
  loadCrossServersPage,
  loadGuildPage,
  loadGuildActivityOverviewPage,
  loadOwnGuildTrendPage,
  loadJiuyouPage,
  loadRankingsPage,
  loadRegisterPage,
  loadSearchPage,
  loadPlayerComparePage,
} from './routePreload'

const AlliancePlannerPage = lazy(() => loadAlliancePlannerPage().then(({ AlliancePlannerPage }) => ({ default: AlliancePlannerPage })))
const AccountPage = lazy(() => loadAccountPage().then(({ AccountPage }) => ({ default: AccountPage })))
const AdminPage = lazy(() => loadAdminPage().then(({ AdminPage }) => ({ default: AdminPage })))
const CrossServersPage = lazy(() => loadCrossServersPage().then(({ CrossServersPage }) => ({ default: CrossServersPage })))
const GuildPage = lazy(() => loadGuildPage().then(({ GuildPage }) => ({ default: GuildPage })))
const GuildActivityOverviewPage = lazy(() => loadGuildActivityOverviewPage().then(({ GuildActivityOverviewPage }) => ({ default: GuildActivityOverviewPage })))
const OwnGuildTrendPage = lazy(() => loadOwnGuildTrendPage().then(({ OwnGuildTrendPage }) => ({ default: OwnGuildTrendPage })))
const JiuyouPage = lazy(() => loadJiuyouPage().then(({ JiuyouPage }) => ({ default: JiuyouPage })))
const RankingsPage = lazy(() => loadRankingsPage().then(({ RankingsPage }) => ({ default: RankingsPage })))
const RegisterPage = lazy(() => loadRegisterPage().then(({ RegisterPage }) => ({ default: RegisterPage })))
const SearchPage = lazy(() => loadSearchPage().then(({ SearchPage }) => ({ default: SearchPage })))
const PlayerComparePage = lazy(() => loadPlayerComparePage().then(({ PlayerComparePage }) => ({ default: PlayerComparePage })))

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <div className="empty">加载中…</div>
  if (!user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />
  return children
}

function RequireAdmin({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <div className="empty">加载中…</div>
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (user.role !== 'admin') return <Navigate to="/me" replace />
  return children
}

function RequireMember({ children, allowPoints = false }: { children: ReactNode; allowPoints?: boolean }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <div className="empty">加载中…</div>
  if (!user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />
  if (!hasPremiumAccess(user.role) && !(allowPoints && user.personalPointsAvailable)) return <Navigate to="/rankings" replace />
  return children
}

function OwnGuildRedirect() {
  const { user } = useAuth()
  return <Navigate to={ownGuildPath(user)} replace />
}

export default function App() {
  return (
    <BrowserRouter>
      <SiteAnnouncements />
      <AuthProvider>
        <PointsFeedback />
        <Layout>
          <Suspense fallback={<div className="empty" aria-busy="true">页面加载中…</div>}>
            <Routes>
              <Route path="/"><HomePage /></Route>
              <Route path="/login"><LoginPage /></Route>
              <Route path="/register"><RegisterPage /></Route>
              <Route path="/rankings"><RankingsPage /></Route>
              <Route path="/search"><RequireMember allowPoints><SearchPage /></RequireMember></Route>
              <Route path="/alliance-planner"><RequireMember><AlliancePlannerPage /></RequireMember></Route>
              <Route path="/player-compare"><RequireMember allowPoints><PlayerComparePage /></RequireMember></Route>
              <Route path="/cross-servers"><RequireMember allowPoints><CrossServersPage /></RequireMember></Route>
              <Route path="/cross-servers/:id"><RequireMember allowPoints><CrossServersPage /></RequireMember></Route>
              <Route path="/jiuyou"><RequireMember allowPoints><JiuyouPage /></RequireMember></Route>
              <Route path="/guild/self"><RequireAuth><OwnGuildRedirect /></RequireAuth></Route>
              <Route path="/guild/local"><RequireAuth><OwnGuildRedirect /></RequireAuth></Route>
              <Route path="/guild/trends"><RequireMember allowPoints><OwnGuildTrendPage /></RequireMember></Route>
              <Route path="/guild/cross/:regionId/:unionId/overview"><RequireMember><GuildActivityOverviewPage /></RequireMember></Route>
              <Route path="/guild/cross/:regionId/:unionId"><RequireAuth><GuildPage /></RequireAuth></Route>
              <Route path="/guild/:id"><RequireAuth><GuildPage /></RequireAuth></Route>
              <Route path="/admin"><RequireAdmin><AdminPage /></RequireAdmin></Route>
              <Route path="/me"><RequireAuth><AccountPage /></RequireAuth></Route>
              <Route><Navigate to="/" replace /></Route>
            </Routes>
          </Suspense>
        </Layout>
      </AuthProvider>
    </BrowserRouter>
  )
}
