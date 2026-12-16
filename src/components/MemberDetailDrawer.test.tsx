import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Member, MemberHistoryRow } from '../api/types'
import { MemberDetailDrawer } from './MemberDetailDrawer'
import { BrowserRouter } from '../router'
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
  it('centers the dialog on narrow and wide screens without tinting stat panels', () => {
    const dialog = memberDetailStyles.match(/\.member-detail-modal\s*\{([^}]*)\}/)?.[1] || ''
    expect(dialog).toMatch(/inset:\s*0;/)
    expect(dialog).toMatch(/margin:\s*auto;/)
    expect(dialog).toContain('100dvh')
    expect(memberDetailStyles).toMatch(/\.member-detail-modal__scroll\s*\{[^}]*overflow-y:\s*auto/s)
    for (const name of ['member-detail-power', 'member-attribute-card', 'member-attribute-tabs']) {
      const rule = memberDetailStyles.match(new RegExp('\\.' + name + '\\s*\\{([^}]*)\\}'))?.[1]
      expect(rule).toContain('background: transparent')
    }
    expect(memberDetailStyles).not.toContain('.guild-member-drawer')
    expect(memberDetailStyles).not.toContain('.member-attribute-card[data-tone')
  })

  it('only exposes a comparison link when its member-page owner supplies one', () => {
    const drawer = (compareHref?: string) => renderToStaticMarkup(
      <BrowserRouter ssrPath="/guild/cross/19/union-a">
        <MemberDetailDrawer member={member} history={[]} loading={false} days={30} showRating={false}
          onDaysChange={() => undefined} onClose={() => undefined} compareHref={compareHref} />
      </BrowserRouter>,
    )
    expect(drawer()).not.toContain('加入属性对比')
    const linked = drawer('/player-compare?region=19&union=union-a&member=member-public-id')
    expect(linked).toContain('加入属性对比')
    expect(linked).toContain('href="/player-compare?region=19&amp;union=union-a&amp;member=member-public-id"')
  })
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

  it('uses compact two-column cards with inline labels and values at every viewport', () => {
    const gridRules = [...memberDetailStyles.matchAll(/\.member-attribute-grid\s*\{([^}]*)\}/g)]
      .map((match) => match[1])
    const cardRule = memberDetailStyles.match(/\.member-attribute-card\s*\{([^}]*)\}/)?.[1] || ''
    const labelRule = memberDetailStyles.match(/\.member-attribute-card__label\s*\{([^}]*)\}/)?.[1] || ''
    const labelTextRule = memberDetailStyles.match(/\.member-attribute-card__label span\s*\{([^}]*)\}/)?.[1] || ''
    const valueRule = memberDetailStyles.match(/\.member-attribute-card strong\s*\{([^}]*)\}/)?.[1] || ''

    expect(gridRules).toHaveLength(1)
    expect(gridRules[0]).toMatch(/display:\s*grid/)
    expect(gridRules[0]).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
    expect(cardRule).toMatch(/display:\s*grid/)
    expect(cardRule).toMatch(/grid-template-columns:\s*max-content\s+minmax\(0,\s*1fr\)/)
    expect(cardRule).toMatch(/column-gap:\s*0\.45rem/)
    expect(cardRule).toMatch(/min-height:\s*0/)
    expect(cardRule).toMatch(/padding:\s*0\.32rem 0\.45rem/)
    expect(memberDetailStyles).toMatch(
      /@media\s*\(max-width:\s*900px\)[\s\S]*?\.member-attribute-card\s*\{[^}]*padding:\s*0\.3rem 0\.4rem/s,
    )
    expect(cardRule).not.toMatch(/min-height:\s*(?:88|82)px/)
    expect(labelRule).toMatch(/display:\s*flex/)
    expect(labelTextRule).toMatch(/font-size:\s*0\.82rem/)
    expect(labelTextRule).toMatch(/font-weight:\s*500/)
    expect(valueRule).toMatch(/font-size:\s*0\.9rem/)
    expect(valueRule).toMatch(/font-weight:\s*500/)
    expect(valueRule).toMatch(/color:\s*var\(--fg\)/)
    expect(valueRule).toMatch(/font-variant-numeric:\s*tabular-nums/)
    expect(valueRule).toMatch(/text-align:\s*right/)
    expect(valueRule).toMatch(/text-overflow:\s*clip/)
    expect(valueRule).not.toMatch(/ellipsis|1\.35rem|620/)
    expect(memberDetailStyles).toMatch(
      /@media\s*\(max-width:\s*900px\)[\s\S]*?\.member-attribute-card strong\s*\{[^}]*font-size:\s*0\.84rem/s,
    )
    expect(memberDetailStyles).toMatch(/\.sr-only\s*\{[^}]*position:\s*absolute/s)
    expect(memberDetailStyles).toMatch(
      /\.member-attribute-card strong\.member-attribute-card__value--raw\s*\{[^}]*overflow-wrap:\s*anywhere/s,
    )
    expect(valueRule).not.toMatch(/text-overflow:\s*ellipsis/)
    expect(memberDetailStyles).not.toContain('.member-combat-attribute-grid')
  })

  it('renders member identity, rating, attributes, level and all history ranges', () => {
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

  it('renders ten original and two new core attributes in one icon-free grid with distinct value formatting', () => {
    const html = renderToStaticMarkup(
      <MemberDetailDrawer
        member={{
          ...member,
          parry: '0',
          reduce_parry: '1.25',
          breaking_armor: '9007199254740993',
          reduce_breaking_armor: null,
        }}
        history={[]}
        loading={false}
        days={30}
        showRating={false}
        onDaysChange={() => undefined}
        onClose={() => undefined}
      />,
    )

    const attributeGrid = html.match(/<div class="member-attribute-grid">([\s\S]*?)<\/section>/)?.[1] || ''
    const labels = [...attributeGrid.matchAll(/member-attribute-card__label"><span>([^<]+)<\/span>/g)]
      .map((match) => match[1])

    expect(html.match(/class="member-attribute-grid"/g)).toHaveLength(1)
    expect(html.match(/class="member-attribute-card"/g)).toHaveLength(12)
    expect(labels).toEqual([
      '增伤', '减伤', '强灵', '弱灵', '强疗', '弱疗',
      '格挡', '抗格挡', '破甲', '抗破甲', '强化暴伤', '弱化暴伤',
    ])
    expect(attributeGrid).not.toContain('<svg')
    expect(html.match(/<span>属性<\/span>/g)).toHaveLength(1)
    expect(html).not.toContain('六维属性')
    expect(html).not.toContain('格挡与破甲')
    expect(html).not.toContain('member-combat-attribute-grid')
    expect(attributeGrid.match(/<span class="sr-only">/g)).toHaveLength(6)
    expect(attributeGrid).not.toContain('member-attribute-card__description')
    expect(attributeGrid).toContain('title="高于对方抗格挡时，有概率触发格挡，按比例无视对方最终增伤。"')
    expect(attributeGrid).toContain('title="用于与对方格挡比较，影响对方格挡效果的触发。"')
    expect(attributeGrid).toContain('title="高于对方抗破甲时，有概率触发破甲，按比例无视对方最终减伤。"')
    expect(attributeGrid).toContain('title="用于与对方破甲比较，影响对方破甲效果的触发。"')
    expect(attributeGrid).toContain('>0</strong>')
    expect(attributeGrid).toContain('>1.25</strong>')
    expect(attributeGrid).toContain('>9007199254740993</strong>')
    expect(attributeGrid).toContain('>—</strong>')
    expect(attributeGrid).toContain('高于对方抗格挡时，有概率触发格挡，按比例无视对方最终增伤。')
    expect(attributeGrid).toContain('用于与对方格挡比较，影响对方格挡效果的触发。')
    expect(attributeGrid).toContain('高于对方抗破甲时，有概率触发破甲，按比例无视对方最终减伤。')
    expect(attributeGrid).toContain('用于与对方破甲比较，影响对方破甲效果的触发。')
    expect(attributeGrid).toContain('1,140.7%')
    expect(attributeGrid).toContain('505.7%')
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

    const stats = html.slice(html.indexOf('当前战力'), html.indexOf('角色属性')).replace(/<[^>]+>/g, '')
    expect(stats).toContain('小世界0级')
    expect(stats).not.toContain('神脊')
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
