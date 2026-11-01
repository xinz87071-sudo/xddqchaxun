// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SafeCrossAccount } from '../localData/types'

const fixture = vi.hoisted(() => ({ rows: [] as SafeCrossAccount[], refresh: vi.fn(), remove: vi.fn(), saveScope: vi.fn() }))
vi.mock('../localData/client', async original => ({ ...await original<Record<string, unknown>>(),
  fetchCrossAccounts: async () => fixture.rows,
  fetchAdminCrossRegionOptions: async () => ({ rows: [], mountainCatalogMaxSid: 1055 }),
  refreshLoginMaterialCrossAccount: (...args: unknown[]) => fixture.refresh(...args),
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
    expect(card.querySelectorAll('.admin-account-card-footer button')).toHaveLength(6)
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
