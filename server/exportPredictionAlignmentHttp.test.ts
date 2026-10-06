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

// This is an isolated HTTP regression fixture.  It deliberately describes a
// trusted, phase-shifted 32-range followed by four 16-ranges; no production
// runtime, output, credential or network data is read by the child process.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const observedAt = '2026-10-03T00:00:00.000Z'
const sequenceBase = 3_110_001

const sourceDefinitions = [
  { id: 101, size: 32 as const, bid: 3_110_017, minSid: 1, maxSid: 2 },
  { id: 102, size: 16 as const, bid: 3_110_049, minSid: 3, maxSid: 3 },
  { id: 103, size: 16 as const, bid: 3_110_065, minSid: 4, maxSid: 4 },
  { id: 104, size: 16 as const, bid: 3_110_081, minSid: 5, maxSid: 5 },
  { id: 105, size: 16 as const, bid: 3_110_097, minSid: 6, maxSid: 6 },
] as const

interface CrossCard {
  id: number
  label: string
  size: number
  bandLabel: string
  minSid: number | null
  maxSid: number | null
  alliances: Array<{ unionId: string; sourceRegionId: number }>
}

interface CrossResponse {
  rows: CrossCard[]
  mergeRegions: Array<{ size: number | null; minSid: number | null; maxSid: number | null }>
  projection: { builtAt: string; refreshing: boolean; refreshFailed: boolean; persisted: boolean }
}

interface FixtureGuild {
  regionId: number
  unionId: string
  name: string
  serverId: number
  playerId: string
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
    }, 15_000)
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
    signal: AbortSignal.timeout(20_000),
  })
  return { child, request }
}

function unionFor(regionId: number, serverId: number): FixtureGuild {
  return {
    regionId,
    // Seven-digit server id plus a four-digit fixture suffix keeps the same
    // union-id prefix semantics as the real API.
    unionId: `${serverId}${String(regionId).padStart(4, '0')}`,
    name: `fixture妖盟${regionId}`,
    serverId,
    playerId: `fixture-player-${regionId}`,
  }
}

function guildForRegion(regionId: number): FixtureGuild {
  const region = sourceDefinitions.find(item => item.id === regionId)
  if (!region) throw new Error(`unknown fixture region ${regionId}`)
  return unionFor(region.id, region.bid)
}

function referenceRegion(region: typeof sourceDefinitions[number], guild: FixtureGuild) {
  return {
    id: region.id,
    label: `拓扑山${region.minSid}-拓扑山${region.maxSid}`,
    size: region.size,
    bandLabel: `${region.size}合区`,
    min_sid: region.minSid,
    max_sid: region.maxSid,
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
    total_power_raw: '100000000',
    member_count: 1,
    queried_at: observedAt,
  }
}

async function buildFixture(directory: string, guilds: readonly FixtureGuild[]) {
  const outputRoot = path.join(directory, 'runtime', 'outputs')
  const regions = sourceDefinitions.map((region, index) => ({
    id: region.id,
    name: `拓扑山${region.minSid}-拓扑山${region.maxSid}`,
    display_name: `拓扑山${region.minSid}-拓扑山${region.maxSid}`,
    sort_order: index + 1,
    bid: region.bid,
    eid: region.bid + region.size - 1,
    min_sid: region.minSid,
    max_sid: region.maxSid,
    size: region.size,
    band_label: `${region.size}合区`,
  }))
  const mountains = Array.from({ length: 6 }, (_, index) => ({
    sid: index + 1,
    name: `拓扑山${index + 1}`,
    bid: sequenceBase + index * 20,
    eid: sequenceBase + index * 20 + 19,
  }))
  const reference = {
    capturedAt: observedAt,
    mountains,
    regions: sourceDefinitions.map(region => referenceRegion(region, guildForRegion(region.id))),
  }
  const artifact = path.join(outputRoot, 'full_union_pool', 'full_union_data_latest.json')
  await putJson(path.join(directory, 'regions.json'), regions)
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
      statusInsert.run(guild.regionId, guild.unionId, guild.playerId, guild.serverId,
        `fixture成员${guild.regionId}`, guild.name, observedAt, observedAt)
      dailyInsert.run(guild.playerId, observedAt.slice(0, 10), observedAt, guild.regionId,
        guild.unionId, guild.serverId, `fixture成员${guild.regionId}`, guild.name, '1000000')
    }
  } finally {
    db.close()
  }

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

