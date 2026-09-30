import { describe, expect, it } from 'vitest'
import {
  buildFullUnionSnapshots,
  mergeFullUnionMemberEvidenceResults,
  mergeFullUnionRegions,
  resolveFullUnionGuild,
} from '../src/localData/fullUnionPool.ts'
import {
  buildOwnedCrossRegions,
  reprojectFallbackOwnedCrossRegions,
} from '../src/localData/ownedCrossRegions.ts'
import { buildExportOptions, resolveExportRegionIds } from '../src/localData/exportScope.ts'
import { REGION_MERGE_STATE_VERSION } from '../src/localData/types.ts'
import { buildCrossFallbackPlacements } from './crossFallbackProjection.ts'
import { inferCurrentRegionCatalog } from './regionMergeInference.ts'

describe('cross catalog separation', () => {
  it('keeps a registered member-only alliance visible without promoting its routing window', () => {
    const unionId = '31201379940'
    const reference = {
      mountains: [
        { sid: 1007, name: '归隐山', bid: 3120121, eid: 3120140 },
        { sid: 1008, name: '飞羽山', bid: 3120141, eid: 3120160 },
      ],
      regions: [{
        id: 2252,
        label: '飞羽山11服',
        min_sid: 1008,
        max_sid: 1008,
        size: 1,
        bandLabel: '不合区',
        alliances: [{ union_id: '31201512699' }],
      }],
    }
    const maintained = [{
      id: 900,
      name: '归隐9-飞羽20',
      display_name: '归隐9-飞羽20',
      bid: 3120129,
      eid: 3120160,
      sort_order: 630,
    }]
    const evidence = [{
      regionId: 900,
      unionId,
      serverId: 3120137,
      lastSeenAt: '2026-09-30T02:47:51Z',
      allianceName: '👑豪门',
      totalPower: '137800000000',
    }]

    const displayRegions = mergeFullUnionRegions(reference, maintained)
    const currentCatalog = inferCurrentRegionCatalog({
      sourceRegions: displayRegions,
      members: [],
      previousState: { version: REGION_MERGE_STATE_VERSION, updatedAt: '', regions: {} },
      observedAt: '2026-09-30T03:00:00Z',
    })
    const snapshots = buildFullUnionSnapshots(
      reference,
      mergeFullUnionMemberEvidenceResults({ results: [] }, evidence),
      maintained,
    )

    expect(displayRegions.map((region) => region.id)).toEqual([2252])
    expect(currentCatalog.regions.flatMap((region) => region.sourceRegionIds)).toEqual([2252])
    expect(snapshots).toEqual([expect.objectContaining({
      regionId: 900,
      output: expect.objectContaining({
        topUnions: [expect.objectContaining({ unionId, union_name: '👑豪门' })],
      }),
    })])

    const baseRegions = buildOwnedCrossRegions(
      currentCatalog.regions,
      snapshots.map((snapshot) => ({
        regionId: snapshot.regionId ?? 0,
        region: snapshot.region,
        output: snapshot.output,
      })),
      reference,
    )
    const placements = buildCrossFallbackPlacements({
      targets: [{ sourceRegionId: 900, unionId, serverId: 3120137 }],
      members: evidence,
      mountainReference: reference,
    })
    const projected = reprojectFallbackOwnedCrossRegions(baseRegions, placements)

    expect(projected).toEqual([expect.objectContaining({
      label: '归隐山17服',
      minSid: 1007,
      maxSid: 1007,
      size: 1,
      bandLabel: '不合区',
      alliances: [expect.objectContaining({ unionId, sourceRegionId: 900 })],
    })])
    expect(resolveFullUnionGuild(snapshots, 2252, unionId, evidence)).toMatchObject({
      requestedRegionId: 2252,
      canonicalRegionId: 900,
      candidateRegionIds: [900],
    })
    expect(buildExportOptions(900, currentCatalog.regions, { allowUnmappedSource: true })).toEqual([
      { scope: 'self', label: '导出本盟', size: null },
    ])
    expect(resolveExportRegionIds('self', 900, currentCatalog.regions)).toEqual([900])
  })
})
