import { describe, expect, it } from 'vitest'
import type { CurrentRegionCatalog, CurrentRegionDefinition } from '../src/localData/types.ts'
import type { ManualRatingTarget } from './manualRatingBackfill.ts'
import { projectMonthlyRatingKeys } from './monthlyRatingKeys.ts'

const first: CurrentRegionDefinition = {
  id: 976, sourceRegionIds: [976, 977], name: '甲范围', displayName: '甲范围',
  sortOrder: 1, bid: 3113281, eid: 3113312, minSid: 665, maxSid: 666,
  size: 32, bandLabel: '32合区',
}
const second: CurrentRegionDefinition = {
  ...first, id: 978, sourceRegionIds: [978], name: '乙范围', displayName: '乙范围',
  sortOrder: 2, bid: 3113313, eid: 3113328, minSid: 666, maxSid: 667,
  size: 16, bandLabel: '16合区',
}
function catalog(regions = [first, second]): CurrentRegionCatalog {
  return {
    regions, currentBySourceId: new Map(regions.map(region => [region.id, region])),
    state: { version: 2, updatedAt: '', regions: {} },
    diagnostics: {
      sourceRegionCount: 3, currentRegionCount: regions.length,
      tierCounts: { 1: 0, 4: 0, 8: 0, 16: 1, 32: 1 },
      guildEvidenceAccepted: 0, guildsRejectedBySourceRange: 0,
      serverIdsRejectedByWidth: 0, remoteServerIdsExcluded: 0,
      directlyRaisedRegions: 0, propagatedRaisedRegions: 0, mergeBoundariesRejected: 0,
    },
  }
}
const target: ManualRatingTarget = {
  targetRegionId: 976, targetUnionId: '31132810001', targetServerId: 3113281,
  targetSid: 665, unionName: '甲盟',
}

describe('cumulative monthly rating source aliases', () => {
  it('keeps exact persisted keys even if no current range can be resolved', () => {
    expect(projectMonthlyRatingKeys(['976:31132810001'], [target], catalog([])).has('976:31132810001')).toBe(true)
  })
  it('bridges the same guild through an explicit current source alias', () => {
    expect(projectMonthlyRatingKeys(['977:31132810001'], [target], catalog()).has('976:31132810001')).toBe(true)
  })
  it('never copies a neighboring guild success to the target guild', () => {
    expect(projectMonthlyRatingKeys(['978:31133130001'], [target], catalog()).has('976:31132810001')).toBe(false)
  })
  it('does not choose a first match when equal-width ownership is ambiguous', () => {
    const ambiguous = { ...first, id: 999, sourceRegionIds: [999] }
    expect(projectMonthlyRatingKeys(['977:31132810001'], [target], catalog([first, ambiguous])).has('976:31132810001')).toBe(false)
  })
  it('does not transfer a nonstandard guild across unrelated routing ranges', () => {
    const nonstandard = { ...target, targetUnionId: 'fixture-guild', targetServerId: 0 }
    expect(projectMonthlyRatingKeys(['978:fixture-guild'], [nonstandard], catalog()).has('976:fixture-guild')).toBe(false)
  })
})
