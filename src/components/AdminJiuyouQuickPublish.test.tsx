// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JiuyouCapture } from '../localData/types'

const api = vi.hoisted(() => ({
  rows: [] as JiuyouCapture[],
  confirm: vi.fn<(id: string) => Promise<{ capture: JiuyouCapture }>>(),
  publish: vi.fn<(id: string) => Promise<{ capture: JiuyouCapture }>>(),
}))
vi.mock('../localData/client', async (original) => ({
  ...await original<Record<string, unknown>>(),
  fetchJiuyouAccounts: async () => ({ rows: [] }),
  fetchJiuyouCaptures: async () => ({ rows: api.rows, activeJobId: null, defaultPeriod: { eventMonth: '2026-12', weekIndex: 2 } }),
  confirmJiuyouCapture: api.confirm,
  publishJiuyouCapture: api.publish,
}))
import { AdminJiuyouPanel } from './AdminJiuyouPanel'

const now = '2026-12-15T08:00:00Z'
function card(id: string, zone: number, overrides: Partial<JiuyouCapture> = {}): JiuyouCapture {
  return {
    id, zone, eventMonth: '2026-12', weekIndex: 2, resultWeekIndex: 1, createdAt: now,
    status: 'pending_review', reviewedAt: null, publishedAt: null, half: 'upper',
    detectedZone: zone, detectedHalf: 'upper', primaryGameType: 3, primaryGroupId: 100001,
    hasSettledScores: false,
    groups: [{ gameType: 3, groupId: 100001, groupLabel: '小组1', tier: 'divine', alliances: [] }],
    ...overrides,
  }
}

let root: Root
let el: HTMLDivElement
const button = (label: string) => [...el.querySelectorAll('button')].find((b) => b.textContent === label)!
const all = () => el.querySelector<HTMLButtonElement>('[data-jiuyou-publish-all]')!
const render = async () => { await act(async () => root.render(<AdminJiuyouPanel />)) }
const click = async (target: HTMLButtonElement) => { await act(async () => target.click()) }
const reviewed = (id: string): JiuyouCapture => ({ ...api.rows.find((row) => row.id === id)!, status: 'confirmed', reviewedAt: now })

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  api.rows = [card('pending', 1)]
  api.confirm.mockReset().mockImplementation(async (id) => ({ capture: reviewed(id) }))
  api.publish.mockReset().mockImplementation(async (id) => ({ capture: { ...reviewed(id), publishedAt: now } }))
  el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
})
afterEach(async () => {
  await act(async () => root.unmount())
  el.remove()
  vi.unstubAllGlobals()
})

it('reviews then publishes a pending card once, keeping other cards and the revoke action', async () => {
  api.rows.push(card('other', 2))
  await render()
  const single = button('审核并发布')
  await act(async () => { single.click(); single.click() })
  expect(api.confirm).toHaveBeenCalledExactlyOnceWith('pending')
  expect(api.publish).toHaveBeenCalledExactlyOnceWith('pending')
  expect(api.confirm.mock.invocationCallOrder[0]).toBeLessThan(api.publish.mock.invocationCallOrder[0])
  expect(button('撤回发布')).toBeDefined()
  expect(button('审核并发布')).toBeDefined()
})

it('publishes only unpublished captures in the selected period and zone, skipping previously reviewed steps', async () => {
  api.rows.push(
    card('reviewed', 1, { status: 'confirmed', reviewedAt: now, half: 'lower' }),
    card('public', 1, { status: 'confirmed', reviewedAt: now, publishedAt: now }),
    card('other-zone', 2), card('last-week', 1, { weekIndex: 1 }), card('last-month', 1, { eventMonth: '2026-11' }),
  )
  await render()
  const zone = el.querySelectorAll<HTMLSelectElement>('.jiuyou-admin-filters select')[2]
  await act(async () => { zone.value = '1'; zone.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(all().textContent).toBe('一键审核并发布所有分组')
  await click(all())
  expect(api.confirm).toHaveBeenCalledExactlyOnceWith('pending')
  expect(api.publish.mock.calls).toEqual([['pending'], ['reviewed']])
  expect(all().disabled).toBe(true)
  expect(el.textContent).toContain('当前分组已全部发布')
})

it('continues after review and publication errors and retries only missing steps', async () => {
  api.rows.push(card('failed-publish', 2), card('ok', 3))
  api.confirm.mockRejectedValueOnce(new Error('审核暂不可用'))
  api.publish.mockRejectedValueOnce(new Error('发布暂不可用'))
  await render()
  await click(all())
  expect(api.publish.mock.calls).toEqual([['failed-publish'], ['ok']])
  expect(el.textContent).toContain('审核暂不可用')
  expect(el.textContent).toContain('发布暂不可用')
  expect(button('发布分组')).toBeDefined()
  api.confirm.mockClear()
  api.publish.mockClear()
  await click(all())
  expect(api.confirm).toHaveBeenCalledExactlyOnceWith('pending')
  expect(api.publish.mock.calls).toEqual([['pending'], ['failed-publish']])
  expect(el.textContent).not.toContain('暂不可用')
  expect(all().disabled).toBe(true)
})

it('holds the batch scope and stops conflicting actions while review is pending', async () => {
  let finish!: (result: { capture: JiuyouCapture }) => void
  api.confirm.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  await render()
  await click(all())
  expect(all().disabled).toBe(true)
  expect(el.querySelector<HTMLButtonElement>('[data-jiuyou-delete]')?.disabled).toBe(true)
  expect([...el.querySelectorAll<HTMLSelectElement>('.jiuyou-admin-filters select')].every((s) => s.disabled)).toBe(true)
  expect(api.publish).not.toHaveBeenCalled()
  await act(async () => finish({ capture: reviewed('pending') }))
  expect(api.publish).toHaveBeenCalledExactlyOnceWith('pending')
})
