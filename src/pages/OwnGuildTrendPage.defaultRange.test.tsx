// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { OwnGuildTrendPage } from './OwnGuildTrendPage'

const { fetchTrends, route } = vi.hoisted(() => ({
  fetchTrends: vi.fn(),
  route: { params: new URLSearchParams(), setParams: vi.fn() },
}))
vi.mock('../localData/client', () => ({ fetchGuildTrends: fetchTrends, newPointsVisit: () => 'fixture-trends-visit' }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { role: 'member' } }) }))
vi.mock('../router', () => ({ useSearchParams: () => [route.params, route.setParams], Link: 'a' }))

it.each([false, true])('preserves the range returned by the API or explicitly chosen in the URL (manual=%s)', async (manual) => {
  route.params = new URLSearchParams(manual ? 'view=bonus&startDate=2026-11-01&endDate=2026-12-03' : 'view=bonus')
  route.setParams.mockClear()
  const startDate = manual ? '2026-11-01' : '2026-12-03'
  const endDate = '2026-12-03'
  fetchTrends.mockReset().mockResolvedValue({
    startDate, endDate, memberCount: 0,
    availableDates: ['2026-11-28', endDate], bonusAvailableDates: ['2026-11-28', endDate],
    power: { rows: [] }, bonus: { rows: [] },
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    await act(async () => root.render(<OwnGuildTrendPage />))
    expect(['开始日期', '结束日期'].map(label => host.querySelector(`button[aria-label="${label}"] span`)?.textContent)).toEqual([startDate, endDate])
    expect(fetchTrends).toHaveBeenCalledTimes(1)
    expect(fetchTrends).toHaveBeenCalledWith(manual
      ? { startDate, endDate, regionId: undefined, unionId: undefined }
      : { view: 'bonus', startDate: undefined, endDate: undefined, regionId: undefined, unionId: undefined })
    expect(route.setParams).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
