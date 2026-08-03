import { describe, expect, it } from 'vitest'
import { hasPremiumAccess, ownGuildPath } from './access'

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

describe('ownGuildPath', () => {
  it('targets the guild bound to the signed-in account', () => {
    expect(ownGuildPath({ region_id: 411, union_id: '3114326072' }))
      .toBe('/guild/cross/411/3114326072')
  })

  it('falls back to account settings when the binding is incomplete', () => {
    expect(ownGuildPath({ region_id: 0, union_id: '' })).toBe('/me')
    expect(ownGuildPath(null)).toBe('/me')
  })
})
