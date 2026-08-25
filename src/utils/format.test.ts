import { describe, expect, it } from 'vitest'
import { formatPower, rateLabel, rateTone } from './format'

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
})
