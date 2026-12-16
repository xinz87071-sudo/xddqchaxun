// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { EXTRA_ATTRIBUTES } from '../localData/attributeCatalog'
import { MemberDetailDrawer } from './MemberDetailDrawer'

afterEach(() => vi.unstubAllGlobals())

it('opens a modal, keeps interactions inside it, and restores page scrolling on close', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const close = vi.fn()
  const previousOverflow = document.body.style.overflow
  try {
    act(() => root.render(<MemberDetailDrawer member={{
      id: 'p1', role_name: '道友', role_level: 11, latest_power: '100', rate: null,
      damage_buff: 1, damage_reduction: 2, strong_heal: 3, weak_heal: 4, strong_spirit: 5, weak_spirit: 6,
    }} history={[]} loading={false} days={30} showRating={false} onDaysChange={() => {}} onClose={close} />))
    const dialog = container.querySelector<HTMLDialogElement>('dialog.member-detail-modal')!
    expect(dialog?.open).toBe(true)
    expect(dialog.getAttribute('aria-labelledby')).toBe('member-detail-title')
    expect(container.querySelector('.drawer')).toBeNull()
    expect(document.body.style.overflow).toBe('hidden')
    const dismiss = dialog.querySelector<HTMLButtonElement>('[aria-label="关闭成员详情"]')!
    expect(document.activeElement).toBe(dismiss)
    act(() => dialog.querySelector<HTMLElement>('.member-attribute-card')!.click())
    expect(close).not.toHaveBeenCalled()
    act(() => dialog.click())
    expect(close).toHaveBeenCalledTimes(1)
    act(() => { dialog.dispatchEvent(new Event('cancel', { cancelable: true })) })
    expect(close).toHaveBeenCalledTimes(2)
    act(() => dismiss.click())
    expect(close).toHaveBeenCalledTimes(3)
  } finally {
    act(() => root.unmount())
    container.remove()
  }
  expect(document.body.style.overflow).toBe(previousOverflow)
})

it('shows all 58 attributes in local sections, shows missing values distinctly from zero and resets on a different member', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  const onDaysChange = vi.fn()
  const huge = '900719925474099312345678901234567890'
  const draw = (id: string, extra_attributes: Record<string, string>) => act(() => {
    root.render(<MemberDetailDrawer member={{
      id, role_name: '道友', role_level: 11, latest_power: '100', rate: null,
      damage_buff: 1, damage_reduction: 2, strong_heal: 3, weak_heal: 4, strong_spirit: 5, weak_spirit: 6,
      parry: '0', reduce_parry: '2', breaking_armor: '3', reduce_breaking_armor: '4', extra_attributes,
    }} history={[]} loading={false} days={30} showRating={false} onDaysChange={onDaysChange} onClose={() => {}} />)
  })
  const buttons = () => [...container.querySelectorAll<HTMLButtonElement>('.member-attribute-tabs button')]
  const labels = () => [...container.querySelectorAll('.member-attribute-card__label')].map(node => node.textContent)
  try {
    draw('p1', Object.fromEntries(EXTRA_ATTRIBUTES.map(attr => [attr.key, attr.key === 'attack' ? huge : '0'])))
    expect(container.textContent).not.toContain('已采集')
    expect(buttons().map(button => button.textContent)).toEqual(['核心', '基础', '战斗', '术法', '玩法'])
    const all = new Set<string>()
    buttons().forEach((button, index) => {
      act(() => button.click())
      expect(button.getAttribute('aria-pressed')).toBe('true')
      expect(labels()).toHaveLength([10, 6, 14, 10, 18][index])
      for (const label of labels()) all.add(label!)
      if (index === 1) {
        expect(labels()).toEqual(['攻击', '生命', '防御', '敏捷', '强化暴伤', '弱化暴伤'])
        const critValues = [...container.querySelectorAll('.member-attribute-card strong')].slice(-2)
        expect(critValues.map(node => node.textContent)).toEqual(['0%', '0%'])
        expect(critValues.every(node => !node.querySelector('button'))).toBe(true)
        const value = container.querySelector<HTMLButtonElement>('.member-attribute-unit')!
        const compact = value.textContent
        expect(compact).not.toBe(huge)
        expect(value.title).toBe(huge)
        act(() => value.click())
        expect(value.textContent).toBe(huge)
        act(() => value.click())
        expect(value.textContent).toBe(compact)
      }
      if (index === 2) expect(container.textContent).toContain('0%')
    })
    expect(all.size).toBe(58)
    expect(onDaysChange).not.toHaveBeenCalled()
    draw('p2', { spirit_pressure: '0', attack: '' })
    expect(buttons()).toHaveLength(5)
    expect(buttons()[0].getAttribute('aria-pressed')).toBe('true')
    expect(labels()).toHaveLength(10)
    draw('p3', {})
    expect(container.textContent).not.toContain('已采集')
    expect(buttons()).toHaveLength(5)
    act(() => buttons()[1].click())
    expect(labels()).toHaveLength(6)
    expect([...container.querySelectorAll('.member-attribute-card strong')].map(el => el.textContent))
      .toEqual(Array(6).fill('—'))
    expect(container.textContent).toContain('未采集到该属性')
  } finally {
    act(() => root.unmount())
  }
})
