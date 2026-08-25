import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Member, MemberHistoryRow } from '../api/types'
import { MemberDetailDrawer } from './MemberDetailDrawer'
import {
  buildMemberChartData,
  buildLevelAxisDomain,
  buildPowerAxisDomain,
} from './memberDetailData'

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
}

describe('MemberDetailDrawer', () => {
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
