import { describe, expect, it } from 'vitest'
import {
  findRegistrationRegionForServer,
  normalizeRegistrationUnionId,
  registrationCatalogNeedsRefresh,
  serverIdFromUnionId,
} from './registrationDiscovery.ts'

describe('registration discovery', () => {
  it('normalizes a pasted union id and derives its server id', () => {
    expect(normalizeRegistrationUnionId(' #3114326072 ')).toBe('3114326072')
    expect(serverIdFromUnionId('3114326072')).toBe(311432)
    expect(normalizeRegistrationUnionId('not-an-id')).toBeNull()
  })

  it('maps the target server to the narrowest maintained mountain range', () => {
    expect(findRegistrationRegionForServer([
      { id: 1, name: '大范围', bid: 311400, eid: 311500 },
      { id: 2, name: '目标山头', bid: 311425, eid: 311456 },
    ], 311432)?.id).toBe(2)
  })

  it('refreshes the directory once per Shanghai calendar day', () => {
    expect(registrationCatalogNeedsRefresh(
      new Date('2026-08-01T15:59:59.000Z'),
      new Date('2026-08-01T16:00:01.000Z'),
    )).toBe(true)
    expect(registrationCatalogNeedsRefresh(
      new Date('2026-08-02T01:00:00.000Z'),
      new Date('2026-08-02T15:00:00.000Z'),
    )).toBe(false)
  })
})
