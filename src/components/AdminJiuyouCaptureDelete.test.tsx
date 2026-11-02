// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import type { JiuyouCapture } from '../localData/types'

const fixture = vi.hoisted(() => ({ captures: [] as JiuyouCapture[], load: vi.fn() }))
vi.mock('../localData/client', async original => ({ ...await original<Record<string, unknown>>(),
  fetchJiuyouCaptures: () => fixture.load(),
  fetchJiuyouAccounts: async () => ({ rows: [] }),
}))
import { AdminJiuyouPanel } from './AdminJiuyouPanel'

let root: Root
let element: HTMLDivElement
let request: ReturnType<typeof vi.fn<typeof fetch>>
let confirmDelete: MockInstance<typeof window.confirm>

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true, captureId: 'delete-card' }))
  vi.stubGlobal('fetch', request)
  confirmDelete = vi.spyOn(window, 'confirm').mockReturnValue(true)
  const capture: JiuyouCapture = {
    id: 'delete-card', eventMonth: '2026-11', weekIndex: 1, resultWeekIndex: 0,
    createdAt: '2026-11-01T13:49:00Z', reviewedAt: '2026-11-01T14:00:00Z',
    publishedAt: '2026-11-01T14:01:00Z', status: 'confirmed', zone: 5, half: 'final',
    detectedZone: 5, detectedHalf: 'final', primaryGameType: 3, primaryGroupId: 100001,
    hasSettledScores: false,
    groups: [100001, 100002].map((groupId, index) => ({
      gameType: 3, groupId, groupLabel: `小组${index + 1}`, tier: 'divine',
      alliances: [{ seedRank: 1, unionId: String(100 + index), name: `妖盟${index + 1}`,
        leaderName: '盟主', power: '1000', score: null, overallRank: null,
        finalRank: index === 0 ? 1 : null }],
    })),
  }
  fixture.captures = [capture, { ...capture, id: 'keep-card', zone: 6, publishedAt: null, status: 'pending_review', reviewedAt: null }]
  fixture.load.mockReset().mockImplementation(async () => ({ rows: fixture.captures, activeJobId: null, defaultPeriod: { eventMonth: '2026-11', weekIndex: 1 } }))
  element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
})

afterEach(async () => {
  await act(async () => root.unmount())
  element.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const deleteButton = (id = 'delete-card') => element.querySelector<HTMLButtonElement>(`[data-jiuyou-delete="${id}"]`)
const render = async () => { await act(async () => root.render(<AdminJiuyouPanel />)) }

it('confirms the complete card identity and group count, then removes only the deleted card', async () => {
  await render()
  expect(deleteButton()).not.toBeNull()
  expect(element.querySelector<HTMLDetailsElement>('.jiuyou-review-details')?.open).toBe(false)
  const statusFilter = [...element.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === 'unsettled'))!
  await act(async () => {
    statusFilter.value = 'unsettled'
    statusFilter.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(element.querySelector('.jiuyou-group-toolbar select')?.querySelectorAll('option')).toHaveLength(1)
  await act(async () => deleteButton()!.click())
  const prompt = confirmDelete.mock.calls[0][0]
  expect(prompt).toContain('第 5 战区')
  expect(prompt).toContain('九幽决赛')
  expect(prompt).toContain('2026-11')
  expect(prompt).toContain('第 1 周')
  expect(prompt).toContain('2 个小组')
  expect(prompt).toContain('已发布')
  expect(request).toHaveBeenCalledExactlyOnceWith('/local-admin/jiuyou/captures/delete-card', {
    method: 'DELETE', credentials: 'include', headers: { Accept: 'application/json' },
  })
  expect(deleteButton()).toBeNull()
  expect(deleteButton('keep-card')).not.toBeNull()
  expect(element.querySelectorAll('.jiuyou-capture-record')).toHaveLength(1)
  expect(element.textContent).toContain('九幽分组已删除')
})

it('cancelling confirmation keeps both cards without sending a deletion', async () => {
  confirmDelete.mockReturnValue(false)
  await render()
  expect(deleteButton()).not.toBeNull()
  await act(async () => deleteButton()!.click())
  expect(request).not.toHaveBeenCalled()
  expect(element.querySelectorAll('.jiuyou-capture-record')).toHaveLength(2)
})

it('keeps the card on a server failure and lets the administrator retry', async () => {
  request.mockResolvedValueOnce(Response.json({ message: '该分组正在结算，请稍后重试' }, { status: 409 }))
  await render()
  expect(deleteButton()).not.toBeNull()
  await act(async () => deleteButton()!.click())
  expect(element.textContent).toContain('该分组正在结算，请稍后重试')
  expect(deleteButton()?.disabled).toBe(false)
  expect(element.querySelectorAll('.jiuyou-capture-record')).toHaveLength(2)
  await act(async () => deleteButton()!.click())
  expect(request).toHaveBeenCalledTimes(2)
  expect(deleteButton()).toBeNull()
})

it('blocks repeated deletion and conflicting actions only on the card being deleted', async () => {
  let finish!: (response: Response) => void
  request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await render()
  expect(deleteButton()).not.toBeNull()
  await act(async () => deleteButton()!.click())
  expect(deleteButton()?.disabled).toBe(true)
  expect(deleteButton('keep-card')?.disabled).toBe(false)
  expect(element.querySelector<HTMLButtonElement>('[data-jiuyou-export="delete-card"]')?.disabled).toBe(true)
  expect(element.querySelector<HTMLButtonElement>('[data-jiuyou-export="keep-card"]')?.disabled).toBe(false)
  await act(async () => deleteButton()!.click())
  expect(request).toHaveBeenCalledOnce()
  expect(confirmDelete).toHaveBeenCalledOnce()
  await act(async () => finish(Response.json({ ok: true, captureId: 'delete-card' })))
  expect(deleteButton()).toBeNull()
})

it('does not restore a deleted card when an earlier refresh finishes with stale rows', async () => {
  await render()
  let finishRefresh!: (value: unknown) => void
  fixture.load.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve }))
  const refresh = [...element.querySelectorAll('button')].find(button => button.textContent === '刷新')!
  await act(async () => refresh.click())
  await act(async () => deleteButton()!.click())
  expect(deleteButton()).toBeNull()
  await act(async () => finishRefresh({ rows: fixture.captures, activeJobId: null, defaultPeriod: { eventMonth: '2026-11', weekIndex: 1 } }))
  expect(deleteButton()).toBeNull()
  expect(deleteButton('keep-card')).not.toBeNull()
})
