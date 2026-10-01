import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  CurrentRegionDefinition,
  ReferenceUnionIndex,
  RegionMemberEvidenceRow,
  RegionMergeState,
  RegionRow,
} from '../src/localData/types.ts'
import { buildCurrentExportRegionSources } from '../src/localData/exportManifest.ts'
import { resolveExportRegions } from '../src/localData/exportScope.ts'
import {
  currentRegionForGuild,
} from './regionMergeProjection.ts'
import {
  readRegionMergeState,
  refreshCurrentRegionCatalog,
} from './regionMergeCatalog.ts'
import { inferCurrentRegionCatalog } from './regionMergeInference.ts'

const UNION_A = '31201379940'
const UNION_C = '31201389941'
const UNION_B = '31201419942'
const ACTIVE_AT = '2026-10-01T00:00:00.000Z'

const mountainReference: Pick<ReferenceUnionIndex, 'mountains'> = {
  mountains: [
    { sid: 1007, name: '归隐山', bid: 3120121, eid: 3120140 },
    { sid: 1008, name: '飞羽山', bid: 3120141, eid: 3120160 },
  ],
}

const legacyDisplayRegion: RegionRow = {
  id: 2252,
  name: '飞羽山11服',
  display_name: '飞羽山11服',
  sort_order: 2252,
  bid: 3120151,
  eid: 3120151,
  min_sid: 1008,
  max_sid: 1008,
  size: 1,
  band_label: '不合区',
}

const range = (first: number, last: number) => (
  Array.from({ length: last - first + 1 }, (_, index) => first + index)
)

function memberRows(
  unionId: string,
  serverIds: number[],
  regionId = 900,
  lastSeenAt = ACTIVE_AT,
): RegionMemberEvidenceRow[] {
  return serverIds.map((serverId) => ({
    regionId,
    unionId,
    serverId,
    lastSeenAt,
  }))
}

function missingRegionMembers(): RegionMemberEvidenceRow[] {
  return [
    ...memberRows(UNION_A, range(3120137, 3120140)),
    ...memberRows(UNION_C, range(3120137, 3120140)),
    ...memberRows(UNION_B, range(3120141, 3120144)),
  ]
}

function topUnion(unionId: string, name: string) {
  return {
    unionId,
    union_name: name,
    union_fight_raw: '100',
    amount: 4,
    queried_at: ACTIVE_AT,
  }
}

function realSources() {
  return [{
    regionId: 900,
    regionName: '900历史来源',
    output: {
      createdAt: ACTIVE_AT,
      topUnions: [
        topUnion(UNION_A, '甲盟'),
        topUnion(UNION_C, '丙盟'),
        topUnion(UNION_B, '乙盟'),
      ],
    },
  }]
}

function idsForRegionSources(sources: Array<{ output?: { topUnions?: Array<{ unionId?: unknown }> } }>) {
  return sources.flatMap((source) => (
    source.output?.topUnions?.map((union) => String(union.unionId ?? '').trim()) || []
  ))
}

const tempDirectories: string[] = []

async function tempPaths(prefix: string) {
  const directory = await mkdtemp(path.join(os.tmpdir(), `xddq-${prefix}-`))
  tempDirectories.push(directory)
  return {
    directory,
    dbPath: path.join(directory, 'history.sqlite'),
    statePath: path.join(directory, 'region-merge-state.json'),
  }
}

function createEvidenceDatabase(
  dbPath: string,
  rows: Array<{
    regionId: number
    unionId: string
    serverId: number
    departedAt?: string | null
  }>,
) {
  const db = new DatabaseSync(dbPath)
  db.exec([
    'create table member_union_status (',
    'region_id integer not null,',
    'union_id text not null,',
    'server_id integer,',
    'last_seen_at text,',
    'departed_at text',
    ')',
  ].join(' '))
  const insert = db.prepare(
    'insert into member_union_status(region_id, union_id, server_id, last_seen_at, departed_at) values (?, ?, ?, ?, ?)',
  )
  for (const row of rows) {
    insert.run(row.regionId, row.unionId, row.serverId, ACTIVE_AT, row.departedAt ?? null)
  }
  db.close()
}

async function refreshMissingCatalog(
  dbPath: string,
  statePath: string,
  members?: RegionMemberEvidenceRow[],
) {
  return refreshCurrentRegionCatalog({
    sourceRegions: [legacyDisplayRegion],
    dbPath,
    statePath,
    observedAt: ACTIVE_AT,
    mountainReference,
    ...(members ? { members } : {}),
  })
}

function expectFourRegion(
  definition: CurrentRegionDefinition | null,
  bid: number,
  eid: number,
) {
  expect(definition).not.toBeNull()
  expect(definition).toMatchObject({ bid, eid, size: 4, bandLabel: '4合区' })
}

