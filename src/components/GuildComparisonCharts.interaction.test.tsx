// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GuildComparisonCharts } from './GuildComparisonCharts'

function member(id: string, power: string, damageBuff: number, damageReduction: number) {
  return {
    id,
    role_name: `成员${id}`,
    role_level: 100,
    rate: null,
    damage_buff: damageBuff,
    damage_reduction: damageReduction,
    strong_heal: 0,
    weak_heal: 0,
    strong_spirit: 0,
    weak_spirit: 0,
    latest_power: power,
  }
}

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('GuildComparisonCharts member rank filters', () => {
  it('defaults to all members and switches between the five rank filters', async () => {
    await act(async () => root.render(
      <GuildComparisonCharts
        primary={{ name: '测试盟', members: [] }}
        comparison={null}
        actionLabel="对比妖盟"
        onAction={() => undefined}
      />,
    ))

    const filter = container.querySelector('[aria-label="按战力排名筛选成员"]')
    expect(filter).not.toBeNull()
    expect(filter?.previousElementSibling?.id).toBe('guild-distribution-title')
    expect(filter?.classList.contains('tabs')).toBe(true)
    const buttons = [...filter!.querySelectorAll('button')]
    expect(buttons.map((item) => item.textContent)).toEqual([
      '全部',
      '前五',
      '前十',
      '前二十',
      '前三十',
    ])

    const [all, , , topTwenty] = buttons
    const active = () => buttons.filter((item) => item.getAttribute('aria-pressed') === 'true')
    expect(buttons.every((item) => item.classList.contains('tab'))).toBe(true)
    expect(active()).toEqual([all])
    expect(all.classList.contains('active')).toBe(true)

    await act(async () => topTwenty.click())
    expect(active()).toEqual([topTwenty])
    expect(topTwenty.classList.contains('active')).toBe(true)

    await act(async () => topTwenty.click())
    expect(active()).toEqual([topTwenty])

    await act(async () => all.click())
    expect(active()).toEqual([all])
  })

  it('keeps comparison bonus data visible when the primary top members lack it', async () => {
    await act(async () => root.render(
      <GuildComparisonCharts
        primary={{ name: '主盟', members: [member('1', '1000', 0, 0)] }}
        comparison={{ name: '对比盟', members: [member('2', '900', 100, 200)] }}
        actionLabel="对比妖盟"
        onAction={() => undefined}
      />,
    ))

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="按战力排名筛选成员"] button:nth-child(2)')?.click()
    })

    expect(
      container.querySelector('[aria-label="成员增减伤分布散点图"] .recharts-responsive-container'),
    ).not.toBeNull()
  })
})
