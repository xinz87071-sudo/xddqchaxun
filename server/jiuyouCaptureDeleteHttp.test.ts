import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { saveJiuyouDatabaseStoreAtPath } from './jiuyouDatabase.ts'
import type { JiuyouCapture } from './jiuyou.ts'
import type { JiuyouZonePowerBoard } from '../src/localData/types.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function capture(id: string, zone: number, published = true): JiuyouCapture {
  const createdAt = '2026-10-03T04:00:00Z'
  const rangeIndex = (zone - 1) * 2 + (zone === 1 ? 1 : 2)
  return {
    id,
    accountId: `private-${id}`,
    eventMonth: '2026-10',
    weekIndex: 1,
    resultWeekIndex: 0,
    createdAt,
    reviewedAt: published ? createdAt : null,
    publishedAt: published ? createdAt : null,
    status: published ? 'confirmed' : 'pending_review',
    zone,
    half: zone === 1 ? 'upper' : 'lower',
    detectedZone: zone,
    detectedHalf: zone === 1 ? 'upper' : 'lower',
    primaryGameType: 2,
    primaryGroupId: rangeIndex * 100000 + 1,
    hasSettledScores: false,
    groups: [rangeIndex * 100000 + 1, rangeIndex * 100000 + 2].map((groupId, index) => ({
      gameType: 2,
      groupId,
      groupLabel: `${id}-group-${index + 1}`,
      tier: 'divine',
      alliances: [{ seedRank: 1, unionId: String(zone * 10 + index), name: `${id}-union-${index + 1}`,
        leaderName: `${id}-leader-${index + 1}`, power: '12345678901234567890', score: null, overallRank: null }],
    })),
  }
}

async function createFixture(captures: JiuyouCapture[]) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'jiuyou-delete-http-'))
  const runtime = path.join(directory, 'runtime')
  const outputs = path.join(runtime, 'outputs')
  const database = path.join(runtime, 'data', 'jiuyou.sqlite3')
  const capturesFile = path.join(outputs, 'jiuyou_admin', 'captures.json')
  const archiveFile = path.join(outputs, 'jiuyou_admin', 'exports', 'original-export.json')
  const jobArchiveFile = path.join(outputs, 'jiuyou_jobs', 'original-job.json')
  const runtimeAccountsFile = path.join(runtime, 'secrets', 'cross_accounts.local.json')
  const privateAccountsFile = path.join(runtime, 'secrets', 'cross_accounts.private.csv')
  await mkdir(path.join(runtime, 'secrets'), { recursive: true })
  await mkdir(path.join(runtime, 'config'), { recursive: true })
  await mkdir(path.dirname(capturesFile), { recursive: true })
  await mkdir(path.dirname(archiveFile), { recursive: true })
  await mkdir(path.dirname(jobArchiveFile), { recursive: true })
  await mkdir(path.join(outputs, 'reference_union_index'), { recursive: true })
  await mkdir(path.join(outputs, 'full_union_pool'), { recursive: true })
  await mkdir(path.join(outputs, 'registration_discovery'), { recursive: true })
  await writeFile(path.join(runtime, 'config', 'jiuyou_schedule.json'), JSON.stringify({ enabled: false, scheduleMode: 'manual' }))
  await writeFile(path.join(directory, 'regions.json'), '[]')
  await writeFile(path.join(directory, 'mountains.json'), '{}')
  await writeFile(path.join(outputs, 'reference_union_index', 'reference_union_index_latest.json'), '{}')
  await writeFile(path.join(outputs, 'full_union_pool', 'full_union_data_latest.json'), '{}')
  await writeFile(path.join(outputs, 'registration_discovery', 'discovered_unions.json'), '{}')
  await writeFile(capturesFile, JSON.stringify({ version: 1, captures }))
  await writeFile(archiveFile, '{"archive":"original-export","captureId":"target-card"}')
  await writeFile(jobArchiveFile, '{"archive":"original-job","captureId":"target-card"}')
  await writeFile(runtimeAccountsFile, '[{"id":"runtime-account","account":"fixture"}]')
  await writeFile(privateAccountsFile, 'account,password\nfixture,keep-exact\n')
  saveJiuyouDatabaseStoreAtPath(database, { version: 1, captures })
  for (const entry of ['application', 'crossProjectionWorker', 'crossProjectionStoreWorker']) {
    await build({ entryPoints: [path.join(root, 'server', `${entry}.ts`)], bundle: true,
      platform: 'node', format: 'esm', target: 'node22', outfile: path.join(directory, `${entry}.mjs`), logLevel: 'silent' })
  }
  const bootstrap = path.join(directory, 'bootstrap.mjs')
  await writeFile(bootstrap, `import {createServer} from 'node:http';
    import {createWendingtaiApplication} from ${JSON.stringify(pathToFileURL(path.join(directory, 'application.mjs')).href)};
    const app=createWendingtaiApplication(); const server=createServer((req,res)=>app.handler(req,res));
    server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:server.address().port})));
    process.stdin.once('data',()=>{server.closeAllConnections();server.close(()=>{app.close();process.exit(0)});});`)
  const password = `FixtureAdmin-${randomBytes(16).toString('hex')}`
  return { directory, runtime, outputs, database, capturesFile, archiveFile, jobArchiveFile, runtimeAccountsFile, privateAccountsFile, bootstrap, password }
}

