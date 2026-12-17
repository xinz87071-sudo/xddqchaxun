// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JiuyouHalf, JiuyouPublicGroup, JiuyouPublicPageData } from '../localData/types'
import { JiuyouPage } from './JiuyouPage'

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  params: new URLSearchParams(),
  setParams: vi.fn(),
}))

vi.mock('../localData/client', () => ({ fetchLocalJiuyouPage: mocks.load, newPointsVisit: () => 'fixture-visit-0001' }))
vi.mock('../router', () => ({ useSearchParams: () => [mocks.params, mocks.setParams] }))

function roster(labels: string[], half: JiuyouHalf = 'upper'): JiuyouPublicPageData {
  const groups = labels.map((label, index): JiuyouPublicGroup => ({
    key: String(index),
    label,
    tier: /^(神威|巅峰)/.test(label) ? 'divine' : 'elite',
    settled: label !== '神威B',
    alliances: [{ name: `${label}妖盟`, seedRank: 2, finalRank: 1, leaderName: '盟主', power: '1234', score: 4, overallRank: 1 }],
  }))
  return {
    capture: { eventMonth: '2026-11', weekIndex: 3, zone: 7, half, publishedAt: '', groups },
    navigation: {
      eventMonth: '2026-11', weekIndex: 3,
      periods: [{ eventMonth: '2026-11', weeks: [3], finalWeeks: [3] }],
      rows: [{ zone: 7, half, groups }],
    },
    monthly: { eventMonth: '2026-11', rows: [] },
  }
}

let root: Root
let container: HTMLDivElement
const scrollTo = vi.fn<(options?: ScrollToOptions | number, y?: number) => void>()
const groupPanels = () => [...container.querySelectorAll<HTMLElement>('.jiuyou-group-panel')]
const currentGroup = () => [...container.querySelectorAll<HTMLButtonElement>('aside button[aria-haspopup="listbox"]')].at(-1)!

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.params = new URLSearchParams('month=2026-11&week=3&zone=7&half=upper')
  mocks.load.mockReset()
  mocks.setParams.mockReset()
  scrollTo.mockClear()
  vi.spyOn(window, 'scrollTo').mockImplementation(scrollTo)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('renders the whole weekly half and syncs scroll and dropdown without reloading', async () => {
  mocks.load.mockResolvedValue(roster(['精锐B', '神威C', '神威A', '精锐A', '神威B']))
  await act(async () => root.render(<JiuyouPage />))
  expect(groupPanels().map((panel) => panel.querySelector('h2')?.textContent?.split(' · ').at(-1)?.trim()))
    .toEqual(['神威A', '神威B', '神威C', '精锐A', '精锐B'])
  expect(container.textContent).not.toContain('跳到分组')
  expect(container.querySelector('.jiuyou-page-main button[aria-haspopup="listbox"]')).toBeNull()
  const tables = groupPanels().map((panel) => panel.querySelector('table'))
  expect(tables.every(Boolean)).toBe(true)

  let y = 540
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y)
  groupPanels().forEach((panel, index) => vi.spyOn(panel, 'getBoundingClientRect')
    .mockImplementation(() => ({ top: 100 + index * 500 - y }) as DOMRect))
  await act(async () => {
    window.dispatchEvent(new Event('scroll'))
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  })
  expect(currentGroup().textContent).toBe('神威B')
  await act(async () => currentGroup().click())
  await act(async () => [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    .find((option) => option.textContent === '精锐A')!.click())
  expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: expect.any(Number) }))
  expect((scrollTo.mock.lastCall?.[0] as ScrollToOptions)?.top).toBeGreaterThan(1400)
  expect(currentGroup().textContent).toBe('精锐A')
  expect(groupPanels()).toHaveLength(5)
  expect(mocks.load).toHaveBeenCalledTimes(1)
  y = 0
})

it('keeps a shared group link and each final panel’s ranking state independent', async () => {
  mocks.params = new URLSearchParams('month=2026-11&week=3&zone=7&phase=final&group=群英对决C')
  mocks.load.mockResolvedValue(roster(['群英对决D', '群英对决B', '巅峰对决', '群英对决C', '群英对决A'], 'final'))
  await act(async () => root.render(<JiuyouPage />))
  expect(groupPanels().map((panel) => panel.querySelector('h2')?.textContent?.split(' · ').at(-1)?.trim()))
    .toEqual(['巅峰对决', '群英对决A', '群英对决B', '群英对决C', '群英对决D'])
  expect(scrollTo).toHaveBeenCalled()
  expect(currentGroup().textContent).toBe('群英对决C')
  const [peak, first] = groupPanels()
  expect(peak.textContent).toContain('九幽冠军')
  expect(first.textContent).not.toContain('九幽冠军')
  await act(async () => [...peak.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '初始状态')!.click())
  expect(peak.querySelector('th')?.textContent).toBe('初始排名')
  expect(first.querySelector('th')?.textContent).toBe('结束排名')
})

it('does not render a weekly fallback as the requested final', async () => {
  mocks.params = new URLSearchParams('month=2026-11&week=3&zone=7&phase=final')
  mocks.load.mockResolvedValue(roster(['神威A']))
  await act(async () => root.render(<JiuyouPage />))
  expect(groupPanels()).toHaveLength(0)
  expect(container.textContent).toContain('当前战区暂无已发布的九幽决赛分组')
})

