import { describe, expect, it } from 'vitest'
import {
  markMembershipIntroSeen,
  membershipIntroKey,
  shouldShowMembershipIntro,
} from './membershipIntro'

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  }
}

describe('membership intro persistence', () => {
  it('shows once for each account in the current browser', () => {
    const storage = memoryStorage()
    expect(shouldShowMembershipIntro(7, storage)).toBe(true)
    markMembershipIntroSeen(7, storage)
    expect(shouldShowMembershipIntro(7, storage)).toBe(false)
    expect(shouldShowMembershipIntro(8, storage)).toBe(true)
  })

  it('uses a stable account-specific key', () => {
    expect(membershipIntroKey(42)).toBe('wendingtai:membership-intro:42')
  })
})
