import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 12000
  while (true) { const value = await read(); if (done(value)) return value
    if (Date.now() > deadline) throw new Error('local fixture timeout')
    await new Promise(resolve => setTimeout(resolve, 25)) }
}

// Real admin authentication, application routes, Python child and SQLite writes.
// All roots and collectors are synthetic temporary fixtures, no game or ADB.
it('stops both collectors through authenticated HTTP and preserves committed fixture rows', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xddq-full-stop-http-'))
  if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('xddq-full-stop-http-')) throw new Error('unsafe fixture cleanup')
  const runtime = path.join(root, 'runtime'), scripts = path.join(root, 'scripts'), outputs = path.join(runtime, 'outputs')
  let server: ChildProcess | undefined
  let base = '', cookie = ''
  const ownedJobs: Array<{ kind: string; jobId: string }> = []
  const request = (route: string, init: RequestInit = {}) => fetch(base + route, { ...init,
    headers: { Origin: base, Cookie: cookie, 'Content-Type': 'application/json', ...init.headers }, signal: AbortSignal.timeout(15000) })
  try {
    await fs.mkdir(scripts, { recursive: true })
    await fs.mkdir(path.join(runtime, 'data'), { recursive: true })
    await fs.writeFile(path.join(root, 'regions.json'), '[]')
    await fs.writeFile(path.join(root, 'mountains.json'), '[]')
    const collector = `import argparse, json, os, sqlite3, time, sys\nfrom pathlib import Path\nsys.path.insert(0,${JSON.stringify(path.join(repository, 'runtime/scripts'))})\nfrom collection_control import atomic_job_write\np=argparse.ArgumentParser();p.add_argument('--job-id');p.add_argument('--stop-file');a,_=p.parse_known_args()\nkind='member' if 'member' in Path(__file__).name else 'union'\nroot=Path(os.environ['XDDQ_RUNTIME_ROOT']);out=Path(os.environ['XDDQ_OUTPUTS_ROOT'])/'collection_jobs';out.mkdir(parents=True,exist_ok=True)\ndb=sqlite3.connect(root/'data'/('fixture-'+kind+'.sqlite3'));db.execute('create table if not exists committed(n integer)');db.commit()\nn=0\nwhile not Path(a.stop_file).exists():\n n+=1;db.execute('insert into committed values (?)',(n,));db.commit()\n v={'id':a.job_id,'type':'full-'+kind+'-update','status':'running','createdAt':'2026-10-19T10:00:00Z','persistedMemberCount':n,'unionCompleted':n,'completed':n,'message':'fixture'}\n atomic_job_write(out/(a.job_id+'.json'),v);time.sleep(.02)\ndb.close()\n(root/('done-'+kind+'.txt')).write_text(str(n))\n`
    for (const kind of ['union', 'member']) await fs.writeFile(path.join(scripts, `collect_full_${kind}_pool.py`),
      `import sys\nsys.stderr=open(${JSON.stringify(path.join(root, `fixture-${kind}.stderr`))},'w',encoding='utf-8')\n` + collector)
    const bundle = path.join(root, 'application.mjs')
    await build({ entryPoints: [path.join(repository, 'server/application.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile: bundle, logLevel: 'silent' })
    const bootstrap = path.join(root, 'bootstrap.mjs')
    await fs.writeFile(bootstrap, `import{createServer}from'node:http';import{createWendingtaiApplication}from${JSON.stringify(pathToFileURL(bundle).href)};const a=createWendingtaiApplication();const s=createServer((q,r)=>a.handler(q,r));s.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:s.address().port})));process.stdin.once('data',async()=>{s.closeAllConnections();s.close();await a.close();process.exit(0)})`)
    server = spawn(process.execPath, [bootstrap], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(XDDQ_|WENDINGTAI_)/.test(key))), NODE_ENV: 'test',
      WENDINGTAI_PROJECT_ROOT: root, XDDQ_RUNTIME_ROOT: runtime, XDDQ_OUTPUTS_ROOT: outputs,
      XDDQ_SCRIPTS_ROOT: scripts, XDDQ_SECRETS_ROOT: path.join(runtime, 'secrets'), XDDQ_REGIONS_FILE: path.join(root, 'regions.json'),
      XDDQ_MOUNTAIN_CATALOG_FILE: path.join(root, 'mountains.json'), XDDQ_HISTORY_DB: path.join(runtime, 'data/history.sqlite3'),
      WENDINGTAI_AUTH_DB: path.join(runtime, 'data/auth.sqlite3'), WENDINGTAI_ADMIN_SEED: path.join(runtime, 'secrets/no-seed.json'),
      WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin', WENDINGTAI_ADMIN_PASSWORD: 'FixturePassword-123!',
      WENDINGTAI_MEMBER_ID_SECRET: randomBytes(32).toString('base64url'), WENDINGTAI_AUDIT_ROOT: path.join(runtime, 'logs'),
      WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1,localhost', WENDINGTAI_REQUIRE_ORIGIN: 'true',
      XDDQ_PYTHON: process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    } })
    let stdout = '', stderr = ''
    server.stderr?.on('data', data => { stderr += String(data) })
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('fixture server timeout: ' + stderr.slice(-400))), 15000)
      server!.once('error', reject)
      server!.stdout?.on('data', chunk => { stdout += String(chunk); const match = stdout.match(/\{"port":(\d+)\}/); if (match) { clearTimeout(timer); resolve(Number(match[1])) } })
    })
    base = `http://127.0.0.1:${port}`
    const login = await request('/api/user/login', { method: 'POST', body: JSON.stringify({ username: 'fixtureadmin', password: 'FixturePassword-123!' }) })
    expect(login.status).toBe(200)
    cookie = login.headers.get('set-cookie')?.split(';')[0] || ''
    await login.arrayBuffer()
    for (const kind of ['union', 'member']) {
      const start = await request(`/local-admin/full-${kind}-pool/update`, { method: 'POST', body: '{}' })
      expect(start.status).toBe(202)
      const { jobId } = await start.json() as { jobId: string }
      ownedJobs.push({ kind, jobId })
      const route = `/local-admin/full-${kind}-pool/jobs/${jobId}`
      await until(async () => (await request(route)).json() as Promise<Record<string, unknown>>, value => Number(value.completed ?? value.unionCompleted) > 0)
      const active = await (await request('/local-admin/full-pool/active')).json() as { jobs: Array<{ jobId: string }> }
      expect(active.jobs.some(job => job.jobId === jobId)).toBe(true)
      const denied = await fetch(base + route + '/stop', { method: 'POST', headers: { Origin: base } })
      expect([401, 403]).toContain(denied.status); await denied.arrayBuffer()
      const originDenied = await request(route + '/stop', { method: 'POST', headers: { Origin: 'https://untrusted.invalid' } })
      expect(originDenied.status).toBe(403); await originDenied.arrayBuffer()
      const stopped = await request(route + '/stop', { method: 'POST' })
      expect([200, 202]).toContain(stopped.status); await stopped.arrayBuffer()
      const terminal = await until(async () => (await request(route)).json() as Promise<Record<string, unknown>>, value => value.status === 'stopped')
      expect(terminal.exitCode, await fs.readFile(path.join(root, `fixture-${kind}.stderr`), 'utf8')).toBe(0)
      expect(Number(terminal.persistedMemberCount)).toBeGreaterThan(0)
      expect(terminal.finishedAt).toBeTruthy()
      const db = path.join(runtime, `data/fixture-${kind}.sqlite3`)
      const before = await fs.readFile(db)
      await new Promise(resolve => setTimeout(resolve, 80))
      expect(await fs.readFile(db)).toEqual(before)
      expect(await fs.readFile(path.join(runtime, `done-${kind}.txt`), 'utf8')).toMatch(/^\d+$/)
      const repeated = await request(route + '/stop', { method: 'POST' })
      expect(repeated.status).toBe(200); await repeated.arrayBuffer()
    }
    expect(await (await request('/local-admin/full-pool/active')).json()).toEqual({ jobs: [] })
  } finally {
    for (const job of ownedJobs) if (base && cookie) await request(`/local-admin/full-${job.kind}-pool/jobs/${job.jobId}/stop`, { method: 'POST' }).then(r => r.arrayBuffer()).catch(() => undefined)
    if (server && server.exitCode === null && server.signalCode === null) {
      const done = new Promise<void>(resolve => server!.once('close', () => resolve()))
      server.stdin?.end('stop\n')
      const timer = setTimeout(() => server?.kill('SIGKILL'), 4000)
      await done; clearTimeout(timer)
    }
    await fs.rm(root, { force: true, recursive: true })
  }
}, 30000)
