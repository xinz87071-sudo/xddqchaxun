import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  ReferenceUnionIndex,
  RegionMergeState,
  RegionMemberEvidenceRow,
  RegionRow,
} from '../src/localData/types.ts'
import {
  inferCurrentRegionCatalog,
} from './regionMergeInference.ts'
import { currentRegionForGuild } from './regionMergeProjection.ts'
import { buildExportOptions, resolveExportRegions } from '../src/localData/exportScope.ts'
import {
  readRegionMergeState,
  saveRegionMergeStateAtomic,
} from './regionMergeCatalog.ts'

const at = '2026-10-03T00:00:00.000Z'
const EMPTY_STATE: RegionMergeState = { version: 2, updatedAt: '', regions: {} }
const roots: string[] = []

function range(first: number, last: number): number[] {
  return Array.from({ length: last - first + 1 }, (_, index) => first + index)
}

function reference(first: number, last: number): ReferenceUnionIndex {
  return { mountains: [{ sid: 1, name: '测试山', bid: first, eid: last }] }
}

function sourceRegion(
  id: number,
  size: 1 | 4 | 8 | 16 | 32,
  bid: number,
  sortOrder = id,
): RegionRow {
  return {
    id,
    name: `测试山${bid}-${bid + size - 1}`,
    display_name: `测试山${bid}-${bid + size - 1}`,
    sort_order: sortOrder,
    bid,
    eid: bid + size - 1,
    size,
    band_label: size === 1 ? '不合区' : `${size}合区`,
  }
}

function unionId(homeServerId: number, regionId: number): string {
  return `${homeServerId}${String(regionId).padStart(4, '0')}`
}

function memberRows(
  regionId: number,
  union: string,
  serverIds: readonly number[],
): RegionMemberEvidenceRow[] {
  return serverIds.map((serverId, index) => ({
    regionId,
    unionId: union,
    serverId,
    lastSeenAt: `2026-10-03T00:00:${String(index).padStart(2, '0')}Z`,
  }))
}

function infer(
  sourceRegions: RegionRow[],
  members: RegionMemberEvidenceRow[],
  previousState = EMPTY_STATE,
  mountainReference: ReferenceUnionIndex,
) {
  return inferCurrentRegionCatalog({
    sourceRegions,
    members,
    previousState,
    observedAt: at,
    mountainReference,
  })
}

function expectNoOverlappingRegions(
  regions: ReturnType<typeof infer>['regions'],
) {
  for (let leftIndex = 0; leftIndex < regions.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < regions.length; rightIndex += 1) {
      const left = regions[leftIndex]
      const right = regions[rightIndex]
      if (
        !left.sequenceKey
        || !right.sequenceKey
        || left.sequenceKey !== right.sequenceKey
        || left.bid == null
        || left.eid == null
        || right.bid == null
        || right.eid == null
      ) continue
      expect(
        left.eid < right.bid || right.eid < left.bid,
        `overlap: ${left.bid}-${left.eid} / ${right.bid}-${right.eid}`,
      ).toBe(true)
    }
  }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => {
    const resolved = path.resolve(root)
    const temporary = path.resolve(os.tmpdir())
    if (
      !resolved.startsWith(temporary + path.sep)
      || !path.basename(resolved).startsWith('member-span-boundary-')
    ) throw new Error('unsafe fixture cleanup')
    await fs.rm(resolved, { recursive: true, force: true })
  }))
})

