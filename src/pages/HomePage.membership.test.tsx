// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserRouter } from '../router'

const auth = vi.hoisted(() => ({ role: 'user' as string | null }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: auth.role ? {
  id: 1, role: auth.role, alliance_id: 0, role_name: '测试道友', alliance_name: '',
} : null }) }))
const client = vi.hoisted(() => ({
  fetchHomeSummary: vi.fn().mockResolvedValue({ catalog: { allianceCount: 0, memberCount: 0, lastUpdated: '' } }),
  fetchLocalRankings: vi.fn().mockResolvedValue({ rows: [] }),
}))
vi.mock('../localData/client', () => client)
import { HomePage } from './HomePage'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }))
  auth.role = 'user'
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('home data loading', () => {
  it('renders the catalog while the ranking is pending and keeps it after ranking failure', async () => {
    let rejectRanking!: () => void
    client.fetchLocalRankings.mockReturnValueOnce(new Promise((_, reject) => { rejectRanking = () => reject(new Error('offline')) }))
    client.fetchHomeSummary.mockResolvedValueOnce({ catalog: { allianceCount: 72, memberCount: 93, lastUpdated: '' } })
    await act(async () => root.render(<BrowserRouter ssrPath="/"><HomePage /></BrowserRouter>))
    expect(container.querySelector('.home-data-summary__catalog')?.textContent).toContain('72')
    expect(container.querySelector('.top-card .loading')).toBeTruthy()
    await act(async () => { rejectRanking() })
    expect(container.querySelector('.top-card .loading')).toBeNull()
    expect(container.querySelector('.home-data-summary__members')?.textContent).toContain('93')
  })

  it('renders top guilds while the summary is pending and keeps the links on summary failure', async () => {
    let rejectSummary!: () => void
    client.fetchHomeSummary.mockReturnValueOnce(new Promise((_, reject) => { rejectSummary = () => reject(new Error('offline')) }))
    client.fetchLocalRankings.mockResolvedValueOnce({ rows: [
      { board: 'alliance_power', regionId: 2, unionId: '55', allianceName: '第一盟', totalPower: '120' },
    ] })
    await act(async () => root.render(<BrowserRouter ssrPath="/"><HomePage /></BrowserRouter>))
    expect(container.querySelector('.home-data-summary')?.getAttribute('aria-busy')).toBe('true')
    expect(container.querySelector('.top-row')?.textContent).toContain('第一盟')
    await act(async () => { rejectSummary() })
    expect(container.querySelector('.top-row')?.getAttribute('href')).toBe('/guild/cross/2/55')
    expect(container.querySelector('.home-data-summary')?.getAttribute('aria-busy')).toBe('false')
  })
})

describe('home membership entry cards', () => {
  it('opens the shared membership dialog instead of navigating for a normal user', async () => {
    await act(async () => root.render(<BrowserRouter ssrPath="/"><HomePage /></BrowserRouter>))
    const card = [...container.querySelectorAll<HTMLButtonElement>('.feature-card')]
      .find((item) => item.dataset.featureTitle === '跨服列表')
    expect(card).toBeTruthy()
    await act(async () => card!.click())
    expect(container.querySelector('[role="dialog"]')).toBeTruthy()
    expect(container.textContent).toContain('当前账号所在妖盟暂未开通会员')
  })
})
