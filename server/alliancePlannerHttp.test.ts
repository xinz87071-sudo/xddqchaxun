import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import type { PlannerReadiness } from '../shared/alliancePlanner.ts'

it('mounts readiness behind website auth and returns blocked without upstream traffic', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'planner-http-'))
  let child: ChildProcess | undefined
  const put = async (relative: string, value: unknown) => {
    const file = path.join(dir, relative)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify(value), 'utf8')
  }
  try {
    const union = '3100010101'
    const artifact = 'runtime/outputs/full_union_pool/full_union_data_latest.json'
    await put('regions.json', [{ id: 101, name: '合成测试山1-16', bid: 310001, eid: 310016,
      min_sid: 1, max_sid: 1, size: 16, band_label: '16合区', sort_order: 1 }])
    await put('mountains.json', { mountains: [{ sid: 1, name: '合成测试山', bid: 310001, eid: 310020, serverCount: 20 }] })
    await put('runtime/outputs/reference_union_index/reference_union_index_latest.json', { regions: [{
      id: 101, size: 16, min_sid: 1, max_sid: 1, label: '合成测试山1-16', alliances: [{ union_id: union }],
    }] })
    await put(artifact, { status: 'complete', results: [{ status: 'success', union_id: union, source_region_id: 101,
      server_id: 310001, alliance_name: '合成测试盟', member_count: 1, total_power_raw: '100', queried_at: '2026-09-27 10:00:00' }] })
    execFileSync('python', ['-B', path.resolve('runtime/scripts/history_db.py'), '--db-path', path.join(dir, 'history.sqlite3'),
      'import-full-union-pool', '--artifact', path.join(dir, artifact)], { windowsHide: true })
    for (const name of ['application', 'crossProjectionWorker', 'crossProjectionStoreWorker']) {
      await build({ entryPoints: [path.resolve(`server/${name}.ts`)], bundle: true, platform: 'node',
        format: 'esm', target: 'node22', outfile: path.join(dir, `${name}.mjs`), logLevel: 'silent' })
    }
    await writeFile(path.join(dir, 'bootstrap.mjs'), `
      import http from 'node:http'; import https from 'node:https';
      import {syncBuiltinESMExports} from 'node:module';
      const deny=()=>{throw Error('outbound_disabled')};
      globalThis.fetch=deny; http.request=deny; https.request=deny; syncBuiltinESMExports();
      const {createWendingtaiApplication}=await import(${JSON.stringify(pathToFileURL(path.join(dir, 'application.mjs')).href)});
      const app=createWendingtaiApplication();
      const server=http.createServer((req,res)=>app.handler(req,res,()=>{res.statusCode=404;res.end('{}')}));
      server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:server.address().port})));
      process.stdin.once('data',async()=>{await app.close();server.closeAllConnections();server.close(()=>process.exit(0))});
    `)
    const password = randomBytes(18).toString('hex')
    child = spawn(process.execPath, [path.join(dir, 'bootstrap.mjs')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_'))),
      NODE_ENV: 'test', WENDINGTAI_PROJECT_ROOT: dir, XDDQ_RUNTIME_ROOT: path.join(dir, 'runtime'),
      XDDQ_SCRIPTS_ROOT: path.resolve('runtime/scripts'), XDDQ_REGIONS_FILE: path.join(dir, 'regions.json'),
      XDDQ_MOUNTAIN_CATALOG_FILE: path.join(dir, 'mountains.json'), XDDQ_HISTORY_DB: path.join(dir, 'history.sqlite3'),
      WENDINGTAI_AUTH_DB: path.join(dir, 'auth.sqlite3'), WENDINGTAI_ADMIN_SEED: path.join(dir, 'synthetic-seed.json'),
      WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin', WENDINGTAI_ADMIN_PASSWORD: password, WENDINGTAI_AUDIT_ROOT: path.join(dir, 'logs'),
      XDDQ_PYTHON: 'python',
    } })
    const running = child
    const port = await new Promise<number>((resolve, reject) => {
      let output = ''
      const timer = setTimeout(() => reject(new Error('fixture_start_timeout')), 20000)
      running.stdout!.on('data', chunk => { output += String(chunk); const match = output.match(/\{"port":(\d+)\}/)
        if (match) { clearTimeout(timer); resolve(Number(match[1])) } })
      running.stderr!.on('data', () => undefined)
      running.once('error', () => { clearTimeout(timer); reject(new Error('fixture_start_failed')) })
      running.once('exit', () => { clearTimeout(timer); reject(new Error('fixture_exit')) })
    })
    const base = `http://127.0.0.1:${port}`
    const route = '/local-data/alliance-planner/readiness'
    expect((await fetch(base + route)).status).toBe(401)
    const login = await fetch(base + '/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: 'fixtureadmin', password }) })
    expect(login.status).toBe(200)
    const headers = { Cookie: login.headers.get('set-cookie')!.split(';')[0] }
    const response = await fetch(`${base}${route}?regionId=101&unionId=${union}`, { headers, signal: AbortSignal.timeout(25000) })
    expect(response.status).toBe(200)
    const report = await response.json() as PlannerReadiness
    expect(report.status).toBe('blocked')
    expect(report.issues.map((i: { code: string }) => i.code)).toContain('growth_unavailable')
    expect(JSON.stringify(report)).not.toMatch(/player_id|dbPath|source_path|合成测试盟/)
    expect((await fetch(base + '/local-data/alliance-planner/jobs', { method: 'POST', headers: { ...headers, Origin: base } })).status).toBe(404)
    expect((await fetch(base + '/local-data/alliance-planner/unknown', { headers })).status).toBe(404)
    const exited = once(running, 'exit')
    running.stdin!.end('stop\n')
    await exited
    child = undefined
  } finally {
    if (child && child.exitCode === null) { const exited = once(child, 'exit'); child.kill(); await exited }
    await rm(dir, { recursive: true, force: true })
  }
}, 60000)
