// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OwnGuildTrendResponse } from '../localData/types'
import { OwnGuildTrendPage } from './OwnGuildTrendPage'

const { fetchGuildTrends, search } = vi.hoisted(() => ({
  fetchGuildTrends: vi.fn(),
  search: {
    params: new URLSearchParams(),
    setParams: vi.fn(),
  },
}))
vi.mock('../localData/client', () => ({ fetchGuildTrends, newPointsVisit: () => 'fixture-trends-visit' }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { role: 'member' } }) }))
vi.mock('../router', () => ({
  useSearchParams: () => [search.params, search.setParams],
  Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) =>
    <a href={to} className={className}>{children}</a>,
}))

const dates = ['2026-11-01', '2026-11-28']
const memberCount = 33
const fixture: OwnGuildTrendResponse = {
  month: '2026-11', months: ['2026-11'], availableDates: dates, bonusAvailableDates: dates,
  startDate: dates[0], endDate: dates[1], guildName: '测试盟', memberCount,
  power: {
    sampleCount: 32, improvedCount: 15, totalDelta: '12000', overallDeltaPercent: 3.8,
    highest: { name: '成员1', powerDelta: '1500', powerDeltaPercent: 15 },
    lowest: { name: '成员16', powerDelta: '0', powerDeltaPercent: 0 },
    rows: Array.from({ length: memberCount }, (_, i) => ({
      name: `成员${i + 1}`, minPower: '10000', maxPower: String(13200 - 100 * i),
      powerDelta: i === 32 ? null : String(Math.max(0, 15 - i) * 100),
      powerDeltaPercent: i === 32 ? null : Math.max(0, 15 - i),
      minLevel: 50, maxLevel: 51, levelDelta: 1,
    })),
  },
  bonus: {
    sampleCount: 32, improvedCount: 15, damageBuffDeltaTotal: 120, damageReductionDeltaTotal: 0,
    highest: { name: '成员1', bonusDelta: 15 }, lowest: { name: '成员16', bonusDelta: 0 },
    rows: Array.from({ length: memberCount }, (_, i) => ({
      name: `成员${i + 1}`, currentDamageBuff: 5000, currentDamageReduction: 6000,
      currentStrongSpirit: 100, currentWeakSpirit: 100, currentStrongHeal: 100, currentWeakHeal: 100,
      damageBuffDelta: i === 32 ? null : Math.max(0, 15 - i), damageReductionDelta: i === 32 ? null : 0,
      bonusDelta: i === 32 ? null : Math.max(0, 15 - i),
    })),
  },
}

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  fetchGuildTrends.mockReset().mockResolvedValue(fixture)
  search.params = new URLSearchParams({ startDate: dates[0], endDate: dates[1] })
  search.setParams.mockClear()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const tableRows = () => [...container.querySelectorAll<HTMLTableRowElement>('tbody tr')]
const firstName = () => tableRows()[0]?.cells[1]?.textContent
const summary = () => container.querySelector('.guild-trend-summary')?.textContent
const buttons = () => [...container.querySelectorAll<HTMLButtonElement>('[aria-label="按当前排序筛选成员"] button')]
const displayedDates = () => ['开始日期', '结束日期'].map((label) =>
  container.querySelector(`button[aria-label="${label}"] span`)?.textContent,
)

async function click(button: HTMLButtonElement | null | undefined) {
  expect(button).toBeTruthy()
  await act(async () => button!.click())
}

