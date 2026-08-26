import { describe, expect, it } from 'vitest'
import type { PowerHistoryRow } from '../api/types'
import { buildPowerAxisDomain } from '../components/memberDetailData'
import { buildGuildPowerChartData, mergeGuildPowerChartData } from './guildPowerChart'

describe('guild power chart', () => {
  it('uses trillion units and a focused axis instead of starting at zero', () => {
    const rows: PowerHistoryRow[] = [
      { total_power: '268920000000000', member_count: 65, recorded_at: '2026-07-25T20:00:00+08:00' },
      { total_power: '274100000000000', member_count: 65, recorded_at: '2026-08-02T20:00:00+08:00' },
    ]

    const points = buildGuildPowerChartData(rows)
    const domain = buildPowerAxisDomain(points)

    expect(points.map((point) => point.power)).toEqual([268.92, 274.1])
    expect(domain[0]).toBeGreaterThan(250)
    expect(domain[0]).toBeLessThan(268.92)
    expect(domain[1]).toBeGreaterThan(274.1)
  })

  it('merges primary and comparison points by date and keeps one-sided gaps', () => {
    const primary = buildGuildPowerChartData([
      { total_power: '300000000000000', member_count: 10, recorded_at: '2026-08-03T20:00:00+08:00' },
      { total_power: '310000000000000', member_count: 11, recorded_at: '2026-08-05T20:00:00+08:00' },
    ])
    const comparison = buildGuildPowerChartData([
      { total_power: '205000000000000', member_count: 8, recorded_at: '2026-08-04T20:00:00+08:00' },
      { total_power: '215000000000000', member_count: 9, recorded_at: '2026-08-05T20:00:00+08:00' },
    ])

    expect(mergeGuildPowerChartData(primary, comparison)).toEqual([
      {
        t: '2026-08-03',
        primaryPower: 300,
        primaryRaw: '300000000000000',
        primaryMembers: 10,
        comparisonPower: null,
        comparisonRaw: null,
        comparisonMembers: null,
      },
      {
        t: '2026-08-04',
        primaryPower: null,
        primaryRaw: null,
        primaryMembers: null,
        comparisonPower: 205,
        comparisonRaw: '205000000000000',
        comparisonMembers: 8,
      },
      {
        t: '2026-08-05',
        primaryPower: 310,
        primaryRaw: '310000000000000',
        primaryMembers: 11,
        comparisonPower: 215,
        comparisonRaw: '215000000000000',
        comparisonMembers: 9,
      },
    ])
  })

  it('sorts merged dates independently of input order', () => {
    const primary = buildGuildPowerChartData([
      { total_power: '310000000000000', member_count: 11, recorded_at: '2026-08-05T20:00:00+08:00' },
      { total_power: '300000000000000', member_count: 10, recorded_at: '2026-08-03T20:00:00+08:00' },
    ])
    const comparison = buildGuildPowerChartData([
      { total_power: '205000000000000', member_count: 8, recorded_at: '2026-08-04T20:00:00+08:00' },
    ])

    expect(mergeGuildPowerChartData(primary, comparison).map((point) => point.t)).toEqual([
      '2026-08-03',
      '2026-08-04',
      '2026-08-05',
    ])
  })
})
