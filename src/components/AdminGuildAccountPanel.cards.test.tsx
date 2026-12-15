// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SafeCrossAccount } from '../localData/types'

const fixture = vi.hoisted(() => ({ rows: [] as SafeCrossAccount[], refresh: vi.fn(), remove: vi.fn(), saveScope: vi.fn(), job: vi.fn(), collect: vi.fn(), loginMethod: vi.fn(), list: vi.fn() }))
vi.mock('../localData/client', async original => ({ ...await original<Record<string, unknown>>(),
  fetchCrossAccounts: () => fixture.list(),
  fetchAdminCrossRegionOptions: async () => ({ rows: [], mountainCatalogMaxSid: 1055 }),
  refreshLoginMaterialCrossAccount: (...args: unknown[]) => fixture.refresh(...args),
  fetchCollectionJob: (...args: unknown[]) => fixture.job(...args),
  collectExistingLoginCrossAccount: (...args: unknown[]) => fixture.collect(...args),
  captureMumuLoginMaterialCrossAccount: (...args: unknown[]) => fixture.collect(...args),
  deleteCrossAccount: (...args: unknown[]) => fixture.remove(...args),
  setCrossAccountLoginMethod: (...args: unknown[]) => fixture.loginMethod(...args),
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
  fixture.list.mockImplementation(async () => fixture.rows)
  fixture.refresh.mockRejectedValue(new Error('fixture stopped before starting a real job'))
  fixture.job.mockImplementation(() => new Promise(() => {}))
  fixture.remove.mockResolvedValue({ rows: [] })
  fixture.loginMethod.mockImplementation(async (id: string, method: 'legacy' | 'ni') => ({
    rows: fixture.rows.map(row => row.id === id ? { ...row, loginMethod: method } : row),
  }))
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

  it('defaults an unconfigured account to NI without saving or logging in and permits an explicit switch to legacy', async () => {
    fixture.rows = [account('low', 147, 19)]
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await render()
    const menu = () => cards()[0].querySelector<HTMLSelectElement>('.admin-account-login-method select')!
    expect(menu().value).toBe('ni')
    expect(fixture.loginMethod).not.toHaveBeenCalled()
    expect(fixture.refresh).not.toHaveBeenCalled()
    await act(async () => { menu().value = 'legacy'; menu().dispatchEvent(new Event('change', { bubbles: true })) })
    expect(fixture.loginMethod).toHaveBeenCalledExactlyOnceWith('low', 'legacy')
    expect(menu().value).toBe('legacy')
    expect(fixture.refresh).not.toHaveBeenCalled()
  })

  it('switches the saved login method only after confirmation and keeps existing material untouched', async () => {
    fixture.rows[2].loginMethod = 'legacy'
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await render()
    const select = () => cards()[0].querySelector<HTMLSelectElement>('.admin-account-login-method select')!
    expect(select().value).toBe('legacy')
    await act(async () => { select().value = 'ni'; select().dispatchEvent(new Event('change', { bubbles: true })) })
    expect(confirm).toHaveBeenCalledOnce()
    expect(fixture.loginMethod).not.toHaveBeenCalled()
    expect(fixture.refresh).not.toHaveBeenCalled()
    // Restore the controlled value so the browser records a real legacy -> NI change.
    select().value = 'legacy'
    await act(async () => { select().dispatchEvent(new Event('change', { bubbles: true })) })
    confirm.mockReturnValue(true)
    await act(async () => { select().value = 'ni'; select().dispatchEvent(new Event('change', { bubbles: true })) })
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(fixture.loginMethod).toHaveBeenCalledExactlyOnceWith('low', 'ni')
    expect(select().value).toBe('ni')
    expect(element.textContent).toContain('已保存为NI 登录')
    expect(fixture.refresh).not.toHaveBeenCalled()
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


function accountCard(id: string) { return cards().find(card => card.dataset.accountId === id)! }
function methodMenu(id: string) { return accountCard(id).querySelector<HTMLSelectElement>('.admin-account-login-method select')! }
function cardButton(id: string, label: string) {
  return [...accountCard(id).querySelectorAll('button')].find(button => button.textContent?.includes(label))!
}
function selectNi(id: string) {
  const field = methodMenu(id)
  field.value = 'ni'
  field.dispatchEvent(new Event('change', { bubbles: true }))
}
function savedMethods(...ids: string[]) {
  return { rows: fixture.rows.map(row => ids.includes(row.id) ? { ...row, loginMethod: 'ni' as const } : row) }
}

describe('account card write isolation', () => {
  beforeEach(() => { vi.spyOn(window, 'confirm').mockReturnValue(true) })

  it('keeps both menus reserved and ignores older sibling snapshots delivered last', async () => {
    fixture.rows = fixture.rows.map(row => ({ ...row, loginMethod: 'legacy' as const }))
    const a = deferred<ReturnType<typeof savedMethods>>(), b = deferred<ReturnType<typeof savedMethods>>()
    fixture.loginMethod.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
    await render()
    await act(async () => selectNi('low'))
    expect(methodMenu('high').disabled).toBe(false)
    await act(async () => selectNi('high'))
    expect(methodMenu('low').disabled).toBe(true)
    expect(methodMenu('high').disabled).toBe(true)
    await act(async () => b.resolve(savedMethods('low', 'high')))
    expect(methodMenu('low').disabled).toBe(true)
    expect(methodMenu('high').disabled).toBe(false)
    await act(async () => a.resolve(savedMethods('low')))
    expect([methodMenu('low').value, methodMenu('high').value]).toEqual(['ni', 'ni'])
    for (const id of ['low', 'high']) expect(accountCard(id).textContent).toContain('已保存为NI 登录')
  })

  it('blocks same-tick actions on the saving account and isolates a rejected save', async () => {
    fixture.rows = fixture.rows.map(row => ({ ...row, loginMethod: 'legacy' as const }))
    const a = deferred<void>()
    fixture.loginMethod.mockImplementationOnce(async () => { await a.promise; throw new Error('scope A save failed') })
    await render()
    const button = refreshButton('low')
    await act(async () => { selectNi('low'); button.click() })
    expect(fixture.refresh).not.toHaveBeenCalled()
    expect([...accountCard('low').querySelectorAll<HTMLButtonElement>('footer button')].every(button => button.disabled)).toBe(true)
    expect(refreshButton('high').disabled).toBe(false)
    await act(async () => selectNi('high'))
    await act(async () => a.resolve())
    expect(methodMenu('low').value).toBe('legacy')
    expect(refreshButton('low').disabled).toBe(false)
    expect(accountCard('low').textContent).toContain('scope A save failed')
    expect(methodMenu('high').value).toBe('ni')
    expect(accountCard('high').textContent).not.toContain('scope A save failed')
  })

  it('does not resurrect a removed sibling or undo another range write from a late response', async () => {
    fixture.rows = fixture.rows.map(row => ({ ...row, loginMethod: 'legacy' as const }))
    fixture.rows[1].manualRatingScope = { minSid: 1, maxSid: 3, updatedAt: at }
    const a = deferred<ReturnType<typeof savedMethods>>()
    fixture.loginMethod.mockReturnValueOnce(a.promise)
    fixture.saveScope.mockResolvedValueOnce({ rows: fixture.rows.map(row => row.id === 'unknown'
      ? { ...row, manualRatingScope: { minSid: 2, maxSid: 4, updatedAt: at } } : row) })
    fixture.remove.mockResolvedValueOnce({ rows: fixture.rows.filter(row => row.id !== 'high') })
    await render()
    await act(async () => selectNi('low'))
    await act(async () => cardButton('high', '移除').click())
    await act(async () => cardButton('unknown', '保存山头范围').click())
    await act(async () => a.resolve(savedMethods('low')))
    expect(accountCard('high')).toBeUndefined()
    expect(accountCard('unknown').querySelector<HTMLInputElement>('input[type=number]')?.value).toBe('2')
    expect(methodMenu('low').value).toBe('ni')
  })

  it('merges a late list response without losing a newer local save or another card change', async () => {
    await render()
    const list = deferred<SafeCrossAccount[]>()
    fixture.list.mockReturnValueOnce(list.promise)
    await act(async () => [...element.querySelectorAll('button')].find(button => button.textContent === '刷新')!.click())
    await act(async () => selectNi('low'))
    await act(async () => list.resolve(fixture.rows.map(row => row.id === 'high' ? { ...row, label: 'other', crossServerName: 'updated B' } : row)))
    expect(methodMenu('low').value).toBe('ni')
    expect(accountCard('high').textContent).toContain('updated B')
  })

  it('keeps a temporary status failure local and disposes per-card timers when the panel closes', async () => {
    vi.useFakeTimers()
    try {
      fixture.collect.mockResolvedValueOnce({ jobId: 'job-A' }).mockResolvedValueOnce({ jobId: 'job-B' })
      fixture.job.mockRejectedValueOnce(new Error('read A failed')).mockResolvedValueOnce({ id: 'job-B', accountId: 'high', status: 'running' })
      await render()
      await act(async () => cardButton('low', '使用 JSON 采集跨服').click())
      await act(async () => cardButton('high', '使用 JSON 采集跨服').click())
      expect(accountCard('low').textContent).toContain('read A failed')
      expect(accountCard('high').textContent).not.toContain('read A failed')
      expect(methodMenu('unknown').disabled).toBe(false)
      await act(async () => root.render(null))
      await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
      expect(fixture.job).toHaveBeenCalledTimes(2)
      expect(fixture.collect).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('tracks independent task receipts across reversed starts and only releases the finished card', async () => {
    const a = deferred<{ jobId: string }>(), b = deferred<{ jobId: string }>()
    const one = deferred<object>(), two = deferred<object>()
    fixture.collect.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise)
    fixture.job.mockImplementation((id: string) => id === 'one' ? one.promise : two.promise)
    await render()
    const low = cardButton('low', '使用 JSON 采集跨服')
    await act(async () => { low.click(); low.click() })
    expect(fixture.collect).toHaveBeenCalledTimes(1)
    await act(async () => cardButton('high', '使用 JSON 采集跨服').click())
    await act(async () => b.resolve({ jobId: 'two' }))
    await act(async () => a.resolve({ jobId: 'one' }))
    expect(fixture.job.mock.calls).toEqual([['two'], ['one']])
    await act(async () => two.resolve({ id: 'two', accountId: 'high', status: 'failed', message: 'high failed' }))
    expect(methodMenu('low').disabled).toBe(true)
    expect(methodMenu('high').disabled).toBe(false)
    expect(accountCard('high').textContent).toContain('high failed')
    await act(async () => one.resolve({ id: 'one', accountId: 'low', status: 'success' }))
    expect(accountCard('low').textContent).toContain('账号数据采集已完成')
    expect(accountCard('low').textContent).not.toContain('high failed')
    expect(accountCard('high').textContent).toContain('high failed')
  })
})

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
    fixture.job.mockResolvedValue({ id: 'job-low', accountId: 'low', status: 'failed', errorCode: 'captcha_failed', message: '自动验证未完成' })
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

describe('login task feedback is scoped to the displayed role', () => {
  const receipt = (id: string) => cards().find(card => card.dataset.accountId === id)!.querySelector('.admin-login-task')?.textContent
  it('keeps identically named roles on different servers independent even when replies arrive in reverse order', async () => {
    fixture.rows = [
      { ...account('low', 101, 1), serverId: 310001, playerId: 100001, crossServerName: '同名' },
      { ...account('high', 102, 1), serverId: 310002, playerId: 100002, crossServerName: '同名' },
    ]
    const first = deferred<Record<string, unknown>>()
    fixture.refresh.mockImplementation(async (id: string) => ({ jobId: `job-${id}`, status: 'running' }))
    fixture.job.mockImplementation(async (id: string) => id === 'job-low' ? first.promise : {
      id, accountId: 'high', loginProvider: 'authorized_resume', status: 'success', server: { serverId: 310002 },
    })
    await render()
    expect(receipt('low')).toContain('未上报')
    await act(async () => { refreshButton('low').click(); refreshButton('high').click() })
    expect(receipt('high')).toContain('授权续登')
    expect(receipt('high')).toContain('材料就绪')
    expect(receipt('low')).not.toContain('授权续登')
    await act(async () => first.resolve({ id: 'job-low', accountId: 'low', loginProvider: 'legacy', status: 'failed' }))
    expect(receipt('low')).toContain('常规登录')
    expect(receipt('low')).toContain('未完成')
    expect(receipt('high')).not.toContain('常规登录')
    expect(receipt('high')).not.toMatch(/已在线|采集成功|登录成功/)
  })

  it.each([{ serverId: 310009 }, { playerId: 999999 }, { regionId: 8 }])('hides an old receipt after replacing its target: %j', async changed => {
    fixture.rows = [{ ...account('low', 101, 1), serverId: 310001, playerId: 100001 }]
    fixture.refresh.mockResolvedValue({ jobId: 'one', status: 'running' })
    fixture.job.mockImplementation(async () => {
      fixture.rows = [{ ...fixture.rows[0], ...changed }]
      return { id: 'one', accountId: 'low', status: 'success', loginProvider: 'legacy' }
    })
    await render()
    await act(async () => refreshButton('low').click())
    expect(receipt('low')).toContain('未上报')
    expect(cards()[0].textContent).not.toContain('登录 JSON 已重新获取')
  })

  it('shows the reported provider while running but clears it on the next job', async () => {
    vi.useFakeTimers()
    try {
      fixture.refresh.mockResolvedValueOnce({ jobId: 'first' }).mockResolvedValueOnce({ jobId: 'second' })
      fixture.job.mockResolvedValueOnce({ id: 'first', accountId: 'low', status: 'running', loginProvider: 'legacy' })
        .mockResolvedValueOnce({ id: 'first', accountId: 'low', status: 'success' })
        .mockResolvedValueOnce({ id: 'second', accountId: 'low', status: 'failed', loginProvider: 'PRIVATE' })
      await render()
      await act(async () => refreshButton('low').click())
      expect(receipt('low')).toContain('常规登录')
      expect(receipt('low')).toContain('进行中')
      await act(async () => vi.advanceTimersByTimeAsync(2000))
      expect(receipt('low')).toContain('常规登录')
      await act(async () => refreshButton('low').click())
      expect(receipt('low')).toContain('未上报')
      expect(receipt('low')).not.toMatch(/常规登录|PRIVATE/)
    } finally { vi.useRealTimers() }
  })
})

it.each([
  { id: 'another' }, { accountId: 'other' }, { regionId: 2 }, { server: { serverId: 310002 } },
  { material: { playerIdMasked: '999***01' } }, { schemaVersion: 2, accountId: '' },
])('does not display a status from a conflicting task or role: %j', async wrong => {
  fixture.rows = [{ ...account('low', 101, 1), serverId: 310001, playerId: 100001 }]
  fixture.refresh.mockResolvedValueOnce({ jobId: 'one' })
  fixture.job.mockResolvedValueOnce({ id: 'one', accountId: 'low', status: 'success', loginProvider: 'legacy', message: '错误归属', ...wrong })
  await render()
  await act(async () => refreshButton('low').click())
  expect(cards()[0].querySelector('.admin-login-task')?.textContent).toContain('待核对')
  expect(cards()[0].querySelector('.admin-login-task')?.textContent).not.toMatch(/常规登录|材料就绪/)
  expect(cards()[0].textContent).not.toMatch(/材料就绪|错误归属|已重新获取/)
  expect(fixture.refresh).toHaveBeenCalledTimes(1)
})

it.each(['使用 JSON 采集跨服', '当前 MuMu 获取 JSON'])('does not accept a different account’s terminal result for %s', async label => {
  fixture.collect.mockResolvedValueOnce({ jobId: 'expected' })
  fixture.job.mockResolvedValueOnce({ id: 'expected', accountId: 'high', status: 'success', message: '错误归属' })
  await render()
  await act(async () => [...cards()[0].querySelectorAll('button')].find(button => button.textContent === label)!.click())
  expect(element.textContent).toContain('任务归属待核对')
  expect(element.textContent).not.toMatch(/账号数据采集已完成|当前 MuMu 登录 JSON 已获取|错误归属/)
  expect(fixture.collect).toHaveBeenCalledExactlyOnceWith('low')
})

it('does not move an in-progress task caption to a different role during list refresh', async () => {
  fixture.rows = [{ ...account('low', 101, 1), serverId: 310001, playerId: 100001 }]
  fixture.refresh.mockResolvedValueOnce({ jobId: 'one' })
  fixture.job.mockResolvedValueOnce({ id: 'one', accountId: 'low', status: 'running', loginProvider: 'legacy' })
  await render()
  await act(async () => refreshButton('low').click())
  expect(cards()[0].textContent).toContain('重取中…')
  fixture.rows = [{ ...fixture.rows[0], playerId: 100002 }]
  await act(async () => [...element.querySelectorAll('button')].find(button => button.textContent === '刷新')!.click())
  expect(cards()[0].textContent).not.toContain('重取中…')
  expect(cards()[0].querySelector('.admin-login-task')?.textContent).not.toMatch(/常规登录|进行中/)
  expect(refreshButton('low').disabled).toBe(true)
  expect(fixture.refresh).toHaveBeenCalledTimes(1)
})

it('reports NI login and resumed NI labels without exposing private details', async () => {
  vi.useFakeTimers()
  try {
    fixture.refresh.mockResolvedValue({ jobId: 'job-low', status: 'running' })
    fixture.job.mockResolvedValueOnce({ id: 'job-low', accountId: 'low', status: 'running', loginProvider: 'ni', sessionResumed: false })
      .mockResolvedValueOnce({ id: 'job-low', accountId: 'low', status: 'success', loginProvider: 'ni', sessionResumed: true })
    await render()
    await act(async () => { refreshButton('low').click() })
    const low = () => cards().find(card => card.dataset.accountId === 'low')!
    expect(low().querySelector('.admin-login-task')?.textContent).toContain('NI 登录')
    expect(low().querySelector('.admin-login-task')?.textContent).not.toContain('NI 续登')
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(low().querySelector('.admin-login-task')?.textContent).toContain('NI 续登')
    expect(low().querySelector('.admin-login-task')?.textContent).toContain('材料就绪')
  } finally { vi.useRealTimers() }
})

it('keeps requested method, actual method, and historical failure distinct for an unreported task', async () => {
  fixture.rows = [{ ...account('low', 101, 1), loginMethod: 'ni', lastError: '历史验证错误' }]
  fixture.refresh.mockResolvedValueOnce({ jobId: 'receipt-only' })
  fixture.job.mockResolvedValueOnce({ id: 'receipt-only', accountId: 'low', status: 'failed',
    errorCode: 'gateway_internal_error', message: '网关内部异常' })
  await render()
  await act(async () => refreshButton('low').click())
  const card = cards()[0]
  const caption = card.querySelector('.admin-login-task')!.textContent
  expect(caption).toContain('本次配置：NI 登录')
  expect(caption).toContain('未上报')
  expect(card.textContent).toContain('网关内部异常')
  expect(card.textContent).not.toContain('改为手动验证')
  expect(card.textContent).not.toContain('最近任务失败原因：历史验证错误')
  expect(card.textContent).toContain('账号历史记录')
})