async function startServer(fixture: Awaited<ReturnType<typeof createFixture>>) {
  const child = spawn(process.execPath, [fixture.bootstrap], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_'))),
    NODE_ENV: 'test', WENDINGTAI_PROJECT_ROOT: fixture.directory, XDDQ_RUNTIME_ROOT: fixture.runtime,
    XDDQ_OUTPUTS_ROOT: fixture.outputs, XDDQ_SECRETS_ROOT: path.join(fixture.runtime, 'secrets'),
    XDDQ_SCRIPTS_ROOT: path.join(fixture.directory, 'no-scripts'),
    XDDQ_HISTORY_DB: path.join(fixture.runtime, 'data', 'history.sqlite3'), XDDQ_JIUYOU_DB: fixture.database,
    WENDINGTAI_AUTH_DB: path.join(fixture.runtime, 'data', 'auth.sqlite3'),
    WENDINGTAI_ADMIN_SEED: path.join(fixture.directory, 'no-admin-seed.json'),
    WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin', WENDINGTAI_ADMIN_PASSWORD: fixture.password,
    WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1,localhost', WENDINGTAI_REQUIRE_ORIGIN: 'true',
    WENDINGTAI_MEMBER_ID_SECRET: randomBytes(32).toString('base64url'),
    WENDINGTAI_AUDIT_ROOT: path.join(fixture.directory, 'audit'), XDDQ_REGIONS_FILE: path.join(fixture.directory, 'regions.json'),
    XDDQ_MOUNTAIN_CATALOG_FILE: path.join(fixture.directory, 'mountains.json'),
  } })
  let stderr = '', stdout = ''
  child.stderr!.on('data', (chunk) => { stderr += String(chunk) })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`fixture startup timeout: ${stderr.slice(-500)}`)), 15000)
    child.once('error', (error) => { clearTimeout(timer); reject(error) })
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`fixture exited: ${stderr.slice(-500)}`)) })
    child.stdout!.on('data', (chunk) => {
      stdout += String(chunk)
      const match = stdout.match(/\{"port":(\d+)\}/)
      if (match) { clearTimeout(timer); resolve(Number(match[1])) }
    })
  })
  return { child, base: `http://127.0.0.1:${port}` }
}

async function stopServer(child?: ChildProcess) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.stdin?.end('stop\n')
  const timer = setTimeout(() => child.kill(), 4000)
  try { await exited } finally { clearTimeout(timer) }
}

