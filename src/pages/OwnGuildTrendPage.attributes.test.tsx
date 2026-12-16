// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { OwnGuildTrendPage } from './OwnGuildTrendPage'

const { fetchTrends, readColumns, saveColumns, auth, params, setParams } = vi.hoisted(() => ({
  fetchTrends: vi.fn(),
  readColumns: vi.fn(),
  saveColumns: vi.fn(),
  auth: { id: 1 },
  params: new URLSearchParams('view=bonus&startDate=2026-12-01&endDate=2026-12-04'),
  setParams: vi.fn(),
}))
vi.mock('../localData/client', () => ({ fetchGuildTrends: fetchTrends, newPointsVisit: () => 'fixture-trends-visit' }))
vi.mock('../api/attributeTrendPreferences', () => ({
  fetchAttributeTrendPreferences: readColumns,
  saveAttributeTrendPreferences: saveColumns,
}))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: auth.id } }) }))
vi.mock('../router', () => ({ useSearchParams: () => [params, setParams], Link: 'a' }))

it('keeps the default columns and toggles exact-valued attribute columns without reloading', async () => {
  auth.id = 1
  readColumns.mockResolvedValue({ accountId: 1, columns: null })
  saveColumns.mockResolvedValue(undefined)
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

it('saves even an empty selection in click order and reloads preferences independently for each account', async () => {
  auth.id = 12
  fetchTrends.mockResolvedValue({
    guildName: '测试盟', memberCount: 1, startDate: '2026-12-01', endDate: '2026-12-04',
    availableDates: [], bonusAvailableDates: [], power: { totalDelta: '0', sampleCount: 0, rows: [] },
    bonus: { sampleCount: 0, improvedCount: 0, rows: [] },
  })
  const saved = new Map<number, string[]>([[12, ['healDelta']], [18, ['offenseDelta']]])
  readColumns.mockImplementation(async () => ({ accountId: auth.id, columns: saved.get(auth.id) }))
  let finishFirstWrite!: () => void
  saveColumns.mockReset().mockImplementation(async (id: number, columns: string[]) => {
    saved.set(id, columns)
  }).mockImplementationOnce(async (id: number, columns: string[]) => {
    await new Promise<void>(resolve => { finishFirstWrite = resolve })
    saved.set(id, columns)
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const checked = () => [...host.querySelectorAll('input:checked')].map(input => input.getAttribute('aria-label'))
  const toggle = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
  try {
    await act(async () => root.render(<OwnGuildTrendPage />))
    expect(checked()).toEqual(['强弱疗和提升'])
    await act(async () => toggle('强弱灵和提升').click())
    await act(async () => {
      toggle('强弱疗和提升').click()
      toggle('强弱灵和提升').click()
    })
    expect(checked()).toEqual([])
    expect(saveColumns).toHaveBeenCalledTimes(1)
    await act(async () => finishFirstWrite())
    expect(saved.get(12)).toEqual([])
    await act(async () => root.render(null))
    await act(async () => root.render(<OwnGuildTrendPage />))
    expect(checked()).toEqual([])

    auth.id = 18
    await act(async () => root.render(<OwnGuildTrendPage />))
    expect(checked()).toEqual(['破甲＋格挡提升'])

    // The mini program can update the same preference while this page stays mounted.
    params.set('view', 'power')
    await act(async () => root.render(<OwnGuildTrendPage />))
    saved.set(18, ['healDelta', 'spiritDelta'])
    params.set('view', 'bonus')
    await act(async () => root.render(<OwnGuildTrendPage />))
    expect(checked()).toEqual(['强弱疗和提升', '强弱灵和提升'])
  } finally {
    params.set('view', 'bonus')
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

it('offers and renders newly added extra attributes in the grouped picker', async () => {
  auth.id = 1
  readColumns.mockResolvedValue({ accountId: 1, columns: ['dodge.delta', 'attack.current'] })
  saveColumns.mockReset().mockResolvedValue(undefined)
  const dates = ['2026-12-01', '2026-12-04']
  fetchTrends.mockResolvedValue({
    guildName: '测试盟', memberCount: 1, startDate: dates[0], endDate: dates[1],
    availableDates: dates, bonusAvailableDates: dates,
    power: { sampleCount: 0, rows: [] },
    bonus: { sampleCount: 0, improvedCount: 0, rows: [{
      name: '甲',
      attributes: {
        dodge: { current: '19330', delta: '200' },
        attack: { current: '58416263292600', delta: '500' },
        beast_suppress: { current: '4843', delta: '0' },
      },
    }] },
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    await act(async () => root.render(<OwnGuildTrendPage />))
    const headings = () => [...host.querySelectorAll('th')].map(th => th.querySelector('button span')?.textContent ?? th.textContent)
    const cells = () => [...host.querySelectorAll('tbody td')].map(td => td.textContent)
    expect(headings()).toEqual(['#', '成员', '当前攻击', '闪避提升'])
    expect(cells()).toEqual(['1', '甲', '58416263292600', '+20%'])
    expect(host.querySelector('input[aria-label="当前闪避"]')).not.toBeNull()
    expect(host.querySelector('input[aria-label="灵兽压制提升"]')).not.toBeNull()
    expect(host.textContent).toContain('战斗属性')
    await act(async () => {
      host.querySelector<HTMLInputElement>('input[aria-label="当前闪避"]')!.click()
    })
    expect(headings()).toEqual(['#', '成员', '当前攻击', '当前闪避', '闪避提升'])
    expect(cells()).toEqual(['1', '甲', '58416263292600', '1,933%', '+20%'])
    expect(saveColumns).toHaveBeenCalledWith(1, ['attack.current', 'dodge.current', 'dodge.delta'])
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
