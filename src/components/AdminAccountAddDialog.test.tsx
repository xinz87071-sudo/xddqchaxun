// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminGuildAccountPanel } from './AdminGuildAccountPanel'
import type { SafeCrossAccount } from '../localData/types'

const regions = [
  { id: 8, name: '蓬莱', serverRange: '311185-311216', mountainRange: '133-164', bid: 311185, eid: 311216 },
  { id: 12, name: '昆仑', serverRange: '1200001-1200020', mountainRange: '165-184', bid: 1200001, eid: 1200020 },
]
const existing = { id: 'existing', label: '原有账号', regionId: 8, groupName: '一期', hasToken: false,
  hasLoginMaterial: false, createdAt: '2026-11-01T00:00:00Z' }
let host: HTMLDivElement, root: Root, rows: SafeCrossAccount[]
let unavailable: boolean
const save = vi.fn(async (_region: number, _account: string, _group: string, _manual?: string) => 201)
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
let unexpected: string[]

beforeEach(() => {
  rows = [existing]
  save.mockClear()
  unavailable = false
  unexpected = []
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/local-admin/cross-accounts' && !init?.method) return json({ rows })
    if (path === '/local-admin/cross-regions/options' && !init?.method) {
      return unavailable ? json({ message: '跨服目录暂不可用' }, 503) : json({ rows: regions, mountainCatalogMaxSid: 1055 })
    }
    const match = /^\/local-admin\/cross-regions\/(\d+)\/accounts$/.exec(path)
    if (!match || init?.method !== 'POST') { unexpected.push(path); throw new Error('Unexpected request') }
    const input = JSON.parse(String(init.body))
    if (!input.createOnly || input.password !== 'demo-value') return json({ message: 'invalid fixture' }, 400)
    const region = Number(match[1])
    const status = await save(region, input.account, input.groupName, input.source === 'catalog'
      ? undefined : `${input.crossServerName}/${input.serverStart}/${input.serverEnd}/${input.topN}`)
    if (status !== 201) return json({ message: 'do-not-echo-demo-value' }, status)
    const account = { ...existing, id: `new-${rows.length}`, label: input.account, regionId: region, groupName: input.groupName }
    rows = [...rows, account]
    return json({ status: 'saved', accountId: account.id, account, rows }, 201)
  }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  expect(unexpected).toEqual([])
})
const qs = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector)!
function button(name: string) {
  const target = [...host.querySelectorAll('button')].find(item => item.textContent?.replace('＋', '').trim() === name)
  if (!target) throw new Error(`Missing button: ${name}`)
  return target
}
async function click(name: string) { await act(async () => button(name).click()) }
async function fill(selector: string, value: string) {
  const el = qs<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(selector)
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!
  await act(async () => {
    setter.call(el, value)
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}
async function open(name = '添加账号') {
  await act(async () => root.render(<AdminGuildAccountPanel view="accounts" />))
  await click(name)
}
async function single() {
  await fill('#add-account', ' fixture ')
  await fill('#add-accountPwd', 'demo-value')
  await fill('#add-server-choice', '8')
}

describe('跨服采集账号 → 添加账号', () => {
  it('opens the same native dialog from both entries, clears fields on switching/closing and preserves the pool', async () => {
    await open('添加游戏账号')
    expect(qs('dialog[open]')).toBeTruthy()
    expect(button('单个添加').getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(qs('#add-account'))
    expect(qs('[aria-label="跨服采集账号筛选"]')).toBeTruthy()
    expect(qs('[data-account-id="existing"]')).toBeTruthy()
    await single()
    await click('批量添加')
    expect(qs('#add-accountPwd')).toBeNull()
    expect(document.activeElement).toBe(qs('#add-batch-data'))
    await fill('#add-batch-data', 'fixture,8')
    await click('单个添加')
    expect(qs<HTMLInputElement>('#add-accountPwd').value).toBe('')
    expect(qs<HTMLSelectElement>('#add-server-choice').value).toBe('')
    await click('批量添加')
    expect(qs<HTMLTextAreaElement>('#add-batch-data').value).toBe('')
    await click('取消')
    expect(qs('dialog')).toBeNull()
    await click('添加账号')
    expect(qs<HTMLInputElement>('#add-account').value).toBe('')
    await act(async () => { qs('dialog').dispatchEvent(new Event('cancel', { cancelable: true })) })
    expect(qs('dialog')).toBeNull()
    expect(save).not.toHaveBeenCalled()
  })

  it('filters by mountain, resolves a local server range, and saves a new group without logging in', async () => {
    await open()
    expect(qs('dialog').textContent).toContain('选择已有跨服')
    expect(qs('dialog').textContent).toContain('筛选跨服')
    await fill('[placeholder="跨服、山头或服段"]', '165-184')
    expect(qs('#add-server-choice').textContent).toContain('山头 165-184')
    expect(qs('#add-server-choice').textContent).not.toContain('蓬莱')
    await fill('#add-region-filter', '311189')
    await click('识别跨服')
    expect(qs<HTMLSelectElement>('#add-server-choice').value).toBe('8')
    await fill('#add-account', ' fixture ')
    await fill('#add-accountPwd', 'demo-value')
    await fill('#add-group-name', 'new')
    await fill('#add-new-group-name', '  二期  ')
    await click('添加')
    expect(save).toHaveBeenCalledWith(8, 'fixture', '二期', undefined)
    expect(qs('dialog')).toBeNull()
    expect(qs('[data-account-id="new-1"]').textContent).toContain('二期')
    await fill('[aria-label="账号分组"]', 'group:二期')
    expect(host.querySelectorAll('.admin-account-card')).toHaveLength(1)
    await click('添加账号')
    expect(qs<HTMLSelectElement>('#add-group-name').value).toBe('group:二期')
  })

  it('retains catalog reload and manual range validation when the directory fails', async () => {
    unavailable = true
    await open()
    expect(qs('.admin-account-catalog-error').textContent).toContain('跨服目录暂不可用')
    expect(qs('#add-server-choice').textContent).toContain('暂无可用跨服')
    unavailable = false
    await click('重试')
    expect(qs('#add-server-choice').textContent).toContain('蓬莱')
    await click('手动录入')
    await fill('#add-account', 'manual')
    await fill('#add-accountPwd', 'demo-value')
    await fill('#add-region-id', '2')
    await fill('#add-region-name', '手填')
    await fill('#add-server-range', '200-100')
    await click('添加')
    expect(qs('dialog [role="alert"]').textContent).toContain('服段')
    expect(save).not.toHaveBeenCalled()
    await fill('#add-server-range', '311185 - 311216')
    await fill('#add-top-n', '7')
    await click('添加')
    expect(save).toHaveBeenCalledWith(2, 'manual', '', '手填/311185/311216/7')
  })

  it('reports original line numbers for duplicates, extra columns and unknown entries, without echoing input', async () => {
    await open()
    await click('批量添加')
    await fill('#add-batch-data', 'a,8\n\na\t蓬莱\nb,unknown\nc,do-not-echo,8')
    const error = qs('dialog [role="alert"]').textContent
    expect(error).toMatch(/第 3 行.*重复/)
    expect(error).toContain('第 4 行')
    expect(error).toContain('第 5 行')
    expect(error).not.toContain('do-not-echo')
    expect(button('添加').disabled).toBe(true)
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps passwords out of list input; no partial writes on invalid data and no replay of a successful row', async () => {
    await open()
    await click('批量添加')
    await fill('#add-batch-data', 'demo，#8\n\ndemo\t昆仑')
    expect(host.querySelectorAll('dialog input[type="password"]')).toHaveLength(2)
    await fill('#add-batch-password-1', 'demo-value')
    await click('添加')
    expect(save).not.toHaveBeenCalled()
    await fill('#add-batch-password-3', 'demo-value')
    await fill('#add-group-name', 'group:一期')
    save.mockResolvedValueOnce(201).mockResolvedValueOnce(503)
    await click('添加')
    expect(save).toHaveBeenCalledTimes(2)
    expect(qs('dialog [role="alert"]').textContent).toContain('第 3 行')
    expect(qs('dialog').textContent).not.toContain('demo-value')
    expect(qs('#add-batch-password-1')).toBeNull()
    expect(qs('[data-account-id="new-1"]')).toBeTruthy()
    await click('添加')
    expect(save.mock.calls.map(([region, name, group]) => [region, name, group])).toEqual([
      [8, 'demo', '一期'], [12, 'demo', '一期'], [12, 'demo', '一期'],
    ])
    expect(qs('dialog')).toBeNull()
    expect(host.querySelectorAll('.admin-account-card')).toHaveLength(3)
    expect(host.textContent).toContain('已添加 2 个账号')
  })

  it('retains a newly created group after a partial save and prevents one account overwriting another', async () => {
    await open()
    await click('批量添加')
    await fill('#add-batch-data', 'a,8\nb,12')
    await fill('#add-batch-password-1', 'demo-value')
    await fill('#add-batch-password-2', 'demo-value')
    await fill('#add-group-name', 'new')
    await fill('#add-new-group-name', '三期')
    save.mockResolvedValueOnce(201).mockResolvedValueOnce(503)
    await click('添加')
    expect(qs('#add-batch-password-1')).toBeNull()
    await click('添加')
    expect(save.mock.calls.map(([region, , group]) => [region, group])).toEqual([[8, '三期'], [12, '三期'], [12, '三期']])
    expect(qs('dialog')).toBeNull()
  })

  it('does not mistake a partial numeric match for the selected cross-region', async () => {
    await open()
    await fill('#add-region-filter', '#1')
    await click('识别跨服')
    expect(qs<HTMLSelectElement>('#add-server-choice').value).toBe('')
    expect(button('添加').disabled).toBe(true)
    await fill('#add-region-filter', '1200019')
    await click('识别跨服')
    expect(qs<HTMLSelectElement>('#add-server-choice').value).toBe('12')
    await fill('#add-region-filter', '蓬莱')
    expect(qs<HTMLSelectElement>('#add-server-choice').value).toBe('')
  })

  it('does not reuse an input for a changed account, and does not allow adding the same region twice', async () => {
    await open()
    await click('批量添加')
    await fill('#add-batch-data', 'old,8')
    await fill('#add-batch-password-1', 'demo-value')
    await fill('#add-batch-data', 'new,8')
    expect(qs<HTMLInputElement>('#add-batch-password-1').value).toBe('')
    await fill('#add-batch-password-1', 'demo-value')
    save.mockResolvedValueOnce(409)
    await click('添加')
    expect(qs('dialog [role="alert"]').textContent).toContain('已存在')
    expect(qs('dialog [role="alert"]').textContent).not.toContain('demo-value')
    await click('×')
    expect(qs('dialog')).toBeNull()
  })

  it('locks submit synchronously, including Escape and mode changes while a save is pending', async () => {
    let finish!: (status: number) => void
    save.mockImplementationOnce(() => new Promise<number>(resolve => { finish = resolve }))
    await open()
    await single()
    const form = qs('dialog form')
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(save).toHaveBeenCalledTimes(1)
    expect(button('批量添加').disabled).toBe(true)
    expect(button('取消').disabled).toBe(true)
    await act(async () => { qs('dialog').dispatchEvent(new Event('cancel', { cancelable: true })) })
    expect(qs('dialog')).toBeTruthy()
    await act(async () => finish(201))
    expect(qs('dialog')).toBeNull()
  })
})
