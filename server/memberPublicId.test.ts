import { describe, expect, it } from 'vitest'
import {
  createMemberPublicId,
  isMemberPublicId,
  memberPublicIdMatches,
} from './memberPublicId.ts'

describe('member public ids', () => {
  it('creates an opaque deterministic identifier without exposing the game id', () => {
    const result = createMemberPublicId('test-secret', 411, '3114326072', '31118113212')
    expect(result).toMatch(/^member_[A-Za-z0-9_-]{32}$/)
    expect(result).not.toContain('31118113212')
    expect(createMemberPublicId('test-secret', 411, '3114326072', '31118113212')).toBe(result)
  })

  it('scopes identifiers to a region and guild', () => {
    const result = createMemberPublicId('test-secret', 411, '3114326072', '31118113212')
    expect(memberPublicIdMatches('test-secret', result, 411, '3114326072', '31118113212')).toBe(true)
    expect(memberPublicIdMatches('test-secret', result, 411, 'other', '31118113212')).toBe(false)
    expect(memberPublicIdMatches('test-secret', result, 410, '3114326072', '31118113212')).toBe(false)
    expect(isMemberPublicId('31118113212')).toBe(false)
  })
})
