import { describe, expect, it } from 'vitest'
import {
  findRegistrationServerForEntityId,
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

  it('uses a seven-digit prefix when the maintained mountain range requires it', () => {
    expect(findRegistrationServerForEntityId([
      { id: 442, name: '前一山头', bid: 3105537, eid: 3105568 },
      { id: 443, name: '目标山头', bid: 3105569, eid: 3105600 },
      { id: 444, name: '后一山头', bid: 3105601, eid: 3105632 },
    ], '3105596033319')).toEqual({
      serverId: 3105596,
      region: { id: 443, name: '目标山头', bid: 3105569, eid: 3105600 },
    })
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
