import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const accountId = 'fixture-manual-range-account'
const endpoint = `/local-admin/cross-accounts/${accountId}`

async function putJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value), 'utf8')
}

async function exists(file: string) {
  try { await access(file); return true } catch { return false }
}

async function waitFor(check: () => Promise<boolean>, description: string) {
  const deadline = Date.now() + 10000
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(`fixture timeout: ${description}`)
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
}

async function stop(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.stdin?.end('stop\n')
  const timer = setTimeout(() => child.kill(), 4000)
  try { await exited } finally { clearTimeout(timer) }
}

function assertFixtureCleanupTarget(directory: string) {
  const tmpRoot = path.resolve(os.tmpdir())
  if (path.dirname(path.resolve(directory)) !== tmpRoot || !path.basename(directory).startsWith('xddq-manual-range-http-')) {
    throw new Error('unsafe fixture cleanup target')
  }
}

// Only the external game collector is replaced. Routing, authentication,
// persistence, planning, snapshots and process locking use the real application.
const fakeCollector = `
import argparse, json, os, time
from pathlib import Path
parser = argparse.ArgumentParser()
for flag in ['account-id', 'job-id', 'target-snapshot', 'accounts-file', 'db',
             'output-root', 'state-file', 'jobs-dir', 'max-account-concurrency',
             'request-timeout', 'request-sleep']:
    parser.add_argument('--' + flag, required=True)
args = parser.parse_args()
root = Path(os.environ['XDDQ_TEST_CHILD_MARKERS'])
root.mkdir(parents=True, exist_ok=True)
snapshot = json.loads(Path(args.target_snapshot).read_text(encoding='utf-8'))
(root / 'started.json').write_text(json.dumps({'accountId': args.account_id,
    'jobId': args.job_id, 'min': snapshot['requestedMinSid'],
    'max': snapshot['requestedMaxSid']}), encoding='utf-8')
deadline = time.monotonic() + 30
while not (root / 'release').exists():
    if time.monotonic() > deadline:
        raise SystemExit(19)
    time.sleep(0.03)
job = Path(args.jobs_dir) / (args.job_id + '.json')
job.parent.mkdir(parents=True, exist_ok=True)
job.write_text(json.dumps({'id': args.job_id, 'accountId': args.account_id,
    'type': 'manual-rating-account-update', 'status': 'success',
    'requestedMinSid': snapshot['requestedMinSid'],
    'requestedMaxSid': snapshot['requestedMaxSid']}), encoding='utf-8')
(root / 'done').write_text('done', encoding='utf-8')
`

