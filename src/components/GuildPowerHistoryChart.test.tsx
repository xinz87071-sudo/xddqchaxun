import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  COMPARISON_GUILD_POWER_COLOR,
  GuildPowerHistoryChart,
  GuildPowerHistoryTooltip,
  PRIMARY_GUILD_POWER_COLOR,
} from './GuildPowerHistoryChart'

const point = (t: string, power: number, raw: string) => ({
  t,
  power,
  raw,
  members: 10,
})

describe('GuildPowerHistoryChart', () => {
  it('renders an explicit empty state without mounting Recharts', () => {
    expect(renderToStaticMarkup(<GuildPowerHistoryChart data={[]} />)).toContain('暂无历史')
  })

  it('keeps the legacy single-series data prop', () => {
    const markup = renderToStaticMarkup(
      <GuildPowerHistoryChart data={[point('2026-08-03', 300, '300000000000000')]} />,
    )

    expect(markup).not.toContain('暂无历史')
  })

  it('renders named primary and comparison series with fixed colors', () => {
    const markup = renderToStaticMarkup(
      <GuildPowerHistoryChart
        primary={{ name: '主妖盟', data: [point('2026-08-03', 300, '300000000000000')] }}
        comparison={{ name: '对比妖盟', data: [point('2026-08-03', 210, '210000000000000')] }}
      />,
    )

    expect(markup).toContain('主妖盟')
    expect(markup).toContain('对比妖盟')
    expect(markup).toContain('guild-distribution-legend')
    expect(markup).toContain(PRIMARY_GUILD_POWER_COLOR)
    expect(markup).toContain(COMPARISON_GUILD_POWER_COLOR)
  })

  it('shows the series name and formatted power in the tooltip', () => {
    const markup = renderToStaticMarkup(
      <GuildPowerHistoryTooltip
        active
        label="2026-08-03"
        payload={[
          {
            dataKey: 'primaryPower',
            name: '主妖盟',
            value: 300,
            color: PRIMARY_GUILD_POWER_COLOR,
            payload: {
              t: '2026-08-03',
              primaryPower: 300,
              primaryRaw: '300000000000000',
            },
          },
          {
            dataKey: 'comparisonPower',
            name: '对比妖盟',
            value: 210,
            color: COMPARISON_GUILD_POWER_COLOR,
            payload: {
              t: '2026-08-03',
              comparisonPower: 210,
              comparisonRaw: '210000000000000',
            },
          },
        ]}
      />,
    )

    expect(markup).toContain('2026-08-03')
    expect(markup).toContain('主妖盟')
    expect(markup).toContain('对比妖盟')
    expect(markup).toContain('300万亿')
    expect(markup).toContain('210万亿')
  })
})
