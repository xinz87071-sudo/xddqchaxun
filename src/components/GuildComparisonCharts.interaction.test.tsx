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
        days={30}
        onDaysChange={() => undefined}
        history={<div>历史曲线</div>}
        actionLabel="对比妖盟"
        onAction={() => undefined}
      />,
    ))

    const modes = [...container.querySelectorAll<HTMLButtonElement>('[aria-label="切换图表"] button')]
    expect(modes.map(button => button.textContent)).toEqual(['战力历史', '成员战力分布', '成员增减伤分布'])
    expect(container.querySelector('.chart-box')?.textContent).toBe('历史曲线')
    expect(container.querySelector('.guild-distribution-chart')).toBeNull()
    await act(async () => modes[1].click())
    expect(container.querySelector('.chart-box')?.textContent).not.toContain('历史曲线')
    expect(container.querySelectorAll('.guild-distribution-chart')).toHaveLength(1)
    expect(container.querySelector('.guild-distribution-chart')?.getAttribute('aria-label')).toBe('成员战力分布散点图')
    const filter = container.querySelector('[aria-label="按战力排名筛选成员"]')
    expect(filter).not.toBeNull()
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
    await act(async () => topTwenty.click())
    await act(async () => modes[0].click())
    expect(container.querySelector('[aria-label="按战力排名筛选成员"]')).toBeNull()
    expect(container.querySelector('[aria-label="历史天数"] [aria-pressed="true"]')?.textContent).toBe('30 天')
    await act(async () => modes[2].click())
    expect(container.querySelector('[aria-label="按战力排名筛选成员"] [aria-pressed="true"]')?.textContent).toBe('前二十')
    expect(container.querySelectorAll('.guild-distribution-chart')).toHaveLength(1)
    expect(container.querySelector('.guild-distribution-chart')?.getAttribute('aria-label')).toBe('成员增减伤排名柱状图')
  })

  it('uses ranked bars for both metrics and restores each all-member scatter', async () => {
    const members = Array.from({ length: 31 }, (_, i) => member(String(i), String(5000 - i), 100, 80))
    await act(async () => root.render(
      <GuildComparisonCharts primary={{ name: '本盟', members }}
        comparison={{ name: '对比盟', members: members.slice(0, 3) }}
        days={30} onDaysChange={() => undefined} history={null}
        actionLabel="取消对比" onAction={() => undefined} />,
    ))
    const click = async (text: string) => {
      const button = [...container.querySelectorAll('button')].find(node => node.textContent === text)!
      await act(async () => button.click())
    }
    await click('成员战力分布')
    for (const label of ['前五', '前十', '前二十', '前三十']) {
      await click(label)
      expect(container.querySelector('[aria-label="成员战力排名柱状图"]')).not.toBeNull()
      expect(container.querySelectorAll('.guild-distribution-chart')).toHaveLength(1)
    }
    await click('成员增减伤分布')
    expect(container.querySelector('[aria-label="成员增减伤排名柱状图"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="图表图例"]')?.textContent).toContain('本盟 · 增伤')
    expect(container.querySelector('[aria-label="图表图例"]')?.textContent).toContain('对比盟 · 减伤')
    await click('全部')
    expect(container.querySelector('[aria-label="成员增减伤分布散点图"]')).not.toBeNull()
    await click('成员战力分布')
    await click('全部')
    expect(container.querySelector('[aria-label="成员战力分布散点图"]')).not.toBeNull()
  })

  it('keeps comparison bonus data visible when the primary top members lack it', async () => {
    await act(async () => root.render(
      <GuildComparisonCharts
        primary={{ name: '主盟', members: [member('1', '1000', 0, 0)] }}
        comparison={{ name: '对比盟', members: [member('2', '900', 100, 200)] }}
        days={30}
        onDaysChange={() => undefined}
        history={<div>历史曲线</div>}
        actionLabel="对比妖盟"
        onAction={() => undefined}
      />,
    ))

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="切换图表"] button:last-child')!.click())
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="按战力排名筛选成员"] button:nth-child(2)')?.click()
    })

    expect(
      container.querySelector('[aria-label="成员增减伤排名柱状图"] .recharts-responsive-container'),
    ).not.toBeNull()
  })
})
