// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { EXTRA_ATTRIBUTES } from '../localData/attributeCatalog'
import { MemberDetailDrawer } from './MemberDetailDrawer'

afterEach(() => vi.unstubAllGlobals())

it('shows all 58 attributes in local sections, hides empty tabs and resets on a different member', () => {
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
    expect(container.textContent).toContain('58 项')
    expect(buttons().map(button => button.textContent)).toEqual(['核心', '基础', '战斗', '术法', '玩法'])
    const all = new Set<string>()
    buttons().forEach((button, index) => {
      act(() => button.click())
      expect(button.getAttribute('aria-pressed')).toBe('true')
      expect(labels()).toHaveLength([12, 4, 14, 10, 18][index])
      for (const label of labels()) all.add(label!)
      if (index === 1) expect(container.textContent).toContain(huge)
      if (index === 2) expect(container.textContent).toContain('0%')
    })
    expect(all.size).toBe(58)
    expect(onDaysChange).not.toHaveBeenCalled()
    draw('p2', { spirit_pressure: '0', attack: '' })
    expect(buttons().map(button => button.textContent)).toEqual(['核心', '玩法'])
    expect(buttons()[0].getAttribute('aria-pressed')).toBe('true')
    expect(labels()).toHaveLength(10)
    draw('p3', {})
    expect(buttons()).toHaveLength(0)
  } finally {
    act(() => root.unmount())
  }
})