async function removeOwnedFixture(directory: string) {
  const resolvedDirectory = path.resolve(directory)
  const tempRoot = path.resolve(os.tmpdir())
  const isOwnedFixtureDirectory = resolvedDirectory.startsWith(`${tempRoot}${path.sep}`)
    && path.basename(resolvedDirectory).startsWith('xddq-export-prediction-http-')
  if (!isOwnedFixtureDirectory) {
    throw new Error(`refusing to remove unexpected fixture path: ${resolvedDirectory}`)
  }
  await rm(resolvedDirectory, { recursive: true, force: true })
}

it('keeps phase-shifted 32 predictions aligned through the real HTTP export route', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-export-prediction-http-'))
  let child: ChildProcess | undefined
  try {
    const guilds = sourceDefinitions.map(region => guildForRegion(region.id))
    await buildFixture(directory, guilds)
    const password = `Fixture${randomBytes(12).toString('hex')}`
    let running = await startFixture(directory, password)
    child = running.child
    const json = async <T>(route: string): Promise<T> => {
      const response = await running.request(route)
      const result = await response.json()
      expect(response.status, `${route}: ${JSON.stringify(result)}`).toBe(200)
      return result as T
    }

    const initial = await json<CrossResponse>('/local-data/cross/regions?all=1')
    expect(initial.projection).toMatchObject({ refreshing: false, refreshFailed: false, persisted: true })
    expect(initial.mergeRegions).toEqual([
      { size: 32, minSid: 1, maxSid: 2 },
      { size: 16, minSid: 3, maxSid: 3 },
      { size: 16, minSid: 4, maxSid: 4 },
      { size: 16, minSid: 5, maxSid: 5 },
      { size: 16, minSid: 6, maxSid: 6 },
    ])
    for (const definition of sourceDefinitions) {
      const guild = guildForRegion(definition.id)
      const card = initial.rows.find(row => row.alliances.some(alliance => alliance.unionId === guild.unionId))
      expect(card, `missing card for ${definition.id}`).toMatchObject({
        id: definition.id,
        size: definition.size,
        bandLabel: `${definition.size}合区`,
      })
      expect(card?.alliances).toEqual(expect.arrayContaining([
        expect.objectContaining({ unionId: guild.unionId, sourceRegionId: definition.id }),
      ]))
    }

    const assertExportContainsExactly = async (
      entry: number,
      scope: 'self' | 'current' | 'next' | 'region32',
      included: number[],
      excluded: number[],
    ) => {
      const entryGuild = guildForRegion(entry)
      const text = await exportText(running.request, directory, entry, entryGuild.unionId, scope)
      for (const id of included) expect(text).toContain(guildForRegion(id).name)
      for (const id of excluded) expect(text).not.toContain(guildForRegion(id).name)
      for (const id of included) expect(text).toContain(`fixture成员${id}`)
      for (const id of excluded) expect(text).not.toContain(`fixture成员${id}`)
    }

    // The maintained 32 row is an anchor.  Its phase means 103 belongs with
    // 102 and 104 belongs with 105, not with the natural 3110065-3110096 pair.
    await assertExportContainsExactly(103, 'next', [102, 103], [101, 104, 105])
    await assertExportContainsExactly(103, 'region32', [102, 103], [101, 104, 105])
    await assertExportContainsExactly(104, 'next', [104, 105], [101, 102, 103])
    await assertExportContainsExactly(104, 'region32', [104, 105], [101, 102, 103])

    await stop(child)
    child = undefined
    running = await startFixture(directory, password)
    child = running.child
    const restartedCross = await json<CrossResponse>('/local-data/cross/regions?all=1')
    expect(restartedCross.mergeRegions).toEqual(initial.mergeRegions)
    const restartedText = await exportText(
      running.request,
      directory,
      103,
      guildForRegion(103).unionId,
      'next',
    )
    expect(restartedText).toContain(guildForRegion(102).name)
    expect(restartedText).toContain(guildForRegion(103).name)
    expect(restartedText).not.toContain(guildForRegion(104).name)
    expect(restartedText).not.toContain(guildForRegion(105).name)
    // A current 16-range and a self export must remain the original single
    // 16-range entry rather than expanding to the predicted 32-range pair.
    await assertExportContainsExactly(103, 'self', [103], [101, 102, 104, 105])
    await assertExportContainsExactly(103, 'current', [103], [101, 102, 104, 105])
  } finally {
    if (child) await stop(child)
    await removeOwnedFixture(directory)
  }
}, 60_000)
