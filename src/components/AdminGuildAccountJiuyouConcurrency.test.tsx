// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JiuyouCaptureJob, SafeCrossAccount } from '../localData/types'

const fixture = vi.hoisted(() => ({
  rows: [] as SafeCrossAccount[], start: vi.fn(), job: vi.fn(), refresh: vi.fn(), collection: vi.fn(),
}))
vi.mock('../localData/client', async original => ({ ...await original<Record<string, unknown>>(),
  fetchCrossAccounts: async () => fixture.rows,
  fetchAdminCrossRegionOptions: async () => ({ rows: [], mountainCatalogMaxSid: 1055 }),
  startCrossAccountJiuyouGroupCapture: (...args: unknown[]) => fixture.start(...args),
  fetchJiuyouCaptureJob: (...args: unknown[]) => fixture.job(...args),
  refreshLoginMaterialCrossAccount: (...args: unknown[]) => fixture.refresh(...args),
  fetchCollectionJob: (...args: unknown[]) => fixture.collection(...args),
}))
import { AdminGuildAccountPanel } from './AdminGuildAccountPanel'

const at = '2026-11-13T00:00:00Z'
function account(id: string, sid: number): SafeCrossAccount {
  return { id, label: id, crossServerName: `测试${id}`, regionId: 1, homeMountainSid: sid,
    homeMountainName: '测试山', hasToken: true, hasLoginMaterial: true,
    canUseExistingLoginJson: true, tokenStatus: 'valid', createdAt: at,
    loginMaterialCapturedAt: at, loginDiagnostics: { version: 1, stages: { material: { status: 'ready', at } } } }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const queued = (accountId: string) => ({ ok: true as const, jobId: `jiuyou-${accountId}`, status: 'queued' as const })
let root: Root | undefined, element: HTMLDivElement
function card(id: string) { return element.querySelector<HTMLElement>(`[data-account-id="${id}"]`)! }
function capture(id: string) { return card(id).querySelector<HTMLButtonElement>('.admin-account-jiuyou-action button')! }
function refresh(id: string) {
  return [...card(id).querySelectorAll('button')].find(button => button.textContent?.includes('重新获取 JSON'))!
}
async function click(button: HTMLButtonElement) { await act(async () => button.click()) }
async function render() { await act(async () => root!.render(<AdminGuildAccountPanel view="accounts" />)) }
async function tick() { await act(async () => vi.advanceTimersByTimeAsync(2000)) }

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network in Jiuyou concurrency fixture') }))
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  fixture.rows = [account('A', 101), account('B', 102)]
  fixture.start.mockImplementation(async (id: string) => queued(id))
  fixture.job.mockResolvedValue({ status: 'running' })
  fixture.refresh.mockResolvedValue({ ok: true, jobId: 'refresh-A', status: 'running' })
  fixture.collection.mockResolvedValue({ id: 'refresh-A', accountId: 'A', status: 'running' })
  element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  element.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

describe('account-bound current-JSON Jiuyou concurrency', () => {
  it('allows B to start while A POST is pending and polls both original jobs', async () => {
    const startA = deferred<ReturnType<typeof queued>>()
    fixture.start.mockImplementation((id: string) => id === 'A' ? startA.promise : Promise.resolve(queued(id)))
    await render()
    await click(capture('A'))
    expect(capture('A').disabled).toBe(true)
    expect(capture('B').disabled).toBe(false)
    await click(capture('B'))
    expect(card('B').textContent).toContain('九幽分组采集中')
    await act(async () => startA.resolve(queued('A')))
    expect(card('A').textContent).toContain('九幽分组采集中')
    expect(fixture.start.mock.calls).toEqual([['A'], ['B']])
    expect(fixture.job.mock.calls.map(call => call[0]).sort()).toEqual(['jiuyou-A', 'jiuyou-B'])
  })

  it('reserves the same account synchronously before React disables the button', async () => {
    const pending = deferred<ReturnType<typeof queued>>()
    fixture.start.mockReturnValue(pending.promise)
    await render()
    const button = capture('A')
    await act(async () => { button.click(); button.click() })
    expect(fixture.start.mock.calls).toEqual([['A']])
    expect(capture('A').disabled).toBe(true)
  })

  it.each(['success', 'failed'] as const)('handles B %s without clearing A running status, lock, or poller', async status => {
    const results: Record<string, Pick<JiuyouCaptureJob, 'status' | 'groupCount'>> = {
      'jiuyou-A': { status: 'running' }, 'jiuyou-B': { status: 'running' },
    }
    fixture.job.mockImplementation(async (id: string) => results[id])
    await render(); await click(capture('A')); await click(capture('B'))
    results['jiuyou-B'] = { status, groupCount: 2 }
    await tick()
    expect(card('B').textContent).toContain(status === 'success' ? '九幽分组采集成功' : '九幽分组采集失败')
    expect(card('B').textContent).toContain('2 个分组')
    expect(capture('B').disabled).toBe(false)
    expect(capture('A').disabled).toBe(true)
    expect(refresh('A').disabled).toBe(true)
    expect(card('A').textContent).toContain('九幽分组采集中')
    fixture.job.mockClear(); await tick()
    expect(fixture.job.mock.calls).toEqual([['jiuyou-A']])
  })

  it('retains the same job and account lock after GET errors without a new POST', async () => {
    fixture.job.mockRejectedValueOnce(new Error('fixture GET unavailable'))
      .mockResolvedValueOnce({ status: 'running' })
      .mockResolvedValueOnce({ status: 'success', groupCount: 3 })
    await render(); await click(capture('A'))
    expect(capture('A').disabled).toBe(true)
    expect(refresh('A').disabled).toBe(true)
    expect(card('A').textContent).toContain('查询异常')
    expect(card('A').textContent).not.toContain('九幽分组采集失败')
    await click(capture('A')); await tick()
    expect(card('A').textContent).not.toContain('查询异常')
    expect(capture('A').disabled).toBe(true)
    await tick()
    expect(card('A').textContent).toContain('九幽分组采集成功')
    expect(capture('A').disabled).toBe(false)
    expect(fixture.start.mock.calls).toEqual([['A']])
    expect(fixture.job.mock.calls).toEqual([['jiuyou-A'], ['jiuyou-A'], ['jiuyou-A']])
  })

  it('blocks a same-tick JSON refresh after Jiuyou reserves the account', async () => {
    await render()
    const start = capture('A'), reload = refresh('A')
    await act(async () => { start.click(); reload.click() })
    expect(fixture.start.mock.calls).toEqual([['A']])
    expect(fixture.refresh).not.toHaveBeenCalled()
    expect(refresh('B').disabled).toBe(false)
  })

  it('blocks Jiuyou after a same-tick JSON refresh reserves only that account', async () => {
    await render()
    const start = capture('A'), reload = refresh('A')
    await act(async () => { reload.click(); start.click() })
    expect(fixture.refresh.mock.calls).toEqual([['A', undefined]])
    expect(fixture.start).not.toHaveBeenCalled()
    expect(capture('A').disabled).toBe(true)
    expect(capture('B').disabled).toBe(false)
    await click(capture('B'))
    expect(fixture.start.mock.calls).toEqual([['B']])
  })

  it('cancels every account poller on unmount and ignores late GET responses', async () => {
    await render(); await click(capture('A')); await click(capture('B'))
    expect(fixture.job.mock.calls).toEqual([['jiuyou-A'], ['jiuyou-B']])
    const pending = deferred<JiuyouCaptureJob>()
    fixture.job.mockImplementation(() => pending.promise)
    await tick()
    const calls = fixture.job.mock.calls.length
    await act(async () => root!.unmount()); root = undefined
    await act(async () => pending.resolve({ id: 'late', status: 'success', groupCount: 1 } as JiuyouCaptureJob))
    await tick()
    expect(vi.getTimerCount()).toBe(0)
    expect(fixture.job).toHaveBeenCalledTimes(calls)
    expect(element.textContent).toBe('')
  })

  it('does not create a poller when a pending POST returns after unmount', async () => {
    const pending = deferred<ReturnType<typeof queued>>()
    fixture.start.mockReturnValue(pending.promise)
    await render(); await click(capture('A'))
    await act(async () => root!.unmount()); root = undefined
    await act(async () => pending.resolve(queued('A')))
    await tick()
    expect(fixture.job).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('releases only B after a rejected start, leaving A active and B available for an explicit retry', async () => {
    fixture.start.mockImplementation((id: string) => id === 'A'
      ? Promise.resolve(queued(id)) : Promise.reject(new Error('fixture B start failed')))
    await render(); await click(capture('A')); await click(capture('B'))
    expect(element.textContent).toContain('fixture B start failed')
    expect(capture('B').disabled).toBe(false)
    expect(capture('A').disabled).toBe(true)
    expect(fixture.start.mock.calls).toEqual([['A'], ['B']])
    await tick()
    expect(fixture.start).toHaveBeenCalledTimes(2)
    expect(fixture.job.mock.calls).toEqual([['jiuyou-A'], ['jiuyou-A']])
  })

  it('only blocks conflicting actions on the card running Jiuyou', async () => {
    fixture.rows = fixture.rows.map(row => ({ ...row, manualRatingScope: { minSid: 101, maxSid: 102, updatedAt: at } }))
    await render(); await click(capture('A'))
    for (const label of ['当前 MuMu 获取 JSON', '使用 JSON 采集跨服', '刷新 JSON 并采集范围']) {
      for (const id of ['A', 'B']) {
        const buttons = [...card(id).querySelectorAll('button')]
        expect(buttons.find(button => button.textContent?.includes(label))?.disabled).toBe(id === 'A')
      }
    }
    expect(capture('B').disabled).toBe(false)
  })
})

it.each([{ playerId: 600002 }, { serverId: 310009 }, { regionId: 7 }])('keeps single-card group results on the starting role after %j changes', async changed => {
  fixture.rows[0] = { ...fixture.rows[0], serverId: 310001, playerId: 600001 }
  fixture.job.mockImplementationOnce(async () => {
    fixture.rows = [{ ...fixture.rows[0], ...changed }, fixture.rows[1]]
    return { id: 'jiuyou-A', status: 'success', groupCount: 27 }
  })
  await render(); await click(capture('A'))
  expect(card('A').textContent).not.toMatch(/九幽分组采集成功|27 个分组/)
  expect(fixture.start).toHaveBeenCalledTimes(1)
})

it('rejects progress tagged with another capture job without submitting again', async () => {
  fixture.job.mockResolvedValueOnce({ id: 'jiuyou-B', status: 'success', groupCount: 27 })
    .mockResolvedValueOnce({ id: 'jiuyou-A', status: 'success', groupCount: 9 })
  await render(); await click(capture('A'))
  expect(card('A').textContent).not.toContain('27 个分组')
  expect(card('A').textContent).toContain('任务编号不匹配')
  await tick()
  expect(card('A').textContent).toContain('9 个分组')
  expect(fixture.start).toHaveBeenCalledTimes(1)
})
