// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  kind: 'union' as 'union' | 'member', status: 'running', stop: vi.fn(), start: vi.fn(), supportsConcurrency: true,
  rating: false, ratingStatus: vi.fn(), pool: {} as { poolSize?: number; preparation?: { completed: number; total: number } },
  receipt: undefined as number | undefined,
}))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { role: 'admin' }, loading: false }) }))
vi.mock('../components/AdminSidebar', () => ({ AdminSidebar: ({ onSelect }: { onSelect: (id: string) => void }) =>
  <button onClick={() => onSelect('admin-collection')}>fixture collection</button> }))
vi.mock('../components/AdminManualRatingBackfillPanel', () => ({ AdminManualRatingBackfillPanel: () => null }))
vi.mock('../api/endpoints', async original => ({ ...await original<Record<string, unknown>>(), fetchAdminSiteStats: async () => null }))
vi.mock('../localData/client', async original => ({ ...await original<Record<string, unknown>>(),
  fetchActiveFullPoolJobs: async () => ({
    concurrencyLimits: fixture.supportsConcurrency ? { union: 64, member: 64, rating: 64 } : undefined,
    concurrencyDefaults: { union: 6, member: 9, rating: 12 },
    jobs: fixture.status === 'stopped' ? [] : [{ jobId: 'fixture', kind: fixture.kind, status: fixture.status, concurrency: fixture.receipt }],
    ratingJob: fixture.rating ? { jobId: 'rating-fixture', mode: 'only-pending-month', concurrency: 20 } : null,
  }),
  fetchRatingUpdateJob: (...args: unknown[]) => fixture.ratingStatus(...args),
  fetchLocalCrossCoverage: async () => ({ summary: { total: 0, covered: 0, missing: 0 }, rows: [] }),
  fetchFullUnionUpdateJob: async () => ({ ...fixture.pool, id: 'fixture', type: 'full-union-update', status: fixture.status,
    completed: 2, total: 10, success: 2, stale: 0, failed: 0, message: fixture.status === 'stopped' ? '已停止；已入库数据保留' : 'fixture running' }),
  fetchFullMemberUpdateJob: async () => ({ ...fixture.pool, id: 'fixture', type: 'full-member-update', status: fixture.status,
    unionCompleted: 2, unionTotal: 10, memberCompleted: 4, memberTotal: 20, unionFailed: 0, attributeFailed: 0,
    message: fixture.status === 'stopped' ? '已停止；已入库数据保留' : 'fixture running' }),
  startFullUnionUpdate: (options: unknown) => fixture.start('union', options),
  startFullMemberUpdate: (options: unknown) => fixture.start('member', options),
  startMonthlyRatingUpdate: (options: unknown) => fixture.start('rating', options),
  stopFullPoolUpdate: (...args: unknown[]) => fixture.stop(...args),
}))
import { AdminPage } from './AdminPage'

