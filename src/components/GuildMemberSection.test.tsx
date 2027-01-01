// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Member } from '../api/types'
import { GuildMemberSection } from './GuildMemberSection'

const first: Member = {
  id: 1, role_name: '🔥青云', role_level: 3554, rate: 4, latest_power: '75430000000000',
  damage_buff: 21410, damage_reduction: 21131, strong_heal: 100, weak_heal: 0, strong_spirit: 5, weak_spirit: 4,
  parry: '1200', reduce_parry: '800', breaking_armor: '640', reduce_breaking_armor: '600',
  extra_attributes: { attack: '9999', crit: '1234' },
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
  window.localStorage.clear()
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
    expect(host.querySelector('select')).toBeNull()
    expect(host.querySelector('button[aria-label="成员排序字段"]')?.textContent).toContain('按增伤')
    expect(host.querySelector('.member-attribute-picker__trigger')?.textContent).toContain('2 项')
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
    expect(host.querySelector('.badge')).toBeNull()
    await search('不存在的成员')
    expect(host.querySelector('.empty')?.textContent).toBe('无匹配成员')
    expect(host.querySelector('.guild-list-row')).toBeNull()
  })

  it('shows the active extra sort attribute and shares its order with the table', async () => {
    await render()
    await click(listButton)
    await click('.member-attribute-picker__trigger')
    await click('.member-attribute-picker__options input[aria-label="强疗"]')
    expect(host.querySelector('.member-attribute-picker__trigger')?.textContent).toContain('3 项')
    await click('.member-attribute-picker__trigger')
    await click('button[aria-label="成员排序字段"]')
    const option = Array.from(host.querySelectorAll<HTMLButtonElement>('.guild-list-sort .jiuyou-filter-menu button'))
      .find(button => button.textContent?.trim() === '按强疗')!
    await act(async () => option.click())
    expect(host.querySelector('button[aria-label="成员排序字段"]')?.textContent).toContain('按强疗')
    expect(host.querySelector('.jiuyou-filter-menu')).toBeNull()
    expect(names()[0]).toBe('明月')
    expect(host.querySelector('.guild-list-meta')?.textContent).toContain('强疗 20%')
    await click(tableButton)
    expect(names()[0]).toBe('明月')
    expect(host.querySelector('th[aria-sort=descending]')?.textContent).toContain('强疗')
  })

  it('adds the display-attribute picker to both views, persists selection and resets a hidden sort column', async () => {
    await render()
    await click('.member-attribute-picker__trigger')
    const boxes = () => Array.from(host.querySelectorAll<HTMLInputElement>('.member-attribute-picker__options input[type=checkbox]'))
    expect(boxes()).toHaveLength(11 + 48)
    expect(boxes().filter(box => box.checked)).toHaveLength(7)
    expect(host.querySelector('.member-attribute-picker__options')?.textContent).toContain('基础属性')
    expect(host.querySelector('.member-attribute-picker__options')?.textContent).toContain('战斗属性')
    await click('.member-attribute-picker__options input[aria-label="格挡"]')
    await click('.member-attribute-picker__options input[aria-label="攻击"]')
    await click('.member-attribute-picker__options input[aria-label="暴击"]')
    expect(host.querySelector('.member-attribute-picker__trigger')?.textContent).toContain('10 项')
    expect(JSON.parse(window.localStorage.getItem('wendingtai.member-attribute-columns.v1.table') ?? '[]')).toEqual(
      expect.arrayContaining(['parry', 'extra.attack', 'extra.crit']),
    )
    const headerTexts = Array.from(host.querySelectorAll('table thead th'), th => th.textContent ?? '')
    expect(headerTexts.some(text => text.includes('格挡'))).toBe(true)
    expect(headerTexts.some(text => text.includes('攻击'))).toBe(true)
    const parryColumn = headerTexts.findIndex(text => text.includes('格挡')) + 1
    expect(host.querySelector(`tbody tr:nth-child(2) td:nth-child(${parryColumn})`)?.textContent).toBe('1200')
    const attackColumn = headerTexts.findIndex(text => text.includes('攻击')) + 1
    expect(host.querySelector(`tbody tr:nth-child(2) td:nth-child(${attackColumn})`)?.textContent).toBe('9999')
    await click(listButton)
    expect(host.querySelector('.member-attribute-picker__trigger')?.textContent).toContain('2 项')
    expect(host.querySelector('.guild-list-meta')?.textContent).not.toContain('格挡')
    await click('.member-attribute-picker__trigger')
    await click('.member-attribute-picker__options input[aria-label="格挡"]')
    await click('.member-attribute-picker__options input[aria-label="攻击"]')
    await click('.member-attribute-picker__options input[aria-label="暴击"]')
    expect(host.querySelector('.member-attribute-picker__trigger')?.textContent).toContain('5 项')
    expect(JSON.parse(window.localStorage.getItem('wendingtai.member-attribute-columns.v1.list') ?? '[]')).toEqual(
      expect.arrayContaining(['parry', 'extra.attack', 'extra.crit']),
    )
    expect(host.querySelector('.guild-list-meta')?.textContent).toContain('格挡 1200')
    expect(host.querySelector('.guild-list-meta')?.textContent).toContain('攻击 9999')
    expect(host.querySelector('.guild-list-meta')?.textContent).toContain('暴击 123.4%')
    await click('.member-attribute-picker__trigger')
    // Sort by 增伤, then hide 增伤: the sort falls back to 战力.
    await click('button[aria-label="成员排序字段"]')
    const damageOption = Array.from(host.querySelectorAll<HTMLButtonElement>('.guild-list-sort .jiuyou-filter-menu button'))
      .find(button => button.textContent?.trim() === '按增伤')!
    await act(async () => damageOption.click())
    expect(host.querySelector('button[aria-label="成员排序字段"]')?.textContent).toContain('按增伤')
    await click('.member-attribute-picker__trigger')
    await click('.member-attribute-picker__options input[aria-label="增伤"]')
    expect(host.querySelector('.member-attribute-picker__trigger')?.textContent).toContain('4 项')
    expect(host.querySelector('button[aria-label="成员排序字段"]')?.textContent).toContain('按战力')
    expect(names()).toEqual(['🔥青云', '青竹', '明月'])
    expect(host.querySelector('.guild-list-meta')?.textContent).not.toContain('增伤 ')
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
