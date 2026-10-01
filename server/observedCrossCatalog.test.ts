import { describe, expect, it } from 'vitest'
import {
  buildObservedCrossCatalog,
  canonicalObservedRegionKey,
  definitionFromObservedRegion,
  observedEvidenceKey,
} from './observedCrossCatalog.ts'
import type { RegionMergeObservedRegion } from '../src/localData/types.ts'
import type { RegionMemberEvidenceRow } from './regionMergeInference.ts'

const mountainReference = {
  mountains: [
    { sid: 1007, name: '归隐山', bid: 3120121, eid: 3120140 },
    { sid: 1008, name: '飞羽山', bid: 3120141, eid: 3120160 },
  ],
}

function members(
  regionId: number,
  unionId: string,
  firstServer: number,
  count: number,
): RegionMemberEvidenceRow[] {
  return Array.from({ length: count }, (_, index) => ({
    regionId,
    unionId,
    serverId: firstServer + index,
    lastSeenAt: '2026-10-01T00:00:00Z',
  }))
}

describe('observed cross catalog', () => {
  it('materializes two actual ranges from one maintained source row', () => {
    const result = buildObservedCrossCatalog({
      mountainReference,
      members: [
        ...members(900, '31201379940', 3120137, 4),
        ...members(900, '31201419941', 3120141, 4),
      ],
      observedAt: '2026-10-01T00:00:00Z',
    })

    const firstKey = canonicalObservedRegionKey('servers:7:3120121', 3120137, 3120140)
    const secondKey = canonicalObservedRegionKey('servers:7:3120121', 3120141, 3120144)
    expect(Object.keys(result.observedRegions)).toEqual([firstKey, secondKey])
    expect(result.observedRegions[firstKey]).toMatchObject({
      bid: 3120137,
      eid: 3120140,
      size: 4,
      sourceRegionIds: [900],
      unionIds: ['31201379940'],
    })
    expect(result.observedRegions[secondKey]).toMatchObject({
      bid: 3120141,
      eid: 3120144,
      size: 4,
      sourceRegionIds: [900],
      unionIds: ['31201419941'],
    })
    expect(result.bySourceUnion.get(observedEvidenceKey(900, '31201379940'))?.bid).toBe(3120137)
    expect(result.bySourceUnion.get(observedEvidenceKey(900, '31201419941'))?.bid).toBe(3120141)
  })

  it('retains canonical observations when a later refresh has no members', () => {
    const previous = buildObservedCrossCatalog({
      mountainReference,
      members: members(900, '31201379940', 3120137, 4),
      observedAt: '2026-10-01T00:00:00Z',
    }).observedRegions
    const result = buildObservedCrossCatalog({
      mountainReference,
      members: [],
      previous,
      observedAt: '2026-10-02T00:00:00Z',
    })

    expect(result.observedRegions).toEqual(previous)
    expect(definitionFromObservedRegion(Object.values(result.observedRegions)[0])).toMatchObject({
      bid: 3120137,
      eid: 3120140,
      size: 4,
      unionIds: ['31201379940'],
    })
  })

  it('preserves a validated member-span marker through empty reread and same-range merge', () => {
    const first = buildObservedCrossCatalog({
      mountainReference,
      members: members(900, '31201379940', 3120137, 4),
      observedAt: '2026-10-01T00:00:00Z',
    })
    const key = canonicalObservedRegionKey('servers:7:3120121', 3120137, 3120140)
    const marked = {
      ...first.observedRegions[key],
      boundaryEvidence: 'member_span' as const,
    }
    const serialized = JSON.parse(JSON.stringify(marked)) as RegionMergeObservedRegion
    const reread = buildObservedCrossCatalog({
      mountainReference,
      members: [],
      previous: { [key]: serialized },
      observedAt: '2026-10-02T00:00:00Z',
    })
    expect(reread.observedRegions[key].boundaryEvidence).toBe('member_span')

    const sameRangeMerge = buildObservedCrossCatalog({
      mountainReference,
      members: members(901, '31201379941', 3120137, 4),
      previous: { [key]: marked },
      observedAt: '2026-10-02T00:00:00Z',
    })
    expect(sameRangeMerge.observedRegions[key].boundaryEvidence).toBe('member_span')
    expect(sameRangeMerge.observedRegions[key].sourceRegionIds).toEqual([900, 901])
  })

  it('clears a member-span marker when a later direct range expands the boundary', () => {
    const key = canonicalObservedRegionKey('servers:7:3120121', 3120137, 3120140)
    const previous = buildObservedCrossCatalog({
      mountainReference,
      members: members(900, '31201379940', 3120137, 4),
      observedAt: '2026-10-01T00:00:00Z',
    }).observedRegions
    previous[key] = { ...previous[key], boundaryEvidence: 'member_span' }

    const expanded = buildObservedCrossCatalog({
      mountainReference,
      members: members(900, '31201379942', 3120137, 8),
      previous,
      observedAt: '2026-10-02T00:00:00Z',
    })
    const expandedRegion = Object.values(expanded.observedRegions)
      .find((region) => region.unionIds.includes('31201379942'))
    expect(expandedRegion).toMatchObject({ bid: 3120137, eid: 3120144, size: 8 })
    expect(expandedRegion?.boundaryEvidence).toBeUndefined()
  })

  it('rejects a persisted member-span marker that crosses a server-id width boundary', () => {
    const key = canonicalObservedRegionKey('servers:7:3120121', 999997, 1000000)
    const malformed: RegionMergeObservedRegion = {
      sequenceKey: 'servers:7:3120121',
      bid: 999997,
      eid: 1000000,
      size: 4,
      boundaryEvidence: 'member_span',
      name: 'mixed-width',
      displayName: 'mixed-width',
      sortOrder: 1,
      minSid: null,
      maxSid: null,
      sourceRegionIds: [900],
      unionIds: ['9999975900'],
      observations: [{
        sourceRegionId: 900,
        unionId: '9999975900',
        homeServerId: 999997,
        observedServerCount: 4,
        observedAt: '2026-10-01T00:00:00Z',
      }],
    }
    const result = buildObservedCrossCatalog({
      mountainReference,
      members: [],
      previous: { [key]: malformed },
      observedAt: '2026-10-02T00:00:00Z',
    })
    expect(result.observedRegions).toEqual({})
  })

  it('deduplicates observations for the same canonical range', () => {
    const result = buildObservedCrossCatalog({
      mountainReference,
      members: [
        ...members(900, '31201379940', 3120137, 4),
        ...members(901, '31201379941', 3120137, 4),
      ],
      observedAt: '2026-10-01T00:00:00Z',
    })
    const region = Object.values(result.observedRegions)[0]
    expect(region.sourceRegionIds).toEqual([900, 901])
    expect(region.unionIds).toEqual(['31201379940', '31201379941'])
    expect(region.observations).toHaveLength(2)
  })

  it('does not import malformed persisted canonical ranges', () => {
    const malformed: RegionMergeObservedRegion = {
      sequenceKey: 'servers:7:3120121',
      bid: 3120137,
      eid: 3120160,
      size: 32,
      name: '错误范围',
      displayName: '错误范围',
      sortOrder: 1,
      minSid: 1007,
      maxSid: 1008,
      sourceRegionIds: [900],
      unionIds: ['31201379940'],
      observations: [{
        sourceRegionId: 900,
        unionId: '31201379940',
        homeServerId: 3120137,
        observedServerCount: 4,
        observedAt: '2026-10-01T00:00:00Z',
      }],
    }
    const result = buildObservedCrossCatalog({
      mountainReference,
      members: [],
      previous: { malformed },
      observedAt: '2026-10-01T00:00:00Z',
    })
    expect(result.observedRegions).toEqual({})
  })

  it('keeps one sequence across a 3119-to-3120 boundary without a prefix split', () => {
    const result = buildObservedCrossCatalog({
      mountainReference: {
        mountains: [
          { sid: 2000, name: '旧山', bid: 3119981, eid: 3120000 },
          { sid: 2001, name: '新山', bid: 3120001, eid: 3120020 },
        ],
      },
      members: [
        ...members(900, '31199810001', 3119981, 4),
        ...members(901, '31200010002', 3120001, 4),
      ],
      observedAt: '2026-10-01T00:00:00Z',
    })
    const ranges = Object.values(result.observedRegions)
    expect(ranges).toHaveLength(2)
    expect(new Set(ranges.map((range) => range.sequenceKey))).toEqual(new Set(['servers:7:3119981']))
  })
})
