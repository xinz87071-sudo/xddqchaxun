import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  CurrentRegionDefinition,
  FullUnionPoolArtifact,
  ReferenceUnionIndex,
  RegionRow,
} from '../src/localData/types.ts'
import {
  buildFullUnionSnapshots, mergeFullUnionMemberEvidenceResults, mergeFullUnionPoolHistory,
  mergeFullUnionRegions, mergeFullUnionResolvedNames, mergeRegistrationDiscoveryResults,
} from '../src/localData/fullUnionPool.ts'
import { buildOwnedCrossRegions, reprojectFallbackOwnedCrossRegions } from '../src/localData/ownedCrossRegions.ts'
import { closeLocalRankingConnections, queryLatestAlliancePowerRows } from './localRankings.ts'
import { queryCurrentRegionMemberEvidence, refreshCurrentRegionCatalog } from './regionMergeCatalog.ts'
import { currentRegionForGuild } from './regionMergeProjection.ts'
import { buildCrossFallbackPlacements } from './crossFallbackProjection.ts'
import { buildCrossProjection } from './crossProjectionEngine.ts'
import { runCrossProjectionWorker } from './crossProjectionRunner.ts'
import type { CrossProjectionPaths } from './crossProjectionVersion.ts'

const roots: string[] = []
afterEach(async () => {
  closeLocalRankingConnections()
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})
const observedAt = '2026-10-01T00:00:00.000Z'

function withoutExportNumbering(region: CurrentRegionDefinition): CurrentRegionDefinition {
  const clone = { ...region }
  delete clone.exportNumbering
  return clone
}

function normalizedRegionMap<K>(
  map: ReadonlyMap<K, CurrentRegionDefinition> | undefined,
): Map<K, CurrentRegionDefinition> | undefined {
  return map == null
    ? undefined
    : new Map([...map].map(([key, value]) => [key, withoutExportNumbering(value)] as const))
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cross-projection-engine-'))
  roots.push(root)
  const paths = Object.fromEntries(['db', 'regions', 'mountains', 'reference', 'full', 'discoveries', 'state']
    .map((name) => [name, path.join(root, name)])) as unknown as CrossProjectionPaths
  const maintained: RegionRow[] = [
    { id: 700, name: '既有32合', bid: 3120097, eid: 3120128, size: 32, band_label: '32合区' },
    { id: 900, name: '路由来源', bid: 3120129, eid: 3120160 },
  ]
  const reference: ReferenceUnionIndex = {
    mountains: Array.from({ length: 8 }, (_, index) => ({
      sid: 1001 + index, name: `测试山${index + 1}`, bid: 3120001 + index * 20, eid: 3120020 + index * 20,
    })),
    regions: [{ id: 700, label: '既有32合', size: 32, bandLabel: '32合区', min_sid: 1005, max_sid: 1007 }],
  }
  const artifact: FullUnionPoolArtifact = { results: [
    { status: 'success', source_region_id: 700, union_id: '31200971234', server_id: 3120097, alliance_name: '测试既有', member_count: 5, total_power_raw: '1000', queried_at: observedAt },
    { status: 'success', source_region_id: 900, union_id: '31201379940', server_id: 3120137, alliance_name: '测试新增', member_count: 4, total_power_raw: '2000', queried_at: observedAt },
    { status: 'success', source_region_id: 9999, union_id: '31201451234', server_id: 3120145, alliance_name: '测试缺源', member_count: 1, total_power_raw: '3000', queried_at: observedAt },
  ] }
  for (const [file, data] of [[paths.regions, maintained], [paths.mountains, reference], [paths.reference, reference],
    [paths.full, artifact], [paths.discoveries, { unions: [] }]] as const) {
    await fs.writeFile(file, JSON.stringify(data))
  }
  const db = new DatabaseSync(paths.db)
  db.exec(`create table member_union_status (region_id integer,union_id text,server_id integer,last_seen_at text,departed_at text);
    create table union_power_history (region_id integer,union_id text,union_name text,total_power text,
      member_count integer,leader_name text,recorded_at text);`)
  for (let server = 3120137; server <= 3120140; server++) {
    db.prepare('insert into member_union_status values (900,?,?,?,null)').run('31201379940', server, observedAt)
  }
  db.prepare('insert into member_union_status values (900,?,?,?,?)').run('31201379940', 3120149, observedAt, observedAt)
  db.prepare('insert into union_power_history values (900,?,?,?,4,?,?)')
    .run('31201379940', '测试新增', '4000', 'fixture', '2026-10-01T01:00:00Z')
  db.close()
  return { root, paths, maintained, reference, artifact }
}

