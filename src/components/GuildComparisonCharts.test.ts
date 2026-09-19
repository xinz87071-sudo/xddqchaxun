import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { formatDistributionPercent } from './guildComparisonData'

const chartSource = readFileSync(new URL('./GuildComparisonCharts.tsx', import.meta.url), 'utf8')

describe('guild comparison chart formatting', () => {
  it('rounds raw attribute values to integer percentages', () => {
    expect(formatDistributionPercent(115)).toBe('12%')
    expect(formatDistributionPercent(4500)).toBe('450%')
    expect(formatDistributionPercent('1,250')).toBe('125%')
  })

  it('keeps the existing missing and invalid value behavior', () => {
    expect(formatDistributionPercent(null)).toBe('—')
    expect(formatDistributionPercent('')).toBe('—')
    expect(formatDistributionPercent('unknown')).toBe('unknown')
  })

  it('uses compact points in both member distribution charts', () => {
    expect(chartSource.match(/shape=\{CompactScatterPoint\}/g)).toHaveLength(4)
    expect(chartSource.match(/activeShape=\{CompactScatterPoint\}/g)).toHaveLength(4)
    expect(chartSource).toContain('const radius = isActive ? 4 : 3')
    expect(chartSource).not.toContain('<ZAxis')
  })
})
