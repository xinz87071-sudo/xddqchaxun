import { describe, expect, it } from 'vitest'
import {
  addExactDecimals,
  addSignedDecimals,
  addToDecimalAverage,
  averageExactDecimal,
  canonicalExactDecimal,
  compareExactDecimalMeans,
  compareSignedDecimalMeans,
  exactDecimalDifference,
  exactDecimalSortParts,
  finishDecimalAverage,
  formatSignedDecimal,
  formatSignedDecimalAverage,
  parseExactDecimal,
  parseSignedDecimal,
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

describe('signed growth decimals', () => {
  it('parses and formats signed decimals without Number conversion', () => {
    expect(formatSignedDecimal(parseSignedDecimal(' -001.200 ')!) ).toBe('-1.2')
    expect(formatSignedDecimal(parseSignedDecimal('+0.50')!)).toBe('0.5')
    expect(formatSignedDecimal(parseSignedDecimal('-0')!)).toBe('0')
    expect(formatSignedDecimal(parseSignedDecimal('900719925474099312345.067890123')!))
      .toBe('900719925474099312345.067890123')
    for (const invalid of ['', null, undefined, 'NaN', '.5', '1.', '1e3', '1,234', 'abc']) {
      expect(parseSignedDecimal(invalid)).toBeNull()
    }
  })

  it('subtracts baseline values and keeps big integer growth exact', () => {
    expect(formatSignedDecimal(exactDecimalDifference('10', '4')!)).toBe('6')
    expect(formatSignedDecimal(exactDecimalDifference('4', '10')!)).toBe('-6')
    expect(formatSignedDecimal(exactDecimalDifference('900719925474099312345', '1')!))
      .toBe('900719925474099312344')
    expect(formatSignedDecimal(exactDecimalDifference('1.2', '1.200')!)).toBe('0')
    expect(exactDecimalDifference(null, '1')).toBeNull()
    expect(exactDecimalDifference('1', 'bad')).toBeNull()

    const sum = addSignedDecimals(parseSignedDecimal('8')!, parseSignedDecimal('-3')!)
    expect(formatSignedDecimal(sum)).toBe('5')
  })

  it('formats exact terminating averages and rounds repeating averages half-up', () => {
    expect(formatSignedDecimalAverage(parseSignedDecimal('10')!, 4)).toBe('2.5')
    expect(formatSignedDecimalAverage(parseSignedDecimal('-10')!, 4)).toBe('-2.5')
    expect(formatSignedDecimalAverage(parseSignedDecimal('0')!, 3)).toBe('0')
    expect(formatSignedDecimalAverage(parseSignedDecimal('-1')!, 3)).toBe('-0.33')
    expect(formatSignedDecimalAverage(parseSignedDecimal('1')!, 3)).toBe('0.33')
    expect(formatSignedDecimalAverage(parseSignedDecimal('-2')!, 3)).toBe('-0.67')
    expect(formatSignedDecimalAverage(parseSignedDecimal('1')!, 0)).toBeNull()
  })

  it('compares signed means without rounding', () => {
    expect(compareSignedDecimalMeans(parseSignedDecimal('10')!, 2, parseSignedDecimal('4')!, 1)).toBe(1)
    expect(compareSignedDecimalMeans(parseSignedDecimal('-10')!, 2, parseSignedDecimal('-4')!, 1)).toBe(-1)
    expect(compareSignedDecimalMeans(parseSignedDecimal('2')!, 6, parseSignedDecimal('1')!, 3)).toBe(0)
  })
})
