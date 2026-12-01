// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupremeDailyRecalculationState } from '../../shared/supremeDailyRecalculation'
import type { AdminRatingManagement } from '../localData/ratingManagement'
import { AdminRatingManagementPanel } from './AdminRatingManagementPanel'

const overview: AdminRatingManagement = {
  ratingMonth: '2026-12',
  generatedAt: '',
  dataAvailable: true,
  message: null,
  summary: {
    totalRegions: 0, missingRegions: 0, completeRegions: 0, unknownRegions: 0, unmappedUnions: 0,
    totalUnions: 0, totalMembers: 0, ratedMembers: 0, missingMembers: 0, estimatedAccounts: 0,
    candidateAccounts: 0, unassignedRegions: 0,
  },
  regions: [],
}
const endpoint = '/local-admin/supreme-daily/recalculate'
const idle: SupremeDailyRecalculationState = { enabled: true, day: '2026-12-01', status: 'idle', startedAt: null, finishedAt: null }
const running: SupremeDailyRecalculationState = { ...idle, status: 'running', startedAt: '2026-12-01T01:10:00.000Z' }

async function renderPanel(requestStatus: (method: string) => Response | Promise<Response>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === endpoint) return requestStatus(init?.method ?? 'GET')
    if (url === '/local-admin/rating-management') return Response.json(overview)
    throw new Error(`Unexpected request: ${url}`)
  })
  vi.stubGlobal('fetch', fetch)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => root.render(<AdminRatingManagementPanel />))
  const button = () => [...container.querySelectorAll('button')].find((element) =>
    element.textContent?.includes('重新计算今日至尊线'))
  const requests = () => fetch.mock.calls.filter(([url]) => url === endpoint).map(([, init]) => init?.method ?? 'GET')
  return { container, button, requests, unmount: async () => {
    await act(async () => root.unmount())
    container.remove()
  } }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('manual Supreme recalculation in rating management', () => {
  it('only submits on click, prevents duplicate submissions, and waits for publication before showing success', async () => {
    vi.useFakeTimers()
    let finishRequest!: (response: Response) => void
    let status = idle
    const view = await renderPanel((method) => method === 'POST'
      ? new Promise<Response>((resolve) => { finishRequest = resolve })
      : Response.json(status))
    try {
      expect(view.requests()).toEqual(['GET'])
      const start = view.button()
      expect(start?.closest('.arm-header')).not.toBeNull()
      expect(start?.disabled).toBe(false)
      await act(async () => { start?.click(); start?.click() })
      expect(view.requests()).toEqual(['GET', 'POST'])
      expect(view.button()?.disabled).toBe(true)
      expect(view.container.textContent).not.toContain('重算完成')
      status = running
      await act(async () => finishRequest(Response.json(running, { status: 202 })))
      expect(view.container.textContent).toContain('正在计算今日至尊线')
      expect(view.button()?.disabled).toBe(true)
      status = { ...running, status: 'complete', finishedAt: '2026-12-01T01:15:27.000Z' }
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
      expect(view.requests()).toEqual(['GET', 'POST', 'GET'])
      expect(view.container.textContent).toContain('重算完成')
      expect(view.container.querySelector('time')?.textContent).toBe('09:15:27')
      expect(view.button()?.disabled).toBe(false)
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
      expect(view.requests()).toEqual(['GET', 'POST', 'GET'])
    } finally { await view.unmount() }
  })

  it('resumes status monitoring on reopen and reports failure without claiming publication', async () => {
    vi.useFakeTimers()
    let status = running
    const view = await renderPanel(() => Response.json(status))
    try {
      expect(view.button()?.disabled).toBe(true)
      expect(view.container.textContent).toContain('正在计算今日至尊线')
      status = { ...running, status: 'failed', finishedAt: '2026-12-01T01:15:27.000Z' }
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
      expect(view.requests()).toEqual(['GET', 'GET'])
      expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('重算失败')
      expect(view.container.textContent).not.toContain('重算完成')
      expect(view.button()?.disabled).toBe(false)
    } finally { await view.unmount() }
  })

  it('explains that on-demand mode cannot manually publish a daily result', async () => {
    const view = await renderPanel(() => Response.json({ ...idle, enabled: false }))
    try {
      expect(view.button()?.disabled).toBe(true)
      expect(view.container.textContent).toContain('未启用每日发布模式')
      await act(async () => view.button()?.click())
      expect(view.requests()).toEqual(['GET'])
    } finally { await view.unmount() }
  })
})
