import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import type { RegionMergeState, RegionRow } from '../src/localData/types.ts'
import { REGION_MERGE_STATE_VERSION } from '../src/localData/types.ts'
import { TtlCache } from './ttlCache.ts'
import {
  queryCurrentRegionMemberEvidence,
  readRegionMergeState,
  refreshCurrentRegionCatalog,
  regionMemberEvidenceVersion,
  saveRegionMergeStateAtomic,
} from './regionMergeCatalog.ts'

const roots: string[] = []

async function temporaryRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'region-merge-catalog-'))
  roots.push(root)
  return root
}

function createHistoryDatabase(file: string) {
  const db = new DatabaseSync(file)
  db.exec([
    'create table member_union_status (',
    'region_id integer not null,',
    'union_id text not null,',
    'player_id text not null,',
    'server_id integer,',
    'player_name text,',
    'union_name text,',
    'last_power text,',
    'realm_id integer,',
    'position text,',
    'rate text,',
    'first_seen_at text,',
    'last_seen_at text,',
    'departed_at text',
    ')',
  ].join(' '))
  return db
}

function sourceRegion(): RegionRow {
  return {
    id: 10,
    name: '测试山1-测试山16',
    display_name: '测试山1-测试山16',
    sort_order: 1,
    size: 16,
    band_label: '16合区',
    bid: 310001,
    eid: 310016,
  }
}

function stateWithTier(tier: 4 | 8 | 16 | 32): RegionMergeState {
  return {
    version: 2,
    updatedAt: '2026-09-18T00:00:00.000Z',
    regions: {
      '10': {
        minimumSize: tier,
        unionId: '3100010001',
        homeServerId: 310001,
        observedServerCount: tier === 32 ? 20 : tier,
        observedAt: '2026-09-18T00:00:00.000Z',
      },
    },
  }
}

