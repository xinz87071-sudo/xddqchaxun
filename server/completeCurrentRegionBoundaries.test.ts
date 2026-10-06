import { describe, expect, it } from 'vitest'
import type {
  CurrentRegionCatalog,
  CurrentRegionDefinition,
  MergeTier,
  ReferenceMountain,
  ReferenceUnionIndex,
  ReferenceUnionRegion,
  RegionMemberEvidenceRow,
  RegionMergeDiagnostics,
  RegionMergeObservedRegion,
  RegionMergeState,
  RegionRow,
} from '../src/localData/types.ts'
import { inferCurrentRegionCatalog } from './regionMergeInference.ts'
import { completeCurrentRegionBoundaries } from './completeCurrentRegionBoundaries.ts'

const at = '2026-10-05T00:00:00.000Z'
const diagnostics: RegionMergeDiagnostics = {
  sourceRegionCount: 0,
  currentRegionCount: 0,
  tierCounts: { 1: 0, 4: 0, 8: 0, 16: 0, 32: 0 },
  guildEvidenceAccepted: 0,
  guildsRejectedBySourceRange: 0,
  serverIdsRejectedByWidth: 0,
  remoteServerIdsExcluded: 0,
  directlyRaisedRegions: 0,
  propagatedRaisedRegions: 0,
  mergeBoundariesRejected: 0,
}

function region(
  id: number,
  size: number,
  sourceRegionIds: number[] = [id],
  options: {
    bid?: number | null
    eid?: number | null
    unionIds?: string[]
    name?: string
    sortOrder?: number
  } = {},
): CurrentRegionDefinition {
  const name = options.name ?? `当前${id}`
  return {
    id,
    sourceRegionIds: [...sourceRegionIds],
    ...(options.unionIds ? { unionIds: [...options.unionIds] } : {}),
    name,
    displayName: name,
    sortOrder: options.sortOrder ?? id,
    bid: options.bid ?? null,
    eid: options.eid ?? null,
    minSid: null,
    maxSid: null,
    size: size as MergeTier,
    bandLabel: size === 1 ? '不合区' : `${size}合区` as CurrentRegionDefinition['bandLabel'],
  }
}

function observation(
  row: CurrentRegionDefinition,
  bid: number,
  eid: number,
  overrides: Partial<RegionMergeObservedRegion> = {},
): RegionMergeObservedRegion {
  return {
    sequenceKey: 'server-order:31:4981',
    bid,
    eid,
    size: row.size,
    boundaryEvidence: 'member_span',
    name: row.name,
    displayName: row.displayName,
    sortOrder: row.sortOrder,
    minSid: row.minSid,
    maxSid: row.maxSid,
    sourceRegionIds: [...row.sourceRegionIds],
    unionIds: [...(row.unionIds ?? [])],
    observations: [],
    ...overrides,
  }
}

function makeCatalog(
  regions: CurrentRegionDefinition[],
  observedRegions: Record<string, RegionMergeObservedRegion> = {},
): CurrentRegionCatalog {
  const state: RegionMergeState = { version: 2, updatedAt: at, regions: {}, observedRegions }
  const currentBySourceId = new Map<number, CurrentRegionDefinition>()
  const currentByUnionId = new Map<string, CurrentRegionDefinition>()
  for (const row of regions) {
    for (const id of row.sourceRegionIds) currentBySourceId.set(id, row)
    for (const id of row.unionIds ?? []) currentByUnionId.set(id, row)
  }
  return { regions, currentBySourceId, currentByUnionId, state, diagnostics }
}

function source(
  id: number,
  size: number,
  label: string,
  minSid: number,
  maxSid: number,
  overrides: Partial<RegionRow> = {},
): RegionRow {
  return {
    id,
    name: label,
    display_name: label,
    size,
    band_label: size === 1 ? '不合区' : `${size}合区`,
    min_sid: minSid,
    max_sid: maxSid,
    sort_order: id,
    ...overrides,
  }
}

