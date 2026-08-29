import { describe, expect, it } from 'vitest'
import { formatPowerTrendDelta } from './powerTrendDisplay'

describe('power trend delta display', () => {
  it('puts the percentage first and the concrete power change in parentheses when percent is preferred', () => {
    expect(formatPowerTrendDelta('608565000000', 7.4, 'percent')).toEqual({
      primary: '+7.4%',
      secondary: '(+6085.65亿)',
    })
  })

  it('puts the concrete power change first when power is preferred', () => {
    expect(formatPowerTrendDelta('608565000000', 7.4, 'power')).toEqual({
      primary: '+6085.65亿',
      secondary: '(+7.4%)',
    })
  })

  it('does not invent a percentage when the source value is missing', () => {
    expect(formatPowerTrendDelta('608565000000', null, 'percent')).toEqual({
      primary: '+6085.65亿',
      secondary: null,
    })
  })
})
