import { describe, expect, it } from 'vitest'
import { hasPremiumAccess } from './access'

describe('hasPremiumAccess', () => {
  it('allows members and administrators', () => {
    expect(hasPremiumAccess('member')).toBe(true)
    expect(hasPremiumAccess('admin')).toBe(true)
  })

  it('rejects ordinary and unauthenticated users', () => {
    expect(hasPremiumAccess('user')).toBe(false)
    expect(hasPremiumAccess(undefined)).toBe(false)
    expect(hasPremiumAccess(null)).toBe(false)
  })
})
