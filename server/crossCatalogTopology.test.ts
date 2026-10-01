import { describe, expect, it } from 'vitest'
import type { RegionMemberEvidenceRow, RegionMergeState, RegionRow } from '../src/localData/types.ts'
import { inferCurrentRegionCatalog } from './regionMergeInference.ts'
import { currentRegionForGuild } from './regionMergeProjection.ts'

const empty: RegionMergeState = { version: 2, updatedAt: '', regions: {} }
const at = '2026-10-01T00:00:00Z'
const mountainReference = {
  mountains: Array.from({ length: 9 }, (_, index) => ({
    sid: 1001 + index, name: `山${index}`, bid: 3120001 + 20 * index, eid: 3120020 + 20 * index,
  })),
}
function evidence(unionId: string, first: number, count: number): RegionMemberEvidenceRow[] {
  return Array.from({ length: count }, (_, index) => ({
    regionId: 900, unionId, serverId: first + index, lastSeenAt: at,
  }))
}
function infer(members: RegionMemberEvidenceRow[], previousState = empty, sourceRegions: RegionRow[] = []) {
  return inferCurrentRegionCatalog({ mountainReference, members, previousState, sourceRegions, observedAt: at })
}

describe('current cross topology integration', () => {
  it('replaces smaller overlapping groups on a normal upgrade without duplicate union identities', () => {
    const first = infer(evidence('31201379940', 3120137, 4))
    const upgraded = infer(evidence('31201379940', 3120137, 8), first.nextState)
    expect(currentRegionForGuild(upgraded, 900, '31201379940')).toMatchObject({ size: 8, bid: 3120137, eid: 3120144 })
    expect(upgraded.regions.filter((region) => region.unionIds?.includes('31201379940'))).toHaveLength(1)
  })
  it('keeps a directly observed 8 tier through a sparse refresh and an empty refresh', () => {
    const first = infer(evidence('31201299940', 3120129, 8))
    const sparse = infer(evidence('31201299940', 3120129, 1), first.nextState)
    const restarted = infer([], sparse.nextState)
    for (const catalog of [sparse, restarted]) {
      expect(currentRegionForGuild(catalog, 900, '31201299940')).toMatchObject({ size: 8, bid: 3120129, eid: 3120136 })
      expect(catalog.regions.filter((region) => region.unionIds?.includes('31201299940'))).toHaveLength(1)
    }
  })
  it('applies a later observed 8 lower bound to earlier 4 groups on real ranges', () => {
    const catalog = infer([
      ...evidence('31201219940', 3120121, 4),
      ...evidence('31201299941', 3120129, 8),
    ])
    expect(currentRegionForGuild(catalog, 900, '31201219940')).toMatchObject({ size: 8, bid: 3120121, eid: 3120128 })
    expect(currentRegionForGuild(catalog, 900, '31201219940')?.displayName).toBe('山6山1服-山6山8服')
    expect(currentRegionForGuild(catalog, 900, '31201299941')).toMatchObject({ size: 8, bid: 3120129, eid: 3120136 })
  })
  it('uses trusted existing 32 definitions without duplicating weak observed subgroups', () => {
    const trusted: RegionRow = {
      id: 700, name: '可信32合', size: 32, band_label: '32合区',
      bid: 3120129, eid: 3120160, min_sid: 1007, max_sid: 1008, sort_order: 1,
    }
    const catalog = infer(evidence('31201379940', 3120137, 4), empty, [trusted])
    expect(currentRegionForGuild(catalog, 900, '31201379940')).toMatchObject({ size: 32, bid: 3120129, eid: 3120160 })
    expect(catalog.regions.filter((region) => (
      region.bid != null && region.eid != null && region.bid <= 3120140 && region.eid >= 3120137
    ))).toHaveLength(1)
  })
  it.each([4, 8, 16, 32] as const)('uses later trusted reference %i as a lower bound for an earlier missing group', (size) => {
    const later: RegionRow = {
      id: 700, name: 'later trusted group', size, band_label: `${size}合区`,
      bid: 3120065, eid: 3120065 + size - 1, sort_order: 700,
    }
    const catalog = infer(evidence('31200019940', 3120001, 4), empty, [later])
    expect(currentRegionForGuild(catalog, 900, '31200019940')?.size).toBeGreaterThanOrEqual(size)
  })
  it('does not resurrect a revoked orphan-source high tier during a sparse later refresh', () => {
    const unionId = '31201299940'
    const previous: RegionMergeState = {
      version: 2, updatedAt: at,
      regions: {
        '900': { minimumSize: 32, unionId, homeServerId: 3120129, observedServerCount: 20, observedAt: at },
      },
      invalidatedEvidence: {
        [`900:${unionId}`]: { sourceRegionId: 900, unionId, reason: 'confirmed-wrong-association', invalidatedAt: at },
      },
    }
    const catalog = infer(evidence(unionId, 3120129, 4), previous)
    expect(currentRegionForGuild(catalog, 900, unionId)).toMatchObject({ size: 4, bid: 3120129, eid: 3120132 })
    expect(catalog.nextState.invalidatedEvidence?.[`900:${unionId}`]).toBeDefined()
  })
  it('does not persist another source guild\'s stronger canonical tier as sparse direct evidence', () => {
    const source: RegionRow = { id: 901, name: 'sparse source', size: 1, bid: 3120138, eid: 3120138 }
    const members = [
      ...evidence('31201379940', 3120137, 8),
      ...evidence('31201389941', 3120137, 4).map((row) => ({ ...row, regionId: 901 })),
    ]
    const catalog = infer(members, empty, [source])
    expect(currentRegionForGuild(catalog, 901, '31201389941')?.size).toBe(8)
    expect(catalog.nextState.regions['901']).toMatchObject({ minimumSize: 4, observedServerCount: 4 })
    const reread = infer([], catalog.nextState, [source])
    expect(currentRegionForGuild(reread, 901, '31201389941')?.size).toBe(8)
  })
})
