// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SafeCrossAccount } from '../localData/types'

const fixture = vi.hoisted(() => ({ rows: [] as SafeCrossAccount[], refresh: vi.fn(), remove: vi.fn(), saveScope: vi.fn(), job: vi.fn() }))
vi.mock('../localData/client', async original => ({ ...await original<Record<string, unknown>>(),
  fetchCrossAccounts: async () => fixture.rows,
  fetchAdminCrossRegionOptions: async () => ({ rows: [], mountainCatalogMaxSid: 1055 }),
  refreshLoginMaterialCrossAccount: (...args: unknown[]) => fixture.refresh(...args),
  fetchCollectionJob: (...args: unknown[]) => fixture.job(...args),
  deleteCrossAccount: (...args: unknown[]) => fixture.remove(...args),
  updateCrossAccountManualRatingScope: (...args: unknown[]) => fixture.saveScope(...args),
}))
import { AdminGuildAccountPanel } from './AdminGuildAccountPanel'

const at = '2026-11-01T00:00:00Z'
function account(id: string, sid: number | null, regionId: number): SafeCrossAccount {
  return { id, label: id, crossServerName: `测试${id}`, regionId, homeMountainSid: sid,
    homeMountainName: sid ? '测试山' : null, hasToken: true, hasLoginMaterial: true,
    canUseExistingLoginJson: true, tokenStatus: 'valid', createdAt: at,
    loginMaterialCapturedAt: at, playerSubmittedAt: at,
    loginDiagnostics: { version: 1, stages: { material: { status: 'ready', at } } } }
}
let root: Root, element: HTMLDivElement
function cards() { return [...element.querySelectorAll<HTMLElement>('.admin-account-card')] }
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network in card fixture') }))
  fixture.rows = [account('high', 184, 6), account('unknown', null, 1), account('low', 147, 19)]
  fixture.refresh.mockRejectedValue(new Error('fixture stopped before starting a real job'))
  fixture.job.mockImplementation(() => new Promise(() => {}))
  fixture.remove.mockResolvedValue({ rows: [] })
  fixture.saveScope.mockImplementation(async (id: string, range: { minSid: number; maxSid: number }) => ({
    rows: fixture.rows.map(row => row.id === id ? { ...row, manualRatingScope: { ...range, updatedAt: at } } : row),
  }))
  element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { await act(async () => root.unmount()); element.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function render() { await act(async () => root.render(<AdminGuildAccountPanel view="accounts" />)) }

describe('cross-account cards', () => {
  it('renders mountain-sorted cards with top status, middle JSON info and bottom actions', async () => {
    await render()
    expect(cards().map(card => card.dataset.accountId)).toEqual(['low', 'high', 'unknown'])
    const card = cards()[0]
    expect(card.querySelector('.admin-account-card-header')?.textContent).toContain('测试low')
    expect(card.querySelector('.admin-account-card-header .admin-cross-account-status')).not.toBeNull()
    expect(card.querySelector('.admin-account-card-body')?.textContent).toContain('147 测试山')
    expect(card.querySelector('.admin-account-card-body')?.textContent).toContain('登录 JSON 采集')
    expect(card.querySelectorAll('.admin-account-card-footer button')).toHaveLength(7)
    const folds = [...card.querySelectorAll('details')]
    expect(folds.map(fold => fold.querySelector('summary')?.textContent))
      .toEqual(['山头范围设置', '分阶段登录诊断'])
    expect(folds.every(fold => !fold.open)).toBe(true)
    expect(card.querySelector('details input[type="number"]')).not.toBeNull()
  })

  it('keeps mountain order even when the player-submitted filter prefers newer submissions', async () => {
    fixture.rows[0].playerSubmittedAt = '2026-11-01T10:00:00Z'
    await render()
    const filter = [...element.querySelectorAll('select')].find(select =>
      [...select.options].some(option => option.value === 'player-submitted'))!
    await act(async () => { filter.value = 'player-submitted'; filter.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(cards().map(card => card.dataset.accountId)).toEqual(['low', 'high', 'unknown'])
  })

  it('keeps refresh actions account-bound and removal behind the existing confirmation', async () => {
    await render()
    const card = cards()[0]
    const refresh = [...card.querySelectorAll('button')].find(button => button.textContent?.includes('重新获取 JSON'))!
    await act(async () => refresh.click())
    expect(fixture.refresh).toHaveBeenCalledExactlyOnceWith('low', undefined)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const remove = [...card.querySelectorAll('button')].find(button => button.textContent?.includes('移除'))!
    await act(async () => remove.click())
    expect(confirm).toHaveBeenCalledOnce()
    expect(fixture.remove).not.toHaveBeenCalled()
  })

  it('retains account-bound range saving inside the collapsed settings', async () => {
    fixture.rows[2].manualRatingScope = { minSid: 140, maxSid: 160, updatedAt: at }
    await render()
    const card = cards()[0]
    const settings = card.querySelector('details')!
    expect(settings.open).toBe(false)
    await act(async () => { settings.querySelector('summary')!.click() })
    expect(settings.open).toBe(true)
    const save = [...settings.querySelectorAll('button')].find(button => button.textContent?.includes('保存山头范围'))!
    await act(async () => save.click())
    expect(fixture.saveScope).toHaveBeenCalledExactlyOnceWith('low', { minSid: 140, maxSid: 160 })
  })

  it('still disables JSON-based collection and manual collection when material or range is missing', async () => {
    fixture.rows[2].hasLoginMaterial = false
    fixture.rows[2].canUseExistingLoginJson = false
    await render()
    const buttons = [...cards()[0].querySelectorAll<HTMLButtonElement>('footer button')]
    expect(buttons.find(button => button.textContent?.includes('使用 JSON 采集跨服'))?.disabled).toBe(true)
    expect(buttons.find(button => button.textContent?.includes('当前 JSON 采集九幽分组'))?.disabled).toBe(true)
    expect(buttons.find(button => button.textContent?.includes('请先填写有效的山头范围'))?.disabled).toBe(true)
    expect(buttons.find(button => button.textContent?.includes('重新获取 JSON'))?.disabled).toBe(false)
  })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
function refreshButton(id: string) {
  const card = cards().find(card => card.dataset.accountId === id)!
  return [...card.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => /重新获取 JSON|重取中|启动中/.test(button.textContent || ''))!
}

describe('parallel account JSON refresh', () => {
  it('starts one explicit manual job and directs the user to the CAPTCHA panel', async () => {
    fixture.refresh.mockResolvedValue({ jobId: 'job-low', status: 'running' })
    fixture.job.mockResolvedValue({ id: 'job-low', accountId: 'low', status: 'running' })
    await render()
    const low = cards().find(card => card.dataset.accountId === 'low')!
    const manual = [...low.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent === '手动验证后获取 JSON')
    expect(manual).toBeDefined()
    await act(async () => { manual!.click(); manual!.click() })
    expect(fixture.refresh).toHaveBeenCalledExactlyOnceWith('low', undefined, { captchaMode: 'manual' })
    expect(low.textContent).toContain('待处理的游戏验证码')
    expect(refreshButton('low').disabled).toBe(true)
    expect(refreshButton('high').disabled).toBe(false)
    expect(low.textContent).not.toContain('登录 JSON 已重新获取')
  })

  it('offers manual recovery after failure without retrying the login automatically', async () => {
    fixture.refresh.mockResolvedValue({ jobId: 'job-low', status: 'running' })
    fixture.job.mockResolvedValue({ id: 'job-low', accountId: 'low', status: 'failed', message: '自动验证未完成' })
    await render()
    await act(async () => { refreshButton('low').click() })
    expect(fixture.refresh).toHaveBeenCalledTimes(1)
    const low = cards().find(card => card.dataset.accountId === 'low')!
    const manual = [...low.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent === '改为手动验证')
    expect(manual).toBeDefined()
    await act(async () => { manual!.click() })
    expect(fixture.refresh).toHaveBeenCalledTimes(2)
    expect(fixture.refresh).toHaveBeenLastCalledWith('low', undefined, { captchaMode: 'manual' })
  })

  it('preserves manual mode when the user confirms a role-server selection', async () => {
    fixture.refresh.mockResolvedValue({ jobId: 'job-low', status: 'running' })
    fixture.job.mockResolvedValue({ id: 'job-low', accountId: 'low', status: 'failed',
      errorCode: 'server_selection_required', serverCandidates: [310001, 310002], message: '请选择角色区服' })
    await render()
    const low = cards().find(card => card.dataset.accountId === 'low')!
    const manual = [...low.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent === '手动验证后获取 JSON')
    expect(manual).toBeDefined()
    await act(async () => { manual!.click() })
    const select = low.querySelector<HTMLSelectElement>('.admin-account-server-selection select')!
    await act(async () => { select.value = '310002'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await act(async () => { [...low.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent === '用所选区服登录一次')!.click() })
    expect(fixture.refresh).toHaveBeenLastCalledWith('low', { serverId: 310002, selectionJobId: 'job-low' }, { captchaMode: 'manual' })
  })

  it('starts different accounts before either POST resolves and keeps reversed results separate', async () => {
    const lowStart = deferred<{ jobId: string; status: string }>()
    const highStart = deferred<{ jobId: string; status: string }>()
    const lowJob = deferred<Record<string, unknown>>()
    const highJob = deferred<Record<string, unknown>>()
    fixture.refresh.mockImplementation((id: string) => id === 'low' ? lowStart.promise : highStart.promise)
    fixture.job.mockImplementation((id: string) => id === 'job-low' ? lowJob.promise : highJob.promise)
    await render()
    await act(async () => { refreshButton('low').click() })
    expect(refreshButton('low').disabled).toBe(true)
    expect(refreshButton('high').disabled).toBe(false)
    await act(async () => { refreshButton('high').click() })
    expect(refreshButton('high').disabled).toBe(true)
    expect(refreshButton('unknown').disabled).toBe(false)
    await act(async () => {
      lowStart.resolve({ jobId: 'job-low', status: 'running' })
      highStart.resolve({ jobId: 'job-high', status: 'running' })
    })
    await act(async () => { highJob.resolve({ id: 'job-high', accountId: 'high', status: 'success' }) })
    expect(cards().find(card => card.dataset.accountId === 'high')!.textContent).toContain('登录 JSON 已重新获取')
    expect(refreshButton('high').disabled).toBe(false)
    expect(refreshButton('low').disabled).toBe(true)
    await act(async () => { lowJob.resolve({ id: 'job-low', accountId: 'low', status: 'failed', message: '测试账号渠道拒绝' }) })
    expect(cards().find(card => card.dataset.accountId === 'low')!.textContent).toContain('测试账号渠道拒绝')
    expect(cards().find(card => card.dataset.accountId === 'high')!.textContent).toContain('登录 JSON 已重新获取')
    expect(refreshButton('low').disabled).toBe(false)
  })

  it('blocks repeated clicks for one account synchronously but leaves another available', async () => {
    fixture.refresh.mockImplementation(() => new Promise(() => {}))
    await render()
    await act(async () => { const button = refreshButton('low'); button.click(); button.click() })
    expect(fixture.refresh).toHaveBeenCalledTimes(1)
    expect(refreshButton('high').disabled).toBe(false)
  })

  it('keeps another card enabled while a server-accepted job is still running', async () => {
    fixture.refresh.mockResolvedValue({ jobId: 'job-low', status: 'running' })
    fixture.job.mockResolvedValue({ id: 'job-low', accountId: 'low', status: 'running' })
    await render()
    await act(async () => { refreshButton('low').click() })
    expect(refreshButton('low').disabled).toBe(true)
    expect(refreshButton('high').disabled).toBe(false)
    const low = cards().find(card => card.dataset.accountId === 'low')!
    expect([...low.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('当前 MuMu'))!.disabled).toBe(true)
  })

  it('keeps role-server choices separate and only submits the explicitly confirmed account', async () => {
    fixture.refresh.mockImplementation(async (id: string) => ({ jobId: `job-${id}`, status: 'running' }))
    fixture.job.mockImplementation(async (id: string) => ({
      id, accountId: id.slice(4), status: 'failed', errorCode: 'server_selection_required',
      serverCandidates: id === 'job-low' ? [310001, 310002] : [320001, 320002], message: '请选择角色区服',
    }))
    await render()
    await act(async () => { refreshButton('low').click(); refreshButton('high').click() })
    const low = cards().find(card => card.dataset.accountId === 'low')!
    const high = cards().find(card => card.dataset.accountId === 'high')!
    const lowSelect = low.querySelector<HTMLSelectElement>('.admin-account-server-selection select')!
    const highSelect = high.querySelector<HTMLSelectElement>('.admin-account-server-selection select')!
    expect([...lowSelect.options].map(option => option.value)).toEqual(['', '310001', '310002'])
    expect([...highSelect.options].map(option => option.value)).toEqual(['', '320001', '320002'])
    await act(async () => { lowSelect.value = '310002'; lowSelect.dispatchEvent(new Event('change', { bubbles: true })) })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await act(async () => { [...low.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '用所选区服登录一次')!.click() })
    expect(fixture.refresh).toHaveBeenLastCalledWith('low', { serverId: 310002, selectionJobId: 'job-low' })
    expect(highSelect.value).toBe('')
  })

  it('retries only the status GET after a transient error, never the login POST', async () => {
    vi.useFakeTimers()
    try {
      fixture.refresh.mockResolvedValue({ jobId: 'job-low', status: 'running' })
      fixture.job.mockRejectedValueOnce(new Error('HTTP 429')).mockResolvedValue({ id: 'job-low', accountId: 'low', status: 'success' })
      await render()
      await act(async () => { refreshButton('low').click() })
      expect(cards().find(card => card.dataset.accountId === 'low')!.textContent).toContain('不会重新登录')
      expect(refreshButton('low').disabled).toBe(true)
      await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
      expect(cards().find(card => card.dataset.accountId === 'low')!.textContent).toContain('登录 JSON 已重新获取')
      expect(fixture.refresh).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })
})