it('deletes exactly one Jiuyou card and leaves published views, legacy data, archives, and accounts consistent', async () => {
  const target = capture('target-card', 1)
  const other = capture('other-card', 2)
  const fixture = await createFixture([target, other])
  let server: Awaited<ReturnType<typeof startServer>> | undefined
  try {
    const archiveBefore = await readFile(fixture.archiveFile)
    const jobArchiveBefore = await readFile(fixture.jobArchiveFile)
    const runtimeAccountsBefore = await readFile(fixture.runtimeAccountsFile)
    const privateAccountsBefore = await readFile(fixture.privateAccountsFile)
    const legacyBefore = await readFile(fixture.capturesFile)
    server = await startServer(fixture)
    const request = (uri: string, init?: RequestInit) => fetch(server!.base + uri, { ...init, signal: AbortSignal.timeout(15000) })
    const route = '/local-admin/jiuyou/captures/target-card'
    const origin = server.base

    expect((await request(route, { method: 'DELETE', headers: { Origin: origin } })).status).toBe(401)
    const login = await request('/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ username: 'fixtureadmin', password: fixture.password }) })
    expect(login.status).toBe(200)
    const adminHeaders = { Cookie: login.headers.get('set-cookie')!.split(';')[0], Origin: origin }

    const auth = new DatabaseSync(path.join(fixture.runtime, 'data', 'auth.sqlite3'))
    try {
      auth.prepare(`INSERT INTO site_users (username,password_hash,base_role,game_role_id,game_role_name,created_at,updated_at)
        SELECT 'fixtureuser',password_hash,'user','fixture-role','fixture-role-name',created_at,updated_at
        FROM site_users WHERE username='fixtureadmin'`).run()
    } finally { auth.close() }
    const userLogin = await request('/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ username: 'fixtureuser', password: fixture.password }) })
    expect(userLogin.status).toBe(200)
    expect((await request(route, { method: 'DELETE', headers: { Cookie: userLogin.headers.get('set-cookie')!.split(';')[0], Origin: origin } })).status).toBe(403)
    expect((await request(route, { method: 'DELETE', headers: { ...adminHeaders, Origin: 'https://evil.example' } })).status).toBe(403)

    const beforeRows = await request('/local-admin/jiuyou/captures', { headers: adminHeaders }).then((response) => response.json()) as { rows: JiuyouCapture[] }
    expect(beforeRows.rows.map((item) => item.id).sort()).toEqual(['other-card', 'target-card'])
    const publicBefore = await request('/local-data/jiuyou?eventMonth=2026-10&zone=1&half=upper', { headers: adminHeaders })
      .then((response) => response.json()) as { capture: { groups: Array<{ label?: string }> } | null }
    expect(publicBefore.capture?.groups).toHaveLength(2)
    const getPower = async () => {
      const response = await request('/local-data/jiuyou?eventMonth=2026-10&zone=1&view=power', { headers: adminHeaders })
      expect(response.status).toBe(200)
      const result = await response.json() as { zonePower: JiuyouZonePowerBoard }
      return result.zonePower
    }
    const powerBefore = await getPower()
    expect(powerBefore).toMatchObject({ zone: 1, availableZones: [1, 2], weekIndex: 1 })
    expect(powerBefore.rows).toHaveLength(2)
    expect(powerBefore.rows[0]).toMatchObject({ rank: 1, power: '12345678901234567890' })
    expect(powerBefore.rows[0]).not.toHaveProperty('unionId')
    expect(powerBefore.rows[0]).not.toHaveProperty('leaderName')

    const deleted = await request(route, { method: 'DELETE', headers: adminHeaders })
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toEqual({ ok: true, captureId: 'target-card' })
    const remaining = await request('/local-admin/jiuyou/captures', { headers: adminHeaders }).then((response) => response.json()) as { rows: JiuyouCapture[] }
    expect(remaining.rows.map((item) => item.id)).toEqual(['other-card'])
    const publicDeleted = await request('/local-data/jiuyou?eventMonth=2026-10&zone=1&half=upper', { headers: adminHeaders })
      .then((response) => response.json()) as { capture: unknown }
    expect(publicDeleted.capture).toBeNull()
    expect(await getPower()).toMatchObject({ zone: 1, availableZones: [2], weekIndex: 0, rows: [] })
    const publicOther = await request('/local-data/jiuyou?eventMonth=2026-10&zone=2&half=lower', { headers: adminHeaders })
      .then((response) => response.json()) as { capture: { groups: unknown[] } | null }
    expect(publicOther.capture?.groups).toHaveLength(2)

    const missing = await request('/local-admin/jiuyou/captures/not-there', { method: 'DELETE', headers: adminHeaders })
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ ok: false, error: 'capture_not_found', message: '未找到九幽分组记录' })
    const database = new DatabaseSync(fixture.database)
    try {
      expect((database.prepare('SELECT id FROM jiuyou_captures ORDER BY id').all() as Array<{ id: string }>).map((row) => row.id)).toEqual(['other-card'])
    } finally { database.close() }
    expect(await readFile(fixture.archiveFile)).toEqual(archiveBefore)
    expect(await readFile(fixture.jobArchiveFile)).toEqual(jobArchiveBefore)
    expect(await readFile(fixture.runtimeAccountsFile)).toEqual(runtimeAccountsBefore)
    expect(await readFile(fixture.privateAccountsFile)).toEqual(privateAccountsBefore)
    expect(await readFile(fixture.capturesFile)).toEqual(legacyBefore)

    await stopServer(server.child)
    server = await startServer(fixture)
    const restartedLogin = await request('/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: server.base },
      body: JSON.stringify({ username: 'fixtureadmin', password: fixture.password }) })
    expect(restartedLogin.status).toBe(200)
    const afterRestart = await request('/local-admin/jiuyou/captures', {
      headers: { Cookie: restartedLogin.headers.get('set-cookie')!.split(';')[0], Origin: server.base },
    }).then((response) => response.json()) as { rows: JiuyouCapture[] }
    expect(afterRestart.rows.map((item) => item.id)).toEqual(['other-card'])
  } finally {
    await stopServer(server?.child)
    await rm(fixture.directory, { recursive: true, force: true })
  }
}, 60000)

