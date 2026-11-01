import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { saveJiuyouDatabaseStoreAtPath } from './jiuyouDatabase.ts'
import type { JiuyouCapture } from './jiuyou.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
it('restricts full-card JSON downloads to administrators and keeps collection state read-only', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'jiuyou-export-http-'))
  const runtime = path.join(directory, 'runtime'), outputs = path.join(runtime, 'outputs')
  const database = path.join(runtime, 'data', 'jiuyou.sqlite3')
  const capture: JiuyouCapture = { id: 'capture-http', accountId: 'private-account', eventMonth: '2026-10', weekIndex: 1,
    resultWeekIndex: 0, createdAt: '2026-10-03T04:00:00Z', reviewedAt: null, publishedAt: null,
    status: 'pending_review', zone: 1, half: 'upper', detectedZone: 1, detectedHalf: 'upper',
    primaryGameType: 2, primaryGroupId: 100001, hasSettledScores: false,
    groups: [100001, 100002].map((groupId, index) => ({ gameType: 2, groupId,
      groupLabel: `小组${index}`, tier: 'divine', alliances: [{ seedRank: 1, unionId: String(10 + index),
        name: '测试妖盟', leaderName: '测试盟主', power: '12345678901234567890', score: null, overallRank: null }] })),
  }
  let child: ChildProcess | undefined
  try {
    await mkdir(path.join(runtime, 'secrets'), { recursive: true })
    await mkdir(path.join(runtime, 'config'), { recursive: true })
    await writeFile(path.join(runtime, 'config', 'jiuyou_schedule.json'), JSON.stringify({ enabled: false, scheduleMode: 'manual' }))
    await writeFile(path.join(directory, 'regions.json'), '{"regions":[]}')
    await writeFile(path.join(directory, 'mountains.json'), '{"mountains":[]}')
    saveJiuyouDatabaseStoreAtPath(database, { version: 1, captures: [capture] })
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
    child = spawn(process.execPath, [bootstrap], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_'))),
      NODE_ENV: 'test', WENDINGTAI_PROJECT_ROOT: directory, XDDQ_RUNTIME_ROOT: runtime, XDDQ_OUTPUTS_ROOT: outputs,
      XDDQ_SECRETS_ROOT: path.join(runtime, 'secrets'), XDDQ_SCRIPTS_ROOT: path.join(directory, 'no-scripts'),
      XDDQ_HISTORY_DB: path.join(runtime, 'data', 'history.sqlite3'), XDDQ_JIUYOU_DB: database,
      WENDINGTAI_AUTH_DB: path.join(runtime, 'data', 'auth.sqlite3'),
      WENDINGTAI_ADMIN_SEED: path.join(directory, 'no-admin-seed.json'),
      WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin', WENDINGTAI_ADMIN_PASSWORD: password,
      WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1,localhost', WENDINGTAI_REQUIRE_ORIGIN: 'true',
      WENDINGTAI_MEMBER_ID_SECRET: randomBytes(32).toString('base64url'),
      WENDINGTAI_AUDIT_ROOT: path.join(directory, 'audit'), XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'),
      XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
    } })
    let stderr = '', stdout = ''
    child.stderr!.on('data', chunk => { stderr += String(chunk) })
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`fixture startup timeout: ${stderr.slice(-500)}`)), 15000)
      child!.once('error', error => { clearTimeout(timer); reject(error) })
      child!.once('exit', () => { clearTimeout(timer); reject(new Error(`fixture exited: ${stderr.slice(-500)}`)) })
      child!.stdout!.on('data', chunk => { stdout += String(chunk); const match = stdout.match(/\{"port":(\d+)\}/)
        if (match) { clearTimeout(timer); resolve(Number(match[1])) } })
    })
    const base = `http://127.0.0.1:${port}`, route = '/local-admin/jiuyou/captures/capture-http/export'
    const request = (uri: string, init?: RequestInit) => fetch(base + uri, { ...init, signal: AbortSignal.timeout(15000) })
    expect([401, 403]).toContain((await request(route)).status)
    const login = await request('/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: 'fixtureadmin', password }) })
    expect(login.status).toBe(200)
    const headers = { Cookie: login.headers.get('set-cookie')!.split(';')[0] }
    // A separate ordinary user must not inherit the administrator download permission.
    const auth = new DatabaseSync(path.join(runtime, 'data', 'auth.sqlite3'))
    try {
      auth.prepare(`INSERT INTO site_users (username,password_hash,base_role,game_role_id,game_role_name,created_at,updated_at)
        SELECT 'fixtureuser',password_hash,'user','fixture-role','fixture-role-name',created_at,updated_at
        FROM site_users WHERE username='fixtureadmin'`).run()
    } finally { auth.close() }
    const userLogin = await request('/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: 'fixtureuser', password }) })
    expect(userLogin.status).toBe(200)
    expect((await request(route, { headers: { Cookie: userLogin.headers.get('set-cookie')!.split(';')[0] } })).status).toBe(403)
    const before = await readFile(database)
    const jobsBefore = await readdir(path.join(outputs, 'jiuyou_jobs')).catch(() => [])
    const response = await request(route, { headers })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toContain('no-store')
    expect(response.headers.get('Content-Disposition')).toContain('attachment;')
    expect(response.headers.get('X-Jiuyou-Export-Source')).toBe('stored')
    const text = await response.text(), data = JSON.parse(text)
    expect(data.capture.groups).toHaveLength(2)
    expect(data.originalAvailable).toBe(false)
    expect(text).not.toContain('private-account')
    expect(await readFile(database)).toEqual(before)
    expect(await readdir(path.join(outputs, 'jiuyou_jobs')).catch(() => [])).toEqual(jobsBefore)
    const exports = path.join(outputs, 'jiuyou_admin', 'exports')
    await mkdir(exports, { recursive: true })
    const fields = ['eventMonth', 'weekIndex', 'resultWeekIndex', 'createdAt', 'zone', 'half', 'detectedZone', 'detectedHalf',
      'primaryGameType', 'primaryGroupId', 'hasSettledScores', 'groups'] as const
    const original = `  ${JSON.stringify({ format: 'wendingtai-jiuyou-import', version: 1, exportedAt: capture.createdAt,
      capture: Object.fromEntries(fields.map(key => [key, capture[key]])) }, null, 3)}\r\n`
    await writeFile(path.join(exports, 'a54d3d85-0724-4b93-b7b4-9248dbca67b2.json'), original)
    const rawResponse = await request(route, { headers })
    expect(rawResponse.status).toBe(200)
    expect(rawResponse.headers.get('X-Jiuyou-Export-Source')).toBe('original')
    expect(await rawResponse.text()).toBe(original)
    expect(await readFile(database)).toEqual(before)
    expect(await readdir(path.join(outputs, 'jiuyou_jobs')).catch(() => [])).toEqual(jobsBefore)
    expect((await request('/local-admin/jiuyou/captures/missing/export', { headers })).status).toBe(404)
    expect((await request('/local-admin/jiuyou/captures/%2e%2e%2fsecret/export', { headers })).status).toBe(404)
    // Both download sources must work through the real administrator import API.
    for (const payload of [data, JSON.parse(original)]) {
      const imported = await request('/local-admin/jiuyou/imports', { method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(payload) })
      expect(imported.status).toBe(200)
      const importedData = await imported.json() as { ok: boolean; status: string; capture: JiuyouCapture }
      expect(importedData).toMatchObject({ ok: true, status: 'duplicate', capture: { id: capture.id } })
      expect(importedData.capture.groups).toHaveLength(2)
    }
    expect(await readdir(path.join(outputs, 'jiuyou_jobs')).catch(() => [])).toEqual(jobsBefore)
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit'); child.stdin?.end('stop\n')
      const timer = setTimeout(() => child?.kill(), 4000)
      try { await exited } finally { clearTimeout(timer) }
    }
    await rm(directory, { recursive: true, force: true })
  }
}, 40000)
