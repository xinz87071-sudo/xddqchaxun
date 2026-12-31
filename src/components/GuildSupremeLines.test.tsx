import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { GuildSupremeLinesData, SupremeLineValue } from '../../shared/supremeLines'
import { GuildSupremeLines } from './GuildSupremeLines'

const estimatedLine = (power: string): SupremeLineValue => ({
  targetDate: '2026-11-10',
  power,
  range: { lower: '1', upper: '2' },
  status: 'estimated',
  message: '应由组件隐藏的说明',
})

const fixture: GuildSupremeLinesData = {
  scope: { id: 101, name: '测试跨服', mergeSize: 12 },
  asOfDay: '2026-11-10',
  latestPowerAt: '2026-11-10T01:02:03Z',
  anchorAt: '2026-11-01T00:00:00Z',
  anchorKind: 'monthly',
  sampleCount: 42,
  supremeCount: 3,
  growthSampleCount: 2,
  today: estimatedLine('900719925474099312345'),
  nextMonth: { ...estimatedLine('1234567890123456789012'), targetDate: '2026-12-01' },
  assumptions: '应由组件隐藏的假设',
}

describe('GuildSupremeLines', () => {
  it('shows only the two short labels and formatted values when both estimates are positive', () => {
    const html = renderToStaticMarkup(<GuildSupremeLines data={fixture} />)

    expect(html).toContain('<dt>今日至尊线</dt>')
    expect(html).toContain('<dt>12月1日预测</dt>')
    expect(html.match(/class="guild-stat guild-stat--supreme"/g)).toHaveLength(2)
    expect(html).not.toMatch(/<article|<section|__card/)
    expect(html).toContain('90071.99京')
    expect(html).toContain('123456.78京')
    expect(html).not.toContain('900719925474099312345')
    expect(html).not.toContain('测试跨服')
    expect(html).not.toContain('42')
    expect(html).not.toContain('参考范围')
    expect(html).not.toContain('应由组件隐藏')
    expect(html).not.toContain('目标日期')
    expect(html).not.toContain('至尊线参考')
    expect(html).not.toContain('昨日至尊线')
    expect(html).not.toContain('暂显示')
    expect(html).not.toContain('等待今日更新')
    expect(html).not.toContain('2026-11-10')
  })

  it('labels a daily fallback with the preserved result day instead of the requested day', () => {
    const data: GuildSupremeLinesData = {
      ...fixture,
      asOfDay: '2026-11-12',
      today: { ...fixture.today, targetDate: '2026-11-12' },
      dailyFallback: { requestedDay: '2026-11-13' },
    }
    const html = renderToStaticMarkup(<GuildSupremeLines data={data} />)

    expect(html).toContain('昨日至尊线')
    expect(html).toContain('暂显示 2026-11-12 结果，等待今日更新')
    expect(html).toContain('12月1日预测')
    expect(html).toContain('90071.99京')
    expect(html).toContain('123456.78京')
    expect(html).not.toContain('今日至尊线')
    expect(html).not.toContain('2026-11-13')
    expect(html).not.toContain('应由组件隐藏')
  })

  it('keeps the original November first target when October month-end data is shown on November first', () => {
    const data: GuildSupremeLinesData = {
      ...fixture,
      asOfDay: '2026-10-31',
      today: { ...fixture.today, targetDate: '2026-10-31' },
      nextMonth: { ...fixture.nextMonth, targetDate: '2026-11-01' },
      dailyFallback: { requestedDay: '2026-11-01' },
    }
    const html = renderToStaticMarkup(<GuildSupremeLines data={data} />)

    expect(html).toContain('昨日至尊线')
    expect(html).toContain('暂显示 2026-10-31 结果，等待今日更新')
    expect(html).toContain('11月1日预测')
    expect(html).not.toContain('12月1日预测')
    expect(html).not.toContain('今日至尊线')
  })

  it.each(['today', 'nextMonth'] as const)('still hides fallback results when %s has an invalid estimate', (which) => {
    const data: GuildSupremeLinesData = {
      ...fixture,
      dailyFallback: { requestedDay: '2026-11-11' },
      [which]: { ...fixture[which], power: '0' },
    }

    expect(renderToStaticMarkup(<GuildSupremeLines data={data} />)).toBe('')
  })

  it('falls back to a short next-month label when the target date is invalid', () => {
    const data: GuildSupremeLinesData = {
      ...fixture,
      nextMonth: { ...fixture.nextMonth, targetDate: 'not-a-date' },
    }
    const html = renderToStaticMarkup(<GuildSupremeLines data={data} />)

    expect(html).toContain('下月1日预测')
    expect(html).not.toContain('not-a-date')
  })

  it.each([
    ['today', 'stale'],
    ['today', 'insufficient'],
    ['today', 'pending_regrade'],
    ['nextMonth', 'stale'],
    ['nextMonth', 'insufficient'],
    ['nextMonth', 'pending_regrade'],
  ] as const)('renders nothing when the %s estimate has status %s', (which, status) => {
    const data: GuildSupremeLinesData = {
      ...fixture,
      [which]: { ...fixture[which], status },
    }

    expect(renderToStaticMarkup(<GuildSupremeLines data={data} />)).toBe('')
  })

  it.each(['0', '0000', '-1', '1e20', 'not-a-power'])('renders nothing for a non-positive or non-decimal power %s', (power) => {
    const data: GuildSupremeLinesData = {
      ...fixture,
      today: estimatedLine(power),
    }

    expect(renderToStaticMarkup(<GuildSupremeLines data={data} />)).toBe('')
  })

  it('renders nothing if runtime power data is not a string', () => {
    const data: GuildSupremeLinesData = {
      ...fixture,
      today: { ...fixture.today, power: 10 as unknown as string },
    }

    expect(renderToStaticMarkup(<GuildSupremeLines data={data} />)).toBe('')
  })

  it.each(['today', 'nextMonth'] as const)('renders nothing when %s has no positive decimal power', (which) => {
    const data: GuildSupremeLinesData = {
      ...fixture,
      [which]: { ...fixture[which], power: '0' },
    }

    expect(renderToStaticMarkup(<GuildSupremeLines data={data} />)).toBe('')
  })

  it.each([
    ['loading', <GuildSupremeLines key="loading" loading data={fixture} />],
    ['error', <GuildSupremeLines key="error" error="读取失败" data={fixture} />],
    ['missing data', <GuildSupremeLines key="missing" />],
  ] as const)('renders nothing for %s without both estimates', (_state, component) => {
    expect(renderToStaticMarkup(component)).toBe('')
  })
})
