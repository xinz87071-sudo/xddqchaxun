// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Member } from '../api/types'
import { GuildMemberSection } from './GuildMemberSection'

const first: Member = {
  id: 1, role_name: '🔥青云', role_level: 3554, rate: 4, latest_power: '75430000000000',
  damage_buff: 21410, damage_reduction: 21131, strong_heal: 100, weak_heal: 0, strong_spirit: 5, weak_spirit: 4,
}
const second: Member = { ...first, id: 2, role_name: '青竹', rate: 0, latest_power: '37600000000000', damage_buff: 25330 }
const third: Member = { ...first, id: 3, role_name: '明月', rate: null, latest_power: '12040000000000', strong_heal: 200 }
const members = [third, second, first]
const joined = [{ id: 4, role_name: '沧澜', role_level: 2100, joined_at: '2026-12-01T09:30:00',
  joined_power: '5130000000000', current_member: null }]
const departed = [{ id: 5, role_name: '临风', role_level: 2210, departed_at: '2026-12-02T20:15:00',
  last_power: '6240000000000' }]

let root: Root
let host: HTMLDivElement
const onSelect = vi.fn()

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn())
  onSelect.mockClear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function render(showRating = true) {
  return act(async () => root.render(
    <GuildMemberSection members={members} joined={joined} departed={departed} onSelect={onSelect} showRating={showRating} />,
  ))
}
function click(selector: string) {
  return act(async () => host.querySelector<HTMLElement>(selector)!.click())
}
function search(query: string) {
  const input = host.querySelector('input')!
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const listButton = '.guild-member-switch button:last-child'
const tableButton = '.guild-member-switch button:first-child'
const names = () => Array.from(host.querySelectorAll('.guild-list-name, tbody tr td:nth-child(2)'), el => el.textContent)

describe('GuildMemberSection', () => {
  it('defaults to the power table and keeps filtering and sort direction when switching both ways', async () => {
    await render()
    expect(host.querySelector(tableButton)?.getAttribute('aria-pressed')).toBe('true')
    expect(names()).toEqual(['🔥青云', '青竹', '明月'])
    expect(host.querySelector('select, input[type=checkbox]')).toBeNull()
    expect(host.textContent).not.toContain('人工评级')
    await search('青')
    await click('button[aria-label="按增伤降序排序"]')
    expect(names()).toEqual(['青竹', '🔥青云'])
    await click(listButton)
    expect(host.querySelector('table, .guild-members-panel, .member-table-controls')).toBeNull()
    expect(host.querySelector('.guild-members-plain .guild-list-search input')).not.toBeNull()
    expect(host.querySelector('select')?.value).toBe('damage_buff')
    expect(names()).toEqual(['青竹', '🔥青云'])
    await click('button[aria-label="切换为增伤升序"]')
    expect(names()).toEqual(['🔥青云', '青竹'])
    await click(tableButton)
    expect(host.querySelector('.guild-members-panel th[aria-sort=ascending]')?.textContent).toContain('增伤')
    expect(host.querySelector('input')?.value).toBe('青')
    expect(names()).toEqual(['🔥青云', '青竹'])
    expect(onSelect).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    await click('tbody tr')
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(first)
  })

  it('renders actual attributes, distinguishes zero and absent ratings and opens the correct member', async () => {
    await render()
    await click(listButton)
    const rows = host.querySelectorAll('.guild-list-row')
    expect(rows[0].querySelector('small')?.textContent).toBe('万亿')
    for (const label of ['至尊', '75.43万亿', 'Lv.3554', '增伤 2,141%', '减伤 2,113.1%']) {
      expect(rows[0].textContent).toContain(label)
    }
    expect(rows[1].querySelector('.badge-d')?.textContent).toBe('云游')
    expect(rows[2].querySelector('.badge')).toBeNull()
    await click('.guild-member-list li:nth-child(2) button')
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(second)
    await render(false)
    expect(host.querySelector('.badge, option[value=rate]')).toBeNull()
    await search('不存在的成员')
    expect(host.querySelector('.empty')?.textContent).toBe('无匹配成员')
    expect(host.querySelector('.guild-list-row')).toBeNull()
  })

  it('shows the active extra sort attribute and shares its order with the table', async () => {
    await render()
    await click(listButton)
    const sort = host.querySelector('select')!
    await act(async () => {
      sort.value = 'strong_heal'
      sort.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(names()[0]).toBe('明月')
    expect(host.querySelector('.guild-list-meta')?.textContent).toContain('强疗 20%')
    await click(tableButton)
    expect(names()[0]).toBe('明月')
    expect(host.querySelector('th[aria-sort=descending]')?.textContent).toContain('强疗')
  })

  it('uses the selected layout for both histories and does not link historical rows to current profiles', async () => {
    await render()
    await click('.tabs button:nth-child(2)')
    expect(host.querySelector('table')?.textContent).toContain('发现入盟时间')
    await click(listButton)
    for (const label of ['沧澜', '待确认', '5.13万亿', '入盟时 Lv.2100', '2026-12-01 09:30']) {
      expect(host.querySelector('ol')?.textContent).toContain(label)
    }
    await click('.tabs button:last-child')
    expect(host.querySelector('ol button, .guild-members-panel')).toBeNull()
    for (const label of ['临风', '6.24万亿', 'Lv.2210', '退盟于 2026-12-02 20:15']) {
      expect(host.querySelector('ol')?.textContent).toContain(label)
    }
    await click(tableButton)
    expect(host.querySelector('table')?.textContent).toContain('最后战力')
    expect(onSelect).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('respects the available history tabs and keeps empty states in list mode', async () => {
    await act(async () => root.render(
      <GuildMemberSection members={[]} departed={[]} onSelect={onSelect} showRating={false} />,
    ))
    expect(host.querySelector('.tabs')?.textContent).not.toContain('新入盟')
    await click(listButton)
    await click('.tabs button:last-child')
    expect(host.querySelector('.empty')?.textContent).toBe('暂无退盟记录')
    await act(async () => root.render(
      <GuildMemberSection members={[]} joined={[]} departed={[]} onSelect={onSelect} showRating={false} />,
    ))
    await click('.tabs button:nth-child(2)')
    expect(host.querySelector('.guild-members-plain .empty')?.textContent).toBe('近 30 日暂无已确认的新入盟记录')
  })
})
