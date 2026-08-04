import { describe, expect, it } from 'vitest'
import { formatDistributionPercent } from './guildComparisonData'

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
})