it('does not restore a stale legacy-only last card across repeated reads and restart', async () => {
  const only = capture('last-card', 1)
  const fixture = await createFixture([only])
  let server: Awaited<ReturnType<typeof startServer>> | undefined
  try {
    server = await startServer(fixture)
    const request = (uri: string, init?: RequestInit) => fetch(server!.base + uri, { ...init, signal: AbortSignal.timeout(15000) })
    const login = await request('/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: server.base },
      body: JSON.stringify({ username: 'fixtureadmin', password: fixture.password }) })
    expect(login.status).toBe(200)
    const headers = { Cookie: login.headers.get('set-cookie')!.split(';')[0], Origin: server.base }
    expect((await request('/local-admin/jiuyou/captures/last-card', { method: 'DELETE', headers })).status).toBe(200)
    for (let index = 0; index < 2; index += 1) {
      const response = await request('/local-admin/jiuyou/captures', { headers })
      expect(response.status).toBe(200)
      expect((await response.json() as { rows: JiuyouCapture[] }).rows).toEqual([])
    }

    await stopServer(server.child)
    server = await startServer(fixture)
    const restartedLogin = await request('/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: server.base },
      body: JSON.stringify({ username: 'fixtureadmin', password: fixture.password }) })
    expect(restartedLogin.status).toBe(200)
    const restartedHeaders = { Cookie: restartedLogin.headers.get('set-cookie')!.split(';')[0], Origin: server.base }
    expect((await request('/local-admin/jiuyou/captures', { headers: restartedHeaders }).then((response) => response.json()) as { rows: JiuyouCapture[] }).rows).toEqual([])
  } finally {
    await stopServer(server?.child)
    await rm(fixture.directory, { recursive: true, force: true })
  }
}, 60000)

it('does not restore stale state when an import body finishes after card deletion', async () => {
  const target = capture('target-card', 1)
  const fixture = await createFixture([target])
  let server: Awaited<ReturnType<typeof startServer>> | undefined
  try {
    server = await startServer(fixture)
    const request = (uri: string, init?: RequestInit) => fetch(server!.base + uri, { ...init, signal: AbortSignal.timeout(15000) })
    const login = await request('/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: server.base },
      body: JSON.stringify({ username: 'fixtureadmin', password: fixture.password }) })
    expect(login.status).toBe(200)
    const headers = { Cookie: login.headers.get('set-cookie')!.split(';')[0], Origin: server.base }
    const importCapture = { ...capture('import-package', 1, false), eventMonth: '2026-09', createdAt: '2026-09-03T04:00:00Z' }
    const packageJson = JSON.stringify({ format: 'wendingtai-jiuyou-import', version: 1, exportedAt: importCapture.createdAt,
      capture: Object.fromEntries(['eventMonth', 'weekIndex', 'resultWeekIndex', 'createdAt', 'zone', 'half', 'detectedZone', 'detectedHalf',
        'primaryGameType', 'primaryGroupId', 'hasSettledScores', 'groups'].map((key) => [key, (importCapture as unknown as Record<string, unknown>)[key]])) })
    const encoded = new TextEncoder().encode(packageJson)
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined
    let streamStarted!: () => void
    const started = new Promise<void>((resolve) => { streamStarted = resolve })
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
        controller.enqueue(encoded.slice(0, 1))
        streamStarted()
      },
    })
    const importRequest = request('/local-admin/jiuyou/imports', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' })
    await started
    await new Promise((resolve) => setTimeout(resolve, 150))
    const deleted = await request('/local-admin/jiuyou/captures/target-card', { method: 'DELETE', headers })
    expect(deleted.status).toBe(200)
    streamController!.enqueue(encoded.slice(1))
    streamController!.close()
    const imported = await importRequest
    expect(imported.status).toBe(201)
    const result = await imported.json() as { status: string; capture: JiuyouCapture }
    expect(result.status).toBe('created')
    expect(result.capture.eventMonth).toBe('2026-09')
    const rows = await request('/local-admin/jiuyou/captures', { headers }).then((response) => response.json()) as { rows: JiuyouCapture[] }
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0].id).not.toBe('target-card')
    expect(rows.rows[0].eventMonth).toBe('2026-09')
  } finally {
    await stopServer(server?.child)
    await rm(fixture.directory, { recursive: true, force: true })
  }
}, 60000)

