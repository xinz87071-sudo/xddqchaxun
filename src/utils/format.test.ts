import { describe, expect, it } from 'vitest'
import { formatPower, formatRawAttributeValue, rateLabel, rateTone } from './format'

describe('format helpers', () => {
  it('keeps explicit 云游 separate from a missing rating', () => {
    expect(rateLabel(0)).toBe('云游')
    expect(rateLabel(null)).toBe('')
    expect(rateTone(0)).toBe('d')
    expect(rateTone(null)).toBe('d')
  })

  it('uses 万亿 instead of 兆 for large power values', () => {
    expect(formatPower('275190000000000')).toBe('275.19万亿')
    expect(formatPower('275.19兆')).toBe('275.19万亿')
    expect(formatPower('275.19万亿')).toBe('275.19万亿')
  })

  it('renders raw combat attributes without percentage conversion or numeric precision loss', () => {
    expect(formatRawAttributeValue(null)).toBe('—')
    expect(formatRawAttributeValue('')).toBe('—')
    expect(formatRawAttributeValue('0')).toBe('0')
    expect(formatRawAttributeValue(0)).toBe('0')
    expect(formatRawAttributeValue('0.125')).toBe('0.125')
    expect(formatRawAttributeValue('9007199254740993')).toBe('9007199254740993')
  })
})