function legacyStateWithTier(tier: 4 | 8 | 16 | 32) {
  const { version: _version, ...state } = stateWithTier(tier)
  return { ...state, version: 1 }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

describe('region merge catalog persistence', () => {
  it('does not replace corrected state or leave a temporary file when the pre-rename guard fails', async () => {
    const root = await temporaryRoot()
    const file = path.join(root, 'state.json')
    const previous = stateWithTier(8)
    await saveRegionMergeStateAtomic(file, previous)
    const before = await fs.readFile(file, 'utf8')
    const stat = await fs.stat(file, { bigint: true })
    expect(await saveRegionMergeStateAtomic(file, stateWithTier(4), async () => false)).toBe(false)
    expect(await fs.readFile(file, 'utf8')).toBe(before)
    expect((await fs.stat(file, { bigint: true })).mtimeNs).toBe(stat.mtimeNs)
    expect(await fs.readdir(root)).toEqual(['state.json'])
  })
  it('does not rewrite equivalent nested evidence or invalidate its versioned cache', async () => {
    const root = await temporaryRoot()
    const input = {
      sourceRegions: [],
      dbPath: path.join(root, 'missing.sqlite3'),
      statePath: path.join(root, 'state.json'),
      // Source order intentionally differs from lexical union order. The
      // inferred identity set is equivalent to the sorted persisted set.
      members: [
        { regionId: 900, unionId: '31201389941' },
        { regionId: 901, unionId: '31201379940' },
      ].flatMap((guild) => Array.from({ length: 4 }, (_, index) => ({
        ...guild,
        serverId: 3120137 + index,
        lastSeenAt: '2026-10-01T00:00:00Z',
      }))),
      mountainReference: {
        mountains: [{ sid: 1007, name: '归隐山', bid: 3120121, eid: 3120140 }],
      },
      observedAt: '2026-10-01T01:00:00Z',
    }
    const seeded = await refreshCurrentRegionCatalog(input)
    const persisted = await readRegionMergeState(input.statePath)
    expect(Object.values(seeded.state.observedRegions || {})[0].boundaryEvidence).toBe('member_span')
    // Inference and the persistence normalizer may construct identity sets
    // in different orders. Equivalent evidence must not rewrite the file.
    await fs.utimes(input.statePath, new Date('2026-09-01T00:00:00Z'), new Date('2026-09-01T00:00:00Z'))
    const before = await fs.readFile(input.statePath, 'utf8')
    const beforeStat = await fs.stat(input.statePath, { bigint: true })
    const cache = new TtlCache<typeof seeded>(60_000)
    let loads = 0
    const load = async () => {
      const stat = await fs.stat(input.statePath, { bigint: true })
      return cache.getOrLoad('catalog', String(stat.mtimeNs), () => {
        loads += 1
        return refreshCurrentRegionCatalog({ ...input, observedAt: '2026-10-01T02:00:00Z' })
      })
    }
    expect((await load()).state).toEqual(persisted)
    expect((await load()).regions).toEqual(seeded.regions)
    expect(loads).toBe(1)
    expect(await fs.readFile(input.statePath, 'utf8')).toBe(before)
    const afterStat = await fs.stat(input.statePath, { bigint: true })
    expect(afterStat.mtimeNs).toBe(beforeStat.mtimeNs)
    expect(afterStat.ino).toBe(beforeStat.ino)

    // A real collection timestamp change remains meaningful evidence even
    // when the inferred four-server size and identity do not change.
    const updated = await refreshCurrentRegionCatalog({
      ...input,
      members: input.members.map((row) => ({ ...row, lastSeenAt: '2026-10-01T03:00:00Z' })),
      observedAt: '2026-10-01T04:00:00Z',
    })
    expect(updated.state.updatedAt).toBe('2026-10-01T04:00:00Z')
    expect(Object.values(updated.state.observedRegions || {})[0].observations[0].observedAt)
      .toBe('2026-10-01T03:00:00Z')
    const updatedPersisted = await readRegionMergeState(input.statePath)
    expect(updatedPersisted.updatedAt).toBe(updated.state.updatedAt)
    const updatedRange = Object.values(updatedPersisted.observedRegions || {})[0]
    expect(updatedRange).toMatchObject({ size: 4, unionIds: ['31201379940', '31201389941'] })
    expect(updatedRange.observations).toEqual(Object.values(updated.state.observedRegions || {})[0].observations)
    expect(updated.regions).toEqual(seeded.regions)
    expect(await fs.readFile(input.statePath, 'utf8')).not.toBe(before)
  })

  it('queries only current members and returns no player identity fields', async () => {
    const root = await temporaryRoot()
    const dbPath = path.join(root, 'history.sqlite3')
    const db = createHistoryDatabase(dbPath)
    const insert = db.prepare('insert into member_union_status values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    insert.run(10, '3100010001', 'player-current', 310001, '当前成员', '测试盟', '1', 1, '1', '', '', '2026-09-19T01:00:00Z', null)
    insert.run(10, '3100010001', 'player-departed', 310002, '离开成员', '测试盟', '1', 1, '1', '', '', '2026-09-18T01:00:00Z', '2026-09-19T00:00:00Z')
    insert.run(10, '3100010001', 'player-null-server', null, '未知成员', '测试盟', '1', 1, '1', '', '', '2026-09-19T01:00:00Z', null)
    db.close()

    const rows = queryCurrentRegionMemberEvidence(dbPath)

    expect(rows).toEqual([{
      regionId: 10,
      unionId: '3100010001',
      serverId: 310001,
      lastSeenAt: '2026-09-19T01:00:00Z',
    }])
    expect(JSON.stringify(rows)).not.toContain('player-current')
    expect(JSON.stringify(rows)).not.toContain('当前成员')
  })

  it('returns no evidence when the database or table is absent', async () => {
    const root = await temporaryRoot()
    const missing = path.join(root, 'missing.sqlite3')
    expect(queryCurrentRegionMemberEvidence(missing)).toEqual([])

    const empty = path.join(root, 'empty.sqlite3')
    new DatabaseSync(empty).close()
    expect(queryCurrentRegionMemberEvidence(empty)).toEqual([])
  })

  it('changes the evidence version when the database file changes', async () => {
    const root = await temporaryRoot()
    const dbPath = path.join(root, 'history.sqlite3')
    const db = createHistoryDatabase(dbPath)
    db.close()
    const before = regionMemberEvidenceVersion(dbPath)
    await fs.appendFile(dbPath, 'x')
    const after = regionMemberEvidenceVersion(dbPath)
    expect(after).not.toBe(before)
  })

  it('returns an empty version-2 state when the file is missing', async () => {
    const root = await temporaryRoot()
    expect(await readRegionMergeState(path.join(root, 'missing.json'))).toEqual({
      version: 2,
      updatedAt: '',
      regions: {},
    })
  })

  it('ignores a legacy version-1 state and exposes an empty version-2 state', async () => {
    const root = await temporaryRoot()
    const statePath = path.join(root, 'legacy.json')
    await fs.writeFile(statePath, JSON.stringify(legacyStateWithTier(32)), 'utf8')

    expect(await readRegionMergeState(statePath)).toEqual({
      version: 2,
      updatedAt: '',
      regions: {},
    })
  })

  it('rebuilds a valid legacy version-1 state as version 2 during refresh', async () => {
    const root = await temporaryRoot()
    const dbPath = path.join(root, 'history.sqlite3')
    const statePath = path.join(root, 'state.json')
    const db = createHistoryDatabase(dbPath)
    const insert = db.prepare("insert into member_union_status values (10, '3100010001', ?, ?, '', '', '', 0, '', '', '', ?, null)")
    for (let serverId = 310001; serverId <= 310009; serverId += 1) {
      insert.run('player-' + serverId, serverId, '2026-09-29T03:00:00.000Z')
    }
    db.close()
    await fs.writeFile(statePath, JSON.stringify(legacyStateWithTier(32)), 'utf8')

    const catalog = await refreshCurrentRegionCatalog({
      sourceRegions: [sourceRegion()],
      dbPath,
      statePath,
      observedAt: '2026-09-29T03:30:00.000Z',
    })

    expect(catalog.state).toMatchObject({
      version: 2,
      updatedAt: '2026-09-29T03:30:00.000Z',
      regions: {
        '10': {
          minimumSize: 16,
          observedServerCount: 9,
        },
      },
    })
    expect(JSON.parse(await fs.readFile(statePath, 'utf8'))).toEqual(catalog.state)
  })

  it('round trips a valid state through an atomic write', async () => {
    const root = await temporaryRoot()
    const statePath = path.join(root, 'nested', 'state.json')
    const state = stateWithTier(32)

    await saveRegionMergeStateAtomic(statePath, state)

    expect(await readRegionMergeState(statePath)).toEqual(state)
    expect((await fs.readdir(path.dirname(statePath))).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('ignores an invalid state without overwriting the corrupt file', async () => {
    const root = await temporaryRoot()
    const statePath = path.join(root, 'state.json')
    const corrupt = '{"version":999,"token":"must-stay-untouched"}'
    await fs.writeFile(statePath, corrupt, 'utf8')

    expect(await readRegionMergeState(statePath)).toEqual({
      version: 2,
      updatedAt: '',
      regions: {},
    })
    expect(await fs.readFile(statePath, 'utf8')).toBe(corrupt)
  })

  it('persists newly observed upward evidence', async () => {
    const root = await temporaryRoot()
    const dbPath = path.join(root, 'history.sqlite3')
    const statePath = path.join(root, 'state.json')
    const db = createHistoryDatabase(dbPath)
    const insert = db.prepare("insert into member_union_status values (10, '3100010001', ?, ?, '', '', '', 0, '', '', '', ?, null)")
    for (let serverId = 310001; serverId <= 310020; serverId += 1) {
      insert.run('player-' + serverId, serverId, '2026-09-19T01:00:00Z')
    }
    db.close()

    const catalog = await refreshCurrentRegionCatalog({
      sourceRegions: [sourceRegion()],
      dbPath,
      statePath,
      observedAt: '2026-09-19T02:00:00.000Z',
    })

    expect(catalog.state.regions['10'].minimumSize).toBe(32)
    expect(catalog.currentBySourceId.get(10)?.size).toBe(16)
    expect((await readRegionMergeState(statePath)).regions['10'].minimumSize).toBe(32)
  })

  it('preserves stronger persisted evidence when current evidence is weaker', async () => {
    const root = await temporaryRoot()
    const dbPath = path.join(root, 'history.sqlite3')
    const statePath = path.join(root, 'state.json')
    const db = createHistoryDatabase(dbPath)
    const insert = db.prepare("insert into member_union_status values (10, '3100010001', ?, ?, '', '', '', 0, '', '', '', ?, null)")
    for (let serverId = 310001; serverId <= 310009; serverId += 1) {
      insert.run('player-' + serverId, serverId, '2026-09-19T01:00:00Z')
    }
    db.close()
    const previous = stateWithTier(32)
    await saveRegionMergeStateAtomic(statePath, previous)

    const catalog = await refreshCurrentRegionCatalog({
      sourceRegions: [sourceRegion()],
      dbPath,
      statePath,
      observedAt: '2026-09-19T02:00:00.000Z',
    })

    expect(catalog.state).toEqual(previous)
    expect(await readRegionMergeState(statePath)).toEqual(previous)
  })

  it('prunes routing-only evidence once the display catalog no longer contains that region', async () => {
    const root = await temporaryRoot()
    const dbPath = path.join(root, 'history.sqlite3')
    const statePath = path.join(root, 'state.json')
    createHistoryDatabase(dbPath).close()
    const previous: RegionMergeState = {
      ...stateWithTier(16),
      regions: {
        ...stateWithTier(16).regions,
        '900': {
          minimumSize: 32,
          unionId: '31201379940',
          homeServerId: 3120137,
          observedServerCount: 20,
          observedAt: '2026-09-29T03:00:00.000Z',
        },
      },
    }
    await saveRegionMergeStateAtomic(statePath, previous)

    const catalog = await refreshCurrentRegionCatalog({
      sourceRegions: [sourceRegion()],
      dbPath,
      statePath,
      observedAt: '2026-09-30T03:30:00.000Z',
    })

    expect(catalog.state.regions['10']).toEqual(previous.regions['10'])
    expect(catalog.state.regions['900']).toBeUndefined()
    expect((await readRegionMergeState(statePath)).regions['900']).toBeUndefined()
  })

  it('deduplicates concurrent refreshes for the same state path', async () => {
    const root = await temporaryRoot()
    const dbPath = path.join(root, 'history.sqlite3')
    const statePath = path.join(root, 'state.json')
    const db = createHistoryDatabase(dbPath)
    db.close()

    const first = refreshCurrentRegionCatalog({
      sourceRegions: [sourceRegion()],
      dbPath,
      statePath,
      observedAt: '2026-09-19T02:00:00.000Z',
    })
    const second = refreshCurrentRegionCatalog({
      sourceRegions: [sourceRegion()],
      dbPath,
      statePath,
      observedAt: '2026-09-19T02:00:00.000Z',
    })

    expect(second).toBe(first)
    await expect(first).resolves.toMatchObject({ state: { version: 2 } })
  })

  it('persists missing observed ranges and reloads them without member rows', async () => {
    const root = await temporaryRoot()
    const statePath = path.join(root, 'state.json')
    const mountainReference = {
      mountains: [
        { sid: 1007, name: '归隐山', bid: 3120121, eid: 3120140 },
        { sid: 1008, name: '飞羽山', bid: 3120141, eid: 3120160 },
      ],
    }
    const members = [
      ...Array.from({ length: 4 }, (_, index) => ({
        regionId: 900,
        unionId: '31201379940',
        serverId: 3120137 + index,
        lastSeenAt: '2026-10-01T00:00:00Z',
      })),
      ...Array.from({ length: 4 }, (_, index) => ({
        regionId: 900,
        unionId: '31201419941',
        serverId: 3120141 + index,
        lastSeenAt: '2026-10-01T00:00:00Z',
      })),
    ]
    const first = await refreshCurrentRegionCatalog({
      // Source 900 is intentionally absent from the display catalog: this
      // test exercises the observed-only supplement path, not a maintained
      // display row that must remain a trusted 32 definition.
      sourceRegions: [],
      dbPath: path.join(root, 'missing.sqlite3'),
      statePath,
      members,
      mountainReference,
      observedAt: '2026-10-01T01:00:00Z',
    })

    expect(first.regions.map((region) => [region.bid, region.eid, region.size])).toEqual([
      [3120137, 3120140, 4],
      [3120141, 3120144, 4],
    ])
    expect(first.currentBySourceId.has(900)).toBe(false)
    expect(first.currentByUnionId?.get('31201379940')?.bid).toBe(3120137)
    expect(first.currentByUnionId?.get('31201419941')?.bid).toBe(3120141)
    expect(JSON.parse(await fs.readFile(statePath, 'utf8')).observedRegions).toBeTruthy()

    const second = await refreshCurrentRegionCatalog({
      sourceRegions: [],
      dbPath: path.join(root, 'missing.sqlite3'),
      statePath,
      members: [],
      mountainReference,
      observedAt: '2026-10-02T01:00:00Z',
    })
    expect(second.regions.map((region) => [region.bid, region.eid, region.size])).toEqual([
      [3120137, 3120140, 4],
      [3120141, 3120144, 4],
    ])
    expect(second.currentBySourceId.has(900)).toBe(false)
  })

  it('revokes an inconsistent legacy 32 marker instead of letting it lock the observed four-range', async () => {
    const root = await temporaryRoot()
    const statePath = path.join(root, 'state.json')
    const source: RegionRow = {
      id: 900,
      name: '维护窗口',
      display_name: '归隐山1-飞羽山20',
      sort_order: 1,
      size: 32,
      band_label: '32合区',
      bid: 3120129,
      eid: 3120160,
    }
    await fs.writeFile(statePath, JSON.stringify({
      version: 2,
      updatedAt: '2026-09-30T00:00:00Z',
      regions: {
        '900': {
          minimumSize: 32,
          unionId: '31201379940',
          homeServerId: 3120137,
          observedServerCount: 4,
          observedAt: '2026-09-30T00:00:00Z',
        },
      },
    }), 'utf8')
    const catalog = await refreshCurrentRegionCatalog({
      sourceRegions: [source],
      dbPath: path.join(root, 'missing.sqlite3'),
      statePath,
      members: Array.from({ length: 4 }, (_, index) => ({
        regionId: 900,
        unionId: '31201379940',
        serverId: 3120137 + index,
        lastSeenAt: '2026-10-01T00:00:00Z',
      })),
      mountainReference: {
        mountains: [
          { sid: 1007, name: '归隐山', bid: 3120121, eid: 3120140 },
          { sid: 1008, name: '飞羽山', bid: 3120141, eid: 3120160 },
        ],
      },
      observedAt: '2026-10-01T01:00:00Z',
    })

    expect(catalog.currentByUnionId?.get('31201379940')).toMatchObject({
      bid: 3120137,
      eid: 3120140,
      size: 4,
    })
    expect(catalog.regions.some((region) => region.size === 32 && region.bid === 3120129)).toBe(false)
    expect(catalog.state.invalidatedEvidence?.['900:31201379940']).toMatchObject({
      sourceRegionId: 900,
      unionId: '31201379940',
    })
    expect((await readRegionMergeState(statePath)).invalidatedEvidence?.['900:31201379940']).toBeTruthy()
  })

  it('persists the home server in a supported tier when sampled members omit that server', async () => {
    const root = await temporaryRoot()
    const statePath = path.join(root, 'state.json')
    const mountainReference = { mountains: [{ sid: 1, name: '计数山', bid: 3200001, eid: 3200128 }] }
    const input = {
      sourceRegions: [],
      dbPath: path.join(root, 'missing.sqlite3'),
      statePath,
      mountainReference,
      observedAt: '2026-10-01T00:00:00Z',
    }
    const current = await refreshCurrentRegionCatalog({
      ...input,
      members: [3200004, 3200005, 3200006, 3200010].map((serverId) => ({
        regionId: 900,
        unionId: '32000031234',
        serverId,
        lastSeenAt: input.observedAt,
      })),
    })
    const persisted = await readRegionMergeState(statePath)
    expect(Object.values(persisted.observedRegions || {})).toEqual([
      expect.objectContaining({
        bid: 3200003, eid: 3200010, size: 8,
        observations: [expect.objectContaining({ observedServerCount: 5 })],
      }),
    ])
    // Home plus four sampled servers supports the eight-tier, not an exact
    // continuous eight-server boundary proof.
    expect(Object.values(persisted.observedRegions || {})[0].boundaryEvidence).toBeUndefined()
    const reread = await refreshCurrentRegionCatalog({ ...input, members: [] })
    expect(reread.currentByUnionId?.get('32000031234'))
      .toEqual(current.currentByUnionId?.get('32000031234'))
  })

  it('rejects a persisted member-span range crossing server ID widths', async () => {
    const root = await temporaryRoot()
    const statePath = path.join(root, 'state.json')
    const observed = {
      sequenceKey: 'servers:6:999981',
      bid: 999997,
      eid: 1000000,
      size: 4,
      boundaryEvidence: 'member_span',
      name: 'invalid mixed-width range',
      displayName: 'invalid mixed-width range',
      sortOrder: 1,
      minSid: 1,
      maxSid: 2,
      sourceRegionIds: [900],
      unionIds: ['9999981234'],
      observations: [{
        sourceRegionId: 900,
        unionId: '9999981234',
        homeServerId: 999998,
        observedServerCount: 4,
        observedAt: '2026-10-01T00:00:00Z',
      }],
    }
    const validObserved = {
      ...observed,
      sequenceKey: 'servers:6:999981',
      bid: 999993,
      eid: 999996,
      unionIds: ['9999941234'],
      observations: [{ ...observed.observations[0], homeServerId: 999994, unionId: '9999941234' }],
    }
    await saveRegionMergeStateAtomic(statePath, {
      version: REGION_MERGE_STATE_VERSION,
      updatedAt: '2026-10-01T00:00:00Z',
      regions: {},
      observedRegions: { 'servers:6:999981:999993:999996': {
        ...validObserved,
        size: 4,
        boundaryEvidence: 'member_span',
      } },
    })
    expect(Object.values((await readRegionMergeState(statePath)).observedRegions || {})[0])
      .toMatchObject({ bid: 999993, eid: 999996, boundaryEvidence: 'member_span' })
    await fs.writeFile(statePath, JSON.stringify({
      version: REGION_MERGE_STATE_VERSION,
      updatedAt: '2026-10-01T00:00:00Z',
      regions: {},
      observedRegions: { 'servers:6:999981:999997:1000000': observed },
    }), 'utf8')
    expect((await readRegionMergeState(statePath)).observedRegions).toBeUndefined()
  })

  it('round trips one canonical range with a strong guild and a sparse same-range guild', async () => {
    const root = await temporaryRoot()
    const statePath = path.join(root, 'state.json')
    const mountainReference = {
      mountains: [
        { sid: 1007, name: '归隐山', bid: 3120121, eid: 3120140 },
        { sid: 1008, name: '飞羽山', bid: 3120141, eid: 3120160 },
      ],
    }
    const rows = (unionId: string, count: number) => Array.from({ length: count }, (_, index) => ({
      regionId: 900,
      unionId,
      serverId: 3120137 + index,
      lastSeenAt: '2026-10-01T00:00:00Z',
    }))
    await refreshCurrentRegionCatalog({
      // No current display row for 900: observed ranges are the only legal
      // cards in this fixture.
      sourceRegions: [],
      dbPath: path.join(root, 'missing.sqlite3'),
      statePath,
      members: [...rows('31201379940', 4), ...rows('31201389941', 4)],
      mountainReference,
      observedAt: '2026-10-01T01:00:00Z',
    })
    const upgraded = await refreshCurrentRegionCatalog({
      sourceRegions: [],
      dbPath: path.join(root, 'missing.sqlite3'),
      statePath,
      members: [...rows('31201379940', 8), ...rows('31201389941', 4)],
      mountainReference,
      observedAt: '2026-10-01T02:00:00Z',
    })
    expect(upgraded.currentByUnionId?.get('31201379940')).toMatchObject({
      bid: 3120137,
      eid: 3120144,
      size: 8,
    })
    expect(upgraded.currentByUnionId?.get('31201389941')?.id)
      .toBe(upgraded.currentByUnionId?.get('31201379940')?.id)
    const persisted = await readRegionMergeState(statePath)
    const observed = Object.values(persisted.observedRegions || {})
    expect(observed).toHaveLength(1)
    expect(observed[0].size).toBe(8)
    expect(observed[0].boundaryEvidence).toBe('member_span')
    expect(observed[0].observations.map((row) => row.observedServerCount).sort((a, b) => a - b))
      .toEqual([4, 8])
    const emptyReread = await refreshCurrentRegionCatalog({
      sourceRegions: [],
      dbPath: path.join(root, 'missing.sqlite3'),
      statePath,
      members: [],
      mountainReference,
      observedAt: '2026-10-01T03:00:00Z',
    })
    expect(emptyReread.currentByUnionId?.get('31201379940'))
      .toEqual(upgraded.currentByUnionId?.get('31201379940'))
    expect(Object.values(emptyReread.state.observedRegions || {})[0].boundaryEvidence)
      .toBe('member_span')
    observed[0].boundaryEvidence = 'unknown' as 'member_span'
    await fs.writeFile(statePath, JSON.stringify(persisted), 'utf8')
    expect(Object.values((await readRegionMergeState(statePath)).observedRegions || {})[0].boundaryEvidence)
      .toBeUndefined()
  })
})
