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

// This file exercises the actual application route rather than only
// resolveExportRegions().  Every fixture is synthetic and is created beneath
// a guarded temporary directory; no runtime, credentials, or network data is
// read from the user's checkout.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const observedAt = '2026-10-03T00:00:00.000Z'

type MergeSize = 4 | 8 | 16

interface SourceDefinition {
  id: number
  size: MergeSize
  bid: number
  minSid: number
  maxSid: number
  homeServerId?: number
  memberServerIds?: number[]
}

interface FixtureGuild {
  regionId: number
  unionId: string
  name: string
  serverId: number
  memberServerIds: number[]
}

interface CrossAlliance {
  unionId: string
  sourceRegionId: number
  name?: string
}

interface CrossCard {
  id: number
  label: string
  size: number
  bandLabel: string
  minSid: number | null
  maxSid: number | null
  alliances: CrossAlliance[]
}

interface CrossResponse {
  rows: CrossCard[]
  mergeRegions: Array<{ size: number | null; minSid: number | null; maxSid: number | null }>
  projection: { builtAt: string; refreshing: boolean; refreshFailed: boolean; persisted: boolean }
}

interface DetailResponse {
  guild: {
    region_id: number
    region_name: string
  }
  members: Array<{ server_id?: number | null; name?: string }>
}

function unionIdFor(serverId: number, regionId: number): string {
  // Seven-digit server IDs plus a four-digit fixture suffix exercise the same
  // union-id prefix rule as the current production data format.
  return `${serverId}${String(regionId).padStart(4, '0')}`
}

function guildFor(definition: SourceDefinition): FixtureGuild {
  const serverId = definition.homeServerId ?? definition.bid
  return {
    regionId: definition.id,
    unionId: unionIdFor(serverId, definition.id),
    name: `fixture妖盟${definition.id}`,
    serverId,
    memberServerIds: definition.memberServerIds || [serverId],
  }
}

function referenceRegion(definition: SourceDefinition, guild: FixtureGuild) {
  const first = definition.minSid
  const last = definition.maxSid
  return {
    id: definition.id,
    label: mountainLabel(first, last),
    size: definition.size,
    bandLabel: `${definition.size}合区`,
    min_sid: first,
    max_sid: last,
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

const mountainTokens = [
  '甲', '乙', '丙', '丁', '戊', '己', '庚', '辛',
  '壬', '癸', '子', '丑', '寅', '卯', '辰', '巳',
]

function mountainLabel(minSid: number, maxSid: number): string {
  return `${mountainTokens[minSid - 1]}山${minSid}服-${mountainTokens[maxSid - 1]}山${maxSid}服`
}

function sourceRows(definitions: readonly SourceDefinition[]) {
  return definitions.map((definition, index) => ({
    id: definition.id,
    name: mountainLabel(definition.minSid, definition.maxSid),
    display_name: mountainLabel(definition.minSid, definition.maxSid),
    sort_order: index + 1,
    bid: definition.bid,
    eid: definition.bid + definition.size - 1,
    min_sid: definition.minSid,
    max_sid: definition.maxSid,
    size: definition.size,
    band_label: `${definition.size}合区`,
  }))
}

function mountainRows(baseServerId: number, count = 16) {
  // Four servers per mountain gives deterministic labels while keeping each
  // fixture inside one canonical seven-digit numbering sequence.
  return Array.from({ length: count }, (_, index) => ({
    sid: index + 1,
    name: `${mountainTokens[index] || `山${index + 1}`}山`,
    bid: baseServerId + index * 4,
    eid: baseServerId + index * 4 + 3,
  }))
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

async function buildFixture(
  directory: string,
  definitions: readonly SourceDefinition[],
  mountainBase: number,
) {
  const guilds = definitions.map(guildFor)
  const mountains = mountainRows(mountainBase)
  const reference = {
    capturedAt: observedAt,
    mountains,
    regions: definitions.map(definition => (
      referenceRegion(definition, guilds.find(guild => guild.regionId === definition.id)!)
    )),
  }
  const outputRoot = path.join(directory, 'runtime', 'outputs')
  const artifact = path.join(outputRoot, 'full_union_pool', 'full_union_data_latest.json')
  await putJson(path.join(directory, 'regions.json'), sourceRows(definitions))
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
        const playerId = `fixture-player-${guild.regionId}-${index}`
        const name = memberName(guild, serverId)
        statusInsert.run(guild.regionId, guild.unionId, playerId, serverId, name, guild.name, observedAt, observedAt)
        dailyInsert.run(playerId, observedAt.slice(0, 10), observedAt, guild.regionId, guild.unionId,
          serverId, name, guild.name, '1000000')
      })
    }
  } finally {
    db.close()
  }

  await buildApplication(directory)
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
  scope: 'self' | 'current' | 'next' | 'region32',
): Promise<string> {
  const response = await request(`/local-data/cross/${regionId}/union/${unionId}/export?scope=${scope}`)
  const body = await response.arrayBuffer()
  expect(response.status, `${regionId}/${scope} export status`).toBe(200)
  expect(response.headers.get('content-type')).toContain('spreadsheetml')
  const file = path.join(directory, `${regionId}-${scope}.xlsx`)
  await writeFile(file, Buffer.from(body))
  return xlsxText(file)
}

