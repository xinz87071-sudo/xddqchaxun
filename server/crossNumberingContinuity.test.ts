import { describe, expect, it } from 'vitest'
import type { ReferenceUnionIndex, RegionMemberEvidenceRow, RegionMergeState, RegionRow } from '../src/localData/types.ts'
import { buildOwnedCrossRegions } from '../src/localData/ownedCrossRegions.ts'
import { resolveExportRegions } from '../src/localData/exportScope.ts'
import { inferCurrentRegionCatalog } from './regionMergeInference.ts'
import { currentRegionForGuild } from './regionMergeProjection.ts'
import { annotateExportServerSequence } from './exportServerSequence.ts'
import { buildCrossFallbackPlacements } from './crossFallbackProjection.ts'
import { completeCurrentRegionBoundaries } from './completeCurrentRegionBoundaries.ts'
import { applyCurrentCatalogTierFloor } from './crossProjectionEngine.ts'

const names: Record<number, string> = {
  717: '花尘山', 718: '玄岚山', 719: '古剑山', 720: '洪福山',
  721: '雁霞山', 722: '衔月山', 723: '婆娑山', 724: '玄紫山',
}
const reference: ReferenceUnionIndex = {
  mountains: Array.from({ length: 724 }, (_, index) => {
    const sid = index + 1
    const raw = (ordinal: number) => Number('31' + String(ordinal).padStart(sid <= 250 ? 4 : 5, '0'))
    return { sid, name: names[sid] ?? `测试${sid}山`, bid: raw(index * 20 + 1), eid: raw(sid * 20), serverCount: 20 }
  }),
}
function source(id: number, name: string, minSid: number, maxSid: number): RegionRow {
  return { id, name, display_name: name, size: 16, band_label: '16合区', min_sid: minSid, max_sid: maxSid, sort_order: id }
}
const sources = [
  source(1041, '花尘山1-花尘山16', 717, 717),
  source(1042, '花尘山17-玄岚山12', 717, 718),
  source(1043, '玄岚山13-古剑山8', 718, 719),
  source(1044, '古剑山9-洪福山4', 719, 720),
  source(1045, '洪福山5-洪福山20', 720, 720),
  source(1046, '雁霞山1-雁霞山16', 721, 721),
  // 1047 is not collected. It reserves 3114417..3114432; later rows must not shift left.
  source(1048, '衔月山13-婆娑山8', 722, 723),
  source(1049, '婆娑山9-玄紫山4', 723, 724),
]
const guilds: Array<[number, string, number[]]> = [
  [1041, '31143353471', Array.from({ length: 16 }, (_, i) => 4321 + i)],
  [1042, '31143373022', [4337,4338,4339,4340,4341,4342,4344,4345,4346,4347,4349,4351,4354,4357,4359,4360,4361,4363,4365,4367]],
  [1043, '31143674700', [4338,4339,4344,4346,4349,4350,4351,4353,4354,4355,4356,4357,4358,4360,4361,4362,4363,4364,4365,4366,4367,4368]],
  [1044, '31143828487', [4369,4370,4371,4372,4373,4377,4378,4379,4380,4381,4382,4384,4385,4386,4388,4390,4391,4393,4396,4397,4398,4400]],
  [1045, '31143934349', [4382,4385,4386,4387,4388,4389,4390,4391,4392,4393,4394,4395,4396,4397,4398,4399,4400]],
  [1046, '31144154987', Array.from({ length: 15 }, (_, i) => 4402 + i)],
  [1048, '31144475621', [4433,4434,4435,4436,4438,4439,4440,4441,4442,4443,4444,4445,4446,4447,4448]],
  [1049, '31144645414', Array.from({ length: 16 }, (_, i) => 4449 + i)],
]
const members: RegionMemberEvidenceRow[] = guilds.flatMap(([regionId, unionId, ids]) => ids.map(server => ({
  regionId, unionId, serverId: 3110000 + server, lastSeenAt: '2026-10-08T03:39:00Z',
})))
const previous: RegionMergeState = {
  version: 2, updatedAt: '2026-10-08T03:39:00Z',
  regions: {
    // A sparse reread must not erase a previously confirmed 32-tier lower bound.
    1048: { minimumSize: 32, unionId: '31144475621', homeServerId: 3114447, observedServerCount: 18, observedAt: '2026-10-08T03:36:34Z' },
  },
}
function infer(state = previous, currentMembers = members) {
  const sourceReference = { ...reference, regions: sources.map(row => ({
    id: row.id, size: row.size, label: row.name, bandLabel: row.band_label, min_sid: row.min_sid, max_sid: row.max_sid,
  })) }
  const catalog = inferCurrentRegionCatalog({
    sourceRegions: sources, mountainReference: reference, members: currentMembers,
    previousState: state, observedAt: '2026-10-08T09:45:50Z',
  })
  return annotateExportServerSequence(applyCurrentCatalogTierFloor(completeCurrentRegionBoundaries(catalog, {
    reference: sourceReference, mountainReference: reference, sourceRegions: sources, members: currentMembers,
  }), reference), reference)
}

