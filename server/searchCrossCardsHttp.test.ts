import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import type { OwnedCrossRegion } from '../src/localData/ownedCrossRegions.ts'

// This HTTP contract uses only generated fixture files, database rows and login
// identity. It never reads the checkout runtime or starts a collector.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const observedAt = '2026-10-01T00:00:00.000Z'
const guilds = [
  { regionId: 900, unionId: '31201379940', name: 'fixture豪门A', first: 3120137, last: 3120140 },
  { regionId: 900, unionId: '31201389941', name: 'fixture同区C', first: 3120137, last: 3120140 },
  { regionId: 1561, unionId: '31201419942', name: 'fixture另区B', first: 3120141, last: 3120144 },
  { regionId: 1558, unionId: '31201381234', name: 'fixture单服升级D', first: 3120138, last: 3120138 },
]

interface CrossResponse {
  rows: OwnedCrossRegion[]
  total: number
  offset: number
  limit: number
  mergeRegions: Array<{ size: number | null; minSid: number | null; maxSid: number | null }>
  projection: { builtAt: string; refreshing: boolean; refreshFailed: boolean; persisted: boolean }
}

async function putJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value), 'utf8')
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null) return
  const exited = once(child, 'exit')
  child.stdin?.end('stop\n')
  const timer = setTimeout(() => child.kill(), 4000)
  try { await exited } finally { clearTimeout(timer) }
}

