import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { readStoredCrossProjection, readStoredCrossProjectionSnapshot } from './crossProjectionStore.ts'

// This regression keeps the real application/export route under test while
// deliberately leaving most current source ranges without bid/eid.  The
// numbered source ids are the only topology signal for those cards.  The
// fixture is synthetic and is always created beneath a guarded temp prefix.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const observedAt = '2026-10-03T00:00:00.000Z'

interface SourceDefinition {
  id: number
  size: 4 | 8 | 16 | 32
  bid?: number
  minSid: number
  maxSid: number
}

type SmallTier = 4 | 8

interface FixtureGuild {
  regionId: number
  unionId: string
  name: string
  serverId: number
  memberServerIds: number[]
}

interface CrossCard {
  id: number
  label: string
  size: number
  bandLabel: string
  sourceRegionIds?: number[]
  alliances: Array<{ unionId: string; sourceRegionId: number }>
}

interface CrossResponse {
  rows: CrossCard[]
  mergeRegions: Array<{ size: number | null; minSid: number | null; maxSid: number | null }>
  projection: { builtAt: string; refreshing: boolean; refreshFailed: boolean; persisted: boolean }
}

interface DetailResponse {
  guild: { region_id: number; region_name: string }
  members: Array<{ server_id?: number | null; name?: string }>
  access?: {
    canExportMembers?: boolean
    exportOptions?: Array<{ scope: string; label: string; size?: number | null }>
  }
}

// 1031+1032 are intentionally the already-known 32-range anchor.  1047 is
// absent.  Therefore 1048 must not be compressed into a false 1048+1049
// pair; the next complete pair is 1049+1050.  1051 has a legal source range,
// while 1052 deliberately has no bid/eid to exercise mixed input.
const sourceDefinitions: SourceDefinition[] = [
  { id: 1031, size: 16, bid: 3_110_001, minSid: 1, maxSid: 1 },
  { id: 1032, size: 16, bid: 3_110_017, minSid: 1, maxSid: 2 },
  ...Array.from({ length: 20 }, (_, index): SourceDefinition | null => {
    const id = 1033 + index
    if (id === 1047) return null
    // Keep the physical server phase deterministic even across the missing
    // numbered source row; continuity decisions must not silently renumber it.
    const bid = 3_110_001 + (id - 1031) * 16
    return {
      id,
      size: 16 as const,
      ...(id === 1051 ? { bid } : {}),
      minSid: Math.floor((id - 1031) / 2) + 2,
      maxSid: Math.floor((id - 1031) / 2) + 2,
    }
  }).filter((row): row is SourceDefinition => row != null),
]

// Ground-truth regression for a canonical reference segment whose natural
// origin is 954 (even).  Production also has the real 1024/1025/1026 source
// gap before the legacy fold at 1027/1028; 1110 is absent near the assertion
// pair.  The 1027/1028 and 1031/1032 cards are promoted to null-bound inferred
// 32 cards by the isolated merge state below, but those derived folds are not
// trusted physical anchors.
const groundtruthSourceDefinitions: SourceDefinition[] = Array.from({ length: 158 }, (_, index): SourceDefinition | null => {
  const id = 954 + index
  if ([1024, 1025, 1026, 1110].includes(id)) return null
  return {
    id,
    size: 16 as const,
    minSid: index + 1,
    maxSid: index + 1,
  }
}).filter((row): row is SourceDefinition => row != null)

function groundtruthGuildName(regionId: number): string {
  if (regionId === 1108) return '千星逐光'
  if (regionId === 1109) return '一剑霜寒'
  return `canonical-origin-fixture-${regionId}`
}

function groundtruthGuildFor(definition: SourceDefinition): FixtureGuild {
  const serverId = 3_950_001 + (definition.id - 954) * 16
  return {
    regionId: definition.id,
    unionId: unionIdFor(serverId, definition.id),
    name: groundtruthGuildName(definition.id),
    serverId,
    memberServerIds: [serverId, serverId + 1],
  }
}

function unionIdFor(serverId: number, regionId: number): string {
  return `${serverId}${String(regionId).padStart(4, '0')}`
}

function guildFor(definition: SourceDefinition): FixtureGuild {
  const serverId = definition.bid ?? (3_110_001 + (definition.id - 1031) * 16)
  return {
    regionId: definition.id,
    unionId: unionIdFor(serverId, definition.id),
    name: `编号连续测试盟${definition.id}`,
    serverId,
    memberServerIds: [serverId, serverId + 1],
  }
}

function regionLabel(definition: SourceDefinition): string {
  return `测试山${definition.minSid}-${definition.maxSid}`
}

function sourceRows(definitions: readonly SourceDefinition[]) {
  return definitions.map((definition, index) => ({
    id: definition.id,
    name: regionLabel(definition),
    display_name: regionLabel(definition),
    sort_order: index + 1,
    ...(definition.bid == null
      ? {}
      : { bid: definition.bid, eid: definition.bid + definition.size - 1 }),
    min_sid: definition.minSid,
    max_sid: definition.maxSid,
    size: definition.size,
    band_label: `${definition.size}合区`,
  }))
}

function referenceRegion(definition: SourceDefinition, guild: FixtureGuild) {
  return {
    id: definition.id,
    label: regionLabel(definition),
    size: definition.size,
    bandLabel: `${definition.size}合区`,
    min_sid: definition.minSid,
    max_sid: definition.maxSid,
    alliances: [{ union_id: guild.unionId }],
  }
}

function fullUnionResult(guild: FixtureGuild) {
  return {
    status: 'success',
    union_id: guild.unionId,
    server_id: guild.serverId,
    source_region_id: guild.regionId,
    alliance_name: guild.name,
    total_power_raw: String(100_000_000 - guild.regionId),
    member_count: guild.memberServerIds.length,
    queried_at: observedAt,
  }
}

function memberName(guild: FixtureGuild, serverId: number): string {
  return `${guild.name}-成员${serverId}`
}

async function putJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value), 'utf8')
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null) return
  const exited = once(child, 'exit')
  child.stdin?.end('stop\n')
  const timer = setTimeout(() => child.kill(), 4_000)
  try { await exited } finally { clearTimeout(timer) }
}