describe('member-span boundary regression', () => {
  it('retains conflicting evidence but does not offer a definite merged export for an unsafe partial span', () => {
    const base = 3_700_001
    const sourceRegions = [1, 2, 3, 4].map((id) => sourceRegion(id, 16, base + (id - 1) * 16))
    const union = unionId(base + 18, 2)
    const result = infer(sourceRegions, memberRows(2, union, range(base + 1, base + 32)),
      EMPTY_STATE, reference(base, base + 63))
    expect(Object.values(result.nextState.observedRegions || {})).toEqual([
      expect.objectContaining({ bid: base + 1, eid: base + 32, boundaryEvidence: 'member_span' }),
    ])
    // There is no complete trusted source partition for a one-server offset.
    // Keep both pieces of evidence and do not choose the duplicate owner.
    expect(currentRegionForGuild(result, 2, union)).toBeNull()
    const conflicts = result.regions.filter((region) => result.regions.some((other) => (
      other !== region && region.bid != null && region.eid != null && other.bid != null && other.eid != null
      && region.sequenceKey === other.sequenceKey && region.bid <= other.eid && other.bid <= region.eid
    )))
    expect(conflicts.length).toBeGreaterThan(1)
    for (const current of conflicts) {
      expect(buildExportOptions(current.id, result.regions)).toEqual([
        { scope: 'self', label: '导出本盟', size: null },
      ])
      expect(resolveExportRegions('self', current.id, result.regions)).toEqual([])
      for (const scope of ['current', 'next', 'region32', 'region64'] as const) {
        expect(() => resolveExportRegions(scope, current.id, result.regions)).toThrow('当前范围存在冲突')
      }
    }
  })

  it.each([4, 8, 16, 32] as const)(
    'reanchors one complete %i-span without retaining the old base',
    (size) => {
      const base = 3_300_001
      const bid = base + 1
      const eid = bid + size - 1
      const union = unionId(bid, size)
      const result = infer(
        [sourceRegion(size, size, base)],
        memberRows(size, union, range(bid, eid)),
        EMPTY_STATE,
        reference(base, base + size + 32),
      )
      const owner = currentRegionForGuild(result, size, union)
      expect(owner).toMatchObject({
        bid,
        eid,
        size,
        sourceRegionIds: [size],
      })
      expect(result.regions.filter((region) => region.bid != null)).toHaveLength(1)
      expectNoOverlappingRegions(result.regions)
      expect(Object.values(result.nextState.observedRegions || {})).toEqual([
        expect.objectContaining({ bid, eid, size, boundaryEvidence: 'member_span' }),
      ])
    },
  )

  it('does not downgrade a trusted higher-tier source for a contained complete local span', () => {
    const base = 3_120_129
    const trusted: RegionRow = {
      id: 700,
      name: '可信32合',
      display_name: '可信32合',
      sort_order: 1,
      bid: base,
      eid: base + 31,
      size: 32,
      band_label: '32合区',
      min_sid: 1007,
      max_sid: 1008,
    }
    const union = unionId(base + 8, 900)
    const result = infer(
      [trusted],
      memberRows(900, union, range(base + 8, base + 11)),
      EMPTY_STATE,
      reference(base, base + 63),
    )
    expect(currentRegionForGuild(result, 900, union)).toMatchObject({
      bid: base,
      eid: base + 31,
      size: 32,
    })
    expect(result.regions.filter((region) => (
      region.bid != null
      && region.eid != null
      && region.bid <= base + 11
      && region.eid >= base + 8
    ))).toHaveLength(1)
  })

  it('uses only one complete guild for a member-span marker and keeps sparse tier evidence', () => {
    const base = 3_270_001
    const union = unionId(base, 900)
    const sparseIds = [...range(base, base + 16), base + 31]
    const result = infer(
      [],
      memberRows(900, union, sparseIds),
      EMPTY_STATE,
      reference(base, base + 63),
    )
    const observed = Object.values(result.nextState.observedRegions || {})
    expect(observed).toHaveLength(1)
    expect(observed[0]).toMatchObject({ bid: base, eid: base + 31, size: 32 })
    expect(observed[0].boundaryEvidence).toBeUndefined()
    expect(result.regions.some((region) => region.size === 32)).toBe(true)
  })

  it('demotes a legacy sparse marker on empty reread but keeps a full marker', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'member-span-boundary-'))
    roots.push(root)
    const base = 3_270_001
    const mountainReference = reference(base, base + 63)
    const sparseUnion = unionId(base, 901)
    const sparseState: RegionMergeState = {
      ...EMPTY_STATE,
      observedRegions: {
        sparse: {
          sequenceKey: `servers:7:${base}`,
          bid: base,
          eid: base + 31,
          size: 32,
          boundaryEvidence: 'member_span',
          name: '测试山1服-测试山32服',
          displayName: '测试山1服-测试山32服',
          sortOrder: 1,
          minSid: 1,
          maxSid: 1,
          sourceRegionIds: [901],
          unionIds: [sparseUnion],
          observations: [{
            sourceRegionId: 901,
            unionId: sparseUnion,
            homeServerId: base,
            observedServerCount: 18,
            observedAt: at,
          }],
        },
      },
    }
    const sparsePath = path.join(root, 'sparse.json')
    await saveRegionMergeStateAtomic(sparsePath, sparseState)
    const sparseRead = await readRegionMergeState(sparsePath)
    const sparseReread = infer([], [], sparseRead, mountainReference)
    const sparseObserved = Object.values(sparseReread.nextState.observedRegions || {})
    expect(sparseObserved).toHaveLength(1)
    expect(sparseObserved[0].boundaryEvidence).toBeUndefined()
    expect(sparseObserved[0].observations[0].observedServerCount).toBe(18)

    const fullUnion = unionId(base + 1, 902)
    const full = infer(
      [sourceRegion(902, 32, base)],
      memberRows(902, fullUnion, range(base + 1, base + 32)),
      EMPTY_STATE,
      mountainReference,
    )
    const fullPath = path.join(root, 'full.json')
    await saveRegionMergeStateAtomic(fullPath, full.nextState)
    const fullRead = await readRegionMergeState(fullPath)
    const fullReread = infer([sourceRegion(902, 32, base)], [], fullRead, mountainReference)
    expect(Object.values(fullReread.nextState.observedRegions || {})).toEqual([
      expect.objectContaining({
        bid: base + 1,
        eid: base + 32,
        size: 32,
        boundaryEvidence: 'member_span',
      }),
    ])
    expect(currentRegionForGuild(fullReread, 902, fullUnion)).toMatchObject({
      bid: base + 1,
      eid: base + 32,
      size: 32,
    })
  })

  it('splits a trusted 16+16 fold and retains source identities 2,3', async () => {
    const base = 3_300_001
    const sourceRegions = [
      sourceRegion(1, 16, base, 1),
      sourceRegion(2, 16, base + 16, 2),
      sourceRegion(3, 16, base + 32, 3),
      sourceRegion(4, 16, base + 48, 4),
    ]
    const union = unionId(base + 31, 2)
    const members = memberRows(2, union, range(base + 16, base + 47))
    const result = infer(sourceRegions, members, EMPTY_STATE, reference(base, base + 63))
    expect(currentRegionForGuild(result, 2, union)).toMatchObject({
      bid: base + 16,
      eid: base + 47,
      size: 32,
      sourceRegionIds: [2, 3],
    })
    expect(result.regions.some((region) => (
      region.bid === base && region.eid === base + 15 && region.sourceRegionIds.includes(1)
    ))).toBe(true)
    expectNoOverlappingRegions(result.regions)

    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'member-span-boundary-'))
    roots.push(root)
    const statePath = path.join(root, 'state.json')
    await saveRegionMergeStateAtomic(statePath, result.nextState)
    const persisted = await readRegionMergeState(statePath)
    const reread = infer(sourceRegions, [], persisted, reference(base, base + 63))
    expect(currentRegionForGuild(reread, 2, union)).toMatchObject({
      bid: base + 16,
      eid: base + 47,
      size: 32,
      sourceRegionIds: [2, 3],
    })
    expectNoOverlappingRegions(reread.regions)
  })
})
