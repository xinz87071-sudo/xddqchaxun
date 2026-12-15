// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchGuixuAccounts, type GuixuAccountOption } from '../localData/guixu'
import { GuixuAccountPicker } from './GuixuAccountPicker'

const first: GuixuAccountOption = {
  accountId: 'internal-1', label: '一组', mountainName: '寒冰山', maskedAccount: 'aa****01',
  crossServerName: '古月山9-寒冰山20', regionId: 1, ready: true,
  lastVerifiedAt: null, captureCount: 0, lastCaptureAt: null,
}
const second = { ...first, accountId: 'internal-2', maskedAccount: 'bb****02' }
const hidden = { ...first, accountId: 'internal-3', mountainName: '隐山', maskedAccount: 'cc****03', ready: false }
const accounts = [first, hidden, second]
const onChange = vi.fn()
let host: HTMLDivElement, root: Root

function render(value = first.accountId, rows = accounts, disabled = false) {
  act(() => root.render(<GuixuAccountPicker accounts={rows} value={value} disabled={disabled} onChange={onChange} />))
}

function openDialog() {
  act(() => host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click())
  return host.querySelector('dialog')!
}

function search(query: string) {
  const field = host.querySelector('input[type="search"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, query)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  onChange.mockClear()
  vi.unstubAllGlobals()
})

describe('归墟账号选择', () => {
  it('按跨服页的编号和排序显示，搜索山头区间中间的编号仍能选回原账号', async () => {
    const regions = [
      { id: 99, label: '帝都山1-番条山12', minSid: 57, maxSid: 58 },
      { id: 53, label: '番条山13-东始山-金星山4', minSid: 58, maxSid: 60 },
      { id: 23, label: '金星山5-泰威山16', minSid: 60, maxSid: 61 },
    ]
    const ready = regions.map((crossRegion, index) => ({
      ...first, accountId: `ref-${index}`, regionId: 200 - index, mountainName: ['帝都山', '东始山', '金星山'][index],
      crossServerName: '旧区名', maskedAccount: `xy****0${index}`, crossRegion,
    }))
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      rows: [{ ...first, maskedAccount: 'aa****59' }, ready[2], { ...hidden, crossRegion: regions[0] }, ready[1], ready[0]],
    })))
    const { rows } = await fetchGuixuAccounts()
    expect(rows.find(row => row.ready)?.accountId).toBe('ref-0')
    render('ref-0', rows)
    expect(host.querySelector('button')?.textContent).toContain('(57–58 山头)')
    const dialog = openDialog()
    const cards = () => [...dialog.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
    expect(cards()).toHaveLength(4)
    regions.forEach(({ label, minSid, maxSid }, index) => {
      expect(cards()[index].textContent).toContain(label)
      expect(cards()[index].textContent).toContain(`(${minSid}–${maxSid} 山头)`)
    })
    expect(cards()[3].textContent).toContain('寒冰山')
    expect(cards()[3].textContent).not.toMatch(/null|undefined|NaN|–/)
    search('59')
    expect(cards()).toHaveLength(1)
    search('58 山头')
    expect(cards()).toHaveLength(2)
    search('58-60')
    expect(cards()).toHaveLength(1)
    expect(cards()[0].textContent).toContain('东始山')
    act(() => cards()[0].click())
    expect(onChange).toHaveBeenCalledExactlyOnceWith('ref-1')
  })

  it('只展示和统计可用账号，旧选项失效后不能通过搜索找回', () => {
    render(hidden.accountId)
    expect(host.textContent).not.toContain('隐山')
    const dialog = openDialog()
    expect(dialog.querySelector('[role="status"]')?.textContent).toContain('2 个可用账号')
    expect(dialog.querySelectorAll('button[aria-pressed]')).toHaveLength(2)
    expect(dialog.querySelector('input[type="checkbox"]')).toBeNull()
    expect(host.innerHTML).not.toMatch(/internal-|隐山|cc\*+03/)
    search('隐山')
    expect(dialog.querySelector('button[aria-pressed]')).toBeNull()
    expect(dialog.textContent).toContain('没有匹配的账号')
    search('古月')
    expect(dialog.querySelectorAll('button[aria-pressed]')).toHaveLength(2)
  })

  it('同山头账号可以按脱敏账号区分并单选，重开清空搜索并标记当前项', () => {
    render()
    const dialog = openDialog()
    expect(document.activeElement).toBe(dialog.querySelector('input'))
    search('BB****')
    const matches = dialog.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')
    expect(matches).toHaveLength(1)
    expect(matches[0].textContent).toContain('寒冰山')
    expect(matches[0].textContent).toContain('bb****02')
    act(() => matches[0].click())
    expect(onChange).toHaveBeenCalledExactlyOnceWith(second.accountId)
    expect(host.querySelector('dialog')).toBeNull()
    render(second.accountId)
    expect(host.textContent).toContain('bb****02')
    const reopened = openDialog()
    expect(reopened.querySelector('input')?.value).toBe('')
    expect(reopened.querySelector('[aria-pressed="true"]')?.textContent).toContain('bb****02')
    act(() => reopened.dispatchEvent(new Event('cancel', { cancelable: true })))
    expect(host.querySelector('dialog')).toBeNull()
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('全部不可用时禁用入口，刷新失效的选项立即移除', () => {
    render()
    const dialog = openDialog()
    render(first.accountId, [hidden])
    expect(dialog.querySelector('button[aria-pressed]')).toBeNull()
    expect(host.textContent).not.toMatch(/寒冰山|隐山/)
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="关闭账号选择"]')!.click())
    for (const rows of [[hidden], []]) {
      render(hidden.accountId, rows)
      expect(host.querySelector('button')?.disabled).toBe(true)
      expect(host.textContent).toContain('暂无可用账号')
    }
    render(first.accountId, accounts, true)
    expect(host.querySelector('button')?.disabled).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
  })
})
