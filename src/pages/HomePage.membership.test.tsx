// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserRouter } from '../router'

const auth = vi.hoisted(() => ({ role: 'user' as string | null }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: auth.role ? {
  id: 1, role: auth.role, alliance_id: 0, role_name: '测试道友', alliance_name: '',
} : null }) }))
vi.mock('../localData/client', () => ({
  fetchLocalStatus: vi.fn().mockResolvedValue({ catalog: { allianceCount: 0, memberCount: 0, lastUpdated: null }, guild: { lastUpdated: null } }),
  fetchLocalRankings: vi.fn().mockResolvedValue({ rows: [] }),
}))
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