async function start(directory: string, password: string) {
  const child = spawn(process.execPath, [path.join(directory, 'bootstrap.mjs')], {
    windowsHide: true,
    // Do not leak a developer's real runtime overrides into this fixture.
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => (
        !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_')
      ))),
      NODE_ENV: 'test', WENDINGTAI_PROJECT_ROOT: directory,
      XDDQ_RUNTIME_ROOT: path.join(directory, 'runtime'),
      XDDQ_SCRIPTS_ROOT: path.join(root, 'runtime', 'scripts'),
      XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'),
      XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
      XDDQ_HISTORY_DB: path.join(directory, 'history.sqlite3'),
      XDDQ_REGION_MERGE_STATE_FILE: path.join(directory, 'merge-state.json'),
      WENDINGTAI_AUTH_DB: path.join(directory, 'auth.sqlite3'),
      WENDINGTAI_ADMIN_SEED: path.join(directory, 'no-real-admin-seed.json'),
      WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin', WENDINGTAI_ADMIN_PASSWORD: password,
      WENDINGTAI_AUDIT_ROOT: path.join(directory, 'logs'), XDDQ_PYTHON: python,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error(`fixture start timeout: ${stderr}`)) }, 15000)
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('exit', () => { clearTimeout(timer); reject(new Error(`fixture exited: ${stderr}`)) })
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
      const match = stdout.match(/\{"port":(\d+)\}/)
      if (match) { clearTimeout(timer); resolve(Number(match[1])) }
    })
  })
  const base = `http://127.0.0.1:${port}`
  const login = await fetch(`${base}/api/user/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ username: 'fixtureadmin', password }),
  })
  if (login.status !== 200) {
    const message = await login.text()
    await stop(child)
    throw new Error(`fixture login status ${login.status}: ${message}`)
  }
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || ''
  const request = (route: string) => fetch(`${base}${route}`, {
    headers: { Cookie: cookie }, signal: AbortSignal.timeout(20000),
  })
  return { child, request }
}

async function cleanupFixtureDirectory(directory: string) {
  const tempRoot = path.resolve(os.tmpdir())
  const tempDirectory = path.resolve(directory)
  if (path.dirname(tempDirectory) !== tempRoot
    || !path.basename(tempDirectory).startsWith('xddq-search-cross-cards-http-')) {
    throw new Error(`refusing to remove unexpected fixture directory: ${tempDirectory}`)
  }
  await rm(tempDirectory, { recursive: true, force: true })
}

it('searches and paginates full cross cards through the same HTTP projection', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-search-cross-cards-http-'))
  let child: ChildProcess | undefined
  try {
    const outputRoot = path.join(directory, 'runtime', 'outputs')
    const source = { id: 900, name: '归隐9-飞羽20', bid: 3120129, eid: 3120160 }
    const upgradedSingle = {
      id: 1558, label: '归隐山18服', size: 1, bandLabel: '不合区', min_sid: 1007, max_sid: 1007,
      alliances: [{ union_id: guilds[3].unionId }],
    }
    const confirmedSingle = {
      id: 1561, label: '飞羽山1服', size: 1, bandLabel: '不合区', min_sid: 1008, max_sid: 1008,
      alliances: [{ union_id: guilds[2].unionId }],
    }
    const display = { id: 2252, label: '飞羽山11服', size: 1, bandLabel: '不合区', min_sid: 1008, max_sid: 1008 }
    const existing = {
      id: 700, name: 'fixture既有32跨服', bid: 3120097, eid: 3120128,
      size: 32, band_label: '32合区', sort_order: 700, min_sid: 1005, max_sid: 1007,
    }
    const existingGuild = {
      unionId: '31200971234', name: 'fixture普通32合',
      servers: [3120097, 3120100, 3120106, 3120110, 3120116],
    }
    const mountains = [
      ...Array.from({ length: 6 }, (_, index) => ({
        sid: 1001 + index, name: `fixture山${index + 1}`,
        bid: 3120001 + index * 20, eid: 3120020 + index * 20,
      })),
      { sid: 1007, name: '归隐山', bid: 3120121, eid: 3120140 },
      { sid: 1008, name: '飞羽山', bid: 3120141, eid: 3120160 },
    ]
    await putJson(path.join(directory, 'regions.json'), [existing, source, {
      id: 2252, name: '飞羽山11服', bid: 3120151, eid: 3120151, size: 1,
    }, { ...upgradedSingle, name: upgradedSingle.label }])
    await putJson(path.join(directory, 'mountains.json'), { mountains })
    await putJson(path.join(outputRoot, 'reference_union_index', 'reference_union_index_latest.json'), {
      capturedAt: observedAt, mountains, regions: [{
        ...existing, label: existing.name, bandLabel: '32合区',
      }, upgradedSingle, confirmedSingle, display], unions: [],
    })
    const artifact = path.join(outputRoot, 'full_union_pool', 'full_union_data_latest.json')
    await putJson(artifact, {
      completedAt: observedAt,
      results: [...guilds.map((guild) => ({
        status: 'success', union_id: guild.unionId, server_id: Number(guild.unionId.slice(0, 7)),
        source_region_id: guild.regionId, alliance_name: guild.name, total_power_raw: '100000000',
        member_count: 4, queried_at: observedAt,
      })), {
        status: 'success', union_id: existingGuild.unionId, server_id: 3120097,
        source_region_id: existing.id, alliance_name: existingGuild.name,
        total_power_raw: '100000000', member_count: 5, queried_at: observedAt,
      }],
    })
    const database = path.join(directory, 'history.sqlite3')
    execFileSync(python, [path.join(root, 'runtime', 'scripts', 'history_db.py'), '--db-path', database,
      'import-full-union-pool', '--artifact', artifact], { windowsHide: true })
    const db = new DatabaseSync(database)
    try {
      const insert = db.prepare(`insert into member_union_status
        (region_id,union_id,player_id,server_id,player_name,union_name,last_power,first_seen_at,last_seen_at)
        values (?,?,?,?,?,?,'1000000',?,?)`)
      for (const guild of guilds) {
        for (let server = guild.first; server <= guild.last; server++) {
          insert.run(guild.regionId, guild.unionId, `${server}${guild.unionId.slice(-4)}`, server,
            `fixture角色${server}`, guild.name, observedAt, observedAt)
        }
      }
      const insertExisting = db.prepare(`insert into member_union_status
        (region_id,union_id,player_id,server_id,player_name,union_name,last_power,first_seen_at,last_seen_at)
        values (700,?,?,?,?,?,'1000000',?,?)`)
      for (const server of existingGuild.servers) {
        insertExisting.run(existingGuild.unionId, `${server}1234`, server,
          `fixture普通角色${server}`, existingGuild.name, observedAt, observedAt)
      }
    } finally { db.close() }

    const compiled = path.join(directory, 'application.mjs')
    await build({ entryPoints: [path.join(root, 'server', 'application.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22', outfile: compiled, logLevel: 'silent' })
    await build({ entryPoints: [path.join(root, 'server', 'crossProjectionWorker.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22',
      outfile: path.join(directory, 'crossProjectionWorker.mjs'), logLevel: 'silent' })
    await build({ entryPoints: [path.join(root, 'server', 'crossProjectionStoreWorker.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22',
      outfile: path.join(directory, 'crossProjectionStoreWorker.mjs'), logLevel: 'silent' })
    await writeFile(path.join(directory, 'bootstrap.mjs'), `
      import { createServer } from 'node:http';
      import { createWendingtaiApplication } from ${JSON.stringify(pathToFileURL(compiled).href)};
      const app=createWendingtaiApplication();
      const server=createServer((req,res)=>app.handler(req,res));
      server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:server.address().port})));
      process.stdin.once('data',()=>{server.closeAllConnections();server.close(()=>{app.close();process.exit(0)})});
    `, 'utf8')

    const password = `Fixture${randomBytes(12).toString('hex')}`
    const running = await start(directory, password)
    child = running.child
    const json = async <T>(route: string): Promise<T> => {
      const response = await running.request(route)
      const body = await response.json()
      expect(response.status, `${route}: ${JSON.stringify(body)}`).toBe(200)
      return body as T
    }

    const all = await json<CrossResponse>('/local-data/cross/regions?all=1')
    const target = all.rows.find((card) => card.alliances.some((alliance) => alliance.unionId === guilds[0].unionId))
    expect(target).toBeDefined()
    expect(target!.alliances.map((alliance) => alliance.unionId)).toEqual(expect.arrayContaining([
      guilds[0].unionId, guilds[1].unionId, guilds[3].unionId,
    ]))

    const search = async (query: string) => json<CrossResponse>(
      `/local-data/cross/regions?q=${encodeURIComponent(query)}&offset=0&limit=50`,
    )
    for (const query of [target!.label, String(target!.id), guilds[0].name, guilds[0].unionId]) {
      const result = await search(query)
      expect(result.total).toBe(1)
      // Full equality proves card metadata and every subordinate alliance are
      // retained when only one nested alliance matches the query.
      expect(result.rows).toEqual([target])
    }

    const allMatching = await json<CrossResponse>('/local-data/cross/regions?all=1&q=fixture')
    expect(allMatching.total).toBe(allMatching.rows.length)
    expect(allMatching.total).toBeGreaterThan(1)
    const paged: OwnedCrossRegion[] = []
    for (let offset = 0; offset < allMatching.total; offset += 1) {
      const page = await json<CrossResponse>(`/local-data/cross/regions?q=fixture&offset=${offset}&limit=1`)
      expect(page.total).toBe(allMatching.total)
      expect(page.offset).toBe(offset)
      expect(page.limit).toBe(1)
      expect(page.rows).toHaveLength(1)
      paged.push(...page.rows)
    }
    expect(paged).toEqual(allMatching.rows)
  } finally {
    if (child) await stop(child)
    await cleanupFixtureDirectory(directory)
  }
})