async function buildApplication(directory: string) {
  const application = path.join(directory, 'application.mjs')
  await build({
    entryPoints: [path.join(root, 'server', 'application.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: application,
    logLevel: 'silent',
  })
  for (const worker of ['crossProjectionWorker', 'crossProjectionStoreWorker']) {
    await build({
      entryPoints: [path.join(root, 'server', `${worker}.ts`)],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile: path.join(directory, `${worker}.mjs`),
      logLevel: 'silent',
    })
  }
  await writeFile(path.join(directory, 'bootstrap.mjs'), `
    import { createServer } from 'node:http';
    import { createWendingtaiApplication } from ${JSON.stringify(pathToFileURL(application).href)};
    const app=createWendingtaiApplication();
    const server=createServer((req,res)=>app.handler(req,res));
    server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:server.address().port})));
    process.stdin.once('data',()=>{server.closeAllConnections();server.close(()=>{app.close();process.exit(0)})});
  `, 'utf8')
}

async function buildFixture(directory: string) {
  const guilds = sourceDefinitions.map(guildFor)
  const outputRoot = path.join(directory, 'runtime', 'outputs')
  const artifact = path.join(outputRoot, 'full_union_pool', 'full_union_data_latest.json')
  const reference = {
    capturedAt: observedAt,
    regions: sourceDefinitions.map(definition => (
      referenceRegion(definition, guilds.find(guild => guild.regionId === definition.id)!)
    )),
  }
  await putJson(path.join(directory, 'regions.json'), sourceRows(sourceDefinitions))
  await putJson(path.join(directory, 'mountains.json'), { capturedAt: observedAt, mountains: [] })
  // The real catalog already has 1031/1032 as a trusted 32-range anchor.  A
  // clean synthetic runtime has no prior worker generation, so seed only that
  // durable fact in the isolated merge state; all other rows remain ordinary
  // 16-ranges and are resolved by the export-continuity path under test.
  const anchor = guilds.find(guild => guild.regionId === 1031)!
  await putJson(path.join(directory, 'merge-state.json'), {
    version: 2,
    updatedAt: observedAt,
    regions: {
      '1031': {
        minimumSize: 32,
        unionId: anchor.unionId,
        homeServerId: anchor.serverId,
        observedServerCount: 32,
        observedAt,
      },
    },
  })
  await putJson(path.join(outputRoot, 'reference_union_index', 'reference_union_index_latest.json'), reference)
  await putJson(path.join(outputRoot, 'registration_discovery', 'discovered_unions.json'), { unions: [] })
  await putJson(artifact, {
    completedAt: observedAt,
    results: guilds.map(fullUnionResult),
  })

  const database = path.join(directory, 'history.sqlite3')
  execFileSync(python, [path.join(root, 'runtime', 'scripts', 'history_db.py'), '--db-path', database,
    'import-full-union-pool', '--artifact', artifact], { windowsHide: true })
  const db = new DatabaseSync(database)
  try {
    const statusInsert = db.prepare(`insert into member_union_status
      (region_id,union_id,player_id,server_id,player_name,union_name,last_power,first_seen_at,last_seen_at)
      values (?,?,?,?,?,?,'1000000',?,?)`)
    const dailyInsert = db.prepare(`insert into member_daily_history
      (player_id,recorded_day,recorded_at,region_id,union_id,server_id,player_name,union_name,fight_power)
      values (?,?,?,?,?,?,?,?,?)`)
    for (const guild of guilds) {
      guild.memberServerIds.forEach((serverId, index) => {
        const playerId = `numbered-export-player-${guild.regionId}-${index}`
        const name = memberName(guild, serverId)
        statusInsert.run(guild.regionId, guild.unionId, playerId, serverId, name, guild.name, observedAt, observedAt)
        dailyInsert.run(playerId, observedAt.slice(0, 10), observedAt, guild.regionId,
          guild.unionId, serverId, name, guild.name, '1000000')
      })
    }
  } finally {
    db.close()
  }
  await buildApplication(directory)
}

async function buildGroundtruthFixture(directory: string) {
  const definitions = groundtruthSourceDefinitions
  const guilds = definitions.map(groundtruthGuildFor)
  const outputRoot = path.join(directory, 'runtime', 'outputs')
  const artifact = path.join(outputRoot, 'full_union_pool', 'full_union_data_latest.json')
  const reference = {
    capturedAt: observedAt,
    regions: definitions.map(definition => (
      referenceRegion(definition, guilds.find(guild => guild.regionId === definition.id)!)
    )),
  }
  await putJson(path.join(directory, 'regions.json'), sourceRows(definitions))
  // No trusted physical mountain ranges are supplied: the current 32 cards
  // below are produced only by persisted inference, leaving bid/eid null.
  // The reference region sequence itself remains the authoritative numbering
  // input for annotateNumberedExportTopology.
  await putJson(path.join(directory, 'mountains.json'), { capturedAt: observedAt, mountains: [] })
  const evidenceFor = (regionId: number) => {
    const guild = guilds.find(candidate => candidate.regionId === regionId)!
    return {
      minimumSize: 32,
      unionId: guild.unionId,
      homeServerId: guild.serverId,
      observedServerCount: 32,
      observedAt,
    }
  }
  await putJson(path.join(directory, 'merge-state.json'), {
    version: 2,
    updatedAt: observedAt,
    regions: {
      '1027': evidenceFor(1027),
      '1031': evidenceFor(1031),
    },
  })
  await putJson(path.join(outputRoot, 'reference_union_index', 'reference_union_index_latest.json'), reference)
  await putJson(path.join(outputRoot, 'registration_discovery', 'discovered_unions.json'), { unions: [] })
  await putJson(artifact, {
    completedAt: observedAt,
    results: guilds.map(fullUnionResult),
  })

  const database = path.join(directory, 'history.sqlite3')
  execFileSync(python, [path.join(root, 'runtime', 'scripts', 'history_db.py'), '--db-path', database,
    'import-full-union-pool', '--artifact', artifact], { windowsHide: true })
  const db = new DatabaseSync(database)
  try {
    const statusInsert = db.prepare(`insert into member_union_status
      (region_id,union_id,player_id,server_id,player_name,union_name,last_power,first_seen_at,last_seen_at)
      values (?,?,?,?,?,?,'1000000',?,?)`)
    const dailyInsert = db.prepare(`insert into member_daily_history
      (player_id,recorded_day,recorded_at,region_id,union_id,server_id,player_name,union_name,fight_power)
      values (?,?,?,?,?,?,?,?,?)`)
    for (const guild of guilds) {
      guild.memberServerIds.forEach((serverId, index) => {
        const playerId = `canonical-origin-player-${guild.regionId}-${index}`
        const name = memberName(guild, serverId)
        statusInsert.run(guild.regionId, guild.unionId, playerId, serverId, name, guild.name, observedAt, observedAt)
        dailyInsert.run(playerId, observedAt.slice(0, 10), observedAt, guild.regionId,
          guild.unionId, serverId, name, guild.name, '1000000')
      })
    }
  } finally {
    db.close()
  }
  await buildApplication(directory)
}

interface SmallTierFixture {
  tier: SmallTier
  origin: number
  sourceDefinitions: SourceDefinition[]
  guilds: FixtureGuild[]
}

function smallTierGuildFor(definition: SourceDefinition, origin: number, tier: SmallTier): FixtureGuild {
  const serverId = 4_500_001 + (definition.id - origin) * tier
  return {
    regionId: definition.id,
    unionId: unionIdFor(serverId, definition.id),
    name: `${tier}合区编号测试盟${definition.id}`,
    serverId,
    memberServerIds: [serverId, serverId + 1],
  }
}

function smallTierFixtureDefinitions(tier: SmallTier, origin: number): SourceDefinition[] {
  // Keep the canonical reference segment's natural origin at an even slot,
  // but omit origin+2 from both the source and reference inputs.  Numbered
  // export must retain the origin phase across that gap: origin+3 therefore
  // cannot compress with origin+4, while origin+4+origin+5 remains complete.
  return [0, 1, 3, 4, 5, 6, 7].map((offset) => ({
    id: origin + offset,
    size: tier,
    minSid: offset + 1,
    maxSid: offset + 1,
  }))
}

async function buildSmallTierFixture(directory: string, tier: SmallTier): Promise<SmallTierFixture> {
  const origin = tier === 4 ? 500 : 600
  const sourceDefinitions = smallTierFixtureDefinitions(tier, origin)
  const guilds = sourceDefinitions.map((definition) => smallTierGuildFor(definition, origin, tier))
  const outputRoot = path.join(directory, 'runtime', 'outputs')
  const artifact = path.join(outputRoot, 'full_union_pool', 'full_union_data_latest.json')
  const reference = {
    capturedAt: observedAt,
    regions: sourceDefinitions.map((definition) => (
      referenceRegion(definition, guilds.find((guild) => guild.regionId === definition.id)!)
    )),
  }

  // No physical source bounds, mountain catalog, current catalog, or
  // numbering metadata are injected.  The application must derive the
  // null-bound current cards and their exportNumbering from these ordinary
  // source/reference/output/history inputs.
  await putJson(path.join(directory, 'regions.json'), sourceRows(sourceDefinitions))
  await putJson(path.join(directory, 'mountains.json'), { capturedAt: observedAt, mountains: [] })
  await putJson(path.join(outputRoot, 'reference_union_index', 'reference_union_index_latest.json'), reference)
  await putJson(path.join(outputRoot, 'registration_discovery', 'discovered_unions.json'), { unions: [] })
  await putJson(artifact, {
    completedAt: observedAt,
    results: guilds.map(fullUnionResult),
  })

  const database = path.join(directory, 'history.sqlite3')
  execFileSync(python, [path.join(root, 'runtime', 'scripts', 'history_db.py'), '--db-path', database,
    'import-full-union-pool', '--artifact', artifact], { windowsHide: true })
  const db = new DatabaseSync(database)
  try {
    const statusInsert = db.prepare(`insert into member_union_status
      (region_id,union_id,player_id,server_id,player_name,union_name,last_power,first_seen_at,last_seen_at)
      values (?,?,?,?,?,?,'1000000',?,?)`)
    const dailyInsert = db.prepare(`insert into member_daily_history
      (player_id,recorded_day,recorded_at,region_id,union_id,server_id,player_name,union_name,fight_power)
      values (?,?,?,?,?,?,?,?,?)`)
    for (const guild of guilds) {
      guild.memberServerIds.forEach((serverId, index) => {
        const playerId = `small-tier-${tier}-player-${guild.regionId}-${index}`
        const name = memberName(guild, serverId)
        statusInsert.run(guild.regionId, guild.unionId, playerId, serverId, name, guild.name, observedAt, observedAt)
        dailyInsert.run(playerId, observedAt.slice(0, 10), observedAt, guild.regionId,
          guild.unionId, serverId, name, guild.name, '1000000')
      })
    }
  } finally {
    db.close()
  }
  await buildApplication(directory)
  return { tier, origin, sourceDefinitions, guilds }
}

interface ServerSequenceFixture {
  sourceDefinitions: SourceDefinition[]
  guilds: FixtureGuild[]
}

function serverSequenceFixtureDefinitions(): SourceDefinition[] {
  // Each row is an ordinary 32-server current range.  The two early rows
  // prove the sequence begins at sid=1; later rows are sparse on purpose so
  // fixed 64 windows must retain both a single missing 32 slot and a missing
  // complete 64 group instead of compacting or restarting their phase.
  const starts = [
    1, 33,
    65, 97,
    4993, 5025,
    5057, 5089,
    5121, // 5153 is the missing second 32 slot in this 64 window.
    5185, 5217,
    // 5249 and 5281 are both absent: this complete 64 window must not reset
    // the pairing phase for the following 5313/5345 rows.
    5313, 5345,
  ]
  return starts.map((start) => {
    // The first rows use the six-digit form.  The high rows use the seven-
    // digit form even across the 4993 boundary so the server-index helper has
    // to normalize both widths against the sid=1 mountain prefix.
    const bid = start < 4993 ? 310_000 + start : 3_100_000 + start
    return {
      id: start,
      size: 32 as const,
      bid,
      minSid: 1,
      maxSid: 300,
    }
  })
}

async function buildServerSequenceFixture(directory: string): Promise<ServerSequenceFixture> {
  const sourceDefinitions = serverSequenceFixtureDefinitions()
  const guilds = sourceDefinitions.map(guildFor)
  const outputRoot = path.join(directory, 'runtime', 'outputs')
  const artifact = path.join(outputRoot, 'full_union_pool', 'full_union_data_latest.json')
  const reference = {
    capturedAt: observedAt,
    regions: sourceDefinitions.map((definition) => (
      referenceRegion(definition, guilds.find((guild) => guild.regionId === definition.id)!)
    )),
  }
  const mountains = Array.from({ length: 300 }, (_, index) => {
    const sid = index + 1
    const bid = sid <= 250
      ? 310_000 + (sid - 1) * 20 + 1
      : 3_100_000 + (sid - 1) * 20 + 1
    return { sid, name: `序号测试山${sid}`, bid, eid: bid + 19 }
  })

  // No current catalog or export metadata is injected.  The real projection
  // path derives its catalog from source rows, reference rows, full output,
  // history, and the complete synthetic mountain index.
  await putJson(path.join(directory, 'regions.json'), sourceRows(sourceDefinitions))
  await putJson(path.join(directory, 'mountains.json'), { capturedAt: observedAt, mountains })
  await putJson(path.join(outputRoot, 'reference_union_index', 'reference_union_index_latest.json'), reference)
  await putJson(path.join(outputRoot, 'registration_discovery', 'discovered_unions.json'), { unions: [] })
  await putJson(artifact, {
    completedAt: observedAt,
    results: guilds.map(fullUnionResult),
  })

  const database = path.join(directory, 'history.sqlite3')
  execFileSync(python, [path.join(root, 'runtime', 'scripts', 'history_db.py'), '--db-path', database,
    'import-full-union-pool', '--artifact', artifact], { windowsHide: true })
  const db = new DatabaseSync(database)
  try {
    const statusInsert = db.prepare(`insert into member_union_status
      (region_id,union_id,player_id,server_id,player_name,union_name,last_power,first_seen_at,last_seen_at)
      values (?,?,?,?,?,?,'1000000',?,?)`)
    const dailyInsert = db.prepare(`insert into member_daily_history
      (player_id,recorded_day,recorded_at,region_id,union_id,server_id,player_name,union_name,fight_power)
      values (?,?,?,?,?,?,?,?,?)`)
    for (const guild of guilds) {
      guild.memberServerIds.forEach((serverId, index) => {
        const playerId = `server-sequence-player-${guild.regionId}-${index}`
        const name = memberName(guild, serverId)
        statusInsert.run(guild.regionId, guild.unionId, playerId, serverId, name, guild.name, observedAt, observedAt)
        dailyInsert.run(playerId, observedAt.slice(0, 10), observedAt, guild.regionId,
          guild.unionId, serverId, name, guild.name, '1000000')
      })
    }
  } finally {
    db.close()
  }
  await buildApplication(directory)
  return { sourceDefinitions, guilds }
}

function assertServerSequenceSnapshot(directory: string, fixture: ServerSequenceFixture) {
  const projectionDb = path.join(directory, 'runtime', 'cache', 'cross_projection.sqlite3')
  const stored = readStoredCrossProjection(projectionDb)
  expect(stored, 'isolated fixture must publish an active cross projection generation').not.toBeNull()
  if (!stored) throw new Error('isolated fixture did not publish a cross projection generation')
  const snapshot = readStoredCrossProjectionSnapshot(projectionDb, stored.generationId)
  expect(snapshot, 'active cross projection snapshot must deserialize').not.toBeNull()
  if (!snapshot) throw new Error('active cross projection snapshot did not deserialize')

  const expected = new Map([
    [1, { bid: 310_001, start: 1 }],
    [33, { bid: 310_033, start: 33 }],
    [4993, { bid: 3_104_993, start: 4993 }],
    [5025, { bid: 3_105_025, start: 5025 }],
  ])
  const sequenceKeys = new Set<string>()
  for (const [id, range] of expected) {
    const region = snapshot.catalog.regions.find((candidate) => candidate.id === id)
    expect(region, `derived current catalog must contain source ${id}`).toMatchObject({
      id,
      bid: range.bid,
      eid: range.bid + 31,
      size: 32,
      exportServerSequence: {
        prefix: '31',
        origin: 1,
        start: range.start,
        end: range.start + 31,
      },
    })
    const sequenceKey = region?.exportServerSequence?.sequenceKey
    expect(sequenceKey).toBe('server-order:31:1')
    if (sequenceKey) sequenceKeys.add(sequenceKey)
  }
  expect(sequenceKeys).toEqual(new Set(['server-order:31:1']))

  // Every ordinary source row remains byte-for-byte represented by the
  // derived current catalog; the ordinal annotation is metadata only.
  for (const definition of fixture.sourceDefinitions) {
    const region = snapshot.catalog.regions.find((candidate) => candidate.id === definition.id)
    expect(region, `derived catalog retains source ${definition.id}`).toMatchObject({
      id: definition.id,
      bid: definition.bid,
      eid: definition.bid! + definition.size - 1,
      size: 32,
    })
  }
}

function assertSmallTierSnapshot(directory: string, fixture: SmallTierFixture) {
  const projectionDb = path.join(directory, 'runtime', 'cache', 'cross_projection.sqlite3')
  const stored = readStoredCrossProjection(projectionDb)
  expect(stored, 'isolated fixture must publish an active cross projection generation').not.toBeNull()
  if (!stored) throw new Error('isolated fixture did not publish a cross projection generation')
  // readStoredCrossProjectionSnapshot verifies snapshot_hash/display_hash and
  // deserializes the active generation blob before returning its catalog.
  const snapshot = readStoredCrossProjectionSnapshot(projectionDb, stored.generationId)
  expect(snapshot, 'active cross projection snapshot must deserialize').not.toBeNull()
  if (!snapshot) throw new Error('active cross projection snapshot did not deserialize')

  for (const entry of [fixture.origin + 4, fixture.origin + 5]) {
    const region = snapshot.catalog.regions.find((candidate) => candidate.id === entry)
    expect(region).toMatchObject({
      id: entry,
      bid: null,
      eid: null,
      size: fixture.tier,
      exportNumbering: {
        sequenceKey: `reference-cross:${fixture.origin}:${fixture.tier}`,
        start: entry,
        end: entry,
        unitSize: fixture.tier,
      },
    })
  }
}

async function startFixture(directory: string, password: string) {
  const child = spawn(process.execPath, [path.join(directory, 'bootstrap.mjs')], {
    windowsHide: true,
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => (
        !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_')
      ))),
      NODE_ENV: 'test',
      WENDINGTAI_PROJECT_ROOT: directory,
      XDDQ_RUNTIME_ROOT: path.join(directory, 'runtime'),
      XDDQ_SCRIPTS_ROOT: path.join(root, 'runtime', 'scripts'),
      XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'),
      XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
      XDDQ_HISTORY_DB: path.join(directory, 'history.sqlite3'),
      XDDQ_REGION_MERGE_STATE_FILE: path.join(directory, 'merge-state.json'),
      WENDINGTAI_AUTH_DB: path.join(directory, 'auth.sqlite3'),
      WENDINGTAI_ADMIN_SEED: path.join(directory, 'not-a-real-admin-seed.json'),
      WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin',
      WENDINGTAI_ADMIN_PASSWORD: password,
      WENDINGTAI_AUDIT_ROOT: path.join(directory, 'logs'),
      XDDQ_PYTHON: python,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stderr?.on('data', chunk => { stderr += String(chunk) })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`fixture start timeout: ${stderr}`))
    }, 20_000)
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('exit', () => {
      clearTimeout(timer)
      reject(new Error(`fixture exited: ${stderr}`))
    })
    child.stdout?.on('data', chunk => {
      stdout += String(chunk)
      const match = stdout.match(/\{"port":(\d+)\}/)
      if (match) {
        clearTimeout(timer)
        resolve(Number(match[1]))
      }
    })
  })
  const base = `http://127.0.0.1:${port}`
  const login = await fetch(`${base}/api/user/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ username: 'fixtureadmin', password }),
  })
  if (login.status !== 200) {
    const message = await login.text()
    await stop(child)
    throw new Error(`fixture login status ${login.status}: ${message}`)
  }
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || ''
  const request = (route: string) => fetch(`${base}${route}`, {
    headers: { Cookie: cookie },
    signal: AbortSignal.timeout(25_000),
  })
  return { child, request }
}

async function json<T>(request: (route: string) => Promise<Response>, route: string): Promise<T> {
  const response = await request(route)
  const value = await response.json() as T
  expect(response.status, `${route}: ${JSON.stringify(value)}`).toBe(200)
  return value
}

async function xlsxText(file: string): Promise<string> {
  return execFileSync(python, ['-X', 'utf8', '-c', [
    'import sys,zipfile,xml.etree.ElementTree as E',
    'z=zipfile.ZipFile(sys.argv[1])',
    'print("\\n".join("".join(E.fromstring(z.read(n)).itertext()) for n in z.namelist() if n.endswith(".xml")))',
  ].join(';'), file], { encoding: 'utf8', windowsHide: true })
}

async function exportText(
  request: (route: string) => Promise<Response>,
  directory: string,
  regionId: number,
  unionId: string,
  scope: 'self' | 'current' | 'next' | 'region32' | 'region64',
): Promise<string> {
  const response = await request(`/local-data/cross/${regionId}/union/${unionId}/export?scope=${scope}`)
  const body = await response.arrayBuffer()
  const errorBody = response.status === 200 ? '' : Buffer.from(body).toString('utf8').slice(0, 500)
  expect(response.status, `${regionId}/${scope} export status: ${errorBody}`).toBe(200)
  expect(response.headers.get('content-type')).toContain('spreadsheetml')
  const file = path.join(directory, `${regionId}-${scope}.xlsx`)
  await writeFile(file, Buffer.from(body))
  return xlsxText(file)
}

async function assertExport(
  request: (route: string) => Promise<Response>,
  directory: string,
  entry: number,
  scope: 'self' | 'current' | 'next' | 'region32' | 'region64',
  included: number[],
  excluded: number[],
) {
  const guildById = new Map(sourceDefinitions.map(definition => [definition.id, guildFor(definition)]))
  const entryGuild = guildById.get(entry)!
  const text = await exportText(request, directory, entry, entryGuild.unionId, scope)
  for (const id of included) {
    const guild = guildById.get(id)!
    expect(text, `${scope} should include guild ${id}`).toContain(guild.name)
    for (const serverId of guild.memberServerIds) {
      expect(text, `${scope} should include member ${serverId}`).toContain(memberName(guild, serverId))
    }
  }
  for (const id of excluded) {
    const guild = guildById.get(id)!
    expect(text, `${scope} should exclude guild ${id}`).not.toContain(guild.name)
    for (const serverId of guild.memberServerIds) {
      expect(text, `${scope} should exclude member ${serverId}`).not.toContain(memberName(guild, serverId))
    }
  }
}

async function assertGroundtruthExport(
  request: (route: string) => Promise<Response>,
  directory: string,
  entry: number,
  scope: 'next' | 'region32',
  included: number[],
  excluded: number[],
) {
  const guildById = new Map(groundtruthSourceDefinitions.map(definition => [
    definition.id,
    groundtruthGuildFor(definition),
  ]))
  const entryGuild = guildById.get(entry)!
  const text = await exportText(request, directory, entry, entryGuild.unionId, scope)
  for (const id of included) {
    const guild = guildById.get(id)!
    expect(text, `${scope} should include groundtruth guild ${id}`).toContain(guild.name)
    for (const serverId of guild.memberServerIds) {
      expect(text, `${scope} should include groundtruth member ${serverId}`)
        .toContain(memberName(guild, serverId))
    }
  }
  for (const id of excluded) {
    const guild = guildById.get(id)!
    expect(text, `${scope} should exclude groundtruth guild ${id}`).not.toContain(guild.name)
    for (const serverId of guild.memberServerIds) {
      expect(text, `${scope} should exclude groundtruth member ${serverId}`)
        .not.toContain(memberName(guild, serverId))
    }
  }
}

async function assertSmallTierExport(
  request: (route: string) => Promise<Response>,
  directory: string,
  fixture: SmallTierFixture,
  entry: number,
  included: number[],
  excluded: number[],
) {
  const guildById = new Map(fixture.guilds.map((guild) => [guild.regionId, guild]))
  const entryGuild = guildById.get(entry)!
  const text = await exportText(request, directory, entry, entryGuild.unionId, 'next')
  for (const id of included) {
    const guild = guildById.get(id)!
    expect(text, `next should include small-tier guild ${id}`).toContain(guild.name)
    for (const serverId of guild.memberServerIds) {
      expect(text, `next should include small-tier member ${serverId}`)
        .toContain(memberName(guild, serverId))
    }
  }
  for (const id of excluded) {
    const guild = guildById.get(id)!
    expect(text, `next should exclude small-tier guild ${id}`).not.toContain(guild.name)
    for (const serverId of guild.memberServerIds) {
      expect(text, `next should exclude small-tier member ${serverId}`)
        .not.toContain(memberName(guild, serverId))
    }
  }
}

async function assertSmallTierScopeStatus(
  request: (route: string) => Promise<Response>,
  fixture: SmallTierFixture,
  entry: number,
  expected: number,
) {
  const guild = fixture.guilds.find((candidate) => candidate.regionId === entry)!
  const response = await request(`/local-data/cross/${entry}/union/${guild.unionId}/export?scope=next`)
  expect(response.status, `${entry}/next`).toBe(expected)
}

async function assertServerSequenceExport(
  request: (route: string) => Promise<Response>,
  directory: string,
  fixture: ServerSequenceFixture,
  entry: number,
  scope: 'next' | 'region64',
  included: number[],
  excluded: number[],
) {
  const guildById = new Map(fixture.guilds.map((guild) => [guild.regionId, guild]))
  const entryGuild = guildById.get(entry)!
  const text = await exportText(request, directory, entry, entryGuild.unionId, scope)
  for (const id of included) {
    const guild = guildById.get(id)!
    expect(text, `${entry}/${scope} should include guild ${id}`).toContain(guild.name)
    for (const serverId of guild.memberServerIds) {
      expect(text, `${entry}/${scope} should include member ${serverId}`)
        .toContain(memberName(guild, serverId))
    }
  }
  for (const id of excluded) {
    const guild = guildById.get(id)!
    expect(text, `${entry}/${scope} should exclude guild ${id}`).not.toContain(guild.name)
    for (const serverId of guild.memberServerIds) {
      expect(text, `${entry}/${scope} should exclude member ${serverId}`)
        .not.toContain(memberName(guild, serverId))
    }
  }
}

async function assertServerSequenceScopeStatus(
  request: (route: string) => Promise<Response>,
  fixture: ServerSequenceFixture,
  entry: number,
  scope: 'next' | 'region64',
  expected: number,
) {
  const guild = fixture.guilds.find((candidate) => candidate.regionId === entry)!
  const response = await request(`/local-data/cross/${entry}/union/${guild.unionId}/export?scope=${scope}`)
  expect(response.status, `${entry}/${scope}`).toBe(expected)
}

async function assertScopeStatus(
  request: (route: string) => Promise<Response>,
  entry: number,
  scope: string,
  expected: number,
) {
  const union = guildFor(sourceDefinitions.find(definition => definition.id === entry)!)
  const response = await request(`/local-data/cross/${entry}/union/${union.unionId}/export?scope=${scope}`)
  expect(response.status, `${entry}/${scope}`).toBe(expected)
}

async function removeOwnedFixture(directory: string) {
  const resolved = path.resolve(directory)
  const tempRoot = path.resolve(os.tmpdir())
  const owned = resolved.startsWith(`${tempRoot}${path.sep}`)
    && path.basename(resolved).startsWith('xddq-numbered-continuity-http-')
  if (!owned) throw new Error(`refusing to remove unexpected fixture path: ${resolved}`)
  await rm(resolved, { recursive: true, force: true })
}

it('uses numbered continuity for mixed empty-bound 32 exports without compressing a missing source id', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-numbered-continuity-http-'))
  let child: ChildProcess | undefined
  try {
    await buildFixture(directory)
    const password = `Fixture${randomBytes(12).toString('hex')}`
    let running = await startFixture(directory, password)
    child = running.child
    const restart = async () => {
      if (child) await stop(child)
      child = undefined
      running = await startFixture(directory, password)
      child = running.child
    }

    const initial = await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    expect(initial.projection).toMatchObject({ refreshing: false, refreshFailed: false, persisted: true })
    const anchor = initial.rows.find(row => row.id === 1031)
    expect(anchor).toMatchObject({ id: 1031, size: 32, sourceRegionIds: [1031, 1032] })
    const target1049 = initial.rows.find(row => row.id === 1049)
    const target1050 = initial.rows.find(row => row.id === 1050)
    expect(target1049).toMatchObject({ id: 1049, size: 16 })
    expect(target1050).toMatchObject({ id: 1050, size: 16 })

    const union1049 = guildFor(sourceDefinitions.find(definition => definition.id === 1049)!)
    const detail = await json<DetailResponse>(running.request,
      `/local-data/cross/1049/union/${union1049.unionId}`)
    expect(detail.guild.region_id).toBe(1049)
    expect(detail.access?.canExportMembers).toBe(true)
    expect(detail.access?.exportOptions).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'self' }),
      expect.objectContaining({ scope: 'current' }),
      expect.objectContaining({ scope: 'next' }),
    ]))

    // The missing 1047 row must not be erased by sort-order compression:
    // 1048's attempted 32 range is unavailable, while 1049+1050 is complete.
    await assertScopeStatus(running.request, 1048, 'next', 409)
    await assertExport(running.request, directory, 1049, 'self', [1049], [1048, 1050, 1051])
    await assertExport(running.request, directory, 1049, 'current', [1049], [1048, 1050, 1051])
    await assertExport(running.request, directory, 1049, 'next', [1049, 1050], [1048, 1051, 1052])

    // The production export endpoint deliberately allows only four exports
    // per client window.  Restart the real application between assertion
    // batches rather than bypassing that policy with a synthetic proxy IP.
    await restart()
    await assertExport(running.request, directory, 1050, 'next', [1049, 1050], [1048, 1051, 1052])
    await assertExport(running.request, directory, 1049, 'region32', [1049, 1050], [1048, 1051, 1052])
    await assertExport(running.request, directory, 1050, 'region32', [1049, 1050], [1048, 1051])
    await assertExport(running.request, directory, 1051, 'next', [1051, 1052], [1048, 1049, 1050])

    // 1051 has a legal physical bound; 1052 deliberately has no bound.  The
    // numbered/reference topology must still resolve the same complete pair
    // from either entry point, without borrowing the preceding 1049+1050
    // group or inventing a 1052 server range.
    await restart()
    await assertExport(running.request, directory, 1052, 'next', [1051, 1052], [1048, 1049, 1050])
    await assertExport(running.request, directory, 1051, 'region32', [1051, 1052], [1048, 1049, 1050])
    await assertExport(running.request, directory, 1052, 'region32', [1051, 1052], [1048, 1049, 1050])

    await restart()
    const restarted = await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    expect(restarted.rows.find(row => row.id === 1031)).toMatchObject({ size: 32, sourceRegionIds: [1031, 1032] })
    await assertExport(running.request, directory, 1049, 'next', [1049, 1050], [1048, 1051])
    await assertExport(running.request, directory, 1052, 'next', [1051, 1052], [1048, 1049, 1050])
  } finally {
    if (child) await stop(child)
    await removeOwnedFixture(directory)
  }
}, 180_000)

it('keeps canonical natural origin when null-bound inferred 32 folds are present', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-numbered-continuity-http-groundtruth-'))
  let child: ChildProcess | undefined
  try {
    await buildGroundtruthFixture(directory)
    const password = `Fixture${randomBytes(12).toString('hex')}`
    let running = await startFixture(directory, password)
    child = running.child
    const restart = async () => {
      if (child) await stop(child)
      child = undefined
      running = await startFixture(directory, password)
      child = running.child
    }

    const initial = await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    expect(initial.projection).toMatchObject({ refreshing: false, refreshFailed: false, persisted: true })
    // These are intentionally null-bound inferred folds.  Their canonical
    // markers must not become trusted physical phase anchors for later 16s;
    // the preceding 1024/1025/1026 source gap remains a real gap as well.
    expect(initial.rows.find(row => row.id === 1027)).toMatchObject({
      id: 1027,
      size: 32,
      sourceRegionIds: [1027, 1028],
    })
    expect(initial.rows.find(row => row.id === 1031)).toMatchObject({
      id: 1031,
      size: 32,
      sourceRegionIds: [1031, 1032],
    })
    expect(initial.rows.find(row => row.id === 1108)).toMatchObject({
      id: 1108,
      size: 16,
      sourceRegionIds: [1108],
    })
    expect(initial.rows.find(row => row.id === 1109)).toMatchObject({
      id: 1109,
      size: 16,
      sourceRegionIds: [1109],
    })
    expect(initial.rows.some(row => row.id === 1110)).toBe(false)

    const guild1108 = groundtruthGuildFor(groundtruthSourceDefinitions.find(definition => definition.id === 1108)!)
    const detail = await json<DetailResponse>(running.request,
      `/local-data/cross/1108/union/${guild1108.unionId}`)
    expect(detail.guild.region_id).toBe(1108)
    expect(detail.guild.region_name).toBe(regionLabel(
      groundtruthSourceDefinitions.find(definition => definition.id === 1108)!,
    ))
    expect(detail.access?.canExportMembers).toBe(true)

    // Keep each process below the production four-export client window.  Both
    // middle source entries must resolve the same natural-origin pair, while
    // 1107 and 1111 remain outside it because 1110 is absent.
    await assertGroundtruthExport(running.request, directory, 1108, 'next', [1108, 1109], [1107, 1111])
    await assertGroundtruthExport(running.request, directory, 1109, 'next', [1108, 1109], [1107, 1111])
    await assertGroundtruthExport(running.request, directory, 1108, 'region32', [1108, 1109], [1107, 1111])
    await assertGroundtruthExport(running.request, directory, 1109, 'region32', [1108, 1109], [1107, 1111])

    await restart()
    await assertGroundtruthExport(running.request, directory, 1108, 'next', [1108, 1109], [1107, 1111])
    await assertGroundtruthExport(running.request, directory, 1109, 'next', [1108, 1109], [1107, 1111])
    await assertGroundtruthExport(running.request, directory, 1108, 'region32', [1108, 1109], [1107, 1111])
    await assertGroundtruthExport(running.request, directory, 1109, 'region32', [1108, 1109], [1107, 1111])

    await restart()
    const restarted = await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    expect(restarted.rows.find(row => row.id === 1027)).toMatchObject({
      id: 1027,
      size: 32,
      sourceRegionIds: [1027, 1028],
    })
    await assertGroundtruthExport(running.request, directory, 1108, 'next', [1108, 1109], [1107, 1111])
    await assertGroundtruthExport(running.request, directory, 1109, 'region32', [1108, 1109], [1107, 1111])
  } finally {
    if (child) await stop(child)
    await removeOwnedFixture(directory)
  }
}, 180_000)

it.each([4, 8] as const)(
  'resolves canonical null-bound %s-to-next exports across a missing source slot',
  async (tier) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-numbered-continuity-http-small-'))
    let child: ChildProcess | undefined
    try {
      const fixture = await buildSmallTierFixture(directory, tier)
      const password = `Fixture${randomBytes(12).toString('hex')}`
      let running = await startFixture(directory, password)
      child = running.child
      const restart = async () => {
        if (child) await stop(child)
        child = undefined
        running = await startFixture(directory, password)
        child = running.child
      }

      const initial = await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
      expect(initial.projection).toMatchObject({ refreshing: false, refreshFailed: false, persisted: true })
      expect(initial.rows.find((row) => row.id === fixture.origin + 4)).toMatchObject({
        id: fixture.origin + 4,
        size: tier,
        sourceRegionIds: [fixture.origin + 4],
      })
      expect(initial.rows.find((row) => row.id === fixture.origin + 5)).toMatchObject({
        id: fixture.origin + 5,
        size: tier,
        sourceRegionIds: [fixture.origin + 5],
      })
      expect(initial.rows.some((row) => row.id === fixture.origin + 2)).toBe(false)
      assertSmallTierSnapshot(directory, fixture)

      for (const entry of [fixture.origin + 4, fixture.origin + 5]) {
        const guild = fixture.guilds.find((candidate) => candidate.regionId === entry)!
        const detail = await json<DetailResponse>(running.request,
          `/local-data/cross/${entry}/union/${guild.unionId}`)
        expect(detail.guild.region_id).toBe(entry)
        expect(detail.access?.canExportMembers).toBe(true)
        expect(detail.access?.exportOptions).toEqual(expect.arrayContaining([
          expect.objectContaining({ scope: 'current', label: `${tier} 合区`, size: tier }),
          expect.objectContaining({ scope: 'next', label: `${tier * 2} 合区`, size: tier * 2 }),
        ]))
      }

      // origin+2 is absent from the canonical source sequence.  The first
      // post-gap card must retain the origin phase instead of compressing
      // into origin+3+origin+4.
      await assertSmallTierScopeStatus(running.request, fixture, fixture.origin + 3, 409)
      await assertSmallTierExport(
        running.request,
        directory,
        fixture,
        fixture.origin + 4,
        [fixture.origin + 4, fixture.origin + 5],
        [fixture.origin + 3, fixture.origin + 6],
      )
      await assertSmallTierExport(
        running.request,
        directory,
        fixture,
        fixture.origin + 5,
        [fixture.origin + 4, fixture.origin + 5],
        [fixture.origin + 3, fixture.origin + 6],
      )

      // Keep every process at or below the production four-export window;
      // restart before repeating both successful entry points.
      await restart()
      await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
      assertSmallTierSnapshot(directory, fixture)
      await assertSmallTierExport(
        running.request,
        directory,
        fixture,
        fixture.origin + 4,
        [fixture.origin + 4, fixture.origin + 5],
        [fixture.origin + 3, fixture.origin + 6],
      )
      await assertSmallTierExport(
        running.request,
        directory,
        fixture,
        fixture.origin + 5,
        [fixture.origin + 4, fixture.origin + 5],
        [fixture.origin + 3, fixture.origin + 6],
      )
    } finally {
      if (child) await stop(child)
      await removeOwnedFixture(directory)
    }
  },
  180_000,
)

it('uses the sid=1 server index for fixed 32-to-64 XLSX exports across the 6-to-7 digit transition', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-numbered-continuity-http-server-sequence-'))
  let child: ChildProcess | undefined
  try {
    const fixture = await buildServerSequenceFixture(directory)
    const password = `Fixture${randomBytes(12).toString('hex')}`
    let running = await startFixture(directory, password)
    child = running.child
    const restart = async () => {
      if (child) await stop(child)
      child = undefined
      running = await startFixture(directory, password)
      child = running.child
    }

    const initial = await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    expect(initial.projection).toMatchObject({ refreshing: false, refreshFailed: false, persisted: true })
    for (const id of [1, 33, 65, 97, 4993, 5025, 5057, 5089, 5121, 5185, 5217, 5313, 5345]) {
      expect(initial.rows.find((row) => row.id === id), `current source ${id}`).toMatchObject({ id, size: 32 })
    }
    expect(initial.rows.some((row) => row.id === 5153)).toBe(false)
    expect(initial.rows.some((row) => row.id === 5249)).toBe(false)
    expect(initial.rows.some((row) => row.id === 5281)).toBe(false)
    assertServerSequenceSnapshot(directory, fixture)

    // The sid=1 start fixes the first two 64 windows at 1+33 and 65+97.
    // Query from both entries and prove the first pair is never reused by the
    // next one.  This stays within the real four-export process limit.
    await assertServerSequenceExport(running.request, directory, fixture, 1, 'next', [1, 33], [65, 97])
    await assertServerSequenceExport(running.request, directory, fixture, 33, 'next', [1, 33], [65, 97])
    await assertServerSequenceExport(running.request, directory, fixture, 65, 'next', [65, 97], [1, 33])
    await assertServerSequenceExport(running.request, directory, fixture, 97, 'next', [65, 97], [1, 33])

    // The fixture's complete mountain index crosses from six to seven digits
    // while preserving ordinal 4993..5056.  Both request scopes and both
    // entry points must yield exactly this pair, with adjacent pairs excluded.
    await restart()
    await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    await assertServerSequenceExport(
      running.request, directory, fixture, 4993, 'next', [4993, 5025], [1, 33, 5057, 5089],
    )
    await assertServerSequenceExport(
      running.request, directory, fixture, 5025, 'next', [4993, 5025], [1, 33, 5057, 5089],
    )
    await assertServerSequenceExport(
      running.request, directory, fixture, 4993, 'region64', [4993, 5025], [1, 33, 5057, 5089],
    )
    await assertServerSequenceExport(
      running.request, directory, fixture, 5025, 'region64', [4993, 5025], [1, 33, 5057, 5089],
    )

    // A clean process restart repeats the same transition pair.  The missing
    // 5153 current-32 slot must produce 409, never borrow 5185 by compaction.
    await restart()
    await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    await assertServerSequenceExport(
      running.request, directory, fixture, 4993, 'next', [4993, 5025], [1, 33, 5057, 5089],
    )
    await assertServerSequenceExport(
      running.request, directory, fixture, 5025, 'region64', [4993, 5025], [1, 33, 5057, 5089],
    )
    await assertServerSequenceScopeStatus(running.request, fixture, 5121, 'next', 409)

    // After that single missing slot, 5185+5217 is a valid fixed window from
    // the original sid=1 phase.  Both scopes and both entry points agree.
    await restart()
    await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    await assertServerSequenceExport(
      running.request, directory, fixture, 5185, 'next', [5185, 5217], [5121, 5313],
    )
    await assertServerSequenceExport(
      running.request, directory, fixture, 5217, 'next', [5185, 5217], [5121, 5313],
    )
    await assertServerSequenceExport(
      running.request, directory, fixture, 5185, 'region64', [5185, 5217], [5121, 5313],
    )
    await assertServerSequenceExport(
      running.request, directory, fixture, 5217, 'region64', [5185, 5217], [5121, 5313],
    )

    // A whole 64 window is absent at 5249/5281.  The next available rows keep
    // their original phase as 5313+5345 rather than being re-paired by order.
    await restart()
    await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    await assertServerSequenceExport(
      running.request, directory, fixture, 5313, 'next', [5313, 5345], [5185, 5217],
    )
    await assertServerSequenceExport(
      running.request, directory, fixture, 5345, 'next', [5313, 5345], [5185, 5217],
    )
    await assertServerSequenceExport(
      running.request, directory, fixture, 5313, 'region64', [5313, 5345], [5185, 5217],
    )
    await assertServerSequenceExport(
      running.request, directory, fixture, 5345, 'region64', [5313, 5345], [5185, 5217],
    )
  } finally {
    if (child) await stop(child)
    await removeOwnedFixture(directory)
  }
}, 180_000)
