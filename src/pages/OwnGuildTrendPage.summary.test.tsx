// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { OwnGuildTrendPage } from './OwnGuildTrendPage'

const { fetchTrends, params } = vi.hoisted(() => ({
  fetchTrends: vi.fn(),
  params: new URLSearchParams('view=bonus&startDate=2026-12-01&endDate=2026-12-04'),
}))
vi.mock('../localData/client', () => ({ fetchGuildTrends: fetchTrends, newPointsVisit: () => 'fixture-trends-visit' }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 1 } }) }))
vi.mock('../api/attributeTrendPreferences', () => ({
  fetchAttributeTrendPreferences: async () => ({ accountId: 1, columns: null }),
  saveAttributeTrendPreferences: async () => undefined,
}))
vi.mock('../router', () => ({ useSearchParams: () => [params, vi.fn()], Link: 'a' }))

const sample = (delta: string | null) => ({ current: '1000', delta })

async function withSummary(rows: object[], check: (host: HTMLElement) => void | Promise<void>) {
  const dates = ['2026-12-01', '2026-12-04']
  fetchTrends.mockResolvedValue({
    guildName: '测试盟', memberCount: rows.length, startDate: dates[0], endDate: dates[1],
    availableDates: dates, bonusAvailableDates: dates,
    power: { sampleCount: 0, rows: [] },
    bonus: { sampleCount: 0, improvedCount: 99, damageBuffDeltaTotal: 99999, damageReductionDeltaTotal: 88888, highest: { name: '旧汇总' }, rows },
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    await act(async () => root.render(<OwnGuildTrendPage />))
    await check(host)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
}

function readCards(host: HTMLElement) {
  return [...host.querySelectorAll('.guild-trend-summary .guild-trend-card')].map((card) => [
    card.querySelector('.card-title')?.textContent,
    card.querySelector('.guild-trend-card__value')?.textContent,
  ])
}

it('explains the historical peak comparison and the minimum data needed', async () => {
  await withSummary([{ name: '甲', attributes: { damage_buff: sample('0'), damage_reduction: sample(null) } }], (host) => {
    const note = host.querySelector('.guild-trend-note')?.textContent
    expect(note).toMatch(/所选区间内最高值.*区间开始前的历史最高值/)
    expect(note).toContain('两边各有至少一条有效记录')
    expect(note).toContain('未创新高显示 0')
    expect(note).toContain('任一边没有有效记录显示 —')

    const averageHints = [...host.querySelectorAll('.guild-trend-summary .card-title')]
      .filter((title) => title.textContent?.startsWith('人均'))
      .map((title) => title.getAttribute('title'))
    expect(averageHints).toEqual([
      expect.stringContaining('在所选区间内和开始前均有有效增伤记录'),
      expect.stringContaining('在所选区间内和开始前均有有效减伤记录'),
    ])
  })
})

it('averages each attribute over its valid samples and picks separate leaders from all rows', async () => {
  await withSummary([
    { name: '甲', bonusDelta: null, attributes: { damage_buff: sample('80'), damage_reduction: sample(null) } },
    { name: '乙', bonusDelta: 40, damageBuffDelta: 0, damageReductionDelta: 40 },
    { name: '丙', damageBuffDelta: 500, attributes: { damage_buff: sample(null), damage_reduction: sample('0.0') } },
    { name: '丁', attributes: { damage_buff: sample('-30'), damage_reduction: sample('0') } },
    { name: '戊', attributes: { strong_spirit: sample('100') } },
    { name: '己', attributes: { damage_reduction: sample(null) } },
  ], async (host) => {
    const expected = [
      ['有提升', '2 / 6 人'],
      ['人均增伤提升', '+2.7%'],
      ['人均减伤提升', '+1.3%'],
      ['个人最高', '增伤 +8% · 甲减伤 +4% · 乙'],
    ]
    expect(readCards(host)).toEqual(expected)
    const toggle = host.querySelector<HTMLInputElement>('input[aria-label="增伤提升"]')!
    await act(async () => toggle.click())
    expect(host.querySelector('button[aria-label^="按增伤提升排序"]')).toBeNull()
    expect(readCards(host)).toEqual(expected)
  })
})

it('keeps a valid zero distinct from a missing average and names no leader without positive growth', async () => {
  await withSummary([
    { name: '甲', attributes: { damage_buff: sample('0.0'), damage_reduction: sample(null) } },
    { name: '乙', attributes: { damage_buff: sample('-10') } },
  ], (host) => {
    expect(readCards(host)).toEqual([
      ['有提升', '0 / 2 人'],
      ['人均增伤提升', '0'],
      ['人均减伤提升', '—'],
      ['个人最高', '增伤 —减伤 —'],
    ])
  })
})
