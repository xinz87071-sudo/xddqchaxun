import { describe, expect, it } from 'vitest'
import type { PowerHistoryRow } from '../api/types'
import { buildPowerAxisDomain } from '../components/memberDetailData'
import { buildGuildPowerChartData } from './guildPowerChart'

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
})
