import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./App.tsx', import.meta.url)), 'utf8')

describe('App routes', () => {
  it('keeps the homepage public while protecting member data routes', () => {
    expect(source).toContain('<Route path="/"><HomePage /></Route>')
    expect(source).toContain('<Route path="/guild/:id"><RequireAuth><GuildPage /></RequireAuth></Route>')
    expect(source).toContain('<Route path="/jiuyou"><RequireMember allowPoints><JiuyouPage /></RequireMember></Route>')
    expect(source).toContain('<Route path="/player-compare"><RequireMember allowPoints><PlayerComparePage /></RequireMember></Route>')
    expect(source).toContain('<Route path="/alliance-planner"><RequireMember><AlliancePlannerPage /></RequireMember></Route>')
    expect(source).toContain('<Route path="/guild/cross/:regionId/:unionId/overview"><RequireMember><GuildActivityOverviewPage /></RequireMember></Route>')
  })

  it('redirects semantic and legacy local guild routes to the signed-in account guild', () => {
    expect(source).toContain('<Route path="/guild/self"><RequireAuth><OwnGuildRedirect /></RequireAuth></Route>')
    expect(source).toContain('<Route path="/guild/local"><RequireAuth><OwnGuildRedirect /></RequireAuth></Route>')
    expect(source).toContain('<Route path="/guild/trends"><RequireMember allowPoints><OwnGuildTrendPage /></RequireMember></Route>')
    expect(source).toContain('return <Navigate to={ownGuildPath(user)} replace />')
  })

  it('keeps the public shell in the entry chunk and lazy-loads non-public routes', () => {
    expect(source).toContain("import { lazy, Suspense, type ReactNode } from 'react'")
    expect(source).toContain("import { HomePage } from './pages/HomePage'")
    expect(source).toContain("import { LoginPage } from './pages/LoginPage'")
    expect(source).toContain('const AdminPage = lazy(() => loadAdminPage()')
    expect(source).toContain('const GuildPage = lazy(() => loadGuildPage()')
    expect(source).toContain('const PlayerComparePage = lazy(() => loadPlayerComparePage()')
    expect(source).toContain('const GuildActivityOverviewPage = lazy(() => loadGuildActivityOverviewPage()')
    expect(source).toContain('const CrossServersPage = lazy(() => loadCrossServersPage()')
    expect(source).toContain('<Suspense fallback={<div className="empty" aria-busy="true">页面加载中…</div>}>')
    for (const page of [
      'AccountPage',
      'AdminPage',
      'CrossServersPage',
      'GuildPage',
      'GuildActivityOverviewPage',
      'JiuyouPage',
      'RankingsPage',
      'RegisterPage',
      'SearchPage',
      'PlayerComparePage',
    ]) {
      expect(source).not.toContain(`from './pages/${page}'`)
    }
  })
})
