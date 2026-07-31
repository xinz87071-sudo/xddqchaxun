import { describe, expect, it } from 'vitest'
import { rateLabel, rateTone } from './format'

describe('format helpers', () => {
  it('renders ungraded members as green 云游 rating', () => {
    expect(rateLabel(0)).toBe('云游')
    expect(rateLabel(null)).toBe('云游')
    expect(rateTone(0)).toBe('d')
    expect(rateTone(null)).toBe('d')
  })
})