describe('cross projection engine and real worker', () => {
  it('matches the previous pipeline in full cards, ownership, grouping and ordering without writing state', async () => {
    const f = await fixture()
    const built = await buildCrossProjection(f.paths)
    await expect(fs.stat(f.paths.state)).rejects.toMatchObject({ code: 'ENOENT' })
    const members = queryCurrentRegionMemberEvidence(f.paths.db)
    const legacyCatalog = await refreshCurrentRegionCatalog({
      sourceRegions: mergeFullUnionRegions(f.reference, f.maintained), dbPath: f.paths.db,
      statePath: path.join(f.root, 'baseline-state'), members, mountainReference: f.reference, observedAt,
    })
    const results = mergeFullUnionMemberEvidenceResults(mergeFullUnionResolvedNames(
      mergeRegistrationDiscoveryResults(mergeFullUnionPoolHistory(f.artifact, queryLatestAlliancePowerRows(f.paths.db)), []), [],
    ), members)
    const snapshots = buildFullUnionSnapshots(f.reference, results, f.maintained)
    const rows = buildOwnedCrossRegions(legacyCatalog.regions, snapshots.map((snapshot) => ({
      regionId: snapshot.regionId ?? 0, region: snapshot.region, output: snapshot.output,
    })), f.reference)
    const covered = new Set(legacyCatalog.regions.flatMap((region) => region.sourceRegionIds))
    const rendered = new Set(rows.flatMap((region) => region.alliances.map((guild) => guild.unionId)))
    const targets = snapshots.flatMap((snapshot) => (snapshot.output.topUnions || []).flatMap((guild) => {
      const sourceRegionId = snapshot.regionId ?? 0
      const unionId = String(guild.unionId ?? '').trim()
      if (sourceRegionId <= 0 || !unionId || covered.has(sourceRegionId) || rendered.has(unionId)) return []
      if (currentRegionForGuild(legacyCatalog, sourceRegionId, unionId)) return []
      const serverId = Number(guild.serverId)
      return [{ sourceRegionId, unionId, serverId: Number.isSafeInteger(serverId) ? serverId : null }]
    }))
    const legacyRows = reprojectFallbackOwnedCrossRegions(rows, buildCrossFallbackPlacements({
      targets, members, mountainReference: f.reference,
    }))
    expect(built.snapshot.members).toEqual(members)
    expect(built.snapshot.members).toHaveLength(4)
    // The pipeline remains equivalent for all pre-existing region facts; the
    // new export marker is asserted separately below rather than hiding it in
    // a broad partial matcher.
    expect(built.snapshot.catalog.regions.map(withoutExportNumbering)).toEqual(legacyCatalog.regions)
    expect(normalizedRegionMap(built.snapshot.catalog.currentBySourceId))
      .toEqual(normalizedRegionMap(legacyCatalog.currentBySourceId))
    expect(normalizedRegionMap(built.snapshot.catalog.currentByUnionId))
      .toEqual(normalizedRegionMap(legacyCatalog.currentByUnionId))
    // The worker records its build time; all durable state fields remain
    // equivalent, while the volatile timestamp is intentionally regenerated.
    expect({ ...built.snapshot.catalog.state, updatedAt: legacyCatalog.state.updatedAt })
      .toEqual(legacyCatalog.state)
    expect(built.snapshot.catalog.diagnostics).toEqual(legacyCatalog.diagnostics)

    const numbered = built.snapshot.catalog.regions.find((region) => region.id === 700)
    expect(numbered?.exportNumbering).toEqual({
      sequenceKey: 'reference-cross:700:32', start: 700, end: 700, unitSize: 32,
    })
    expect(numbered).not.toBe(legacyCatalog.regions.find((region) => region.id === 700))
    for (const [sourceId, region] of built.snapshot.catalog.currentBySourceId) {
      expect(built.snapshot.catalog.regions).toContain(region)
      expect(region).not.toBe(legacyCatalog.currentBySourceId.get(sourceId))
    }
    for (const [unionId, region] of built.snapshot.catalog.currentByUnionId || []) {
      expect(built.snapshot.catalog.regions).toContain(region)
      expect(region).not.toBe(legacyCatalog.currentByUnionId?.get(unionId))
    }
    expect(built.snapshot.snapshots).toEqual(snapshots)
    expect(built.snapshot.rows).toEqual(legacyRows)
    expect(built.snapshot.mergeRegions).toEqual(legacyCatalog.regions.map(({ size, minSid, maxSid }) => ({
      size, minSid, maxSid,
    })))
    expect(built.snapshot.mergeRegions?.every((row) => (
      Object.keys(row).sort().join(',') === 'maxSid,minSid,size'
    ))).toBe(true)
    expect(legacyRows.length).toBeGreaterThan(0)
  })

  it('transfers Maps and the same physical cards through the bounded worker', async () => {
    const f = await fixture()
    const expected = await buildCrossProjection(f.paths)
    const built = await runCrossProjectionWorker(f.paths)
    expect(built.snapshot.catalog.currentBySourceId).toBeInstanceOf(Map)
    expect(built.snapshot.rows).toEqual(expected.snapshot.rows)
    expect(built.version).toEqual(expected.version)
    await expect(fs.stat(f.paths.state)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects partial JSON instead of replacing the last good generation', async () => {
    const f = await fixture()
    await fs.writeFile(f.paths.full, '{')
    await expect(runCrossProjectionWorker(f.paths)).rejects.toThrow('cross_projection_build_failed')
  })

  it('propagates malformed database schema rather than publishing empty member evidence', async () => {
    const f = await fixture()
    const db = new DatabaseSync(f.paths.db)
    db.exec('drop table member_union_status; create table member_union_status (invalid_column text)')
    db.close()
    await expect(buildCrossProjection(f.paths)).rejects.toThrow()
  })

  it('supports empty/missing optional collection tables and rejects an already-aborted worker', async () => {
    const f = await fixture()
    const db = new DatabaseSync(f.paths.db)
    db.exec('drop table member_union_status; drop table union_power_history')
    db.close()
    expect((await buildCrossProjection(f.paths)).snapshot.members).toEqual([])
    const abort = new AbortController()
    abort.abort()
    await expect(runCrossProjectionWorker(f.paths, abort.signal)).rejects.toThrow('cross_projection_closed')
  })

  it('terminates an in-flight worker before its aborted result settles', async () => {
    const f = await fixture()
    const abort = new AbortController()
    const running = runCrossProjectionWorker(f.paths, abort.signal)
    abort.abort()
    await expect(running).rejects.toThrow('cross_projection_closed')
    // A second worker can safely reopen the fixture, with no overlapping
    // old build or retained database handle from the aborted generation.
    expect((await runCrossProjectionWorker(f.paths)).snapshot.rows.length).toBeGreaterThan(0)
  })
})
