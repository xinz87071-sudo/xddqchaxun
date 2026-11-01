// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ kind: 'union' as 'union' | 'member', status: 'running', stop: vi.fn() }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { role: 'admin' }, loading: false }) }))
vi.mock('../components/AdminSidebar', () => ({ AdminSidebar: ({ onSelect }: { onSelect: (id: string) => void }) =>
  <button onClick={() => onSelect('admin-collection')}>fixture collection</button> }))
vi.mock('../components/AdminManualRatingBackfillPanel', () => ({ AdminManualRatingBackfillPanel: () => null }))
vi.mock('../api/endpoints', async original => ({ ...await original<Record<string, unknown>>(), fetchAdminSiteStats: async () => null }))
vi.mock('../localData/client', async original => ({ ...await original<Record<string, unknown>>(),
  fetchActiveFullPoolJobs: async () => ({ jobs: fixture.status === 'stopped' ? [] : [{ jobId: 'fixture', kind: fixture.kind, status: fixture.status }] }),
  fetchLocalCrossCoverage: async () => ({ summary: { total: 0, covered: 0, missing: 0 }, rows: [] }),
  fetchFullUnionUpdateJob: async () => ({ id: 'fixture', type: 'full-union-update', status: fixture.status,
    completed: 2, total: 10, success: 2, stale: 0, failed: 0, message: fixture.status === 'stopped' ? '已停止；已入库数据保留' : 'fixture running' }),
  fetchFullMemberUpdateJob: async () => ({ id: 'fixture', type: 'full-member-update', status: fixture.status,
    unionCompleted: 2, unionTotal: 10, memberCompleted: 4, memberTotal: 20, unionFailed: 0, attributeFailed: 0,
    message: fixture.status === 'stopped' ? '已停止；已入库数据保留' : 'fixture running' }),
  stopFullPoolUpdate: (...args: unknown[]) => fixture.stop(...args),
}))
import { AdminPage } from './AdminPage'

let root: Root | undefined, element: HTMLDivElement
function button(label: string) { return [...element.querySelectorAll('button')].find(item => item.textContent === label) }
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  fixture.status = 'running'
  fixture.stop.mockImplementation(async () => { fixture.status = 'stopping'; return { jobId: 'fixture', status: 'stopping' } })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network in UI fixture') }))
  element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { await act(async () => root?.unmount()); element.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })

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
