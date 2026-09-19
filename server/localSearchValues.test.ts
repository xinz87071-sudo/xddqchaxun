import { describe, expect, it } from 'vitest'
import { optionalLocalSearchNumber } from './localSearchValues.ts'

describe('optional local search numeric fields', () => {
  it('preserves missing values as null instead of converting them to zero', () => {
    expect(optionalLocalSearchNumber(null)).toBeNull()
    expect(optionalLocalSearchNumber(undefined)).toBeNull()
    expect(optionalLocalSearchNumber('')).toBeNull()
    expect(optionalLocalSearchNumber(0)).toBe(0)
    expect(optionalLocalSearchNumber('18')).toBe(18)
  })
})
