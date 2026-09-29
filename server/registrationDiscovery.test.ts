import { describe, expect, it } from 'vitest'
import {
  findRegistrationServerForEntityId,
  findRegistrationServerForUnionId,
  hasResolvedRegistrationAllianceName,
  findRegistrationRegionForServer,
  normalizeRegistrationUnionId,
  registrationCatalogAutoRefreshEnabled,
  registrationCatalogNeedsRefresh,
  selectResolvedRegistrationAllianceName,
  resolveRegistrationTarget,
  serverIdFromUnionId,
  mergeRegistrationUnionSources,
  managedAllianceNeedsDiscovery,
} from './registrationDiscovery.ts'

describe('registration discovery', () => {
  it('keeps the retired reference catalog refresh disabled', () => {
    expect(registrationCatalogAutoRefreshEnabled()).toBe(false)
  })

  it('normalizes a pasted union id and derives its server id', () => {
    expect(normalizeRegistrationUnionId(' #3114326072 ')).toBe('3114326072')
    expect(serverIdFromUnionId('3114326072')).toBe(311432)
    expect(serverIdFromUnionId('31186752806')).toBe(3118675)
    expect(normalizeRegistrationUnionId('not-an-id')).toBeNull()
  })

  it('forces placeholder alliance names through a fresh discovery', () => {
    expect(hasResolvedRegistrationAllianceName('', '31201379940')).toBe(false)
    expect(hasResolvedRegistrationAllianceName('妖盟 #31201379940', '31201379940')).toBe(false)
    expect(hasResolvedRegistrationAllianceName('妖盟 31201379940', '31201379940')).toBe(false)
    expect(hasResolvedRegistrationAllianceName('归隐', '31201379940')).toBe(true)
  })

  it('forces the admin add flow to discover placeholders or missing member data', () => {
    expect(managedAllianceNeedsDiscovery(null, false)).toBe(true)
    expect(managedAllianceNeedsDiscovery({
      unionId: '31201379940',
      allianceName: '妖盟 #31201379940',
    }, true)).toBe(true)
    expect(managedAllianceNeedsDiscovery({
      unionId: '31201379940',
      allianceName: '👑豪门',
    }, false)).toBe(true)
    expect(managedAllianceNeedsDiscovery({
      unionId: '31201379940',
      allianceName: '👑豪门',
    }, true)).toBe(false)
  })

  it('prefers a real member-detail name over discovery placeholders', () => {
    expect(selectResolvedRegistrationAllianceName('31201379940', [
      '',
      '妖盟 #31201379940',
      '云梦泽',
    ])).toBe('云梦泽')
    expect(selectResolvedRegistrationAllianceName('31201379940', [
      '妖盟 #31201379940',
    ])).toBe('')
  })

  it('uses the six-digit prefix for ten-digit ids even when a seven-digit range collides', () => {
    expect(findRegistrationServerForUnionId([
      { id: 355, name: '大荒17-衡天-玉虚8', bid: 311857, eid: 311888 },
      { id: 856, name: '漱玉5-栖凰16', bid: 3118785, eid: 3118816 },
    ], '3118815687')).toEqual({
      serverId: 311881,
      region: { id: 355, name: '大荒17-衡天-玉虚8', bid: 311857, eid: 311888 },
    })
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

  it('prefers the server-derived region over a stale known region', () => {
    expect(resolveRegistrationTarget([
      { id: 376, name: '狱法1-涿光12', bid: 310161, eid: 310192 },
      { id: 425, name: '孟章13-南陆-龙翼4', bid: 3104993, eid: 3105024 },
    ], '3101688276', {
      id: 425,
      name: '孟章13-南陆-龙翼4',
      bid: 3104993,
      eid: 3105024,
    })).toEqual({
      serverId: 310168,
      region: { id: 376, name: '狱法1-涿光12', bid: 310161, eid: 310192 },
    })
  })

  it('maps another legacy prefix to its maintained source range', () => {
    expect(resolveRegistrationTarget([
      { id: 376, name: '狱法1-涿光12', bid: 310161, eid: 310192 },
      { id: 381, name: '招摇1-昆仑12', bid: 310321, eid: 310352 },
      { id: 425, name: '孟章13-南陆-龙翼4', bid: 3104993, eid: 3105024 },
    ], '3103413455', {
      id: 425,
      name: '孟章13-南陆-龙翼4',
      bid: 3104993,
      eid: 3105024,
    })).toMatchObject({ serverId: 310341, region: { id: 381 } })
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

  it('falls back to the full-union result when the reference catalog is empty', () => {
    const rows = mergeRegistrationUnionSources([], [{
      union_id: 'manual-1',
      region_id: 1095,
      alliance_name: '手动发现',
    }], [{
      union_id: '31151949706',
      server_id: 311519,
      source_region_id: 1095,
      source_region_label: '太清山5-太清山20',
      source_alliance_name: '甜心',
      source_total_power: '100',
      member_count: 62,
    }])

    expect(rows.map((row) => row.union_id)).toEqual(['manual-1', '31151949706'])
    expect(rows[1]).toMatchObject({
      region_id: 1095,
      region_label: '太清山5-太清山20',
      alliance_name: '甜心',
      total_power: '100',
    })
  })

  it('does not let a full-union fallback override a non-empty reference catalog', () => {
    const rows = mergeRegistrationUnionSources([{ union_id: 'reference-1', region_id: 1 }], [], [{
      union_id: 'full-1',
      source_region_id: 2,
    }])

    expect(rows.map((row) => row.union_id)).toEqual(['reference-1'])
  })
})
