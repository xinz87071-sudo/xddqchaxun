import { describe, expect, it } from 'vitest'
import type {
  CurrentRegionDefinition,
  ReferenceUnionIndex,
  RegionMergeState,
  RegionRow,
} from '../src/localData/types.ts'
import { buildCurrentExportRegionSources, buildDeduplicatedExportRegions } from '../src/localData/exportManifest.ts'
import { resolveExportRegions } from '../src/localData/exportScope.ts'
import { inferCurrentRegionCatalog } from './regionMergeInference.ts'

const observedAt = '2026-10-03T00:00:00.000Z'

function emptyState(): RegionMergeState {
  return { version: 2, updatedAt: '', regions: {} }
}

const mountainReference: ReferenceUnionIndex = {
  mountains: Array.from({ length: 6 }, (_, index) => ({
    sid: index + 1,
    name: `拓扑山${index + 1}`,
    bid: 3_110_001 + index * 20,
    eid: 3_110_020 + index * 20,
  })),
}

function sourceRegion(
  id: number,
  bid: number,
  size: 16 | 32,
  sortOrder: number,
): RegionRow {
  return {
    id,
    name: `来源${id}`,
    display_name: `来源${id}`,
    sort_order: sortOrder,
    bid,
    eid: bid + size - 1,
    min_sid: 1,
    max_sid: 1,
    size,
    band_label: `${size}合区`,
  }
}

const sourceRegions: RegionRow[] = [
  // The maintained 32-range is intentionally offset by 16 from the natural
  // sequence origin 3110001.  The following 16-ranges must keep this phase.
  sourceRegion(101, 3_110_017, 32, 1),
  sourceRegion(102, 3_110_049, 16, 2),
  sourceRegion(103, 3_110_065, 16, 3),
  sourceRegion(104, 3_110_081, 16, 4),
  sourceRegion(105, 3_110_097, 16, 5),
]

function inferCatalog() {
  return inferCurrentRegionCatalog({
    sourceRegions,
    members: [],
    previousState: emptyState(),
    observedAt,
    mountainReference,
  })
}

function catalogSignature(regions: readonly CurrentRegionDefinition[]) {
  return regions.map((region) => ({
    id: region.id,
    sourceRegionIds: region.sourceRegionIds,
    bid: region.bid,
    eid: region.eid,
    size: region.size,
    sequenceKey: region.sequenceKey,
    sequenceBaseServerId: region.sequenceBaseServerId,
  }))
}

function unionIdFor(homeServerId: number, suffix: number): string {
  return `${homeServerId}${String(suffix).padStart(4, '0')}`
}

function sourceOutput(region: CurrentRegionDefinition, index: number) {
  const homeServerId = region.bid!
  const unionId = unionIdFor(homeServerId, index + 1)
  const union = {
    unionId,
    union_name: `测试盟${region.id}`,
    serverId: homeServerId,
    amount: 1,
    queried_at: observedAt,
  }
  return {
    regionId: region.id,
    regionName: region.displayName,
    output: {
      createdAt: observedAt,
      topUnions: [union],
      unions: [{
        union,
        memberResults: [{
          ok: true,
          member: {
            playerId: `${region.id}-member`,
            name: `成员${region.id}`,
            fight_raw: '100',
            realmsId: 1,
            rate: 1,
          },
          selectedRaw: {
            增伤: 0,
            减伤: 0,
            强疗: 0,
            弱疗: 0,
            强灵: 0,
            弱灵: 0,
          },
        }],
      }],
    },
  }
}

describe('export prediction follows trusted 32-range phase', () => {
  it('preserves inferred source ranges and metadata across an empty-state reread', () => {
    const first = inferCatalog()
    const reread = inferCurrentRegionCatalog({
      sourceRegions,
      members: [],
      previousState: first.nextState,
      observedAt,
      mountainReference,
    })

    expect(catalogSignature(first.regions)).toEqual([
      {
        id: 101,
        sourceRegionIds: [101],
        bid: 3_110_017,
        eid: 3_110_048,
        size: 32,
        sequenceKey: 'servers:7:3110001',
        sequenceBaseServerId: 3_110_001,
      },
      {
        id: 102,
        sourceRegionIds: [102],
        bid: 3_110_049,
        eid: 3_110_064,
        size: 16,
        sequenceKey: 'servers:7:3110001',
        sequenceBaseServerId: 3_110_001,
      },
      {
        id: 103,
        sourceRegionIds: [103],
        bid: 3_110_065,
        eid: 3_110_080,
        size: 16,
        sequenceKey: 'servers:7:3110001',
        sequenceBaseServerId: 3_110_001,
      },
      {
        id: 104,
        sourceRegionIds: [104],
        bid: 3_110_081,
        eid: 3_110_096,
        size: 16,
        sequenceKey: 'servers:7:3110001',
        sequenceBaseServerId: 3_110_001,
      },
      {
        id: 105,
        sourceRegionIds: [105],
        bid: 3_110_097,
        eid: 3_110_112,
        size: 16,
        sequenceKey: 'servers:7:3110001',
        sequenceBaseServerId: 3_110_001,
      },
    ])
    expect(catalogSignature(reread.regions)).toEqual(catalogSignature(first.regions))
  })

  it('selects the historical 32 pairs instead of the natural sequence grid', () => {
    const catalog = inferCatalog()

    for (const [firstId, secondId] of [[102, 103], [104, 105]]) {
      for (const id of [firstId, secondId]) {
        expect(resolveExportRegions('next', id, catalog.regions).map((region) => region.id))
          .toEqual([firstId, secondId])
        expect(resolveExportRegions('region32', id, catalog.regions).map((region) => region.id))
          .toEqual([firstId, secondId])
      }
    }
  })

  it('keeps only the selected physical pair in the final member payload', () => {
    const catalog = inferCatalog()
    const sources = catalog.regions.map(sourceOutput)

    for (const [firstId, secondId] of [[102, 103], [104, 105]]) {
      const selected = resolveExportRegions('region32', firstId, catalog.regions)
      const regionSources = buildCurrentExportRegionSources(selected, sources, catalog.regions)
      const payload = buildDeduplicatedExportRegions(regionSources)

      expect(payload.map((row) => row.regionId)).toEqual([firstId, secondId])
      expect(payload.flatMap((row) => row.guilds.map((guild) => guild.unionId))).toEqual([
        unionIdFor(selected[0].bid!, selected[0].id - 100),
        unionIdFor(selected[1].bid!, selected[1].id - 100),
      ])
      expect(payload.flatMap((row) => row.guilds.flatMap((guild) => guild.members.map((member) => member.name))))
        .toEqual([`成员${firstId}`, `成员${secondId}`])
      expect(payload.some((row) => row.regionId === 101)).toBe(false)
      expect(payload.some((row) => row.regionId === (firstId === 102 ? 104 : 103))).toBe(false)
    }
  })
})