describe('cross numbering and physical merge continuity', () => {
  it('reserves absent source slots and projects the 721 guild into the legal 32-tier range', () => {
    const catalog = infer()
    const expected = [
      ['31143373022', 1042, 3114337, 3114368],
      ['31143674700', 1043, 3114337, 3114368],
      ['31143828487', 1044, 3114369, 3114400],
      ['31143934349', 1045, 3114369, 3114400],
      ['31144154987', 1046, 3114401, 3114432],
      ['31144475621', 1048, 3114433, 3114464],
      ['31144645414', 1049, 3114433, 3114464],
    ] as const
    for (const [unionId, sourceId, bid, eid] of expected) {
      expect(currentRegionForGuild(catalog, sourceId, unionId), unionId).toMatchObject({ bid, eid, size: 32, bandLabel: '32合区' })
    }
    const ordered = [...catalog.regions].sort((a, b) => Number(a.bid) - Number(b.bid))
    for (let index = 1; index < ordered.length; index++) {
      expect(Number(ordered[index - 1].eid)).toBeLessThan(Number(ordered[index].bid))
    }
    const owner = currentRegionForGuild(catalog, 1046, '31144154987')!
    expect(owner.sourceRegionIds).not.toContain(1048)
    expect(resolveExportRegions('current', owner.id, catalog.regions)).toEqual([owner])
    expect(resolveExportRegions('region32', owner.id, catalog.regions)).toEqual([owner])
    expect(resolveExportRegions('region64', owner.id, catalog.regions).map(region => [region.bid, region.eid]))
      .toEqual([[3114401, 3114432], [3114433, 3114464]])
  })

  it('uses the same legal ownership for card contents and does not swallow the next physical group', () => {
    const catalog = infer()
    const cards = buildOwnedCrossRegions(catalog.regions, guilds.map(([regionId, unionId]) => ({
      regionId, output: { topUnions: [{ unionId, union_name: unionId, serverId: Number(unionId.slice(0, 7)), totalPower: '1' }] },
    })), reference)
    expect(cards.flatMap(card => card.alliances)).toHaveLength(guilds.length)
    const middle = cards.find(card => card.alliances.some(guild => guild.unionId === '31144154987'))!
    expect(middle).toMatchObject({ minSid: 721, maxSid: 722, size: 32, bandLabel: '32合区' })
    expect(middle.alliances.map(guild => guild.unionId)).toEqual(['31144154987'])
    const before = cards.find(card => card.alliances.some(guild => guild.unionId === '31143828487'))!
    expect(before.alliances.map(guild => guild.unionId)).not.toContain('31143674700')
  })

  it('keeps corrected ownership and tiers on an empty member reread', () => {
    const catalog = infer()
    const reread = infer(catalog.state, [])
    expect(currentRegionForGuild(reread, 1046, '31144154987')).toMatchObject({ bid: 3114401, eid: 3114432, size: 32 })
  })

  it('uses the continuous ordinal origin in the independent fallback path as well', () => {
    const placements = buildCrossFallbackPlacements({
      targets: [{ sourceRegionId: 1042, unionId: '31143373022' }], members, mountainReference: reference,
    })
    expect(placements.get('1042:31143373022')).toMatchObject({ bid: 3114337, eid: 3114368, size: 32 })
  })
})