async function assertExportContainsExactly(
  request: (route: string) => Promise<Response>,
  directory: string,
  definitions: readonly SourceDefinition[],
  entry: number,
  scope: 'self' | 'current' | 'next' | 'region32',
  included: number[],
  excluded: number[],
) {
  const guildById = new Map(definitions.map(definition => [definition.id, guildFor(definition)]))
  const entryGuild = guildById.get(entry)
  if (!entryGuild) throw new Error(`unknown entry guild ${entry}`)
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

async function json<T>(request: (route: string) => Promise<Response>, route: string): Promise<T> {
  const response = await request(route)
  const value = await response.json() as T
  expect(response.status, `${route}: ${JSON.stringify(value)}`).toBe(200)
  return value
}

async function removeOwnedFixture(directory: string) {
  const resolvedDirectory = path.resolve(directory)
  const tempRoot = path.resolve(os.tmpdir())
  const owned = resolvedDirectory.startsWith(`${tempRoot}${path.sep}`)
    && path.basename(resolvedDirectory).startsWith('xddq-merge-all-tiers-http-')
  if (!owned) throw new Error(`refusing to remove unexpected fixture path: ${resolvedDirectory}`)
  await rm(resolvedDirectory, { recursive: true, force: true })
}

const fourToEightDefinitions: SourceDefinition[] = [
  // The known 8-range deliberately starts at +4.  The 4-ranges must therefore
  // pair as 13..20 and 21..28, not by the natural base-3310001 phase.
  { id: 4101, size: 8, bid: 3_310_005, minSid: 2, maxSid: 3 },
  { id: 4102, size: 4, bid: 3_310_013, minSid: 4, maxSid: 4 },
  { id: 4103, size: 4, bid: 3_310_017, minSid: 5, maxSid: 5 },
  { id: 4104, size: 4, bid: 3_310_021, minSid: 6, maxSid: 6 },
  { id: 4105, size: 4, bid: 3_310_025, minSid: 7, maxSid: 7 },
]

const eightToSixteenDefinitions: SourceDefinition[] = [
  // The known 16-range starts at +8.  The following 8-ranges must pair as
  // 25..40 and 41..56, preserving the actual 16 phase.
  { id: 4201, size: 16, bid: 3_320_009, minSid: 3, maxSid: 6 },
  { id: 4202, size: 8, bid: 3_320_025, minSid: 7, maxSid: 8 },
  { id: 4203, size: 8, bid: 3_320_033, minSid: 9, maxSid: 10 },
  { id: 4204, size: 8, bid: 3_320_041, minSid: 11, maxSid: 12 },
  { id: 4205, size: 8, bid: 3_320_049, minSid: 13, maxSid: 14 },
]

const memberSpanDefinitions: SourceDefinition[] = [
  { id: 4301, size: 16, bid: 3_300_001, minSid: 1, maxSid: 4,
    homeServerId: 3_300_001 },
  { id: 4302, size: 16, bid: 3_300_017, minSid: 5, maxSid: 8,
    // The union's home is the final server in source 4302; its member span
    // covers source 4302+4303 exactly.
    homeServerId: 3_300_032,
    memberServerIds: Array.from({ length: 32 }, (_, index) => 3_300_017 + index) },
  { id: 4303, size: 16, bid: 3_300_033, minSid: 9, maxSid: 12,
    homeServerId: 3_300_033 },
  { id: 4304, size: 16, bid: 3_300_049, minSid: 13, maxSid: 16,
    homeServerId: 3_300_049 },
]

it('validates the phase-shifted 4-to-8 predictions through HTTP and XLSX', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-merge-all-tiers-http-'))
  let child: ChildProcess | undefined
  try {
    await buildFixture(directory, fourToEightDefinitions, 3_310_001)
    const password = `Fixture${randomBytes(12).toString('hex')}`
    const running = await startFixture(directory, password)
    child = running.child
    const initial = await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    expect(initial.projection).toMatchObject({ refreshing: false, refreshFailed: false, persisted: true })
    expect(initial.mergeRegions).toEqual([
      { size: 8, minSid: 2, maxSid: 3 },
      { size: 4, minSid: 4, maxSid: 4 },
      { size: 4, minSid: 5, maxSid: 5 },
      { size: 4, minSid: 6, maxSid: 6 },
      { size: 4, minSid: 7, maxSid: 7 },
    ])
    await assertExportContainsExactly(running.request, directory, fourToEightDefinitions,
      4102, 'next', [4102, 4103], [4101, 4104, 4105])
    await assertExportContainsExactly(running.request, directory, fourToEightDefinitions,
      4103, 'next', [4102, 4103], [4101, 4104, 4105])
    await assertExportContainsExactly(running.request, directory, fourToEightDefinitions,
      4104, 'next', [4104, 4105], [4101, 4102, 4103])
    await assertExportContainsExactly(running.request, directory, fourToEightDefinitions,
      4105, 'next', [4104, 4105], [4101, 4102, 4103])
  } finally {
    if (child) await stop(child)
    await removeOwnedFixture(directory)
  }
}, 90_000)

