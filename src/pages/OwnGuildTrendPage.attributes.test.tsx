// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { OwnGuildTrendPage } from './OwnGuildTrendPage'

const { fetchTrends, params, setParams } = vi.hoisted(() => ({
  fetchTrends: vi.fn(),
  params: new URLSearchParams('view=bonus&startDate=2026-12-01&endDate=2026-12-04'),
  setParams: vi.fn(),
}))
vi.mock('../localData/client', () => ({ fetchGuildTrends: fetchTrends }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: {} }) }))
vi.mock('../router', () => ({ useSearchParams: () => [params, setParams], Link: 'a' }))

it('keeps the default columns and toggles exact-valued attribute columns without reloading', async () => {
  const dates = ['2026-12-01', '2026-12-04']
  fetchTrends.mockResolvedValue({
    guildName: '测试盟', memberCount: 1, startDate: dates[0], endDate: dates[1],
    availableDates: dates, bonusAvailableDates: dates,
    power: { sampleCount: 0, rows: [] },
    bonus: { sampleCount: 0, improvedCount: 0, rows: [{
      name: '甲', bonusDelta: -2,
      attributes: {
        strong_spirit: { current: '11265', delta: '15' },
        parry: { current: '900719925474099312345.125', delta: '0' },
        reduce_parry: { current: '0', delta: null },
      },
    }] },
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    await act(async () => root.render(<OwnGuildTrendPage />))
    expect(host.querySelector('h2')?.textContent).toBe('属性提升')
    const headings = () => [...host.querySelectorAll('th')].map(th => th.querySelector('button span')?.textContent ?? th.textContent)
    const cells = () => [...host.querySelectorAll('tbody td')].map(td => td.textContent)
    const toggle = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
    expect(headings()).toEqual(['#', '成员', '当前增伤', '当前减伤', '增伤提升', '减伤提升', '增减和提升', '强灵', '弱灵', '强疗', '弱疗'])
    expect(cells()).toContain('1,126.5%')
    expect(cells()[6]).toBe('0')
    const fetchCount = fetchTrends.mock.calls.length
    await act(async () => {
      toggle('强灵提升').click()
      toggle('当前格挡').click()
      toggle('格挡提升').click()
      toggle('抗格挡提升').click()
    })
    expect(headings()).toContain('抗格挡提升')
    expect(cells().slice(-4)).toEqual(['+1.5%', '900719925474099312345.125', '0', '—'])
    const sortParry = "button[aria-label^='按当前格挡排序']"
    await act(async () => host.querySelector<HTMLButtonElement>(sortParry)!.click())
    expect(host.querySelector(sortParry)?.closest('th')?.getAttribute('aria-sort')).toBe('ascending')
    await act(async () => toggle('当前格挡').click())
    expect(host.querySelector(sortParry)).toBeNull()
    await act(async () => toggle('当前格挡').click())
    expect(host.querySelector(sortParry)?.closest('th')?.getAttribute('aria-sort')).toBe('none')
    expect(fetchTrends).toHaveBeenCalledTimes(fetchCount)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