function mountain(sid: number, bid: number, eid: number, name: string): ReferenceMountain {
  const ordinal = (id: number) => Number(String(id).slice(2))
  return { sid, bid, eid, name, serverCount: ordinal(eid) - ordinal(bid) + 1 }
}

function mountainIndex(mountains: ReferenceMountain[]): Pick<ReferenceUnionIndex, 'mountains'> {
  return { mountains }
}

function refRow(
  id: number,
  size: number,
  label: string,
  minSid: number,
  maxSid = minSid,
): ReferenceUnionRegion {
  return { id, size, label, min_sid: minSid, max_sid: maxSid }
}

function unionId(homeServerId: number, suffix = '0001'): string {
  return `${homeServerId}${suffix}`
}

function completeMemberRows(
  sourceRegionId: number,
  union: string,
  bid: number,
  eid: number,
): RegionMemberEvidenceRow[] {
  return Array.from({ length: eid - bid + 1 }, (_, index) => ({
    regionId: sourceRegionId,
    unionId: union,
    serverId: bid + index,
    lastSeenAt: at,
  }))
}

function observedState(row: CurrentRegionDefinition, bid: number, eid: number) {
  return { [`${row.id}:${bid}-${eid}`]: observation(row, bid, eid) }
}

function run(
  catalog: CurrentRegionCatalog,
  reference: ReferenceUnionIndex,
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>,
  sourceRegions: RegionRow[],
  members: RegionMemberEvidenceRow[] = [],
): CurrentRegionCatalog {
  return completeCurrentRegionBoundaries(catalog, { reference, mountainReference, sourceRegions, members })
}