it('validates the phase-shifted 8-to-16 predictions through HTTP and XLSX', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-merge-all-tiers-http-'))
  let child: ChildProcess | undefined
  try {
    await buildFixture(directory, eightToSixteenDefinitions, 3_320_001)
    const password = `Fixture${randomBytes(12).toString('hex')}`
    const running = await startFixture(directory, password)
    child = running.child
    const initial = await json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    expect(initial.projection).toMatchObject({ refreshing: false, refreshFailed: false, persisted: true })
    expect(initial.mergeRegions).toEqual([
      { size: 16, minSid: 3, maxSid: 6 },
      { size: 8, minSid: 7, maxSid: 8 },
      { size: 8, minSid: 9, maxSid: 10 },
      { size: 8, minSid: 11, maxSid: 12 },
      { size: 8, minSid: 13, maxSid: 14 },
    ])
    await assertExportContainsExactly(running.request, directory, eightToSixteenDefinitions,
      4202, 'next', [4202, 4203], [4201, 4204, 4205])
    await assertExportContainsExactly(running.request, directory, eightToSixteenDefinitions,
      4203, 'next', [4202, 4203], [4201, 4204, 4205])
    await assertExportContainsExactly(running.request, directory, eightToSixteenDefinitions,
      4204, 'next', [4204, 4205], [4201, 4202, 4203])
    await assertExportContainsExactly(running.request, directory, eightToSixteenDefinitions,
      4205, 'next', [4204, 4205], [4201, 4202, 4203])
  } finally {
    if (child) await stop(child)
    await removeOwnedFixture(directory)
  }
}, 90_000)

it('keeps a member-span 32-group on 3300017..3300048 across API, detail, and export restart', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-merge-all-tiers-http-'))
  let child: ChildProcess | undefined
  try {
    await buildFixture(directory, memberSpanDefinitions, 3_300_001)
    const password = `Fixture${randomBytes(12).toString('hex')}`
    let running = await startFixture(directory, password)
    child = running.child
    const readCross = () => json<CrossResponse>(running.request, '/local-data/cross/regions?all=1')
    const initial = await readCross()
    expect(initial.projection).toMatchObject({ refreshing: false, refreshFailed: false, persisted: true })
    const union2 = guildFor(memberSpanDefinitions[1])
    const union3 = guildFor(memberSpanDefinitions[2])
    const union1 = guildFor(memberSpanDefinitions[0])
    const memberSpanCard = initial.rows.find(row => row.alliances.some(alliance => alliance.unionId === union2.unionId))
    expect(memberSpanCard).toMatchObject({
      size: 32,
      minSid: 5,
      maxSid: 12,
    })
    expect(memberSpanCard?.alliances).toEqual(expect.arrayContaining([
      expect.objectContaining({ unionId: union2.unionId, sourceRegionId: 4302 }),
      expect.objectContaining({ unionId: union3.unionId, sourceRegionId: 4303 }),
    ]))
    expect(memberSpanCard?.alliances.some(alliance => alliance.unionId === union1.unionId)).toBe(false)
    expect(initial.rows.find(row => row.alliances.some(alliance => alliance.unionId === union1.unionId)))
      .toMatchObject({ id: expect.any(Number), size: 16 })

    const detail = await json<DetailResponse>(running.request,
      `/local-data/cross/4302/union/${union2.unionId}`)
    expect(detail.guild).toMatchObject({ region_id: 4302, region_name: memberSpanCard!.label })
    expect(detail.members.map(member => member.server_id).sort((left, right) => Number(left) - Number(right)))
      .toEqual(memberSpanDefinitions[1].memberServerIds!.slice().sort((left, right) => left - right))

    await assertExportContainsExactly(running.request, directory, memberSpanDefinitions,
      4302, 'current', [4302, 4303], [4301, 4304])
    await assertExportContainsExactly(running.request, directory, memberSpanDefinitions,
      4302, 'region32', [4302, 4303], [4301, 4304])

    await stop(child)
    child = undefined
    running = await startFixture(directory, password)
    child = running.child
    const restarted = await readCross()
    expect(restarted.mergeRegions).toEqual(initial.mergeRegions)
    const restartedCard = restarted.rows.find(row => row.alliances.some(alliance => alliance.unionId === union2.unionId))
    expect(restartedCard).toMatchObject({
      size: 32,
      minSid: 5,
      maxSid: 12,
    })
    expect(restartedCard?.alliances).toEqual(expect.arrayContaining([
      expect.objectContaining({ unionId: union2.unionId, sourceRegionId: 4302 }),
      expect.objectContaining({ unionId: union3.unionId, sourceRegionId: 4303 }),
    ]))
    await assertExportContainsExactly(running.request, directory, memberSpanDefinitions,
      4302, 'current', [4302, 4303], [4301, 4304])
  } finally {
    if (child) await stop(child)
    await removeOwnedFixture(directory)
  }
}, 120_000)
