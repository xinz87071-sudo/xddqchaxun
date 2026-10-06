import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { readStoredCrossProjection, readStoredCrossProjectionSnapshot } from './crossProjectionStore.ts'

// This regression exercises boundary completion only through the ordinary
// application/worker/export path. Fixtures are synthetic and guarded beneath
// the OS temp directory; no runtime inputs are read or modified.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const observedAt = '2026-10-05T00:00:00.000Z'
const mountainServers = 20

type Tier = 4 | 8 | 16 | 32

interface SourceDefinition {
  id: number
  size: Tier
  declaredSize?: Tier
  start: number
  sampleWidth: number | null
  members: 'sparse' | 'complete'
}

interface FixtureGuild {
  regionId: number
  unionId: string
  name: string
  serverId: number
  bid: number
  eid: number
  memberServerIds: number[]
}

interface BoundaryFixture {
  tier: Tier
  definitions: SourceDefinition[]
  guilds: FixtureGuild[]
}

interface CrossCard {
  id: number
  label: string
  size: number
  sourceRegionIds?: number[]
  alliances: Array<{ unionId: string; sourceRegionId: number }>
}

interface CrossResponse {
  rows: CrossCard[]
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

function definitionsFor(tier: Tier): SourceDefinition[] {
  const base = tier * 100
  const row = (id: number, start: number, members: SourceDefinition['members'] = 'sparse'): SourceDefinition => ({
    id,
    size: tier,
    start,
    sampleWidth: id % 3 === 0 ? null : 1,
    members,
  })
  if (tier === 4) {
    // 13..16 is genuinely absent: 9..12 may not borrow 17..20. The later
    // 17+21 pair verifies the original physical phase after the hole.
    return [row(base + 1, 1), row(base + 2, 5), row(base + 3, 9), row(base + 5, 17), row(base + 6, 21)]
  }
  if (tier === 8) {
    return [row(base + 1, 1), row(base + 2, 9), row(base + 3, 17), row(base + 4, 25)]
  }
  if (tier === 16) {
    // IDs 1601 and 1603 are adjacent in reference order but not numerically
    // adjacent. Their actual server ranges are contiguous and authoritative.
    return [
      row(1601, 1, 'complete'), row(1603, 17, 'complete'),
      row(1604, 33, 'complete'), row(1605, 49, 'complete'),
    ]
  }
  // 97..128 is a missing current-32 slot; 193..256 is an absent full 64
  // window. Later pairs must retain the sid=1 phase rather than compact.
  return [row(3201, 1), row(3202, 33), row(3203, 65), row(3205, 129), row(3206, 161), row(3209, 257), row(3210, 289)]
}

function serverId(ordinal: number): number {
  return 310_000 + ordinal
}

function unionIdFor(homeServerId: number, regionId: number): string {
  return `${homeServerId}${String(regionId).padStart(4, '0')}`
}

function mountainForSid(sid: number) {
  const bid = serverId((sid - 1) * mountainServers + 1)
  return { sid, name: `测试山${sid}`, bid, eid: bid + mountainServers - 1, serverCount: mountainServers }
}

function endpoint(ordinal: number): { sid: number; label: string } {
  const sid = Math.floor((ordinal - 1) / mountainServers) + 1
  const localServer = (ordinal - 1) % mountainServers + 1
  return { sid, label: `${mountainForSid(sid).name}${localServer}` }
}

function labelFor(start: number, end: number): { label: string; minSid: number; maxSid: number } {
  const first = endpoint(start)
  const last = endpoint(end)
  return { label: `${first.label}-${last.label}`, minSid: first.sid, maxSid: last.sid }
}

function guildFor(definition: SourceDefinition): FixtureGuild {
  const bid = serverId(definition.start)
  const eid = bid + definition.size - 1
  const memberServerIds = definition.members === 'complete'
    ? Array.from({ length: definition.size }, (_, index) => bid + index)
    : [bid]
  return {
    regionId: definition.id,
    unionId: unionIdFor(bid, definition.id),
    name: `边界回归测试盟${definition.id}`,
    serverId: bid,
    bid,
    eid,
    memberServerIds,
  }
}

function sourceRows(definitions: readonly SourceDefinition[]) {
  return definitions.map((definition, index) => {
    const guild = guildFor(definition)
    return {
      id: definition.id,
      // Deliberately not a topology label: the boundary proof may not infer
      // endpoints from arbitrary maintained/current names.
      name: `源采样别名${definition.id}`,
      display_name: `采集窗${definition.id}`,
      sort_order: index + 1,
      ...(definition.sampleWidth == null ? {} : {
        bid: guild.bid,
        eid: guild.bid + Math.min(definition.sampleWidth, definition.size - 1),
      }),
      min_sid: endpoint(definition.start).sid,
      max_sid: endpoint(definition.start + definition.size - 1).sid,
      size: definition.declaredSize ?? definition.size,
      band_label: `${definition.declaredSize ?? definition.size}合区`,
    }
  })
}

function referenceRegion(definition: SourceDefinition, guild: FixtureGuild) {
  const declaredSize = definition.declaredSize ?? definition.size
  const range = labelFor(definition.start, definition.start + declaredSize - 1)
  return {
    id: definition.id,
    label: range.label,
    size: declaredSize,
    bandLabel: `${declaredSize}合区`,
    min_sid: range.minSid,
    max_sid: range.maxSid,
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

function memberName(guild: FixtureGuild, serverIdValue: number): string {
  return `${guild.name}-成员${serverIdValue}`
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

async function buildFixture(directory: string, tier: Tier, definitions = definitionsFor(tier)): Promise<BoundaryFixture> {
  const guilds = definitions.map(guildFor)
  const outputRoot = path.join(directory, 'runtime', 'outputs')
  const fullArtifact = path.join(outputRoot, 'full_union_pool', 'full_union_data_latest.json')
  const mountains = Array.from({ length: Math.ceil(Math.max(...definitions.map(row => row.start + row.size - 1)) / mountainServers) },
    (_, index) => mountainForSid(index + 1))
  const reference = {
    capturedAt: observedAt,
    regions: definitions.map((definition) => referenceRegion(definition, guilds.find(guild => guild.regionId === definition.id)!)),
  }

  await putJson(path.join(directory, 'regions.json'), sourceRows(definitions))
  await putJson(path.join(directory, 'mountains.json'), { capturedAt: observedAt, mountains })
  await putJson(path.join(outputRoot, 'reference_union_index', 'reference_union_index_latest.json'), reference)
  await putJson(path.join(outputRoot, 'registration_discovery', 'discovered_unions.json'), { unions: [] })
  await putJson(fullArtifact, { completedAt: observedAt, results: guilds.map(fullUnionResult) })

  const database = path.join(directory, 'history.sqlite3')
  execFileSync(python, [path.join(root, 'runtime', 'scripts', 'history_db.py'), '--db-path', database,
    'import-full-union-pool', '--artifact', fullArtifact], { windowsHide: true })
  const db = new DatabaseSync(database)
  try {
    const insert = db.prepare(`insert into member_union_status
      (region_id,union_id,player_id,server_id,player_name,union_name,last_power,first_seen_at,last_seen_at)
      values (?,?,?,?,?,?,'1000000',?,?)`)
    const dailyInsert = db.prepare(`insert into member_daily_history
      (player_id,recorded_day,recorded_at,region_id,union_id,server_id,player_name,union_name,fight_power)
      values (?,?,?,?,?,?,?,?,?)`)
    for (const guild of guilds) {
      guild.memberServerIds.forEach((memberServerId, index) => {
        const playerId = `boundary-http-${tier}-${guild.regionId}-${index}`
        const name = memberName(guild, memberServerId)
        insert.run(guild.regionId, guild.unionId, playerId, memberServerId, name, guild.name, observedAt, observedAt)
        dailyInsert.run(playerId, observedAt.slice(0, 10), observedAt, guild.regionId,
          guild.unionId, memberServerId, name, guild.name, '1000000')
      })
    }
  } finally {
    db.close()
  }
  await buildApplication(directory)
  return { tier, definitions, guilds }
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
  scope: 'current' | 'next' | 'region64',
): Promise<string> {
  const response = await request(`/local-data/cross/${regionId}/union/${unionId}/export?scope=${scope}`)
  const body = await response.arrayBuffer()
  const errorBody = response.status === 200 ? '' : Buffer.from(body).toString('utf8').slice(0, 500)
  expect(response.status, `${regionId}/${scope} export status: ${errorBody}`).toBe(200)
  expect(response.headers.get('content-type')).toContain('spreadsheetml')
  const file = path.join(directory, `${regionId}-${scope}-${Date.now()}-${randomBytes(3).toString('hex')}.xlsx`)
  await writeFile(file, Buffer.from(body))
  return xlsxText(file)
}

async function assertExport(
  request: (route: string) => Promise<Response>,
  directory: string,
  fixture: BoundaryFixture,
  entry: number,
  scope: 'current' | 'next' | 'region64',
  included: number[],
  excluded: number[],
) {
  const guildById = new Map(fixture.guilds.map(guild => [guild.regionId, guild]))
  const entryGuild = guildById.get(entry)!
  const text = await exportText(request, directory, entry, entryGuild.unionId, scope)
  for (const id of included) {
    const guild = guildById.get(id)!
    expect(text, `${entry}/${scope} includes alliance ${id}`).toContain(guild.name)
    for (const memberServerId of guild.memberServerIds) {
      expect(text, `${entry}/${scope} includes member ${memberServerId}`)
        .toContain(memberName(guild, memberServerId))
    }
  }
  for (const id of excluded) {
    const guild = guildById.get(id)
    if (!guild) continue
    expect(text, `${entry}/${scope} excludes alliance ${id}`).not.toContain(guild.name)
    for (const memberServerId of guild.memberServerIds) {
      expect(text, `${entry}/${scope} excludes member ${memberServerId}`)
        .not.toContain(memberName(guild, memberServerId))
    }
  }
}

async function expectScopeStatus(
  request: (route: string) => Promise<Response>,
  fixture: BoundaryFixture,
  entry: number,
  scope: 'next' | 'region64',
  expected: number,
) {
  const guild = fixture.guilds.find(candidate => candidate.regionId === entry)!
  const response = await request(`/local-data/cross/${entry}/union/${guild.unionId}/export?scope=${scope}`)
  const body = response.status === expected ? '' : (await response.text()).slice(0, 300)
  expect(response.status, `${entry}/${scope}: ${body}`).toBe(expected)
}

async function assertPublishedBoundaries(directory: string, fixture: BoundaryFixture) {
  const dbPath = path.join(directory, 'runtime', 'cache', 'cross_projection.sqlite3')
  const stored = readStoredCrossProjection(dbPath)
  expect(stored, 'fixture must persist its derived cross projection').not.toBeNull()
  if (!stored) throw new Error('missing persisted cross projection')
  const snapshot = readStoredCrossProjectionSnapshot(dbPath, stored.generationId)
  expect(snapshot, 'derived projection snapshot must deserialize').not.toBeNull()
  if (!snapshot) throw new Error('missing persisted cross projection snapshot')

  const sourceRowsOnDisk = JSON.parse(await readFile(path.join(directory, 'regions.json'), 'utf8')) as Array<Record<string, unknown>>
  for (const definition of fixture.definitions) {
    const source = sourceRowsOnDisk.find(row => row.id === definition.id)
    expect(source, `ordinary source row ${definition.id} remains present`).toMatchObject({
      id: definition.id,
      size: definition.size,
      name: `源采样别名${definition.id}`,
    })
    if (definition.sampleWidth == null) {
      expect(source).not.toHaveProperty('bid')
      expect(source).not.toHaveProperty('eid')
    } else {
      const guild = fixture.guilds.find(candidate => candidate.regionId === definition.id)!
      expect(source).toMatchObject({ bid: guild.bid, eid: guild.bid + definition.sampleWidth })
    }
    expect(source).not.toHaveProperty('exportBoundarySource')
  }

  for (const definition of fixture.definitions) {
    const guild = fixture.guilds.find(candidate => candidate.regionId === definition.id)!
    const current = snapshot.catalog.regions.find(candidate => candidate.id === definition.id)
    expect(current, `derived catalog current region ${definition.id}`).toMatchObject({
      id: definition.id,
      sourceRegionIds: [definition.id],
      size: definition.size,
      bid: guild.bid,
      eid: guild.eid,
      exportBoundarySource: fixture.tier === 16 ? 'member_span' : 'reference_range',
      exportServerSequence: {
        prefix: '31',
        origin: 1,
        start: definition.start,
        end: definition.start + definition.size - 1,
      },
    })
    expect(current?.name).not.toBe(`源采样别名${definition.id}`)
  }
}

async function removeOwnedFixture(directory: string) {
  const resolved = path.resolve(directory)
  const tempRoot = path.resolve(os.tmpdir())
  const owned = resolved.startsWith(`${tempRoot}${path.sep}`)
    && path.basename(resolved).startsWith('xddq-current-region-boundary-http-')
  if (!owned) throw new Error(`refusing to remove unexpected fixture path: ${resolved}`)
  await rm(resolved, { recursive: true, force: true })
}

it.each([4, 8, 16, 32] as const)(
  'completes null current %s-server bounds from normal evidence before indexed XLSX export',
  async (tier) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-current-region-boundary-http-'))
    let child: ChildProcess | undefined
    try {
      const fixture = await buildFixture(directory, tier)
      const password = `Fixture${randomBytes(12).toString('hex')}`
      let running = await startFixture(directory, password)
      child = running.child
      const restart = async () => {
        if (child) await stop(child)
        child = undefined
        running = await startFixture(directory, password)
        child = running.child
      }
      const pairSize = tier * 2
      const initial = await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
      expect(initial.projection).toMatchObject({ refreshing: false, refreshFailed: false, persisted: true })
      for (const definition of fixture.definitions) {
        expect(initial.rows.find(row => row.id === definition.id), `public current row ${definition.id}`)
          .toMatchObject({ id: definition.id, size: tier, sourceRegionIds: [definition.id] })
      }
      await assertPublishedBoundaries(directory, fixture)

      const first = fixture.definitions[0]
      const second = fixture.definitions[1]
      const firstGuild = fixture.guilds.find(guild => guild.regionId === first.id)!
      const detail = await json<DetailResponse>(running.request,
        `/local-data/cross/${first.id}/union/${firstGuild.unionId}`)
      expect(detail.guild.region_id).toBe(first.id)
      expect(detail.access?.canExportMembers).toBe(true)
      expect(detail.access?.exportOptions).toEqual(expect.arrayContaining([
        expect.objectContaining({ scope: 'current', size: tier }),
        expect.objectContaining({ scope: 'next', size: pairSize }),
      ]))

      if (tier === 4) {
        // The missing 13..16 current slot remains a hard failure; 9..12 may
        // not compact against 17..20. The later 17+21 pair is still valid.
        await assertExport(running.request, directory, fixture, first.id, 'next', [first.id, second.id], [403, 405])
        await assertExport(running.request, directory, fixture, second.id, 'next', [first.id, second.id], [403, 405])
        await expectScopeStatus(running.request, fixture, 403, 'next', 409)
        await assertExport(running.request, directory, fixture, 405, 'next', [405, 406], [401, 403])
        await restart()
        await assertExport(running.request, directory, fixture, 406, 'next', [405, 406], [401, 403])
        await assertExport(running.request, directory, fixture, 401, 'next', [401, 402], [403, 405])
      } else if (tier === 8) {
        // Sparse one-member history is deliberately insufficient for a
        // member-span proof; exact reference endpoints and the complete
        // synthetic mountain index must complete the two 8-server ranges.
        await assertExport(running.request, directory, fixture, first.id, 'next', [first.id, second.id], [803, 804])
        await assertExport(running.request, directory, fixture, second.id, 'next', [first.id, second.id], [803, 804])
        await assertExport(running.request, directory, fixture, 803, 'next', [803, 804], [801, 802])
        await restart()
        await assertExport(running.request, directory, fixture, 804, 'next', [803, 804], [801, 802])
        await assertExport(running.request, directory, fixture, first.id, 'next', [first.id, second.id], [803, 804])
      } else if (tier === 16) {
        // Here IDs 1601 and 1603 are a numeric gap, while the complete member
        // evidence independently proves the same-tier contiguous physical
        // spans. Source-ID arithmetic must neither reject nor shift the pair.
        expect(fixture.definitions.slice(0, 2).map(row => row.id)).toEqual([1601, 1603])
        expect(fixture.guilds.slice(0, 2).map(guild => guild.memberServerIds.length)).toEqual([16, 16])
        await assertExport(running.request, directory, fixture, 1601, 'next', [1601, 1603], [1604, 1605])
        await assertExport(running.request, directory, fixture, 1603, 'next', [1601, 1603], [1604, 1605])
        await assertExport(running.request, directory, fixture, 1604, 'next', [1604, 1605], [1601, 1603])
        await restart()
        await assertExport(running.request, directory, fixture, 1605, 'next', [1604, 1605], [1601, 1603])
        await assertExport(running.request, directory, fixture, 1601, 'next', [1601, 1603], [1604, 1605])
      } else {
        // Both early and post-gap windows are checked through `next` and the
        // explicit region64 scope, with all neighboring groups excluded.
        await assertExport(running.request, directory, fixture, 3201, 'next', [3201, 3202], [3203, 3205, 3206])
        await assertExport(running.request, directory, fixture, 3202, 'next', [3201, 3202], [3203, 3205, 3206])
        await assertExport(running.request, directory, fixture, 3201, 'region64', [3201, 3202], [3203, 3205, 3206])
        await assertExport(running.request, directory, fixture, 3202, 'region64', [3201, 3202], [3203, 3205, 3206])

        // 65..96 cannot borrow missing 97..128. After that missing slot, the
        // original phase still pairs 129+161; another entirely absent 64
        // group does not change the later 257+289 pairing.
        await restart()
        await expectScopeStatus(running.request, fixture, 3203, 'next', 409)
        await assertExport(running.request, directory, fixture, 3205, 'next', [3205, 3206], [3203, 3209])
        await assertExport(running.request, directory, fixture, 3206, 'next', [3205, 3206], [3203, 3209])
        await assertExport(running.request, directory, fixture, 3205, 'region64', [3205, 3206], [3203, 3209])
        await restart()
        await assertExport(running.request, directory, fixture, 3205, 'region64', [3205, 3206], [3203, 3209])
        await assertExport(running.request, directory, fixture, 3206, 'next', [3205, 3206], [3203, 3209])
        await assertExport(running.request, directory, fixture, 3209, 'next', [3209, 3210], [3205, 3206])
        await restart()
        await assertExport(running.request, directory, fixture, 3210, 'region64', [3209, 3210], [3205, 3206])
      }
    } finally {
      if (child) await stop(child)
      await removeOwnedFixture(directory)
    }
  },
  180_000,
)

it('separates obsolete half-tier source folds before detail/current/next XLSX export and persists the result', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-current-region-boundary-http-'))
  let child: ChildProcess | undefined
  try {
    const definitions: SourceDefinition[] = [841, 842, 843, 844].map((id, index) => ({
      id, size: 8, declaredSize: 4, start: 1 + index * 8, sampleWidth: 0, members: 'complete',
    }))
    const fixture = await buildFixture(directory, 8, definitions)
    const password = `Fixture${randomBytes(12).toString('hex')}`
    let running = await startFixture(directory, password)
    child = running.child
    const list = await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    expect(list.projection).toMatchObject({ refreshing: false, refreshFailed: false, persisted: true })
    expect(list.rows).toHaveLength(4)
    const projectionPath = path.join(directory, 'runtime', 'cache', 'cross_projection.sqlite3')
    const stored = readStoredCrossProjection(projectionPath)!
    const snapshot = readStoredCrossProjectionSnapshot(projectionPath, stored.generationId)!
    expect(snapshot.catalog.regions).toHaveLength(4)
    for (const guild of fixture.guilds) {
      const owner = snapshot.catalog.regions.find(row => row.unionIds?.includes(guild.unionId))!
      expect(owner).toMatchObject({ size: 8, bid: guild.bid, eid: guild.eid, sourceRegionIds: [guild.regionId], unionIds: [guild.unionId] })
      const card = list.rows.find(row => row.alliances.some(alliance => alliance.unionId === guild.unionId))!
      expect(card).toMatchObject({ id: owner.id, size: 8 })
      expect(card.alliances.map(alliance => alliance.unionId)).toEqual([guild.unionId])
      const detail = await json<DetailResponse>(running.request, `/local-data/cross/${guild.regionId}/union/${guild.unionId}`)
      // Detail/storage identity stays on the original collection source;
      // its displayed name and export options use the physical current owner.
      expect(detail.guild).toMatchObject({ region_id: guild.regionId, region_name: card.label })
      expect(detail.access?.exportOptions).toEqual(expect.arrayContaining([
        expect.objectContaining({ scope: 'current', size: 8 }),
        expect.objectContaining({ scope: 'next', size: 16 }),
      ]))
    }
    await assertExport(running.request, directory, fixture, 841, 'current', [841], [842, 843, 844])
    await assertExport(running.request, directory, fixture, 841, 'next', [841, 842], [843, 844])
    await assertExport(running.request, directory, fixture, 842, 'next', [841, 842], [843, 844])
    await assertExport(running.request, directory, fixture, 843, 'next', [843, 844], [841, 842])
    const sources = JSON.parse(await readFile(path.join(directory, 'regions.json'), 'utf8')) as Array<Record<string, unknown>>
    expect(sources.map(row => row.size)).toEqual([4, 4, 4, 4])
    for (const row of sources) expect(row.bid).toBe(row.eid)
    const firstGeneration = stored.generationId
    await stop(child)
    child = undefined
    running = await startFixture(directory, password)
    child = running.child
    await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    expect(readStoredCrossProjection(projectionPath)?.generationId).toBe(firstGeneration)
    await assertExport(running.request, directory, fixture, 844, 'next', [843, 844], [841, 842])
    await assertExport(running.request, directory, fixture, 842, 'current', [842], [841, 843, 844])
  } finally {
    if (child) await stop(child)
    await removeOwnedFixture(directory)
  }
}, 90_000)