it('uses the explicit saved range over HTTP and refuses stale, empty or concurrent plans before spawning', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-manual-range-http-'))
  assertFixtureCleanupTarget(directory)
  const runtime = path.join(directory, 'runtime')
  const outputs = path.join(runtime, 'outputs')
  const secrets = path.join(runtime, 'secrets')
  const scripts = path.join(directory, 'fake-scripts')
  const markers = path.join(directory, 'child-markers')
  const plans = path.join(outputs, 'manual_rating_backfill')
  const accountFile = path.join(secrets, 'cross_accounts.local.json')
  const password = `Fixture${randomBytes(16).toString('hex')}`
  const tokenSentinel = `fixture-token-${randomBytes(12).toString('hex')}`
  const now = new Date().toISOString()
  let child: ChildProcess | undefined
  let childWasStarted = false

  try {
    await mkdir(scripts, { recursive: true })
    await writeFile(path.join(scripts, 'account_task_lock.py'), await readFile(path.join(repositoryRoot, 'runtime/scripts/account_task_lock.py')))
    await mkdir(markers, { recursive: true })
    await writeFile(path.join(scripts, 'collect_manual_rating_account.py'), fakeCollector, 'utf8')
    const maintained = JSON.parse(await readFile(path.join(repositoryRoot, 'samples', 'mountains.json'), 'utf8'))
    await putJson(path.join(directory, 'mountains.json'), maintained)
    const regions = [
      { id: 911, name: '云幻1-雨露12', bid: 3120481, eid: 3120512 },
      { id: 914, name: '错误的旧索引名称1-错误的旧索引名称20', bid: 3120781, eid: 3120800 },
      { id: 918, name: '混元山1-混元山20', bid: 3120921, eid: 3120940 },
    ]
    await putJson(path.join(directory, 'regions.json'), regions)
    await putJson(path.join(outputs, 'reference_union_index', 'reference_union_index_latest.json'), {
      capturedAt: now, mountains: maintained.mountains, regions,
      unions: [
        { union_id: '31207818833', region_id: 914, alliance_name: 'fixture若月妖盟' },
        { union_id: '31209232549', region_id: 918, alliance_name: 'fixture混元妖盟' },
      ],
    })
    await putJson(accountFile, [{
      id: accountId, label: 'fixture范围账号', regionId: 911, serverId: 3120481,
      ratingAccount: true, tokenStatus: 'expired', token: tokenSentinel,
      manualRatingScope: { minSid: 1025, maxSid: 1026, updatedAt: now },
    }, {
      id: 'other-fixture', label: 'other', regionId: 914, serverId: 3120781,
      ratingAccount: true, tokenStatus: 'pending',
    }])
    for (const name of ['application', 'crossProjectionWorker', 'crossProjectionStoreWorker']) {
      await build({ entryPoints: [path.join(repositoryRoot, 'server', `${name}.ts`)], bundle: true,
        platform: 'node', format: 'esm', target: 'node22',
        outfile: path.join(directory, `${name}.mjs`), logLevel: 'silent' })
    }
    await writeFile(path.join(directory, 'bootstrap.mjs'), `
      import {createServer} from 'node:http';
      import {createWendingtaiApplication} from ${JSON.stringify(pathToFileURL(path.join(directory, 'application.mjs')).href)};
      const app=createWendingtaiApplication();
      const server=createServer((req,res)=>app.handler(req,res));
      server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:server.address().port})));
      process.stdin.once('data',()=>{server.closeAllConnections();server.close(()=>{app.close();process.exit(0)})});
    `, 'utf8')
    child = spawn(process.execPath, [path.join(directory, 'bootstrap.mjs')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => (
          !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_')
        ))),
        NODE_ENV: 'test', WENDINGTAI_PROJECT_ROOT: directory,
        XDDQ_RUNTIME_ROOT: runtime, XDDQ_OUTPUTS_ROOT: outputs, XDDQ_SECRETS_ROOT: secrets,
        XDDQ_SCRIPTS_ROOT: scripts, XDDQ_TEST_CHILD_MARKERS: markers, XDDQ_PYTHON: python,
        XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'),
        XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
        WENDINGTAI_AUTH_DB: path.join(runtime, 'data', 'site-auth.sqlite3'),
        WENDINGTAI_ADMIN_SEED: path.join(directory, 'absent-seed.json'),
        WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin', WENDINGTAI_ADMIN_PASSWORD: password,
        WENDINGTAI_AUDIT_ROOT: path.join(runtime, 'logs', 'security'),
      },
    })
    let stdout = '', stderr = ''
    child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`fixture startup timeout: ${stderr}`)), 20000)
      child!.once('error', (error) => { clearTimeout(timer); reject(error) })
      child!.once('exit', () => { clearTimeout(timer); reject(new Error(`fixture exited: ${stderr}`)) })
      child!.stdout?.on('data', (chunk) => {
        stdout += String(chunk)
        const match = stdout.match(/\{"port":(\d+)\}/)
        if (match) { clearTimeout(timer); resolve(Number(match[1])) }
      })
    })
    const base = `http://127.0.0.1:${port}`
    const anonymous = await fetch(`${base}${endpoint}/manual-rating-collection`, { method: 'POST' })
    expect(anonymous.status).toBe(401)
    await anonymous.arrayBuffer()
    const login = await fetch(`${base}/api/user/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: 'fixtureadmin', password }),
    })
    expect(login.status).toBe(200)
    await login.arrayBuffer()
    const cookie = login.headers.get('set-cookie')?.split(';')[0] || ''
    async function request(suffix: string, value?: unknown, method = 'POST', accountEndpoint = endpoint) {
      const response = await fetch(`${base}${accountEndpoint}/${suffix}`, {
        method, headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json' },
        ...(value === undefined ? {} : { body: JSON.stringify(value) }),
        signal: AbortSignal.timeout(15000),
      })
      const text = await response.text()
      expect(text).not.toContain(tokenSentinel)
      expect(text).not.toContain(password)
      return { status: response.status, data: JSON.parse(text) }
    }
    const missing = await request('manual-rating-collection', {})
    expect(missing.status).toBe(400)
    const stale = await request('manual-rating-collection', { minSid: 1000, maxSid: 1050 })
    expect(stale.status).toBe(409)
    expect(stale.data.error).toBe('manual_rating_scope_changed')
    expect(stale.data.message).toContain('1025–1026')
    expect(stale.data.message).toContain('1000–1050')
    const empty = await request('manual-rating-collection', { minSid: 1025, maxSid: 1026 })
    expect(empty.status).toBe(400)
    expect(empty.data.message).toContain('山头 1025–1026')
    expect(empty.data.message).toContain('当前网站目录')
    expect(await exists(plans)).toBe(false)
    expect(await readdir(markers)).toEqual([])

    const saved = await request('manual-rating-scope', { minSid: 1000, maxSid: 1050 })
    expect(saved.status).toBe(200)
    expect(saved.data.account.manualRatingScope).toMatchObject({ minSid: 1000, maxSid: 1050 })
    const started = await request('manual-rating-collection', { minSid: 1000, maxSid: 1050 })
    expect(started.status).toBe(202)
    childWasStarted = true
    expect(started.data).toMatchObject({ requestedMinSid: 1000, requestedMaxSid: 1050, status: 'running' })
    const snapshot = JSON.parse(await readFile(path.join(plans, started.data.jobId, 'target_snapshot.json'), 'utf8'))
    expect(snapshot).toMatchObject({ requestedMinSid: 1000, requestedMaxSid: 1050 })
    expect(snapshot.targets.map((row: { targetUnionId: string; targetSid: number }) => [row.targetUnionId, row.targetSid]))
      .toEqual([['31207818833', 1041], ['31209232549', 1048]])
    await waitFor(() => exists(path.join(markers, 'started.json')), 'fake collector start')
    expect(JSON.parse(await readFile(path.join(markers, 'started.json'), 'utf8')))
      .toEqual({ accountId, jobId: started.data.jobId, min: 1000, max: 1050 })
    expect((await request('manual-rating-scope', { minSid: 1025, maxSid: 1026 })).status).toBe(409)
    expect((await request('manual-rating-scope', undefined, 'DELETE')).status).toBe(409)
    expect((await request('manual-rating-collection', { minSid: 1000, maxSid: 1050 })).status).toBe(409)
    const otherEndpoint = '/local-admin/cross-accounts/other-fixture'
    const other = await request('manual-rating-scope', { minSid: 1001, maxSid: 1010 }, 'POST', otherEndpoint)
    expect(other.status).toBe(200)
    expect(other.data.account.manualRatingScope).toMatchObject({ minSid: 1001, maxSid: 1010 })
    const cleared = await request('manual-rating-scope', undefined, 'DELETE', otherEndpoint)
    expect(cleared.status).toBe(200)
    expect(cleared.data.account.manualRatingScope).toBeUndefined()
    expect(await readdir(plans)).toEqual([started.data.jobId])
    const persisted = JSON.parse(await readFile(accountFile, 'utf8'))
    expect(persisted[0].manualRatingScope).toMatchObject({ minSid: 1000, maxSid: 1050 })
    await writeFile(path.join(markers, 'release'), 'release', 'utf8')
    await waitFor(() => exists(path.join(markers, 'done')), 'fake collector finish')
    await waitFor(async () => (await request('manual-rating-scope', { minSid: 1000, maxSid: 1050 })).status === 200,
      'collector lock release')
  } finally {
    await writeFile(path.join(markers, 'release'), 'release', 'utf8').catch(() => {})
    if (childWasStarted) await waitFor(() => exists(path.join(markers, 'done')), 'cleanup collector').catch(() => {})
    await stop(child)
    assertFixtureCleanupTarget(directory)
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}, 60000)
