import { describe, expect, it } from 'vitest'
import {
  canConfigureGuildRatingAccount,
  canExportGuildMembers,
  canReadLegacyLocalGuild,
  isOwnGuild,
} from './guildAccess.ts'

const member = {
  role: 'member' as const,
  region_id: 411,
  union_id: '3114326072',
}

describe('guild access policy', () => {
  it('recognizes a member bound to the requested guild', () => {
    expect(isOwnGuild(member, 411, '3114326072')).toBe(true)
    expect(isOwnGuild(member, 411, 'other-union')).toBe(false)
    expect(isOwnGuild(member, 410, '3114326072')).toBe(false)
  })

  it('lets members configure rating only for their own guild', () => {
    expect(canConfigureGuildRatingAccount(member, 411, '3114326072')).toBe(true)
    expect(canConfigureGuildRatingAccount(member, 411, 'other-union')).toBe(false)
    expect(canConfigureGuildRatingAccount({ ...member, role: 'user' }, 411, '3114326072')).toBe(false)
  })

  it('lets administrators configure and export any guild', () => {
    const admin = { role: 'admin' as const, region_id: 0, union_id: '' }
    expect(canConfigureGuildRatingAccount(admin, 411, 'other-union')).toBe(true)
    expect(canExportGuildMembers(admin, 411, 'other-union')).toBe(true)
  })

  it('limits member exports to their own guild', () => {
    expect(canExportGuildMembers(member, 411, '3114326072')).toBe(true)
    expect(canExportGuildMembers(member, 411, 'other-union')).toBe(false)
  })

  it('keeps the legacy fixed local guild dataset administrator-only', () => {
    expect(canReadLegacyLocalGuild({ role: 'admin' })).toBe(true)
    expect(canReadLegacyLocalGuild({ role: 'member' })).toBe(false)
    expect(canReadLegacyLocalGuild({ role: 'user' })).toBe(false)
    expect(canReadLegacyLocalGuild(null)).toBe(false)
  })
})
