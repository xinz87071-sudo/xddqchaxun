import { expect, it } from 'vitest'
import type { CurrentRegionCatalog, CurrentRegionDefinition, RegionMemberEvidenceRow } from '../src/localData/types.ts'
import { buildSearchRegionEvidence, visibleSearchRegionDates } from './searchRegionEvidence.ts'
import { currentRegionForGuild } from './regionMergeProjection.ts'

it('preserves shared-source ownership and reevaluates hidden guilds on each request', () => {
  const a = { id: 100, sourceRegionIds: [900], name: '甲四合', displayName: '甲四合', bid: 3120137, eid: 3120140,
    unionIds: ['31201379940'], size: 4, bandLabel: '4合区', sortOrder: 1 } as CurrentRegionDefinition
  const b = { ...a, id: 101, name: '乙四合', displayName: '乙四合', bid: 3120141, eid: 3120144,
    unionIds: ['31201419942'], sortOrder: 2 }
  const catalog = { regions: [a, b], currentBySourceId: new Map([[900, a]]),
    currentByUnionId: new Map([[a.unionIds![0], a], [b.unionIds![0], b]]) } as unknown as CurrentRegionCatalog
  const members = [
    { regionId: 900, unionId: a.unionIds![0], lastSeenAt: '2026-10-01' },
    { regionId: 900, unionId: b.unionIds![0], lastSeenAt: '2026-10-02' },
    { regionId: 900, unionId: 'invalid-identity', lastSeenAt: '2099-01-01' },
  ] as RegionMemberEvidenceRow[]
  const dates = buildSearchRegionEvidence(catalog, members, [])
  expect([...visibleSearchRegionDates(dates, new Set())]).toEqual([[100, '2026-10-01'], [101, '2026-10-02']])
  expect([...visibleSearchRegionDates(dates, new Set([a.unionIds![0]]))]).toEqual([[101, '2026-10-02']])
  expect([...visibleSearchRegionDates(dates, new Set())]).toHaveLength(2)
  for (const row of members) {
    const owner = currentRegionForGuild(catalog, row.regionId, row.unionId)
    if (owner) expect(dates.get(owner.id)?.get(row.unionId)).toBe(row.lastSeenAt)
  }
})
