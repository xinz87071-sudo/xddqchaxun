import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import type { MountainCatalog } from '../src/localData/ownedCrossRegions.ts'
import type { CurrentRegionCatalog, CurrentRegionDefinition } from '../src/localData/types.ts'
import { createCurrentRegionGuildResolver } from './regionMergeProjection.ts'
import { closeLocalRankingConnections, queryLocalRankings, queryRankingAllianceIdentities } from './localRankings.ts'
import { buildRankingAllianceFilter } from './rankingAccess.ts'
import {
  buildRankingMountainRangeFilter,
  intersectRankingAllianceFilters,
  normalizeRankingMountainRange,
  type RankingAllianceIdentity,
} from './rankingMountainRange.ts'

const roots: string[] = []

function testCatalog(definitions: CurrentRegionDefinition[], sourceDefinition = definitions[0]): CurrentRegionCatalog {
  return {
    regions: definitions,
    currentBySourceId: new Map(sourceDefinition ? [[900, sourceDefinition]] : []),
    currentByUnionId: new Map(),
    state: {} as CurrentRegionCatalog['state'],
    diagnostics: {} as CurrentRegionCatalog['diagnostics'],
  }
}

function definition(
  id: number,
  minSid: number,
  maxSid: number,
  bid: number,
  eid: number,
  extra: Partial<CurrentRegionDefinition> = {},
): CurrentRegionDefinition {
  return {
    id,
    sourceRegionIds: [900],
    unionIds: [],
    name: `当前区${id}`,
    displayName: `当前区${id}`,
    sortOrder: id,
    bid,
    eid,
    minSid,
    maxSid,
    size: 1,
    bandLabel: '不合区',
    ...extra,
  }
}

function rankingFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-ranking-mountains-'))
  roots.push(root)
  const dbPath = path.join(root, 'history.sqlite3')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    create table union_power_history (
      region_id integer, union_id text, union_name text, total_power text,
      member_count integer, leader_name text, recorded_at text
    );
    create table member_union_status (
      region_id integer, union_id text, player_id text, player_name text,
      union_name text, last_power text, realm_id integer, last_seen_at text, departed_at text
    );
    create table member_latest_attributes (
      player_id text, damage_buff text, damage_reduction text, updated_at text
    );
    insert into union_power_history values
      (900, '31201481111', '范围外最高', '900000', 45, '外盟主', '2026-10-01'),
      (900, '31201411234', '范围内较低', '800000', 41, '内盟主', '2026-10-01'),
      (900, '31201511234', '另一范围', '700000', 42, '其他盟主', '2026-10-01');
    insert into member_union_status values
      (900, '31201481111', 'outside', '范围外成员', '范围外最高', '90000', 900, '2026-10-01', null),
      (900, '31201411234', 'inside', '范围内成员', '范围内较低', '80000', 800, '2026-10-01', null),
      (900, '31201511234', 'other', '另一范围成员', '另一范围', '70000', 700, '2026-10-01', null);
    insert into member_latest_attributes values
      ('outside', '900', '900', '2026-10-01'),
      ('inside', '50', '50', '2026-10-01'),
      ('other', '20', '20', '2026-10-01');
  `)
  db.close()
  return dbPath
}

afterEach(() => {
  closeLocalRankingConnections()
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

describe('ranking mountain range', () => {
  const mountains: MountainCatalog = { minSid: 1, maxSid: 4, names: ['甲山', '乙山', '丙山', '丁山'] }

  it('normalizes inclusive single points, reversals, clamps, missing and invalid endpoints', () => {
    expect(normalizeRankingMountainRange('3', '3', mountains)).toEqual({ minSid: 3, maxSid: 3 })
    expect(normalizeRankingMountainRange('3', '2', mountains)).toEqual({ minSid: 2, maxSid: 3 })
    expect(normalizeRankingMountainRange('0', '99', mountains)).toEqual({ minSid: 1, maxSid: 4 })
    expect(normalizeRankingMountainRange('not-a-sid', '', mountains)).toEqual({ minSid: 1, maxSid: 4 })
    expect(normalizeRankingMountainRange('3', undefined, mountains)).toEqual({ minSid: 3, maxSid: 4 })
  })

  it('uses inclusive overlap, excludes unknowns from partial ranges, and emits an empty include-set', () => {
    const identities: RankingAllianceIdentity[] = [
      { regionId: 900, unionId: 'left' },
      { regionId: 900, unionId: 'right' },
      { regionId: 900, unionId: 'outside' },
      { regionId: 900, unionId: 'unknown' },
    ]
    const bounds = new Map<string, { minSid: number | null; maxSid: number | null }>([
      ['left', { minSid: 1, maxSid: 2 }],
      ['right', { minSid: 3, maxSid: 4 }],
      ['outside', { minSid: 4, maxSid: 4 }],
      ['unknown', { minSid: null, maxSid: null }],
    ])
    const range = normalizeRankingMountainRange(2, 3, mountains)
    expect(buildRankingMountainRangeFilter(identities, mountains, range,
      (_sourceId, unionId) => bounds.get(unionId) || null)).toEqual({
      mode: 'include', keys: ['900:left', '900:right'],
    })
    expect(buildRankingMountainRangeFilter(identities, mountains, { minSid: 2, maxSid: 2 },
      () => null)).toEqual({ mode: 'include', keys: [] })
    expect(buildRankingMountainRangeFilter(identities, mountains, { minSid: 1, maxSid: 4 },
      () => null)).toBeUndefined()
  })

  it('resolves shared-source unions independently, including six- and seven-digit home prefixes', () => {
    const sixDigitHome = '3120147654' // length 10: 6-digit home prefix 312014
    const sevenDigitHome = '31201411234' // length 11: 7-digit home prefix 3120141
    const definitions = [
      definition(100, 1, 1, 312014, 312014),
      definition(101, 2, 2, 3120141, 3120141),
    ]
    // Deliberately leave the source index pointing only to one side of a
    // shared source. The complete compiled ownership resolver must win.
    const catalog = testCatalog(definitions, definitions[1])
    const resolve = createCurrentRegionGuildResolver(catalog)
    const identities = [
      { regionId: 900, unionId: sixDigitHome },
      { regionId: 900, unionId: sevenDigitHome },
    ]

    expect(resolve(900, sixDigitHome)?.minSid).toBe(1)
    expect(resolve(900, sevenDigitHome)?.minSid).toBe(2)
    expect(buildRankingMountainRangeFilter(identities, mountains, { minSid: 1, maxSid: 1 }, resolve))
      .toEqual({ mode: 'include', keys: [`900:${sixDigitHome}`] })
    expect(buildRankingMountainRangeFilter(identities, mountains, { minSid: 2, maxSid: 2 }, resolve))
      .toEqual({ mode: 'include', keys: [`900:${sevenDigitHome}`] })
  })

  it('intersects mountain ranges with selected tags, untagged choices, and hidden unions', () => {
    const tags = new Map([['A', ['900:inside', '900:hidden']], ['B', ['900:outside']]])
    const taggedKeys = ['900:inside', '900:hidden', '900:outside']
    const hidden = new Set(['900:hidden'])
    const range = { mode: 'include' as const, keys: ['900:inside', '900:hidden', '900:untagged'] }
    const selectedTag = buildRankingAllianceFilter(['A'], tags, taggedKeys, hidden)
    expect(intersectRankingAllianceFilters(selectedTag, range)).toEqual({ mode: 'include', keys: ['900:inside'] })

    const selectedTagAndNone = buildRankingAllianceFilter(['none', 'A'], tags, taggedKeys, hidden)
    expect(intersectRankingAllianceFilters(selectedTagAndNone, range)).toEqual({
      mode: 'include', keys: ['900:inside', '900:untagged'],
    })
  })

  it('filters all five boards before ranking and limit, so a lower in-range row can win limit 1', () => {
    const dbPath = rankingFixture()
    const identities = queryRankingAllianceIdentities(dbPath)
    expect(identities).toHaveLength(3)
    const inside = definition(200, 2, 3, 3120141, 3120141, { unionIds: ['31201411234'] })
    const outside = definition(201, 1, 1, 3120148, 3120148, { unionIds: ['31201481111'] })
    const other = definition(202, 4, 4, 3120151, 3120151, { unionIds: ['31201511234'] })
    const resolve = createCurrentRegionGuildResolver(testCatalog([inside, outside, other], outside))
    const rangeFilter = buildRankingMountainRangeFilter(
      identities,
      mountains,
      { minSid: 3, maxSid: 3 },
      resolve,
    )!

    for (const board of [
      'alliance_power', 'alliance_avg_bonus', 'alliance_avg_level', 'leader_power', 'leader_bonus',
    ] as const) {
      const globalTop = queryLocalRankings(dbPath, { board, limit: 1 })
      const filtered = queryLocalRankings(dbPath, { board, limit: 1, allianceFilter: rangeFilter })
      expect(globalTop[0]?.unionId).toBe('31201481111')
      expect(filtered).toHaveLength(1)
      expect(filtered[0]?.unionId).toBe('31201411234')
    }
  })

  it('caches identity projections by database/WAL version and clears them with the ranking connections', () => {
    const dbPath = rankingFixture()
    const initial = queryRankingAllianceIdentities(dbPath)
    expect(queryRankingAllianceIdentities(dbPath)).toBe(initial)

    const writer = new DatabaseSync(dbPath)
    writer.prepare(`insert into union_power_history values (?, ?, ?, ?, ?, ?, ?)`).run(
      900, '31201611234', '新增身份', '1', 0, '', '2026-10-02',
    )
    writer.close()

    const updated = queryRankingAllianceIdentities(dbPath)
    expect(updated).not.toBe(initial)
    expect(updated).toContainEqual({ regionId: 900, unionId: '31201611234' })
    closeLocalRankingConnections()
    expect(queryRankingAllianceIdentities(dbPath)).not.toBe(updated)
  })
})
