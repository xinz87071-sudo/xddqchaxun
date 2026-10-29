import { describe, expect, it } from 'vitest'
import {
  ManualRatingScopeConflictError,
  validateManualRatingCollectionScope,
} from './manualRatingCollectionScope.ts'

const saved = { minSid: 1025, maxSid: 1026, updatedAt: '2026-10-27T05:17:35Z' }

describe('explicit account manual collection range', () => {
  it('never replaces a submitted draft with the previously saved range', () => {
    expect(() => validateManualRatingCollectionScope({ minSid: 1000, maxSid: 1050 }, saved, 1055))
      .toThrow(ManualRatingScopeConflictError)
    expect(() => validateManualRatingCollectionScope({ minSid: 1000, maxSid: 1050 }, saved, 1055))
      .toThrow('已保存范围为 1025–1026')
  })

  it('accepts the same explicitly submitted range after saving it', () => {
    const requested = { minSid: 1000, maxSid: 1050 }
    expect(validateManualRatingCollectionScope(requested, { ...requested, updatedAt: saved.updatedAt }, 1055))
      .toEqual(requested)
    expect(validateManualRatingCollectionScope(requested, { ...requested, updatedAt: saved.updatedAt }, 1055))
      .not.toBe(requested)
    expect(saved).toEqual({ minSid: 1025, maxSid: 1026, updatedAt: '2026-10-27T05:17:35Z' })
  })

  it.each([undefined, null, {}, [], { minSid: '1000', maxSid: 1050 },
    { minSid: 1000.5, maxSid: 1050 }, { minSid: 1000, maxSid: 1056 },
    { minSid: 1050, maxSid: 1000 }, { minSid: 0, maxSid: 1050 }])(
    'rejects missing or invalid explicit input instead of silently using saved values (%j)', (input) => {
      expect(() => validateManualRatingCollectionScope(input, saved, 1055)).toThrow(RangeError)
    },
  )

  it('requires a persisted range and refuses a stale out-of-catalog value', () => {
    expect(() => validateManualRatingCollectionScope({ minSid: 1000, maxSid: 1050 }, null, 1055))
      .toThrow('请先保存')
    expect(() => validateManualRatingCollectionScope({ minSid: 1000, maxSid: 1050 }, { ...saved, maxSid: 9999 }, 1055))
      .toThrow(RangeError)
  })
})
