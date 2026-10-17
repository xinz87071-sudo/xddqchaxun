import { describe, expect, it } from 'vitest'
import type { RegionRow } from '../src/localData/types.js'
import {
  allianceTagSelectionDigest,
  filterAllianceTagRows,
  normalizeAllianceTagFilter,
  projectAllianceTagRows,
  resolveAllianceTagBatchTargets,
  UNTAGGED_ALLIANCE_TAG,
} from './allianceTagAdmin.js'

const regions: RegionRow[] = [
  { id: 408, name: '蓬莱1-陈伯10', display_name: '跨服一', min_sid: 100, max_sid: 140 },
  { id: 409, name: '昆仑1-昆仑10', display_name: '跨服二', min_sid: 141, max_sid: 180 },
]

const alliances = [
  {
    allianceId: 1,
    allianceName: '无极',
    regionId: 408,
    regionName: '跨服一',
    unionId: '3111907704',
    totalPower: '100',
    memberCount: 60,
  },
  {
    allianceId: 2,
    allianceName: '云游',
    regionId: 409,
    regionName: '跨服二',
    unionId: '3111907705',
    totalPower: '90',
    memberCount: 50,
  },
]

const tags = new Map([
  ['408:3111907704', { tagName: '九霄联盟', tagColor: '#49a985' }],
])

describe('alliance tag admin filtering', () => {
  it('projects mountain bounds and applies inclusive range and keyword filters', () => {
    const catalogRows = projectAllianceTagRows(alliances, regions, tags)

    expect(filterAllianceTagRows(catalogRows, {
      query: '无极', tagName: '', minSid: 130, maxSid: 140,
    }).map((row) => row.unionId)).toEqual(['3111907704'])
    expect(filterAllianceTagRows(catalogRows, {
      query: '九霄', tagName: '', minSid: 140, maxSid: 141,
    }).map((row) => row.unionId)).toEqual(['3111907704'])
    expect(filterAllianceTagRows(catalogRows, {
      query: '', tagName: '', minSid: 141, maxSid: 141,
    }).map((row) => row.unionId)).toEqual(['3111907705'])
    expect(filterAllianceTagRows(catalogRows, {
      query: '', minSid: 100, maxSid: 180, tagName: '九霄联盟',
    }).map((row) => row.unionId)).toEqual(['3111907704'])
    expect(filterAllianceTagRows(catalogRows, {
      query: '', minSid: 100, maxSid: 180, tagName: UNTAGGED_ALLIANCE_TAG,
    }).map((row) => row.unionId)).toEqual(['3111907705'])
  })

  it('prefers explicit mountain bounds over conflicting name-derived bounds', () => {
    const catalogRows = projectAllianceTagRows(alliances, [{
      ...regions[0],
      name: '蓬莱1-蓬莱2',
      min_sid: 100,
      max_sid: 140,
    }])
    expect(catalogRows[0]).toMatchObject({ minSid: 100, maxSid: 140 })
  })

  it('normalizes missing and out-of-range GET filters against the mountain catalog', () => {
    expect(normalizeAllianceTagFilter({ query: ' 无极 ' }, { minSid: 1, maxSid: 180 }))
      .toEqual({ query: '无极', tagName: '', minSid: 1, maxSid: 180 })
    expect(normalizeAllianceTagFilter({ query: '', tagName: ' 九霄联盟 ' }, { minSid: 1, maxSid: 180 }))
      .toEqual({ query: '', tagName: '九霄联盟', minSid: 1, maxSid: 180 })
    expect(normalizeAllianceTagFilter({
      query: '', sidMin: '-10', sidMax: '999',
    }, { minSid: 1, maxSid: 180 }))
      .toEqual({ query: '', tagName: '', minSid: 1, maxSid: 180 })
    expect(() => normalizeAllianceTagFilter({
      query: '', sidMin: '140', sidMax: '100',
    }, { minSid: 1, maxSid: 180 })).toThrowError(/筛选条件无效/)
    expect(() => normalizeAllianceTagFilter({
      query: '', sidMin: 'not-a-number',
    }, { minSid: 1, maxSid: 180 })).toThrowError(/筛选条件无效/)
  })

  it('resolves explicit targets once and rejects unknown identities', () => {
    const catalogRows = projectAllianceTagRows(alliances, regions, tags)
    expect(resolveAllianceTagBatchTargets(catalogRows, {
      mode: 'explicit',
      keys: [
        { regionId: 408, unionId: '3111907704' },
        { regionId: 408, unionId: '3111907704' },
      ],
    }).map((row) => row.unionId)).toEqual(['3111907704'])
    expect(() => resolveAllianceTagBatchTargets(catalogRows, {
      mode: 'explicit', keys: [{ regionId: 999, unionId: '99999999' }],
    })).toThrowError(/未找到所选妖盟/)
    expect(() => resolveAllianceTagBatchTargets(catalogRows, {
      mode: 'explicit', keys: [{ regionId: 999, unionId: 'missing' }],
    })).toThrowError(/妖盟标识无效/)
  })

  it('resolves a complete filtered scope, applies exclusions, and detects drift', () => {
    const catalogRows = projectAllianceTagRows(alliances, regions, tags)
    const selectionDigest = allianceTagSelectionDigest(catalogRows)
    const selection = {
      mode: 'all-filtered',
      filter: { query: '', tagName: '', minSid: 100, maxSid: 180 },
      expectedTotal: 2,
      expectedSelectionDigest: selectionDigest,
      excludedKeys: [{ regionId: 409, unionId: '3111907705' }],
    }
    expect(resolveAllianceTagBatchTargets(catalogRows, selection).map((row) => row.unionId))
      .toEqual(['3111907704'])

    expect(() => resolveAllianceTagBatchTargets(catalogRows, {
      ...selection,
      expectedTotal: 99,
    })).toThrowError(/筛选结果已变化/)
    expect(() => resolveAllianceTagBatchTargets(catalogRows, {
      ...selection,
      expectedSelectionDigest: 'same-count-but-different-targets',
    })).toThrowError(/筛选结果已变化/)
    expect(() => resolveAllianceTagBatchTargets(catalogRows, {
      ...selection,
      excludedKeys: [{ regionId: 999, unionId: '99999999' }],
    })).toThrowError(/排除项不属于当前筛选结果/)
  })

  it('builds a stable identity digest and normalizes batch filters with the GET catalog', () => {
    const catalogRows = projectAllianceTagRows(alliances, regions, tags)
    expect(allianceTagSelectionDigest([...catalogRows].reverse()))
      .toBe(allianceTagSelectionDigest(catalogRows))
    expect(resolveAllianceTagBatchTargets(catalogRows, {
      mode: 'all-filtered',
      filter: { query: '', tagName: '', minSid: -10, maxSid: 999 },
      expectedTotal: 2,
      expectedSelectionDigest: allianceTagSelectionDigest(catalogRows),
      excludedKeys: [],
    }, { minSid: 100, maxSid: 180 })).toHaveLength(2)
  })
})