let root: Root | undefined, element: HTMLDivElement
function button(label: string) { return [...element.querySelectorAll('button')].find(item => item.textContent === label) }
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  fixture.status = 'running'
  window.localStorage.clear()
  fixture.supportsConcurrency = true
  fixture.kind = 'union'
  fixture.rating = false
  fixture.pool = {}
  fixture.receipt = undefined
  fixture.start.mockReset()
  fixture.ratingStatus.mockReset().mockResolvedValue({
    id: 'rating-fixture', status: 'running', concurrency: 3, total: 3, success: 0, failed: 0, skipped: 0, results: [],
  })
  fixture.stop.mockImplementation(async () => { fixture.status = 'stopping'; return { jobId: 'fixture', status: 'stopping' } })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network in UI fixture') }))
  element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { await act(async () => root?.unmount()); element.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it.each(['union', 'member'] as const)('restores a %s job and stops it only after the terminal poll', async kind => {
  fixture.kind = kind
  await act(async () => root!.render(<AdminPage />))
  await act(async () => button('fixture collection')!.click())
  const label = kind === 'union' ? '停止战力更新' : '停止成员更新'
  expect(button(label)).toBeDefined()
  await act(async () => button(label)!.click())
  expect(fixture.stop).toHaveBeenCalledExactlyOnceWith(kind, 'fixture')
  expect(element.textContent).toContain('停止中（可重试）')
  // Stopping one batch keeps its own duplicate protection, not a site-wide lock.
  const otherKindButton = kind === 'union' ? '更新全部成员' : '更新全部妖盟'
  expect(button(otherKindButton)?.disabled).toBe(false)
  expect(button('更新中…')?.disabled).toBe(true)
  fixture.status = 'stopped'
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(element.textContent).toContain('已停止；已入库数据保留')
  expect(button('停止中（可重试）')).toBeUndefined()
  expect(button('更新全部成员')?.disabled).toBe(false)
})

it('does not remove stop controls or unlock a new job when a stop request fails', async () => {
  fixture.kind = 'member'
  fixture.stop.mockRejectedValueOnce(new Error('fixture network failure'))
  await act(async () => root!.render(<AdminPage />))
  await act(async () => button('fixture collection')!.click())
  await act(async () => button('停止成员更新')!.click())
  expect(element.textContent).toContain('fixture network failure')
  expect(button('停止成员更新')).toBeDefined()
  expect(button('更新全部妖盟')?.disabled).toBe(false)
  expect(button('更新中…')?.disabled).toBe(true)
})

it('keeps the three concurrency choices independent for full and pending updates', async () => {
  fixture.status = 'stopped'
  fixture.start.mockRejectedValue(new Error('fixture: stop before polling'))
  await act(async () => root!.render(<AdminPage />))
  await act(async () => button('fixture collection')!.click())
  const rows = [
    ['union', '全妖盟战力更新', 32, 'onlyPendingToday', '更新今日未成功', '更新全部妖盟'],
    ['member', '全妖盟成员每日更新', 64, 'onlyPendingToday', '更新今日未成功', '更新全部成员'],
    ['rating', '成员评级更新', 48, 'onlyPendingMonth', '更新本月待补全', '一键更新所有'],
  ] as const
  const menu = (title: string) => element.querySelector<HTMLSelectElement>('select[aria-label="' + title + '并发数"]')!
  for (const [, title, value] of rows) {
    const field = menu(title)
    expect(field.value).toBe('')
    await act(async () => { field.value = String(value); field.dispatchEvent(new Event('change', { bubbles: true })) })
  }
  for (const [kind, title, value, flag, pending, full] of rows) {
    const field = menu(title)
    expect(field.value).toBe(String(value))
    for (const text of [pending, full]) {
      const action = [...field.closest('section')!.querySelectorAll('button')].find(b => b.textContent === text)!
      await act(async () => action.click())
      expect(fixture.start).toHaveBeenLastCalledWith(kind, { [flag]: text === pending, concurrency: value })
    }
  }
  expect(fixture.start).toHaveBeenCalledTimes(6)
})

it('does not send a selected pool size to a backend which would silently use its default', async () => {
  fixture.status = 'stopped'
  fixture.supportsConcurrency = false
  await act(async () => root!.render(<AdminPage />))
  await act(async () => button('fixture collection')!.click())
  const select = element.querySelector<HTMLSelectElement>('select[aria-label="全妖盟战力更新并发数"]')!
  await act(async () => { select.value = '24'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await act(async () => button('更新全部妖盟')!.click())
  expect(fixture.start).not.toHaveBeenCalled()
  expect(element.textContent).toContain('任务未启动')
})

it('restores selected sizes after remount and clears only the row reset to default', async () => {
  fixture.status = 'stopped'
  fixture.start.mockRejectedValue(new Error('offline fixture'))
  const open = async () => {
    await act(async () => root!.render(<AdminPage />))
    await act(async () => button('fixture collection')!.click())
  }
  const change = async (i: number, value: string) => {
    const control = menus()[i]
    await act(async () => { control.value = value; control.dispatchEvent(new Event('change', { bubbles: true })) })
  }
  const menus = () => Array.from(element.querySelectorAll<HTMLSelectElement>('select[aria-label$="并发数"]'))
  await open()
  await change(0, '24')
  await change(1, '16')
  await change(2, '32')
  await act(async () => root!.unmount())
  root = createRoot(element)
  await open()
  expect(menus().map(field => field.value)).toEqual(['24', '16', '32'])
  await act(async () => button('更新全部妖盟')!.click())
  expect(fixture.start).toHaveBeenCalledWith('union', { onlyPendingToday: false, concurrency: 24 })
  await change(1, '')
  await act(async () => root!.unmount())
  root = createRoot(element)
  await open()
  expect(menus().map(field => field.value)).toEqual(['24', '', '32'])
})

it('restores a different browser’s active rating separately from members, including the actual allocation', async () => {
  fixture.rating = true
  fixture.receipt = 18
  fixture.pool = { poolSize: 7 }
  window.localStorage.setItem('wendingtai:admin:concurrency:v1:rating', '32')
  await act(async () => root!.render(<AdminPage />))
  await act(async () => button('fixture collection')!.click())
  expect(fixture.ratingStatus).toHaveBeenCalledWith('rating-fixture')
  expect(button('停止成员更新')).toBeUndefined()
  expect(button('更新全部成员')?.disabled).toBe(false)
  expect(button('停止战力更新')).toBeDefined()
  const rating = element.querySelector<HTMLSelectElement>('select[aria-label="成员评级更新并发数"]')!
  expect(rating.value).toBe('32')
  expect(rating.disabled).toBe(true)
  expect(rating.closest('label')!.textContent).toContain('后台已采用上限 20 · 实际分配 3')
  expect(element.textContent).toContain('后台已采用上限 18 · 可用账号 7')
  expect(element.textContent).toContain('默认 (9)')
  expect(fixture.start).not.toHaveBeenCalled()
  fixture.ratingStatus.mockRejectedValueOnce(new Error('temporary outage'))
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(rating.disabled).toBe(true)
  expect(element.textContent).toContain('成员评级进度暂时不可用')
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(element.textContent).not.toContain('成员评级进度暂时不可用')
  expect(fixture.ratingStatus).toHaveBeenCalledTimes(3)
})

it.each(['union', 'member'] as const)('shows %s preparation between validation and the first result, then clears it', async kind => {
  fixture.kind = kind
  fixture.pool = { poolSize: 4, preparation: { completed: 2, total: 4 } }
  await act(async () => root!.render(<AdminPage />))
  await act(async () => button('fixture collection')!.click())
  expect(element.textContent).toContain('正在核对跨服范围')
  const bar = element.querySelector<HTMLProgressElement>('progress[aria-label="跨服范围核对进度"]')!
  expect(bar.value).toBe(2)
  expect(bar.max).toBe(4)
  fixture.pool.preparation!.completed = 4
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(element.textContent).toContain('正在分配任务')
  fixture.pool = { poolSize: 4 }
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(element.textContent).not.toContain('正在分配任务')
  expect(element.textContent).not.toContain('正在核对跨服范围')
})

it('uses backend receipts rather than the selection and handles unavailable browser storage', async () => {
  fixture.status = 'stopped'
  fixture.start.mockResolvedValue({ jobId: 'fixture', status: 'running', concurrency: 8 })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage disabled') })
  await act(async () => root!.render(<AdminPage />))
  await act(async () => button('fixture collection')!.click())
  const select = element.querySelector<HTMLSelectElement>('select[aria-label="全妖盟战力更新并发数"]')!
  await act(async () => { select.value = '17'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(element.textContent).toContain('仅在当前页面有效')
  fixture.status = 'running'
  await act(async () => button('更新全部妖盟')!.click())
  expect(fixture.start).toHaveBeenCalledWith('union', { onlyPendingToday: false, concurrency: 17 })
  expect(element.textContent).toContain('后台已采用上限 8')
  expect(element.textContent).not.toContain('后台已采用上限 17')
})