it('下周预测沿用当前半区，展示预测组并支持跳组，未生成时不混入本周表格', async () => {
  const data = roster(['神威A'])
  const forecast: NonNullable<JiuyouPublicPageData['forecast']> = {
    eventMonth: '2026-11', zone: 7, half: 'upper', fromWeek: 3, targetWeek: 4, generatedAt: '2026-11-21T00:00:00Z',
    divineOffset: 1, divineGroupCount: 5, eliteGroupCount: 6, promotionMode: 'preslotted',
    groups: ['神威B', '精锐A'].map((label, i) => ({
      label, tier: i ? 'elite' : 'divine',
      members: [{ seed: 1, name: label + '预测盟', power: 12345, source: i ? '原精锐' : '精锐晋升', sourceRank: 1 }],
    })),
  }
  mocks.load.mockResolvedValueOnce(data).mockResolvedValue({ ...data, forecast })
  await act(async () => root.render(<JiuyouPage />))
  await act(async () => [...container.querySelectorAll<HTMLButtonElement>('[role=radio]')].find(b => b.textContent === '下周预测')!.click())
  expect(mocks.load.mock.lastCall?.[0]).toMatchObject({ forecast: true, weekIndex: 3, half: 'upper', zone: 7 })
  expect(container.textContent).toContain('第 4 周预测')
  expect(container.textContent).not.toContain('占位估算')
  expect(container.textContent).not.toContain('查看预测图')
  for (const panel of groupPanels()) {
    expect([...panel.querySelectorAll('th')].map(cell => cell.textContent)).toEqual(['预计排名', '妖盟', '战力'])
    expect(panel.querySelectorAll('tbody tr:first-child td')).toHaveLength(3)
  }
  expect(groupPanels()).toHaveLength(2)
  await act(async () => currentGroup().click())
  await act(async () => [...container.querySelectorAll<HTMLButtonElement>('[role=option]')].find(o => o.textContent === '精锐A')!.click())
  expect(currentGroup().textContent).toBe('精锐A')
  mocks.load.mockResolvedValue(data)
  await act(async () => container.querySelector<HTMLButtonElement>('[title="重新加载九幽分组"]')!.click())
  expect(groupPanels()).toHaveLength(0)
  expect(container.textContent).toContain('当前半区暂无下周分组预测')
})

it('战力榜分享直达较早发布的战区，并可切换到最新周战区', async () => {
  mocks.params = new URLSearchParams('month=2026-11&zone=8&view=power')
  const data = roster(['神威A'])
  mocks.load.mockImplementation(async ({ zone }) => ({
    ...data, capture: null,
    zonePower: {
      zone, availableZones: [7, 8], eventMonth: '2026-11', weekIndex: zone === 8 ? 2 : 3,
      rows: [{ rank: 1, name: '参赛盟' + zone, power: '999', groupLabel: '精锐A', half: 'lower', tier: 'elite' }],
    },
  }))
  await act(async () => root.render(<JiuyouPage />))
  expect(container.textContent).toContain('参赛盟8')
  expect(container.textContent).toContain('第 2 周')
  expect(mocks.load.mock.calls.every(([options]) => options.zone === 8)).toBe(true)
  await act(async () => currentGroup().click())
  const options = [...container.querySelectorAll<HTMLButtonElement>('[role=option]')]
  expect(options.map(o => o.textContent)).toEqual(['第 7 战区', '第 8 战区'])
  await act(async () => options[0].click())
  expect(container.textContent).toContain('参赛盟7')
  expect(container.textContent).not.toContain('参赛盟8')
})

it('战力榜缺少所选月份时不跳到其他月份', async () => {
  mocks.params = new URLSearchParams('month=2026-10&zone=7&view=power')
  const data = roster(['神威A'])
  mocks.load.mockResolvedValue({
    ...data, capture: null, navigation: { ...data.navigation, eventMonth: '2026-10', weekIndex: 0, rows: [] },
    zonePower: { zone: 7, availableZones: [], eventMonth: '2026-10', weekIndex: 0, rows: [] },
  })
  await act(async () => root.render(<JiuyouPage />))
  expect(container.textContent).toContain('2026-10')
  expect(container.textContent).toContain('暂无已发布的九幽分组')
  expect(mocks.load.mock.calls.every(([options]) => options.eventMonth === '2026-10')).toBe(true)
})

it('战区战力榜与预测独立请求，切回本周时不混入战区表格', async () => {
  const data = roster(['神威A'])
  const board = {
    zone: 7, eventMonth: '2026-11', weekIndex: 3,
    mountainRange: { minSid: 3, maxSid: 9, startName: '华山', endName: '嵩山' },
    rows: [{ rank: 1, name: '战区甲盟', power: '999', groupLabel: '精锐A', half: 'lower', tier: 'elite' }],
  }
  mocks.load.mockImplementation(async (options) => options.zonePower ? { ...data, zonePower: board } : data)
  await act(async () => root.render(<JiuyouPage />))
  const switchTo = async (name: string) => act(async () => {
    Array.from(container.querySelectorAll<HTMLButtonElement>('[role=radio]')).find(b => b.textContent === name)!.click()
  })
  await switchTo('战区战力榜')
  expect(mocks.load.mock.lastCall?.[0]).toMatchObject({ zonePower: true, forecast: false, zone: 7, weekIndex: undefined, half: undefined })
  expect(container.textContent).toContain('战区甲盟')
  expect(container.textContent).toContain('华山（#3）')
  expect(container.textContent).not.toContain('神威A妖盟')
  await switchTo('本周分组')
  expect(container.textContent).not.toContain('战区甲盟')
  expect(container.textContent).toContain('神威A妖盟')
})