describe('completeCurrentRegionBoundaries', () => {
  it('recovers the exact 2804 boundary beside the already bounded 2805 peer', () => {
    const union = unionId(3_119_937)
    const missing = region(2804, 4, [2804], { unionIds: [union], name: '保留的当前显示名', sortOrder: 90 })
    const peer = region(2805, 4, [2805], { bid: 3_119_941, eid: 3_119_944 })
    const input = makeCatalog([missing, peer], observedState(missing, 3_119_937, 3_119_940))
    const mountains = [mountain(1, 3_119_937, 3_119_944, '玄镜山')]
    const members = completeMemberRows(2804, union, 3_119_937, 3_119_940)

    const result = run(input, { regions: [] }, mountainIndex(mountains), [], members)

    expect(result.regions.map(({ id, bid, eid }) => ({ id, bid, eid }))).toEqual([
      { id: 2804, bid: 3_119_937, eid: 3_119_940 },
      { id: 2805, bid: 3_119_941, eid: 3_119_944 },
    ])
    expect(result.regions[0]).toMatchObject({
      id: 2804, name: '保留的当前显示名', displayName: '保留的当前显示名', size: 4,
      sourceRegionIds: [2804], unionIds: [union], sortOrder: 90,
    })
    expect(missing.bid).toBeNull()
    expect(result.state).toBe(input.state)
  })

  it('recovers the exact 2835 boundary without changing the valid 2834 neighbor', () => {
    const union = unionId(3_119_625)
    const left = region(2834, 8, [2834], { bid: 3_119_617, eid: 3_119_624 })
    const missing = region(2835, 8, [2835], { unionIds: [union] })
    const input = makeCatalog([left, missing], observedState(missing, 3_119_625, 3_119_632))
    const mountains = [mountain(1, 3_119_617, 3_119_632, '太初山')]

    const result = run(input, { regions: [] }, mountainIndex(mountains), [], [
      ...completeMemberRows(2835, union, 3_119_625, 3_119_632),
    ])

    expect(result.regions.map(({ id, bid, eid }) => ({ id, bid, eid }))).toEqual([
      { id: 2834, bid: 3_119_617, eid: 3_119_624 },
      { id: 2835, bid: 3_119_625, eid: 3_119_632 },
    ])
    expect(result.regions[1].sourceRegionIds).toEqual([2835])
    expect(missing.bid).toBeNull()
  })

  it('recovers both 2784 and 2821 from their own full member spans despite nonadjacent source IDs', () => {
    const unionA = unionId(3_119_505, '0007')
    const unionB = unionId(3_119_513, '0008')
    const first = region(2784, 8, [2784], { unionIds: [unionA] })
    const second = region(2821, 8, [2821], { unionIds: [unionB] })
    const input = makeCatalog([
      first,
      second,
    ], {
      ...observedState(first, 3_119_505, 3_119_512),
      ...observedState(second, 3_119_513, 3_119_520),
    })

    const result = run(input, { regions: [] }, mountainIndex([
      mountain(1, 3_119_505, 3_119_520, '无量山'),
    ]), [], [
      ...completeMemberRows(2784, unionA, 3_119_505, 3_119_512),
      ...completeMemberRows(2821, unionB, 3_119_513, 3_119_520),
    ])

    expect(result.regions.map(({ id, bid, eid, sourceRegionIds }) => ({ id, bid, eid, sourceRegionIds }))).toEqual([
      { id: 2784, bid: 3_119_505, eid: 3_119_512, sourceRegionIds: [2784] },
      { id: 2821, bid: 3_119_513, eid: 3_119_520, sourceRegionIds: [2821] },
    ])
    expect(result.regions[1].bid! - result.regions[0].eid!).toBe(1)
  })

  it.each([4, 8, 16, 32] as const)(
    'uses an explicit sparse-member reference to complete a %i-server block across six/seven-digit encoding',
    (size) => {
      const id = 700 + size
      const current = region(id, size, [id], { name: '不可信的任意当前名', sortOrder: -900 })
      const mountainRows = [
        mountain(1, 314_981, 315_000, '青龙山'),
        mountain(2, 3_105_001, 3_105_020, '白虎山'),
      ]
      const start = 5_000 - size / 2 + 1
      const end = start + size - 1
      const rawServerId = (sequence: number) => (
        sequence <= 5_000 ? 310_000 + sequence : 3_100_000 + sequence
      )
      const startEndpoint = `青龙山${start - 4_980}服`
      const endEndpoint = end <= 5_000
        ? `青龙山${end - 4_980}服`
        : `白虎山${end - 5_000}服`
      const maxSid = end <= 5_000 ? 1 : 2
      const label = `${startEndpoint}-${endEndpoint}`
      const sourceRows = [source(id, size, label, 1, maxSid)]
      const reference: ReferenceUnionIndex = {
        regions: [refRow(id, size, label, 1, maxSid)],
      }

      const result = run(makeCatalog([current]), reference, mountainIndex(mountainRows), sourceRows)

      expect(result.regions[0]).toMatchObject({
        bid: rawServerId(start), eid: rawServerId(end), size,
      })
      expect(result.regions[0].name).toBe('不可信的任意当前名')
      expect(current.bid).toBeNull()
    },
  )

  it('accepts sparse reference proofs across nonconsecutive source IDs only when their real spans touch', () => {
    const labelA = '丹霞山5服-丹霞山8服'
    const labelB = '丹霞山9服-丹霞山12服'
    const current = region(2784, 8, [2784, 2821], { name: '两来源合区' })
    const ref: ReferenceUnionIndex = {
      regions: [refRow(2784, 4, labelA, 1), refRow(2821, 4, labelB, 1)],
    }
    const sourceRows = [source(2784, 4, labelA, 1, 1), source(2821, 4, labelB, 1, 1)]
    const mountains = mountainIndex([mountain(1, 3_119_501, 3_119_520, '丹霞山')])

    const result = run(makeCatalog([current]), ref, mountains, sourceRows)

    expect(result.regions[0]).toMatchObject({ bid: 3_119_505, eid: 3_119_512, size: 8 })
    expect(result.regions[0].sourceRegionIds).toEqual([2784, 2821])
  })

  it('does not repair partial or malformed current endpoints, even with an otherwise valid proof', () => {
    const sourceId = 81
    const partial = region(sourceId, 4, [sourceId], { bid: 3_119_937, eid: null })
    const malformed = region(82, 4, [82], { bid: 3_119_940, eid: 3_119_937 })
    const current = makeCatalog([partial, malformed], {
      ...observedState(partial, 3_119_937, 3_119_940),
      ...observedState(malformed, 3_119_937, 3_119_940),
    })
    const mountains = mountainIndex([mountain(1, 3_119_937, 3_119_944, '玄镜山')])
    const members = [
      ...completeMemberRows(sourceId, unionId(3_119_937), 3_119_937, 3_119_940),
      ...completeMemberRows(82, unionId(3_119_937, '0002'), 3_119_937, 3_119_940),
    ]

    const result = run(current, { regions: [] }, mountains, [], members)

    expect(result.regions.map(({ bid, eid }) => ({ bid, eid }))).toEqual([
      { bid: 3_119_937, eid: null },
      { bid: 3_119_940, eid: 3_119_937 },
    ])
  })

  it('rejects missing member-span markers and two partial guilds that only cover the union of a range', () => {
    const unionA = unionId(3_119_937)
    const unionB = unionId(3_119_941)
    const current = region(91, 8, [91], { unionIds: [unionA, unionB] })
    const weakEvidence = observation(current, 3_119_937, 3_119_944, { boundaryEvidence: undefined })
    const input = makeCatalog([current], { weak: weakEvidence })
    const members = [
      ...completeMemberRows(91, unionA, 3_119_937, 3_119_940),
      ...completeMemberRows(91, unionB, 3_119_941, 3_119_944),
    ]
    const mountains = mountainIndex([mountain(1, 3_119_937, 3_119_944, '玄镜山')])

    const result = run(input, { regions: [] }, mountains, [], members)

    expect(result.regions[0].bid).toBeNull()
    expect(result.regions[0].eid).toBeNull()
    expect(result.state.observedRegions?.weak.boundaryEvidence).toBeUndefined()
  })

  it('requires one current guild to cover every server in a member-span proof', () => {
    const unionA = unionId(3_119_937)
    const unionB = unionId(3_119_941)
    const current = region(92, 8, [92], { unionIds: [unionA, unionB] })
    const input = makeCatalog([current], observedState(current, 3_119_937, 3_119_944))
    const members = [
      ...completeMemberRows(92, unionA, 3_119_937, 3_119_940),
      ...completeMemberRows(92, unionB, 3_119_941, 3_119_944),
    ]

    const result = run(input, { regions: [] }, mountainIndex([
      mountain(1, 3_119_937, 3_119_944, '玄镜山'),
    ]), [], members)

    expect(result.regions[0].bid).toBeNull()
    expect(result.regions[0].eid).toBeNull()
  })

  it('rejects a reference proposal contradicted by an owned guild home or member server', () => {
    const label = '玄镜山1服-玄镜山4服'
    const mountainRows = mountainIndex([mountain(1, 3_119_937, 3_119_944, '玄镜山')])
    const baseReference: ReferenceUnionIndex = { regions: [refRow(93, 4, label, 1)] }
    const sourceRows = [source(93, 4, label, 1, 1)]

    const foreignHome = unionId(3_119_941)
    const byHome = region(93, 4, [93], { unionIds: [foreignHome] })
    const homeResult = run(makeCatalog([byHome]), baseReference, mountainRows, sourceRows)
    expect(homeResult.regions[0].bid).toBeNull()

    const inRangeHome = unionId(3_119_937)
    const byMember = region(93, 4, [93], { unionIds: [inRangeHome] })
    const memberResult = run(makeCatalog([byMember]), baseReference, mountainRows, sourceRows, [
      ...completeMemberRows(93, inRangeHome, 3_119_937, 3_119_940),
      { regionId: 93, unionId: inRangeHome, serverId: 3_119_941, lastSeenAt: at },
    ])
    expect(memberResult.regions[0].bid).toBeNull()
    expect(memberResult.regions[0].eid).toBeNull()
  })

  it('rejects current-source member evidence outside a reference range even when the guild is absent from unionIds', () => {
    const label = '玄镜山1服-玄镜山4服'
    const current = region(94, 4, [94])
    const input = makeCatalog([current])
    const result = run(input, { regions: [refRow(94, 4, label, 1)] }, mountainIndex([
      mountain(1, 3_119_937, 3_119_944, '玄镜山'),
    ]), [source(94, 4, label, 1, 1)], [
      { regionId: 94, unionId: unionId(3_119_941), serverId: 3_119_941, lastSeenAt: at },
    ])

    expect(result.regions[0].bid).toBeNull()
    expect(result.regions[0].eid).toBeNull()
  })

  it('rejects overlapping proposals and proposals that collide with an existing bounded peer', () => {
    const first = region(101, 4, [101], { unionIds: [unionId(3_119_937)] })
    const second = region(102, 4, [102], { unionIds: [unionId(3_119_937, '0002')] })
    const overlapInput = makeCatalog([first, second], {
      ...observedState(first, 3_119_937, 3_119_940),
      ...observedState(second, 3_119_937, 3_119_940),
    })
    const mountains = mountainIndex([mountain(1, 3_119_937, 3_119_944, '玄镜山')])
    const overlaps = run(overlapInput, { regions: [] }, mountains, [], [
      ...completeMemberRows(101, unionId(3_119_937), 3_119_937, 3_119_940),
      ...completeMemberRows(102, unionId(3_119_937, '0002'), 3_119_937, 3_119_940),
    ])
    expect(overlaps.regions.map(({ bid, eid }) => ({ bid, eid }))).toEqual([
      { bid: null, eid: null }, { bid: null, eid: null },
    ])

    const candidate = region(103, 4, [103], { unionIds: [unionId(3_119_937)] })
    const peer = region(104, 4, [104], { bid: 3_119_939, eid: 3_119_942 })
    const peerInput = makeCatalog([candidate, peer], observedState(candidate, 3_119_937, 3_119_940))
    const blocked = run(peerInput, { regions: [] }, mountains, [], [
      ...completeMemberRows(103, unionId(3_119_937), 3_119_937, 3_119_940),
    ])
    expect(blocked.regions[0].bid).toBeNull()
    expect(blocked.regions[0].eid).toBeNull()
  })

  it('rejects shared source or union ownership instead of choosing a map owner', () => {
    const sameSource = region(111, 4, [111], { unionIds: [unionId(3_119_937)] })
    const sourceAlias = region(112, 4, [111])
    const sharedUnion = region(113, 4, [113], { unionIds: [unionId(3_119_937, '0002')] })
    const unionAlias = region(114, 4, [114], { unionIds: [unionId(3_119_937, '0002')] })
    const input = makeCatalog([
      sameSource, sourceAlias, sharedUnion, unionAlias,
    ], {
      ...observedState(sameSource, 3_119_937, 3_119_940),
      ...observedState(sharedUnion, 3_119_937, 3_119_940),
    })
    const result = run(input, { regions: [] }, mountainIndex([
      mountain(1, 3_119_937, 3_119_944, '玄镜山'),
    ]), [], [
      ...completeMemberRows(111, unionId(3_119_937), 3_119_937, 3_119_940),
      ...completeMemberRows(113, unionId(3_119_937, '0002'), 3_119_937, 3_119_940),
    ])

    expect(result.regions[0].bid).toBeNull()
    expect(result.regions[2].bid).toBeNull()
  })

  it('rejects malformed labels, source/reference disagreement, source gaps, and unsupported sizes', () => {
    const mountains = mountainIndex([mountain(1, 3_119_501, 3_119_520, '丹霞山')])
    const badLabelRegion = region(121, 4, [121])
    const badLabel = run(makeCatalog([badLabelRegion]), {
      regions: [refRow(121, 4, '丹霞山1服-不存在山4服', 1)],
    }, mountains, [source(121, 4, '丹霞山1服-丹霞山4服', 1, 1)])
    expect(badLabel.regions[0].bid).toBeNull()

    const mismatchedRegion = region(122, 4, [122])
    const mismatched = run(makeCatalog([mismatchedRegion]), {
      regions: [refRow(122, 8, '丹霞山1服-丹霞山8服', 1)],
    }, mountains, [source(122, 4, '丹霞山1服-丹霞山8服', 1, 1)])
    expect(mismatched.regions[0].bid).toBeNull()

    const gapRegion = region(123, 8, [123, 129])
    const gapSources = [
      source(123, 4, '丹霞山1服-丹霞山4服', 1, 1),
      source(129, 4, '丹霞山9服-丹霞山12服', 1, 1),
    ]
    const gap = run(makeCatalog([gapRegion]), {
      regions: [refRow(123, 4, '丹霞山1服-丹霞山4服', 1), refRow(129, 4, '丹霞山9服-丹霞山12服', 1)],
    }, mountains, gapSources)
    expect(gap.regions[0].bid).toBeNull()

    const unsupported = region(124, 2, [124])
    const invalidTier = run(makeCatalog([unsupported]), { regions: [] }, mountains, [], [])
    expect(invalidTier.regions[0].bid).toBeNull()
  })

  it.each([
    ['missing sid=1', [mountain(2, 3_119_937, 3_119_944, '玄镜山')]],
    ['duplicate sid=1', [mountain(1, 3_119_937, 3_119_940, '玄镜山'), mountain(1, 3_119_941, 3_119_944, '第二山')]],
    ['overlap', [mountain(1, 3_119_937, 3_119_940, '玄镜山'), mountain(2, 3_119_940, 3_119_944, '第二山')]],
    ['backward sid order', [mountain(1, 3_119_941, 3_119_944, '玄镜山'), mountain(2, 3_119_937, 3_119_940, '第二山')]],
  ])('rejects invalid complete mountain indexes: %s', (_label, mountains) => {
    const union = unionId(3_119_937)
    const current = region(131, 4, [131], { unionIds: [union] })
    const input = makeCatalog([current], observedState(current, 3_119_937, 3_119_940))
    const result = run(input, { regions: [] }, mountainIndex(mountains), [], [
      ...completeMemberRows(131, union, 3_119_937, 3_119_940),
    ])
    expect(result.regions[0].bid).toBeNull()
    expect(result.regions[0].eid).toBeNull()
  })

  it('does not bridge an uncovered six-to-seven-digit index slot', () => {
    const current = region(141, 4, [141])
    const result = run(makeCatalog([current]), {
      regions: [refRow(141, 4, '青龙山19服-白虎山2服', 1, 2)],
    }, mountainIndex([
      mountain(1, 314_981, 315_000, '青龙山'),
      // Normalized slot 5001 (3105001) is missing; the actual target cannot be covered.
      mountain(2, 3_105_002, 3_105_020, '白虎山'),
    ]), [source(141, 4, '青龙山19服-白虎山2服', 1, 2)])

    expect(result.regions[0].bid).toBeNull()
    expect(result.regions[0].eid).toBeNull()
  })

  it('refuses to synthesize raw endpoints from a single mountain that straddles the six/seven-digit encoding', () => {
    const id = 181
    const current = region(id, 4, [id])
    const label = '交界山1服-交界山4服'
    const result = run(makeCatalog([current]), {
      regions: [refRow(id, 4, label, 1)],
    }, mountainIndex([{
      sid: 1,
      name: '交界山',
      bid: 314_999,
      eid: 3_105_004,
      serverCount: 6,
    }]), [source(id, 4, label, 1, 1)])

    // The index proves a normalized four-slot span, but rawServer cannot infer
    // the correct per-slot encoding from a mixed-width mountain boundary.
    expect(result.regions[0].bid).toBeNull()
    expect(result.regions[0].eid).toBeNull()
  })

  it('clones maps by object identity without redirecting a detached same-ID value', () => {
    const union = unionId(3_119_937)
    const target = region(151, 4, [151], { unionIds: [union], name: 'catalog object' })
    const detachedSameId = region(151, 4, [999], { name: 'detached facts' })
    const detachedUnion = region(999, 4, [998], { name: 'detached union facts' })
    const input = makeCatalog([target], observedState(target, 3_119_937, 3_119_940))
    input.currentBySourceId.set(999, detachedSameId)
    input.currentByUnionId?.set('detached-union-key', detachedUnion)
    const state = input.state
    const rows = input.regions
    const result = run(input, { regions: [] }, mountainIndex([
      mountain(1, 3_119_937, 3_119_944, '玄镜山'),
    ]), [], completeMemberRows(151, union, 3_119_937, 3_119_940))
    const detachedSource = result.currentBySourceId.get(999)
    const detachedByUnion = result.currentByUnionId?.get('detached-union-key')

    expect(result.regions[0]).not.toBe(target)
    expect(result.currentBySourceId).not.toBe(input.currentBySourceId)
    expect(result.currentByUnionId).not.toBe(input.currentByUnionId)
    expect(result.currentBySourceId.get(151)).toBe(result.regions[0])
    expect(result.currentByUnionId?.get(union)).toBe(result.regions[0])
    expect(detachedSource).not.toBe(detachedSameId)
    expect(detachedSource).not.toBe(result.regions[0])
    expect(detachedSource).toMatchObject({ id: 151, name: 'detached facts', bid: null, eid: null })
    expect(detachedByUnion).not.toBe(detachedUnion)
    expect(detachedByUnion).toMatchObject({ id: 999, name: 'detached union facts', bid: null, eid: null })
    expect(rows[0].bid).toBeNull()
    expect(input.state).toBe(state)
    expect(result.state).toBe(state)
    expect(result.diagnostics).toBe(input.diagnostics)
  })

  it('does not mutate source rows, names, IDs, size, order, state, or diagnostics', () => {
    const union = unionId(3_119_937)
    const target = region(161, 4, [161], { unionIds: [union], name: '固定名', sortOrder: 9 })
    const catalog = makeCatalog([target], observedState(target, 3_119_937, 3_119_940))
    const sourceRows = [source(161, 4, '原始来源名', 1, 1, { bid: 3_119_940, eid: 3_119_940 })]
    const sourceBefore = structuredClone(sourceRows)
    const result = run(catalog, { regions: [] }, mountainIndex([
      mountain(1, 3_119_937, 3_119_944, '玄镜山'),
    ]), sourceRows, completeMemberRows(161, union, 3_119_937, 3_119_940))

    expect(result.regions[0]).toMatchObject({
      id: 161, sourceRegionIds: [161], unionIds: [union], name: '固定名', displayName: '固定名',
      size: 4, sortOrder: 9, bid: 3_119_937, eid: 3_119_940,
    })
    expect(sourceRows).toEqual(sourceBefore)
    expect(result.state).toBe(catalog.state)
    expect(result.diagnostics).toBe(catalog.diagnostics)
  })

  it('does not synthesize a member-span marker by joining two weak guilds', () => {
    const base = 3_400_001
    const unionA = unionId(base)
    const unionB = unionId(base + 4)
    const sources: RegionRow[] = [source(171, 8, '测试山1服-测试山8服', 1, 1)]
    const members = [
      ...completeMemberRows(171, unionA, base, base + 3),
      ...completeMemberRows(171, unionB, base + 4, base + 7),
    ]
    const inferred = inferCurrentRegionCatalog({
      sourceRegions: sources,
      members,
      previousState: { version: 2, updatedAt: '', regions: {} },
      observedAt: at,
      mountainReference: { mountains: [mountain(1, base, base + 15, '测试山')] },
    })
    const spans = Object.values(inferred.nextState.observedRegions ?? {})
      .filter(span => span.bid === base && span.eid === base + 7 && span.size === 8)

    expect(spans).toHaveLength(0)
    expect(spans.some(span => span.boundaryEvidence === 'member_span')).toBe(false)
  })
})
