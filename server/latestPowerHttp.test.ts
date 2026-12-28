import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import type { LatestPowerJob } from '../shared/latestPower.ts'

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
async function json(file: string, value: unknown) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, JSON.stringify(value)) }

it('runs the real admin HTTP → snapshot → JSON-only Python → complete failure CSV flow in an isolated runtime', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'latest-power-http-'))
  let child: ChildProcess | undefined
  let stdout = '', stderr = ''
  try {
    const runtime = path.join(root, 'runtime'), outputs = path.join(runtime, 'outputs')
    const dbPath = path.join(runtime, 'data', 'history.sqlite3')
    await mkdir(path.dirname(dbPath), { recursive: true })
    await mkdir(path.join(runtime, 'secrets'), { recursive: true })
    const mountains = { mountains: [
      { sid: 1, name: '测试甲', bid: 3120097, eid: 3120112 },
      { sid: 2, name: '测试乙', bid: 3120113, eid: 3120128 },
    ], regions: [{ id: 700, label: '测试跨服', size: 32, bandLabel: '32合区', min_sid: 1, max_sid: 2 }] }
    await json(path.join(root, 'regions.json'), [{ id: 700, name: '测试跨服', bid: 3120097, eid: 3120128, size: 32, band_label: '32合区', min_sid: 1, max_sid: 2 }])
    await json(path.join(root, 'mountains.json'), mountains)
    await json(path.join(outputs, 'reference_union_index', 'reference_union_index_latest.json'), mountains)
    await json(path.join(outputs, 'full_union_pool', 'full_union_data_latest.json'), { results: [
      { status: 'success', source_region_id: 700, union_id: '31200971234', server_id: 3120097, alliance_name: '=fixture甲', member_count: 1, total_power_raw: '123', queried_at: '2026-11-06T00:00:00Z' },
      { status: 'success', source_region_id: 700, union_id: '31201131234', server_id: 3120113, alliance_name: 'fixture乙', member_count: 1, total_power_raw: '456', queried_at: '2026-11-06T00:00:00Z' },
    ] })
    const history = new DatabaseSync(dbPath)
    history.exec('create table member_union_status (region_id integer,union_id text,server_id integer,last_seen_at text,departed_at text); create table union_power_history (region_id integer,union_id text,union_name text,total_power text,member_count integer,leader_name text,recorded_at text);')
    history.close()
    for (const name of ['application', 'crossProjectionWorker', 'crossProjectionStoreWorker']) {
      await build({ entryPoints: [path.join(source, 'server', `${name}.ts`)], outfile: path.join(root, `${name}.mjs`), bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent' })
    }
    const bootstrap = path.join(root, 'bootstrap.mjs')
    await writeFile(bootstrap, `import {createServer} from 'node:http'; import {createWendingtaiApplication} from ${JSON.stringify(pathToFileURL(path.join(root, 'application.mjs')).href)};
      const app=createWendingtaiApplication(); const server=createServer(app.handler); server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:server.address().port})));
      process.stdin.once('data',async()=>{server.closeAllConnections(); await new Promise(r=>server.close(r)); await app.close();process.exit(0)});`)
    const password = randomBytes(24).toString('hex')
    const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('WENDINGTAI_') && !key.startsWith('XDDQ_')))
    child = spawn(process.execPath, [bootstrap], { windowsHide: true, env: { ...clean, NODE_ENV: 'test',
      WENDINGTAI_PROJECT_ROOT: root, WENDINGTAI_AUTH_DB: path.join(root, 'auth.sqlite3'),
      WENDINGTAI_ADMIN_SEED: path.join(root, 'missing-seed.json'), WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin', WENDINGTAI_ADMIN_PASSWORD: password,
      WENDINGTAI_AUDIT_ROOT: path.join(root, 'logs'), WENDINGTAI_MEMBER_ID_SECRET: randomBytes(32).toString('base64url'), WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1,localhost',
      XDDQ_RUNTIME_ROOT: runtime, XDDQ_OUTPUTS_ROOT: outputs, XDDQ_SECRETS_ROOT: path.join(runtime, 'secrets'),
      XDDQ_SCRIPTS_ROOT: path.join(source, 'runtime', 'scripts'), XDDQ_REGIONS_FILE: path.join(root, 'regions.json'), XDDQ_MOUNTAIN_CATALOG_FILE: path.join(root, 'mountains.json'),
      XDDQ_HISTORY_DB: dbPath, XDDQ_JIUYOU_DB: path.join(runtime, 'data', 'jiuyou.sqlite3'),
      XDDQ_REGION_MERGE_STATE_FILE: path.join(runtime, 'data', 'merge.json'), XDDQ_PRIVATE_WORKBOOK_FILE: path.join(runtime, 'secrets', 'none.xlsx'),
      XDDQ_PYTHON: process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    } })
    child.stdout?.on('data', chunk => { stdout += String(chunk) }); child.stderr?.on('data', chunk => { stderr += String(chunk) })
    await expect.poll(() => stdout, { timeout: 15000 }).toContain('"port":')
    const port = JSON.parse(stdout.trim().split('\n').find(line => line.includes('"port":'))!).port
    const base = `http://127.0.0.1:${port}`
    const login = await fetch(`${base}/api/user/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ username: 'fixtureadmin', password }) })
    expect(login.status).toBe(200)
    const cookie = login.headers.get('set-cookie')!.split(';')[0]
    const request = (route: string, init?: RequestInit) => fetch(base + route, { ...init, headers: { Cookie: cookie, ...init?.headers }, signal: AbortSignal.timeout(15000) })
    for (const route of ['/local-admin/latest-power', '/local-admin/latest-power/preview?minSid=1&maxSid=1', '/local-admin/latest-power/jobs/00000000-0000-0000-0000-000000000000/csv', '/local-data/alliance-planner/readiness']) {
      const response = await fetch(base + route); expect(response.status).toBe(401); await response.arrayBuffer()
    }
    const summaryResponse = await request('/local-admin/latest-power')
    expect(summaryResponse.status).toBe(200)
    const summary = await summaryResponse.json() as { jobs: LatestPowerJob[] }
    expect(summary.jobs).toEqual([])
    let preview: { total: number; targets: Array<{ unionId: string }> } = { total: 0, targets: [] }
    await expect.poll(async () => {
      const response = await request('/local-admin/latest-power/preview?minSid=1&maxSid=1')
      expect(response.status).toBe(200)
      preview = await response.json() as typeof preview
      return preview.total
    }, { timeout: 10_000 }).toBeGreaterThan(0)
    expect(preview.targets.every((row: { unionId: unknown }) => typeof row.unionId === 'string')).toBe(true)
    // Context/preview are read-only: no task directories were generated.
    expect(await readdir(path.join(outputs, 'latest_power_jobs'))).toEqual([])
    const post = (body: unknown, origin = base) => request('/local-admin/latest-power/jobs', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const crossOrigin = await post({ minSid: 1, maxSid: 1 }, 'http://attacker.invalid'); expect(crossOrigin.status).toBe(403); await crossOrigin.arrayBuffer()
    const invalid = await post({ minSid: 1, maxSid: 1, targets: [], loginPath: 'private.json' }); expect(invalid.status).toBe(400); await invalid.arrayBuffer()
    for (const concurrency of [0, -1, 1.5, '12', null, true, Number.MAX_SAFE_INTEGER + 1]) {
      const rejected = await post({ minSid: 1, maxSid: 1, concurrency })
      expect(rejected.status).toBe(400); await rejected.arrayBuffer()
    }
    expect(await readdir(path.join(outputs, 'latest_power_jobs'))).toEqual([])
    const started = await post({ minSid: 1, maxSid: 1, concurrency: 12 }); expect(started.status).toBe(202)
    const { job } = await started.json() as { job: LatestPowerJob }
    expect(job.concurrency).toBe(12)
    expect(JSON.parse(await readFile(path.join(outputs, 'latest_power_jobs', job.id, 'input.json'), 'utf8')).concurrency).toBe(12)
    await expect.poll(async () => {
      const result = await (await request(`/local-admin/latest-power/jobs/${job.id}`)).json() as { job: LatestPowerJob }
      return result.job.status
    }, { timeout: 20000 }).toBe('error')
    const csv = await request(`/local-admin/latest-power/jobs/${job.id}/csv`)
    expect(csv.status).toBe(200)
    expect(csv.headers.get('Content-Type')).toContain('text/csv')
    const text = await csv.text()
    expect(text.split(/\r?\n/)[0]).toBe('"采集时间","妖盟编号","妖盟名称","精确战力","战力（万亿）"')
    expect(text).not.toContain('no_usable_json')
    expect(text).not.toContain('"123"') // Never export old site power as a live result.
    for (const target of preview.targets) expect(text).toContain(target.unionId)
    const stored = JSON.parse(await readFile(path.join(outputs, 'latest_power_jobs', job.id, 'verified-results.json'), 'utf8'))
    expect(stored).toHaveLength(preview.total)
    expect(stored.every((row: { power: unknown; ok: boolean; error: string }) => row.power === null && !row.ok && row.error === 'no_usable_json')).toBe(true)
    const defaultStarted = await post({ minSid: 1, maxSid: 1 })
    expect(defaultStarted.status).toBe(202)
    const defaultJob = (await defaultStarted.json() as { job: LatestPowerJob }).job
    expect(defaultJob.concurrency).toBe(8)
    // Reuse the same fixture session as an ordinary user: all admin endpoints
    // must recheck the authoritative role, not merely trust the cookie.
    const auth = new DatabaseSync(path.join(root, 'auth.sqlite3'))
    auth.prepare("update site_users set base_role='user' where username='fixtureadmin'").run(); auth.close()
    const forbidden = await request('/local-admin/latest-power'); expect(forbidden.status).toBe(403); await forbidden.arrayBuffer()
    for (const [method, route] of [['GET', '/readiness'], ['GET', '/members'], ['POST', '/jobs'], ['GET', '/jobs/00000000-0000-0000-0000-000000000000'], ['DELETE', '/jobs/00000000-0000-0000-0000-000000000000']]) {
      const denied = await request('/local-data/alliance-planner' + route, { method, headers: { Origin: base, 'Content-Type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}) })
      expect(denied.status).toBe(403)
      expect(await denied.json()).toEqual({ error: 'membership_required' })
    }
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : 'fixture failure'}\nfixture stderr: ${stderr.slice(-1500)}`)
  } finally {
    if (child && child.exitCode === null) {
      const stopped = once(child, 'exit'); child.stdin?.end('stop\n')
      const timer = setTimeout(() => child?.kill(), 5000)
      try { await stopped } finally { clearTimeout(timer) }
    }
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)