it('does not let a concurrent review update resurrect a deleted capture', async () => {
  const target = capture('target-card', 1, false)
  const fixture = await createFixture([target])
  let server: Awaited<ReturnType<typeof startServer>> | undefined
  try {
    server = await startServer(fixture)
    const request = (uri: string, init?: RequestInit) => fetch(server!.base + uri, { ...init, signal: AbortSignal.timeout(15000) })
    const login = await request('/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: server.base },
      body: JSON.stringify({ username: 'fixtureadmin', password: fixture.password }) })
    expect(login.status).toBe(200)
    const headers = { Cookie: login.headers.get('set-cookie')!.split(';')[0], Origin: server.base }
    const [reviewed, deleted] = await Promise.all([
      request('/local-admin/jiuyou/captures/target-card/confirm', { method: 'POST', headers }),
      request('/local-admin/jiuyou/captures/target-card', { method: 'DELETE', headers }),
    ])
    expect([200, 404]).toContain(reviewed.status)
    expect(deleted.status).toBe(200)
    const remaining = await request('/local-admin/jiuyou/captures', { headers }).then((response) => response.json()) as { rows: JiuyouCapture[] }
    expect(remaining.rows).toEqual([])
  } finally {
    await stopServer(server?.child)
    await rm(fixture.directory, { recursive: true, force: true })
  }
}, 60000)

it('allows a previously exported card to be reimported as a fresh pending review', async () => {
  const target = capture('target-card', 1)
  const other = capture('other-card', 2)
  const fixture = await createFixture([target, other])
  let server: Awaited<ReturnType<typeof startServer>> | undefined
  try {
    server = await startServer(fixture)
    const request = (uri: string, init?: RequestInit) => fetch(server!.base + uri, { ...init, signal: AbortSignal.timeout(15000) })
    const login = await request('/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: server.base },
      body: JSON.stringify({ username: 'fixtureadmin', password: fixture.password }) })
    expect(login.status).toBe(200)
    const headers = { Cookie: login.headers.get('set-cookie')!.split(';')[0], Origin: server.base }
    const exported = await request('/local-admin/jiuyou/captures/target-card/export', { headers })
    expect(exported.status).toBe(200)
    const exportedJson = await exported.text()
    const exportedCapture = JSON.parse(exportedJson) as { capture: { groups: Array<{ gameType: number; groupId: number; alliances: Array<{ unionId: string }> }> } }

    const deleted = await request('/local-admin/jiuyou/captures/target-card', { method: 'DELETE', headers })
    expect(deleted.status).toBe(200)
    const afterDelete = await request('/local-admin/jiuyou/captures', { headers }).then((response) => response.json()) as { rows: JiuyouCapture[] }
    expect(afterDelete.rows.map((item) => item.id)).toEqual(['other-card'])

    const imported = await request('/local-admin/jiuyou/imports', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: exportedJson })
    expect(imported.status).toBe(201)
    const result = await imported.json() as { status: string; capture: JiuyouCapture }
    expect(result.status).toBe('created')
    expect(result.capture).toMatchObject({ status: 'pending_review', reviewedAt: null, publishedAt: null })
    expect(result.capture.id).not.toBe('target-card')
    expect(result.capture.groups.map((group) => ({ gameType: group.gameType, groupId: group.groupId,
      unionIds: group.alliances.map((alliance) => alliance.unionId) }))).toEqual(exportedCapture.capture.groups.map((group) => ({
      gameType: group.gameType, groupId: group.groupId, unionIds: group.alliances.map((alliance) => alliance.unionId),
    })))
    const publicView = await request('/local-data/jiuyou?eventMonth=2026-10&zone=1&half=upper', { headers })
      .then((response) => response.json()) as { capture: unknown }
    expect(publicView.capture).toBeNull()
  } finally {
    await stopServer(server?.child)
    await rm(fixture.directory, { recursive: true, force: true })
  }
}, 60000)
