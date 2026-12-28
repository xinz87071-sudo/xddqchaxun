// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GuildDetail, MeUser } from './api/types'

const state = vi.hoisted(() => ({ user: null as MeUser | null, guild: null as GuildDetail | null }))
vi.mock('./auth/AuthContext', () => ({ useAuth: () => ({ user: state.user, loading: false, logout: async () => {} }), AuthProvider: ({ children }: { children: ReactNode }) => children }))
vi.mock('./pages/AccountPage', () => ({ AccountPage: () => null }))
vi.mock('./pages/RankingsPage', () => ({ RankingsPage: () => null }))
vi.mock('./pages/LoginPage', () => ({ LoginPage: () => null }))
vi.mock('./localData/client', async original => ({ ...await original<typeof import('./localData/client')>(),
  fetchOwnedCrossGuild: async () => ({ guild: state.guild, members: [], departed: [], joined: [], changes: { days: 30, joined: 0, left: 0 },
    access: { premium: state.user?.role === 'member' || state.user?.role === 'admin', ownGuild: Boolean(state.guild?.is_own_alliance), canConfigureRatingAccount: false, canOpenOverview: false, canExportMembers: false, exportOptions: [] }, meta: { ratingConfigured: false } }),
  fetchLocalCrossPowerHistory: async () => [],
}))
import App from './App'
import { Layout } from './components/Layout'
import { GuildPage } from './pages/GuildPage'
import { BrowserRouter, Route } from './router'

function user(role: MeUser['role']): MeUser {
  return { id: 1, username: 'fixture', role, role_name: '测试', role_id: '1', alliance_id: 1, alliance_name: '测试盟', region_id: 101, union_id: 'test-a',
    total_power: '1', region_name: '测试区', parent_alliance: '', flagship_active: false, flagship_expires_at: null }
}
let root: Root, container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'fixture_only' }, { status: 403 })))
  state.user = null
  state.guild = { id: 1, name: '测试盟', union_id: 'test-a', total_power: '1', region_id: 101, region_name: '测试区', parent_alliance: '', parent_color: '', flagship: false,
    last_update_at: '2026-11-06T00:00:00Z', grade_s_num: 0, grade_s_max: 1, grade_a_num: 0, grade_a_max: 1, grade_b_num: 0, grade_b_max: 1,
    grade_c_num: 0, grade_c_max: 1, leaders: [], has_rating: true, grades: {}, is_own_alliance: true }
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals() })

it('shows the planner navigation only to members and administrators', () => {
  for (const role of [null, 'user', 'member', 'admin'] as const) {
    state.user = role ? { ...user(role), personalPointsAvailable: true } : null
    const html = renderToStaticMarkup(<Layout><span>内容</span></Layout>)
    const rendered = document.createElement('div'); rendered.innerHTML = html
    expect(Boolean(rendered.querySelector('a[href="/admin"]'))).toBe(role === 'admin')
    expect(Boolean(rendered.querySelector('a[href="/alliance-planner"]'))).toBe(role === 'member' || role === 'admin')
  }
})
it.each([['user', '/rankings'], [null, '/login']] as const)('blocks direct planner URLs for %s without any planner API call', async (role, redirect) => {
  state.user = role ? { ...user(role), personalPointsAvailable: true } : null
  window.history.replaceState({}, '', '/alliance-planner?regionId=101&unionId=test-a')
  await act(async () => { root.render(<App />); await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(window.location.pathname).toBe(redirect)
  expect(container.querySelector('.alliance-planner')).toBeNull()
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/local-data/alliance-planner'))).toBe(false)
})
it.each(['member', 'admin'] as const)('opens the planner page for %s to search and select any guild', async role => {
  state.user = user(role)
  window.history.replaceState({}, '', '/alliance-planner?regionId=101&unionId=test-a')
  await act(async () => { root.render(<App />); await new Promise(resolve => setTimeout(resolve, 50)) })
  for (let i = 0; i < 40 && !container.querySelector('.alliance-planner'); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)) })
  }
  expect(window.location.pathname).toBe('/alliance-planner')
  expect(container.querySelector('.alliance-planner')).not.toBeNull()
  expect(container.querySelector('#ap-guild-search')).not.toBeNull()
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/local-data/alliance-planner/members'))).toBe(true)
})
it.each(['member', 'admin'] as const)('shows the rated-guild planner action for %s', async role => {
  state.user = user(role)
  window.history.replaceState({}, '', '/guild/cross/101/test-a')
  await act(async () => { root.render(<BrowserRouter><Route path="/guild/cross/:regionId/:unionId"><GuildPage /></Route></BrowserRouter>); await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(container.textContent).toContain('测试盟')
  expect(container.querySelector('a[href^="/alliance-planner"]')?.getAttribute('href')).toBe('/alliance-planner?regionId=101&unionId=test-a')
})

it.each([
  ['user', false, null],
  ['user', true, null],
  ['member', false, '/guild/trends?regionId=101&unionId=1234'],
  ['member', true, '/guild/trends'],
  ['admin', false, '/guild/trends?regionId=101&unionId=1234'],
] as const)('renders the guild trend action for %s as appropriate (own guild=%s)', async (role, own, href) => {
  state.user = user(role)
  state.guild = { ...state.guild!, union_id: '1234', is_own_alliance: own }
  window.history.replaceState({}, '', '/guild/cross/101/1234')
  await act(async () => root.render(<BrowserRouter><Route path="/guild/cross/:regionId/:unionId"><GuildPage /></Route></BrowserRouter>))
  expect(container.textContent).toContain('测试盟')
  const trendLinks = [...container.querySelectorAll('a[href^="/guild/trends"]')]
  expect(trendLinks.map(link => [link.getAttribute('href'), link.textContent?.trim()])).toEqual(href ? [[href, '妖盟趋势']] : [])
  expect(Boolean(container.querySelector('a[href^="/alliance-planner"]'))).toBe(role === 'member' || role === 'admin')
})