describe('cross catalog business rules', () => {
  afterEach(async () => {
    while (tempDirectories.length) {
      await rm(tempDirectories.pop()!, { recursive: true, force: true })
    }
  })

  it('builds two standard four-server groups from a missing 900 source and registers A/C together', async () => {
    const { dbPath, statePath } = await tempPaths('missing-900')
    const catalog = await refreshMissingCatalog(dbPath, statePath, missingRegionMembers())
    const groupA = currentRegionForGuild(catalog, 900, UNION_A)
    const groupC = currentRegionForGuild(catalog, 900, UNION_C)
    const groupB = currentRegionForGuild(catalog, 900, UNION_B)

    expectFourRegion(groupA, 3120137, 3120140)
    expectFourRegion(groupB, 3120141, 3120144)
    expect(groupA?.id).toBe(groupC?.id)
    expect(groupA?.id).not.toBe(groupB?.id)
    expect(groupA?.unionIds).toEqual(expect.arrayContaining([UNION_A, UNION_C]))
    expect(groupB?.unionIds).toEqual([UNION_B])
    expect(catalog.currentByUnionId?.get(UNION_A)?.id).toBe(groupA?.id)
    expect(catalog.currentByUnionId?.get(UNION_C)?.id).toBe(groupA?.id)
    expect(catalog.currentByUnionId?.get(UNION_B)?.id).toBe(groupB?.id)

    // The pre-existing display row is retained; 900 is not converted into
    // one 32-server card and the two real groups remain separately addressable.
    expect(catalog.regions.find((region) => region.id === legacyDisplayRegion.id)).toMatchObject({
      id: legacyDisplayRegion.id,
      sourceRegionIds: [legacyDisplayRegion.id],
      size: 1,
      bid: legacyDisplayRegion.bid,
      eid: legacyDisplayRegion.eid,
    })
    expect(catalog.regions.filter((region) => region.sourceRegionIds.includes(900))).toHaveLength(2)
  })

  it('deduplicates repeated source entries without merging distinct 900 groups', async () => {
    const { dbPath, statePath } = await tempPaths('dedupe-900')
    const duplicateMembers = [
      ...missingRegionMembers(),
      ...missingRegionMembers(),
    ]
    const catalog = await refreshMissingCatalog(dbPath, statePath, duplicateMembers)
    const groupA = currentRegionForGuild(catalog, 900, UNION_A)
    const groupC = currentRegionForGuild(catalog, 900, UNION_C)
    const groupB = currentRegionForGuild(catalog, 900, UNION_B)

    expect(groupA?.id).toBe(groupC?.id)
    expect(groupA?.id).not.toBe(groupB?.id)
    expect(catalog.regions.filter((region) => region.sourceRegionIds.includes(900))).toHaveLength(2)
    expect(catalog.regions.flatMap((region) => region.unionIds || [])).toEqual(expect.arrayContaining([
      UNION_A,
      UNION_C,
      UNION_B,
    ]))
  })

  it('projects current export sources by the canonical group and rejects next when its adjacent group is absent', async () => {
    const { dbPath, statePath } = await tempPaths('export-groups')
    const catalog = await refreshMissingCatalog(dbPath, statePath, missingRegionMembers())
    const groupA = currentRegionForGuild(catalog, 900, UNION_A)
    const groupB = currentRegionForGuild(catalog, 900, UNION_B)
    if (!groupA || !groupB) throw new Error('expected canonical groups')

    const currentA = resolveExportRegions('current', groupA.id, catalog.regions)
    expect(currentA.map((region) => region.id)).toEqual([groupA.id])
    const currentB = resolveExportRegions('current', groupB.id, catalog.regions)
    expect(currentB.map((region) => region.id)).toEqual([groupB.id])

    const exportedA = buildCurrentExportRegionSources(currentA, realSources())
    const exportedB = buildCurrentExportRegionSources(currentB, realSources())
    expect(idsForRegionSources(exportedA)).toEqual(expect.arrayContaining([UNION_A, UNION_C]))
    expect(idsForRegionSources(exportedA)).not.toContain(UNION_B)
    expect(idsForRegionSources(exportedB)).toEqual([UNION_B])

    expect(resolveExportRegions('next', groupA.id, catalog.regions).map((region) => region.id))
      .toEqual(expect.arrayContaining([groupA.id, groupB.id]))
    expect(() => resolveExportRegions('next', groupA.id, [groupA]))
      .toThrow()
  })

  it('keeps the standard definitions after persisted refresh when current member rows are cleared', async () => {
    const { dbPath, statePath } = await tempPaths('persist-900')
    createEvidenceDatabase(dbPath, [
      ...range(3120137, 3120140).map((serverId) => ({ regionId: 900, unionId: UNION_A, serverId })),
      ...range(3120141, 3120144).map((serverId) => ({ regionId: 900, unionId: UNION_B, serverId })),
      // This row must be ignored by queryCurrentRegionMemberEvidence.
      { regionId: 900, unionId: UNION_A, serverId: 3120150, departedAt: '2026-09-30T00:00:00Z' },
    ])

    const first = await refreshMissingCatalog(dbPath, statePath)
    expectFourRegion(currentRegionForGuild(first, 900, UNION_A), 3120137, 3120140)
    expectFourRegion(currentRegionForGuild(first, 900, UNION_B), 3120141, 3120144)
    const persisted = await readRegionMergeState(statePath)
    expect(persisted.version).toBeGreaterThan(0)
    expect((await readFile(statePath, 'utf8')).length).toBeGreaterThan(0)

    const clear = new DatabaseSync(dbPath)
    clear.exec('delete from member_union_status')
    clear.close()

    const afterClear = await refreshMissingCatalog(dbPath, statePath)
    expectFourRegion(currentRegionForGuild(afterClear, 900, UNION_A), 3120137, 3120140)
    expectFourRegion(currentRegionForGuild(afterClear, 900, UNION_B), 3120141, 3120144)
  })

  it.each([
    [4, 2],
    [8, 5],
    [16, 9],
    [32, 17],
  ] as const)('propagates a later %i tier as an earlier >= tier without using numeric ids', (tier, observedCount) => {
    const sourceRegions = Array.from({ length: tier }, (_, index): RegionRow => ({
      id: 900 - index * 7,
      name: `山${index + 1}服`,
      display_name: `山${index + 1}服`,
      sort_order: index + 1,
      size: 1,
      band_label: '不合区',
    }))
    const later = sourceRegions.at(-1)!
    const result = inferCurrentRegionCatalog({
      sourceRegions,
      members: memberRows('3100010001', range(310001, 310000 + observedCount), later.id),
      previousState: { version: 2, updatedAt: '', regions: {} } as RegionMergeState,
      observedAt: ACTIVE_AT,
    })

    expect(result.currentBySourceId.get(sourceRegions[0].id)?.size).toBe(tier)
    expect(result.currentBySourceId.get(later.id)?.size).toBe(tier)
    expect(result.currentBySourceId.get(sourceRegions[0].id)?.size)
      .toBeGreaterThanOrEqual(result.currentBySourceId.get(later.id)?.size || 0)
  })

  it('corrects an explicitly wrong persisted 900-wide 32 tier while retaining a trusted 32 tier', async () => {
    const wrong = await tempPaths('correct-wrong-32')
    const wrongState = {
      version: 2,
      updatedAt: '2026-09-30T00:00:00Z',
      regions: {
        '900': {
          minimumSize: 32,
          unionId: UNION_A,
          homeServerId: 3120137,
          observedServerCount: 20,
          observedAt: '2026-09-30T00:00:00Z',
          correctionRequired: true,
        },
      },
    }
    await writeFile(wrong.statePath, JSON.stringify(wrongState), 'utf8')
    const corrected = await refreshMissingCatalog(wrong.dbPath, wrong.statePath, missingRegionMembers())
    expectFourRegion(currentRegionForGuild(corrected, 900, UNION_A), 3120137, 3120140)
    expect(corrected.regions.filter((region) => region.size === 32 && region.sourceRegionIds.includes(900)))
      .toHaveLength(0)

    const trusted = await tempPaths('retain-trusted-32')
    const trustedRegion: RegionRow = {
      id: 700,
      name: '归隐1-归隐32',
      display_name: '归隐1-归隐32',
      sort_order: 1,
      bid: 3120001,
      eid: 3120032,
      size: 32,
      band_label: '32合区',
    }
    const trustedState: RegionMergeState = {
      version: 2,
      updatedAt: '2026-09-30T00:00:00Z',
      regions: {
        '700': {
          minimumSize: 32,
          unionId: '31200010001',
          homeServerId: 3120001,
          observedServerCount: 20,
          observedAt: '2026-09-30T00:00:00Z',
        },
      },
    }
    await writeFile(trusted.statePath, JSON.stringify(trustedState), 'utf8')
    const retained = await refreshCurrentRegionCatalog({
      sourceRegions: [trustedRegion],
      dbPath: trusted.dbPath,
      statePath: trusted.statePath,
      observedAt: ACTIVE_AT,
      members: memberRows('31200010001', [3120001]),
    })
    expect(retained.regions).toEqual([expect.objectContaining({ id: 700, size: 32, bandLabel: '32合区' })])
  })
})