describe('guild trend default date range', () => {
  it('shows both trend tabs for the same external guild and preserves its target and explicit dates', async () => {
    search.params = new URLSearchParams({
      regionId: '408', unionId: '3111907704', startDate: dates[0], endDate: dates[1],
    })
    await act(async () => root.render(<OwnGuildTrendPage />))

    expect(fetchGuildTrends).toHaveBeenCalledExactlyOnceWith({
      regionId: '408', unionId: '3111907704', startDate: dates[0], endDate: dates[1],
    })
    const tabs = [...container.querySelectorAll<HTMLButtonElement>('nav button')]
    expect(tabs.map(button => button.textContent)).toEqual(['战力提升', '属性提升'])
    expect(container.querySelector('#guild-trend-power-title')).not.toBeNull()
    expect(firstName()).toBe('成员1')

    await click(tabs[1])
    const selectBonus = search.setParams.mock.calls[0][0]
    search.params = selectBonus(search.params)
    expect(Object.fromEntries(search.params)).toEqual({
      view: 'bonus', regionId: '408', unionId: '3111907704', startDate: dates[0], endDate: dates[1],
    })
    await act(async () => root.render(<OwnGuildTrendPage />))
    expect(container.querySelector('#guild-trend-bonus-title')).not.toBeNull()
    expect(container.querySelector('a.back-link')?.getAttribute('href')).toBe('/guild/cross/408/3111907704')
    expect(fetchGuildTrends).toHaveBeenCalledTimes(1)
  })

  it('reloads default dates for the selected view without dropping the external guild target', async () => {
    const target = { regionId: '408', unionId: '3111907704' }
    search.params = new URLSearchParams(target)
    await act(async () => root.render(<OwnGuildTrendPage />))
    await click(container.querySelectorAll<HTMLButtonElement>('nav button')[1])
    search.params = search.setParams.mock.calls[0][0](search.params)
    await act(async () => root.render(<OwnGuildTrendPage />))
    expect(fetchGuildTrends).toHaveBeenNthCalledWith(1, { ...target, startDate: undefined, endDate: undefined })
    expect(fetchGuildTrends).toHaveBeenNthCalledWith(2, { ...target, view: 'bonus', startDate: undefined, endDate: undefined })
  })

  it('does not show the previous guild while a different target loads', async () => {
    search.params = new URLSearchParams({ regionId: '408', unionId: '3111907704' })
    await act(async () => root.render(<OwnGuildTrendPage />))
    expect(container.querySelector('.page-sub')?.textContent).toContain('测试盟')

    let finish!: (value: OwnGuildTrendResponse) => void
    fetchGuildTrends.mockReturnValueOnce(new Promise<OwnGuildTrendResponse>(resolve => { finish = resolve }))
    search.params = new URLSearchParams({ regionId: '411', unionId: '3111907705' })
    await act(async () => root.render(<OwnGuildTrendPage />))

    expect(container.querySelector('.page-sub')?.textContent).not.toContain('测试盟')
    expect(tableRows()).toHaveLength(0)
    expect(container.querySelector('a.back-link')?.getAttribute('href')).toBe('/guild/cross/411/3111907705')
    await act(async () => finish({ ...fixture, guildName: '目标盟' }))
    expect(container.querySelector('.page-sub')?.textContent).toContain('目标盟')
  })

  it.each(['', 'bonus'])('keeps the server default for view=%s without snapping to collection days', async (view) => {
    search.params = new URLSearchParams(view ? { view } : {})
    fetchGuildTrends.mockResolvedValue({
      ...fixture,
      startDate: '2026-11-01',
      endDate: '2026-12-01',
      availableDates: ['2026-11-04', '2026-11-28'],
      bonusAvailableDates: ['2026-11-28'],
    })
    await act(async () => root.render(<OwnGuildTrendPage />))

    expect(displayedDates()).toEqual(['2026-11-01', '2026-12-01'])
    expect(fetchGuildTrends).toHaveBeenCalledTimes(1)
    expect(fetchGuildTrends).toHaveBeenCalledWith({ ...(view === 'bonus' ? { view: 'bonus' } : {}), startDate: undefined, endDate: undefined })
    expect(search.setParams).not.toHaveBeenCalled()
  })

  it('sends explicitly selected dates on the first request even if one endpoint has no record', async () => {
    search.params = new URLSearchParams({ view: 'bonus', startDate: '2026-11-04', endDate: '2026-11-28' })
    await act(async () => root.render(<OwnGuildTrendPage />))

    expect(displayedDates()).toEqual(['2026-11-04', '2026-11-28'])
    expect(fetchGuildTrends).toHaveBeenCalledTimes(1)
    expect(fetchGuildTrends).toHaveBeenCalledWith({ startDate: '2026-11-04', endDate: '2026-11-28' })
    expect(search.setParams).not.toHaveBeenCalled()
  })
})

describe('guild trend ranking filter and nonnegative improvement', () => {
  it('shows all five power options and applies limits after sorting without changing the summary', async () => {
    await act(async () => root.render(<OwnGuildTrendPage />))
    expect(tableRows()).toHaveLength(33)
    expect(tableRows().at(-1)?.cells[4].textContent).toBe('—')
    expect(firstName()).toBe('成员1')
    expect(buttons().map((button) => button.textContent)).toEqual(['全部', '前五', '前十', '前二十', '前三十'])
    expect(buttons()[0].getAttribute('aria-pressed')).toBe('true')
    const unfiltered = summary()
    fetchGuildTrends.mockClear()
    for (const [index, count] of [[1, 5], [2, 10], [3, 20], [4, 30]] as const) {
      await click(buttons()[index])
      expect(tableRows()).toHaveLength(count)
      expect(buttons()[index].getAttribute('aria-pressed')).toBe('true')
    }
    await click(buttons()[1])
    await click(container.querySelector('button[aria-label="按战力提升排序，当前默认"]'))
    expect(tableRows()).toHaveLength(5)
    expect(firstName()).toBe('成员16')
    expect(tableRows()[0].cells[4].textContent).toBe('0% (0)')
    expect(tableRows()[0].cells[4].classList).not.toContain('guild-trend-negative')
    expect(summary()).toBe(unfiltered)
    await click(buttons()[0])
    expect(tableRows()).toHaveLength(33)
    expect(fetchGuildTrends).not.toHaveBeenCalled()
  })

  it('takes the first five bonus rows after ascending sort and distinguishes zero from missing', async () => {
    search.params.set('view', 'bonus')
    await act(async () => root.render(<OwnGuildTrendPage />))
    expect(container.querySelector('#guild-trend-bonus-title')).not.toBeNull()
    expect(tableRows()).toHaveLength(33)
    expect(tableRows()[0].cells[4].textContent).toBe('+1.5%')
    expect(tableRows()[0].cells[5].textContent).toBe('0')
    expect(tableRows()[0].cells[6].textContent).toBe('+1.5%')
    expect(tableRows().at(-1)?.cells[5].textContent).toBe('—')
    const unfiltered = summary()
    fetchGuildTrends.mockClear()
    await click(buttons()[1])
    await click(container.querySelector('button[aria-label="按增减和提升排序，当前默认"]'))
    expect(tableRows()).toHaveLength(5)
    expect(firstName()).toBe('成员16')
    expect(tableRows()[0].cells[4].textContent).toBe('0')
    expect(tableRows()[0].cells[6].textContent).toBe('0')
    expect(tableRows()[0].cells[6].classList).not.toContain('guild-trend-negative')
    expect(summary()).toBe(unfiltered)
    expect(fetchGuildTrends).not.toHaveBeenCalled()
  })
})
