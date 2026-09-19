import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Member, MemberHistoryRow } from '../api/types'
import { MemberDetailDrawer } from './MemberDetailDrawer'
import {
  buildMemberChartData,
  buildMemberBonusChartData,
  buildLevelAxisDomain,
  buildPowerAxisDomain,
  buildMemberBonusComparison,
  nextMemberBonusSelection,
} from './memberDetailData'

const memberDetailStyles = readFileSync(new URL('../index.css', import.meta.url), 'utf8')
const memberDetailSource = readFileSync(new URL('./MemberDetailDrawer.tsx', import.meta.url), 'utf8')

const member: Member = {
  id: 'member-public-id',
  role_name: '测试道友',
  role_level: 2519,
  rate: 4,
  latest_power: '10930000000000',
  damage_buff: 11407,
  damage_reduction: 11365,
  strong_spirit: 8272,
  weak_spirit: 10645,
  strong_heal: 10051,
  weak_heal: 5057,
  universe_level: 18,
  universe_puzzle_level: 0,
  divine_spinal_level: 7,
}

describe('MemberDetailDrawer', () => {
  it('calculates relative bonus growth and percentage-point changes between two dates', () => {
    const points = buildMemberChartData([
      {
        power: '1000000000000',
        role_level: 10,
        recorded_at: '2026-08-01T08:00:00+08:00',
        damage_buff: '1001',
        damage_reduction: '2000',
      },
      {
        power: '2000000000000',
        role_level: 11,
        recorded_at: '2026-08-02T08:00:00+08:00',
        damage_buff: '1101',
        damage_reduction: '1800',
      },
    ])

    const comparison = buildMemberBonusComparison(points[0], points[1])

    expect(comparison.damageBuff).toMatchObject({ startValue: 100.1, endValue: 110.1, delta: 10 })
    expect(comparison.damageBuff.relativePercent).toBeCloseTo(9.99000999, 6)
    expect(comparison.damageReduction).toMatchObject({ startValue: 200, endValue: 180, delta: -20 })
    expect(comparison.damageReduction.relativePercent).toBe(-10)
  })

  it('keeps a missing metric unavailable instead of treating it as zero', () => {
    const points = buildMemberChartData([
      {
        power: '1000000000000',
        role_level: 10,
        recorded_at: '2026-08-01T08:00:00+08:00',
        damage_buff: '1001',
        damage_reduction: null,
      },
      {
        power: '2000000000000',
        role_level: 11,
        recorded_at: '2026-08-02T08:00:00+08:00',
        damage_buff: null,
        damage_reduction: '1800',
      },
    ])

    const comparison = buildMemberBonusComparison(points[0], points[1])

    expect(comparison.damageBuff).toEqual({ startValue: 100.1, endValue: null, delta: null, relativePercent: null })
    expect(comparison.damageReduction).toEqual({ startValue: null, endValue: 180, delta: null, relativePercent: null })
  })

  it('only accepts a later point as the comparison end', () => {
    expect(nextMemberBonusSelection({ startIndex: null, endIndex: null }, 2)).toEqual({ startIndex: 2, endIndex: null })
    expect(nextMemberBonusSelection({ startIndex: 2, endIndex: null }, 2)).toEqual({ startIndex: 2, endIndex: null })
    expect(nextMemberBonusSelection({ startIndex: 2, endIndex: null }, 1)).toEqual({ startIndex: 2, endIndex: null })
    expect(nextMemberBonusSelection({ startIndex: 2, endIndex: null }, 5)).toEqual({ startIndex: 2, endIndex: 5 })
    expect(nextMemberBonusSelection({ startIndex: 2, endIndex: 5 }, 7)).toEqual({ startIndex: 7, endIndex: null })
  })

  it('places one direct-delta summary row above the bonus chart legend', () => {
    expect(memberDetailSource).not.toContain("label={{ value: '起点'")
    expect(memberDetailSource).not.toContain("label={{ value: '终点'")
    expect(memberDetailSource).not.toContain('member-bonus-comparison__dates')
    expect(memberDetailSource).not.toContain('formatBonusMetricValue')
    expect(memberDetailSource).toContain('aria-label="清除选点"')
    expect(memberDetailSource).not.toContain('个百分点')
    expect(memberDetailSource).not.toContain('metric.relativePercent')
    expect(memberDetailSource.indexOf('className="member-bonus-comparison"')).toBeLessThan(
      memberDetailSource.indexOf('className="member-history-legend member-history-bonus-legend"'),
    )
    expect(memberDetailStyles).toMatch(/\.member-bonus-comparison\s*\{[^}]*display:\s*inline-flex/s)
    expect(memberDetailStyles).toMatch(/\.member-bonus-comparison\s*\{[^}]*width:\s*fit-content/s)
    expect(memberDetailStyles).toMatch(/\.member-bonus-comparison\s*\{[^}]*margin-left:\s*1\.06rem/s)
    expect(memberDetailStyles).toMatch(/\.member-bonus-comparison__metrics\s*\{[^}]*display:\s*flex/s)
    expect(memberDetailStyles).toMatch(/\.member-bonus-comparison__metrics\s*\{[^}]*justify-content:\s*flex-start/s)
    expect(memberDetailStyles).toMatch(/\.member-bonus-comparison__clear\s*\{[^}]*position:\s*static/s)
    expect(memberDetailStyles).toMatch(/\.member-bonus-comparison__clear\s*\{[^}]*border:\s*0/s)
    expect(memberDetailStyles).toMatch(/\.member-bonus-comparison__clear\s*\{[^}]*background:\s*transparent/s)
    expect(memberDetailStyles).toMatch(/\.member-bonus-comparison__metric\s*\{[^}]*display:\s*inline-flex/s)
  })

  it('stacks member history charts vertically on desktop', () => {
    expect(memberDetailStyles).toMatch(
      /\.member-history-charts\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/s,
    )
  })

  it('keeps the six attribute cards compact on desktop and mobile', () => {
    const cardRules = [...memberDetailStyles.matchAll(/\.member-attribute-card\s*\{([^}]*)\}/g)]
      .map((match) => match[1])
    const labelRule = memberDetailStyles.match(/\.member-attribute-card__label\s*\{([^}]*)\}/)?.[1] || ''

    expect(cardRules.some((rule) => /min-height:\s*88px/.test(rule))).toBe(true)
    expect(cardRules.some((rule) => /min-height:\s*82px/.test(rule))).toBe(true)
    expect(cardRules.some((rule) => /padding:\s*0\.65rem 0\.75rem 0\.6rem/.test(rule))).toBe(true)
    expect(cardRules.some((rule) => /padding:\s*0\.6rem 0\.65rem/.test(rule))).toBe(true)
    expect(labelRule).toMatch(/margin-bottom:\s*0\.35rem/)
    expect(memberDetailStyles).not.toMatch(/\.member-attribute-card\s*\{[^}]*min-height:\s*(?:118|104|100|92)px/s)
  })

  it('renders member identity, rating, six dimensions, level and all history ranges', () => {
    const html = renderToStaticMarkup(
      <MemberDetailDrawer
        member={member}
        history={[]}
        loading={false}
        days={30}
        showRating
        onDaysChange={() => undefined}
        onClose={() => undefined}
      />,
    )

    expect(html).toContain('测试道友')
    expect(html).toContain('至尊')
    expect(html).toContain('LV 2,519')
    expect(html).toContain('仙尊·后期')
    expect(html).toContain('1,140.7%')
    expect(html).toContain('505.7%')
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain('365天')
    expect(html).toContain('暂无历史数据')
  })

  it('shows world and spinal levels when present, including explicit zero, and hides null values', () => {
    const html = renderToStaticMarkup(
      <MemberDetailDrawer
        member={{ ...member, universe_level: 0, universe_puzzle_level: 99, divine_spinal_level: null }}
        history={[]}
        loading={false}
        days={30}
        showRating={false}
        onDaysChange={() => undefined}
        onClose={() => undefined}
      />,
    )

    expect(html).toContain('小世界：0级')
    expect(html).not.toContain('神脊：')
    expect(html).not.toContain('99')
  })

  it('keeps only the latest history row for each day', () => {
    const rows: MemberHistoryRow[] = [
      { power: '1000000000000', role_level: 10, recorded_at: '2026-08-01T08:00:00+08:00' },
      { power: '2000000000000', role_level: 11, recorded_at: '2026-08-01T21:00:00+08:00' },
      { power: '3000000000000', role_level: 12, recorded_at: '2026-08-02T09:00:00+08:00' },
    ]

    const points = buildMemberChartData(rows)

    expect(points).toHaveLength(2)
    expect(points[0]).toMatchObject({ rawPower: '2000000000000', level: 11 })
    expect(points[1]).toMatchObject({ rawPower: '3000000000000', level: 12 })
  })

  it('builds bonus history points from real values and filters invalid attributes', () => {
    const points = buildMemberChartData([
      {
        power: '1000000000000',
        role_level: 10,
        recorded_at: '2026-08-01T08:00:00+08:00',
        damage_buff: '1001',
        damage_reduction: null,
      },
      {
        power: '2000000000000',
        role_level: 11,
        recorded_at: '2026-08-02T08:00:00+08:00',
        damage_buff: 'not-a-number',
        damage_reduction: '1102',
      },
    ])

    expect(points).toMatchObject([
      { date: '2026-08-01', damageBuff: 100.1, damageReduction: null },
      { date: '2026-08-02', damageBuff: null, damageReduction: 110.2 },
    ])
  })

  it('requires two different dates with any valid bonus value before drawing bonus history', () => {
    const points = buildMemberBonusChartData([
      {
        power: '1000000000000',
        role_level: 10,
        recorded_at: '2026-08-01T08:00:00+08:00',
        damage_buff: '1001',
        damage_reduction: null,
      },
      {
        power: '2000000000000',
        role_level: 11,
        recorded_at: '2026-08-02T08:00:00+08:00',
        damage_buff: 'invalid',
        damage_reduction: '',
      },
      {
        power: '3000000000000',
        role_level: 12,
        recorded_at: '2026-08-03T08:00:00+08:00',
        damage_buff: null,
        damage_reduction: '1102',
      },
    ])

    expect(points).toHaveLength(2)
    expect(points.map((point) => point.date)).toEqual(['2026-08-01', '2026-08-03'])
  })

  it('renders the bonus chart with both lines when two valid dates exist', () => {
    const html = renderToStaticMarkup(
      <MemberDetailDrawer
        member={member}
        history={[
          {
            power: '1000000000000',
            role_level: 10,
            recorded_at: '2026-08-01T08:00:00+08:00',
            damage_buff: '1001',
            damage_reduction: '1102',
          },
          {
            power: '2000000000000',
            role_level: 11,
            recorded_at: '2026-08-02T08:00:00+08:00',
            damage_buff: '1003',
            damage_reduction: '1104',
          },
        ]}
        loading={false}
        days={30}
        showRating={false}
        onDaysChange={() => undefined}
        onClose={() => undefined}
      />,
    )

    expect(html).toContain('增伤 &amp; 减伤变化')
    expect(html).toContain('member-history-bonus-chart')
    expect(html).toContain('member-history-legend__buff')
    expect(html).toContain('member-history-legend__reduction')
    expect(html).not.toContain('历史属性样本不足')
  })

  it('shows a real insufficiency state when fewer than two bonus dates are valid', () => {
    const html = renderToStaticMarkup(
      <MemberDetailDrawer
        member={member}
        history={[
          {
            power: '1000000000000',
            role_level: 10,
            recorded_at: '2026-08-01T08:00:00+08:00',
            damage_buff: '1001',
            damage_reduction: null,
          },
          {
            power: '2000000000000',
            role_level: 11,
            recorded_at: '2026-08-02T08:00:00+08:00',
            damage_buff: 'invalid',
            damage_reduction: null,
          },
        ]}
        loading={false}
        days={30}
        showRating={false}
        onDaysChange={() => undefined}
        onClose={() => undefined}
      />,
    )

    expect(html).toContain('历史属性样本不足')
    expect(html).toContain('至少需要两个不同日期包含增伤或减伤有效值的数据点才能绘制变化趋势。')
  })

  it('uses a readable power axis instead of magnifying tiny decimal changes', () => {
    const points = buildMemberChartData([
      { power: '55850000000000', role_level: 3258, recorded_at: '2026-08-01T20:00:00+08:00' },
      { power: '55930000000000', role_level: 3259, recorded_at: '2026-08-02T20:00:00+08:00' },
    ])

    expect(buildPowerAxisDomain(points)).toEqual([55.6, 56.2])
    const levelDomain = buildLevelAxisDomain(points, [55.6, 56.2])
    const levelSpan = levelDomain[1] - levelDomain[0]
    const highestLevelRatio = (Math.max(...points.map((point) => point.level)) - levelDomain[0]) / levelSpan
    const shortestBarRatio = Math.min(...points.map((point) => (point.power - 55.6) / 0.6))
    expect(highestLevelRatio).toBeLessThan(shortestBarRatio)
  })

  it('keeps a flat level series visible inside the bars', () => {
    const points = buildMemberChartData([
      { power: '4940000000000', role_level: 2287, recorded_at: '2026-08-01T15:09:00+08:00' },
      { power: '4938000000000', role_level: 2287, recorded_at: '2026-08-02T15:09:00+08:00' },
    ])
    const powerDomain = buildPowerAxisDomain(points)
    const levelDomain = buildLevelAxisDomain(points, powerDomain)
    const levelRatio = (2287 - levelDomain[0]) / (levelDomain[1] - levelDomain[0])
    const shortestBarRatio = Math.min(...points.map((point) => (
      (point.power - powerDomain[0]) / (powerDomain[1] - powerDomain[0])
    )))

    expect(levelDomain[0]).toBeLessThan(2287)
    expect(levelDomain[1]).toBeGreaterThan(2287)
    expect(levelRatio).toBeLessThan(shortestBarRatio)
  })

  it('does not draw a misleading chart for a single data point', () => {
    const html = renderToStaticMarkup(
      <MemberDetailDrawer
        member={member}
        history={[{ power: member.latest_power, role_level: 2519, recorded_at: '2026-08-02T20:00:00+08:00' }]}
        loading={false}
        days={30}
        showRating={false}
        onDaysChange={() => undefined}
        onClose={() => undefined}
      />,
    )

    expect(html).toContain('历史样本不足')
    expect(html).not.toContain('至尊')
  })

  it('omits the rating badge when the game did not return a rating', () => {
    const html = renderToStaticMarkup(
      <MemberDetailDrawer
        member={{ ...member, rate: null }}
        history={[]}
        loading={false}
        days={30}
        showRating
        onDaysChange={() => undefined}
        onClose={() => undefined}
      />,
    )

    expect(html).not.toContain('member-detail-rating')
    expect(html).not.toContain('云游')
  })
})
