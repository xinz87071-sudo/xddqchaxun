import { describe, expect, it } from 'vitest'
import {
  addExactDecimals,
  addToDecimalAverage,
  averageExactDecimal,
  canonicalExactDecimal,
  compareExactDecimalMeans,
  exactDecimalSortParts,
  finishDecimalAverage,
  parseExactDecimal,
} from './combatRankingDecimals.ts'

describe('combat ranking exact decimals', () => {
  it('validates and canonicalizes non-negative decimal strings without Number conversion', () => {
    expect(canonicalExactDecimal('  0009007199254740993.1200  ')).toBe('9007199254740993.12')
    expect(canonicalExactDecimal('1,234,567.500')).toBe('1234567.5')
    expect(canonicalExactDecimal('0.000')).toBe('0')
    for (const invalid of ['', null, undefined, 'NaN', '-1', '+1', '.5', '1.', '1e3', '1,2', 'abc']) {
      expect(canonicalExactDecimal(invalid)).toBeNull()
    }
  })

  it('adds large integer and fractional values exactly', () => {
    expect(addExactDecimals('9007199254740993', '1')).toBe('9007199254740994')
    expect(addExactDecimals('9007199254740992.9', '0.2')).toBe('9007199254740993.1')
    expect(addExactDecimals('000.0200', '0.003')).toBe('0.023')
    expect(addExactDecimals('1', 'NaN')).toBeNull()
  })

  it('exposes sortable canonical integer and fraction components', () => {
    expect(exactDecimalSortParts('00012.0340')).toEqual({
      integerLength: 2,
      integer: '12',
      fraction: '034',
    })
    expect(exactDecimalSortParts('9007199254740993')).toEqual({
      integerLength: 16,
      integer: '9007199254740993',
      fraction: '',
    })
    expect(exactDecimalSortParts('NaN')).toBeNull()
  })

  it('returns exact finite averages and rounds repeating averages to two places half-up', () => {
    let state = { coefficient: 0n, scale: 0, count: 0 }
    for (const value of ['0.1', '0.2']) state = addToDecimalAverage(state, value)
    expect(finishDecimalAverage(state)).toBe('0.15')

    state = { coefficient: 0n, scale: 0, count: 0 }
    for (const value of ['0', '0', '1']) state = addToDecimalAverage(state, value)
    expect(finishDecimalAverage(state)).toBe('0.33')
    expect(finishDecimalAverage(addToDecimalAverage({ coefficient: 0n, scale: 0, count: 0 }, '1'))).toBe('1')
    expect(averageExactDecimal('0.125', 1)).toBe('0.125')
    expect(averageExactDecimal('1', 6)).toBe('0.17')

    state = { coefficient: 0n, scale: 0, count: 0 }
    for (const value of ['0', '1']) state = addToDecimalAverage(state, value)
    expect(finishDecimalAverage(state)).toBe('0.5')

    state = addToDecimalAverage({ coefficient: 0n, scale: 0, count: 0 }, '1')
    state = addToDecimalAverage(state, '2')
    state = addToDecimalAverage(state, '3')
    expect(finishDecimalAverage(state)).toBe('2')

    state = { coefficient: 0n, scale: 0, count: 0 }
    for (const value of ['1', '2', '2']) state = addToDecimalAverage(state, value)
    expect(finishDecimalAverage(state)).toBe('1.67')
  })

  it('compares unrounded means at repeating-decimal boundaries', () => {
    expect(compareExactDecimalMeans('1', 3, '0.331', 1)).toBe(1)
    expect(compareExactDecimalMeans('1', 3, '0.334', 1)).toBe(-1)
    expect(compareExactDecimalMeans('2', 6, '1', 3)).toBe(0)
    expect(averageExactDecimal('1', 3)).toBe('0.33')
  })

  it('keeps invalid values out of average state', () => {
    const empty = { coefficient: 0n, scale: 0, count: 0 }
    expect(parseExactDecimal('bad')).toBeNull()
    expect(addToDecimalAverage(empty, '')).toBe(empty)
    expect(finishDecimalAverage(empty)).toBeNull()
  })
})
