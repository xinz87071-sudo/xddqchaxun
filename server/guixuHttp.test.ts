import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const officialScriptsRoot = path.join(repositoryRoot, 'runtime', 'scripts')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')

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

interface RunningFixture {
  child: ChildProcess
  base: string
  cookie: string
  outputsRoot: string
  request: (route: string, init?: RequestInit) => Promise<Response>
  adminRequest: (route: string, init?: RequestInit) => Promise<Response>
}

async function start(directory: string, password: string): Promise<RunningFixture> {
  const scriptsRoot = path.join(directory, 'fake-scripts')
  const outputsRoot = path.join(directory, 'runtime', 'outputs')
  const pythonSource = String.raw`
import argparse
import json
import os
from pathlib import Path
import sys
import time

sys.path.insert(0, ${JSON.stringify(officialScriptsRoot)})

parser = argparse.ArgumentParser()
parser.add_argument('--job-id', required=True)
parser.add_argument('--source', choices=('pool', 'mumu'), required=True)
parser.add_argument('--account-id', default='')
args = parser.parse_args()

output_root = Path(os.environ['XDDQ_OUTPUTS_ROOT'])
job_dir = output_root / 'guixu_jobs' / args.job_id
job_path = job_dir / 'job.json'
capture_path = job_dir / 'capture.json'
workbook_path = job_dir / 'result.xlsx'
job_dir.mkdir(parents=True, exist_ok=True)

def write_json_atomic(destination, value):
    _atomic_json(Path(destination), value)

def job_base():
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    return {
        'id': args.job_id,
        'type': 'guixu-collection',
        'source': args.source,
        'status': 'running',
        'createdAt': now,
        'updatedAt': now,
        'message': '离线夹具正在生成工作簿',
        'stage': 'login',
        'progress': {'current': 0, 'total': 16, 'percent': 0},
        'groupId': 'fixture-group-77',
        'allianceCount': 0,
        'collectedAllianceCount': 0,
        'memberCount': 0,
        'optionalFailedCount': 0,
        'workbookReady': False,
        'allianceSummaries': [],
    }

def fixture_alliances():
    rows = []
    first_total = '9007199254740993123456789012345'
    for index in range(16):
        union_id = str(9007199254740993000000000 + index)
        if index == 0:
            player_id = '900719925474099312345678901234567'
            name = 'fixture大数妖盟'
            fight_value = first_total
            nick_name = '=HYPERLINK("https://example.invalid","fixture")'
            member = {
                'playerId': player_id,
                'nickName': nick_name,
                'fightValue': fight_value,
                'exp': 0,
                'reviveItemNum': 0,
                'reviveCount': 0,
                'freeReviveCount': 0,
                'petLv': 0,
                'exploit': 0,
                'position': 0,
                'isCommander': 0,
                'serverId': 1001,
                'region': 'fixture测试区',
                'seasonExp': None,
                'bodyFightValues': ['0', '900719925474099312345'],
            }
        else:
            player_id = str(900719925474099312345678901234500 + index)
            name = f'fixture妖盟{index + 1}'
            fight_value = str(10000 + index)
            member = {
                'playerId': player_id,
                'nickName': f'fixture角色{index + 1}',
                'fightValue': fight_value,
                'exp': None,
                'serverId': 1001,
                'region': 'fixture测试区',
                'seasonExp': None,
                'bodyFightValues': [],
            }
        rows.append({'unionId': union_id, 'name': name, 'members': [member]})
    return rows

try:
    # Import only official helpers; module import defines functions but does not
    # start a session, inspect real accounts, or perform network/ADB activity.
    from collect_guixu_admin import _atomic_json
    from guixu_workbook import build_workbook
    job = job_base()
    write_json_atomic(job_path, job)

    # Keep one offline task alive long enough for the HTTP concurrency check.
    if args.account_id == 'fixture-hold':
        time.sleep(0.8)

    if args.account_id == 'fixture-partial':
        partial_alliances = fixture_alliances()[:15]
        job.update({
            'status': 'partial',
            'updatedAt': job['createdAt'],
            'message': '离线夹具仅完成 15 个妖盟',
            'stage': 'done',
            'progress': {'current': 15, 'total': 16, 'percent': 93},
            'allianceCount': 16,
            'collectedAllianceCount': 15,
            'memberCount': 15,
            'optionalFailedCount': 0,
            'workbookReady': False,
            'allianceSummaries': [
                {'rank': index + 1, 'unionId': row['unionId'], 'name': row['name'],
                 'memberCount': 1, 'totalPower': str(row['members'][0]['fightValue'])}
                for index, row in enumerate(partial_alliances)
            ],
        })
        write_json_atomic(capture_path, {'source': args.source, 'groupId': 'fixture-group-77', 'allianceCount': 16})
        write_json_atomic(job_path, job)
    else:
        alliances = fixture_alliances()
        summaries = build_workbook(workbook_path, alliances)
        job.update({
            'status': 'success',
            'updatedAt': job['createdAt'],
            'message': '离线夹具已生成真实 XLSX',
            'stage': 'done',
            'progress': {'current': 16, 'total': 16, 'percent': 100},
            'allianceCount': 16,
            'collectedAllianceCount': 16,
            'memberCount': 16,
            # Optional character-detail misses do not invalidate the 16-alliance workbook.
            'optionalFailedCount': 1,
            'workbookReady': workbook_path.is_file(),
            'allianceSummaries': summaries,
        })
        write_json_atomic(capture_path, {'source': args.source, 'groupId': 'fixture-group-77', 'allianceCount': 16})
        write_json_atomic(job_path, job)
    write_json_atomic(job_dir / 'fixture_exit.json', {'completed': True})
except BaseException as error:
    # Fixture-only, temporary diagnostics. Never include account/password values
    # or environment variables in errors surfaced to the TypeScript test.
    try:
        write_json_atomic(job_dir / 'fixture_error.json', {
            'type': type(error).__name__,
            'message': str(error)[:500],
        })
    except BaseException:
        pass
    raise
`

  await mkdir(scriptsRoot, { recursive: true })
  await writeFile(path.join(scriptsRoot, 'account_task_lock.py'), await readFile(path.join(repositoryRoot, 'runtime/scripts/account_task_lock.py')))
  await writeFile(path.join(scriptsRoot, 'collect_guixu_admin.py'), pythonSource, 'utf8')
  // Account catalog reads the fixture CSV through the production sync contract;
  // this harmless stub deliberately performs no edits or network activity.
  await writeFile(path.join(scriptsRoot, 'private_accounts_workbook.py'), 'import sys\nsys.exit(0)\n', 'utf8')

  const applicationBundle = path.join(directory, 'application.mjs')
  await build({
    entryPoints: [path.join(repositoryRoot, 'server', 'application.ts')],
    bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile: applicationBundle, logLevel: 'silent',
  })
  await build({
    entryPoints: [path.join(repositoryRoot, 'server', 'crossProjectionWorker.ts')],
    bundle: true, platform: 'node', format: 'esm', target: 'node22',
    outfile: path.join(directory, 'crossProjectionWorker.mjs'), logLevel: 'silent',
  })
  await build({
    entryPoints: [path.join(repositoryRoot, 'server', 'crossProjectionStoreWorker.ts')],
    bundle: true, platform: 'node', format: 'esm', target: 'node22',
    outfile: path.join(directory, 'crossProjectionStoreWorker.mjs'), logLevel: 'silent',
  })

  const bootstrap = path.join(directory, 'bootstrap.mjs')
  await writeFile(bootstrap, `
    import { createServer } from 'node:http';
    import { createWendingtaiApplication } from ${JSON.stringify(pathToFileURL(applicationBundle).href)};
    const app = createWendingtaiApplication();
    const server = createServer((req, res) => app.handler(req, res));
    server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ port: server.address().port })));
    process.stdin.once('data', () => {
      server.closeAllConnections();
      server.close(() => { app.close(); process.exit(0); });
    });
  `, 'utf8')

  const cleanEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) => (
    !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_')
  )))
  const runtimeRoot = path.join(directory, 'runtime')
  const secretsRoot = path.join(runtimeRoot, 'secrets')
  const child = spawn(process.execPath, [bootstrap], {
    windowsHide: true,
    env: {
      ...cleanEnvironment,
      NODE_ENV: 'test',
      WENDINGTAI_PROJECT_ROOT: directory,
      WENDINGTAI_AUTH_DB: path.join(directory, 'auth.sqlite3'),
      WENDINGTAI_ADMIN_SEED: path.join(secretsRoot, 'nonexistent-admin-seed.json'),
      WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin',
      WENDINGTAI_ADMIN_PASSWORD: password,
      WENDINGTAI_AUDIT_ROOT: path.join(directory, 'logs'),
      WENDINGTAI_MEMBER_ID_SECRET: randomBytes(32).toString('base64url'),
      WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1,localhost',
      XDDQ_RUNTIME_ROOT: runtimeRoot,
      XDDQ_OUTPUTS_ROOT: outputsRoot,
      XDDQ_SECRETS_ROOT: secretsRoot,
      XDDQ_SCRIPTS_ROOT: scriptsRoot,
      XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'),
      XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
      XDDQ_HISTORY_DB: path.join(runtimeRoot, 'data', 'xddq_history.sqlite3'),
      XDDQ_JIUYOU_DB: path.join(runtimeRoot, 'data', 'jiuyou.sqlite3'),
      XDDQ_REGION_MERGE_STATE_FILE: path.join(runtimeRoot, 'data', 'region_merge_inference.json'),
      XDDQ_COLLECTION_LOCK_FILE: path.join(runtimeRoot, 'locks', 'daily-collection.lock'),
      XDDQ_PRIVATE_WORKBOOK_FILE: path.join(secretsRoot, 'cross_accounts.private.xlsx'),
      XDDQ_PYTHON: python,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  let stdout = ''
  let stderr = ''
  child.stderr?.on('data', chunk => { stderr += String(chunk) })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('fixture server start timeout')) }, 20_000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`fixture server exited: ${stderr.slice(-1000)}`)) })
    child.stdout?.on('data', chunk => {
      stdout += String(chunk)
      const match = stdout.match(/\{"port":(\d+)\}/)
      if (match) { clearTimeout(timer); resolve(Number(match[1])) }
    })
  })
  const base = `http://127.0.0.1:${port}`
  const login = await fetch(`${base}/api/user/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ username: 'fixtureadmin', password }),
    signal: AbortSignal.timeout(20_000),
  })
  if (login.status !== 200) {
    await login.arrayBuffer()
    await stop(child)
    throw new Error(`fixture login failed (${login.status})`)
  }
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || ''
  const request = (route: string, init?: RequestInit) => fetch(`${base}${route}`, {
    ...init,
    headers: init?.headers,
    signal: AbortSignal.timeout(20_000),
  })
  const adminRequest = (route: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    headers.set('Cookie', cookie)
    return fetch(`${base}${route}`, { ...init, headers, signal: AbortSignal.timeout(20_000) })
  }
  return { child, base, cookie, outputsRoot, request, adminRequest }
}

async function jobFrom(fixture: RunningFixture, jobId: string) {
  const response = await fixture.adminRequest(`/local-admin/guixu/jobs/${jobId}`)
  const body = await response.json() as { job?: Record<string, unknown>; message?: string }
  expect(response.status, JSON.stringify(body)).toBe(200)
  return body.job!
}

async function waitForStatus(fixture: RunningFixture, jobId: string, expected: string) {
  let lastStatus = 'missing'
  let lastMessage = ''
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const job = await jobFrom(fixture, jobId)
    lastStatus = String(job.status || 'unknown')
    lastMessage = String(job.message || '')
    if (job.status === expected) return job
    if (job.status === 'error') {
      const jobDirectory = path.join(fixture.outputsRoot, 'guixu_jobs', jobId)
      let collectorDiagnostic = 'no fixture exception marker (collector may have been stopped before completion)'
      let exitMarker = 'missing'
      try {
        const diagnostic = JSON.parse(await readFile(path.join(jobDirectory, 'fixture_error.json'), 'utf8')) as {
          type?: unknown
          message?: unknown
        }
        collectorDiagnostic = `${String(diagnostic.type || 'unknown')}: ${String(diagnostic.message || '').slice(0, 500)}`
      } catch {
        try {
          const marker = JSON.parse(await readFile(path.join(jobDirectory, 'fixture_exit.json'), 'utf8')) as { completed?: unknown }
          exitMarker = marker.completed === true ? 'completed' : 'incomplete'
        } catch { /* A missing marker is reported without leaking process/environment data. */ }
      }
      throw new Error(`fixture job ended in error; statusMessage=${lastMessage}; collectorDiagnostic=${collectorDiagnostic}; exitMarker=${exitMarker}`)
    }
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  throw new Error(`fixture job did not reach ${expected}; last status=${lastStatus}, message=${lastMessage}`)
}

async function waitForIdle(fixture: RunningFixture) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await fixture.adminRequest('/local-admin/guixu')
    const summary = await response.json() as { activeJobId: string | null }
    if (response.status === 200 && summary.activeJobId === null) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('fixture Guixu service did not become idle')
}

it('returns current mountain numbers for the Guixu picker without starting a job', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-guixu-display-'))
  let child: ChildProcess | undefined
  try {
    const secretsRoot = path.join(directory, 'runtime', 'secrets')
    await putJson(path.join(directory, 'regions.json'), [
      { id: 406, name: '帝都山1-番条山12', bid: 311121, eid: 311152, min_sid: 57, max_sid: 58, size: 32 },
    ])
    await putJson(path.join(directory, 'mountains.json'), { mountains: [
      { sid: 57, name: '帝都山', bid: 311121, eid: 311140 },
      { sid: 58, name: '番条山', bid: 311141, eid: 311160 },
    ] })
    await putJson(path.join(secretsRoot, 'cross_accounts.local.json'), [
      { id: 'fixture-picker', regionId: 406, serverId: 311141 },
    ])
    await writeFile(path.join(secretsRoot, 'cross_accounts.private.csv'), [
      'account_id,region_id,cross_server_name,server_range,account,password',
      'fixture-picker,406,fixture,311121-311152,fixture-user,fixture-value',
    ].join('\n'))
    const fixture = await start(directory, 'FixtureAdmin-' + randomBytes(16).toString('hex'))
    child = fixture.child
    const response = await fixture.adminRequest('/local-admin/guixu/accounts')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ rows: [{
      accountId: 'fixture-picker', ready: true, homeSid: 58, mountainName: '番条山',
      crossRegion: { minSid: 57, maxSid: 58 },
    }] })
  } finally {
    if (child) await stop(child)
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)

it('downloads the real 18-sheet Guixu workbook with a ranked level comparison from an offline job', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-guixu-http-'))
  let child: ChildProcess | undefined
  try {
    const runtimeRoot = path.join(directory, 'runtime')
    const secretsRoot = path.join(runtimeRoot, 'secrets')
    await mkdir(secretsRoot, { recursive: true })
    const region = { id: 900, name: 'fixture跨服', bid: 1001, eid: 1004 }
    await putJson(path.join(directory, 'regions.json'), [region])
    await putJson(path.join(directory, 'mountains.json'), { mountains: [] })
    const accountSecrets = [
      { accountId: 'fixture-success', account: `fixture-account-${randomBytes(12).toString('hex')}`, password: `fixture-password-${randomBytes(12).toString('hex')}` },
      { accountId: 'fixture-partial', account: `fixture-account-${randomBytes(12).toString('hex')}`, password: `fixture-password-${randomBytes(12).toString('hex')}` },
      { accountId: 'fixture-hold', account: `fixture-account-${randomBytes(12).toString('hex')}`, password: `fixture-password-${randomBytes(12).toString('hex')}` },
      { accountId: 'fixture-missing-server', account: `fixture-account-${randomBytes(12).toString('hex')}`, password: `fixture-password-${randomBytes(12).toString('hex')}` },
    ]
    const csvRows = [
      'account_id,region_id,cross_server_name,server_range,account,password',
      ...accountSecrets.map(row => `${row.accountId},900,fixture跨服,1-4,${row.account},${row.password}`),
    ]
    await writeFile(path.join(secretsRoot, 'cross_accounts.private.csv'), `\uFEFF${csvRows.join('\n')}\n`, 'utf8')
    await putJson(path.join(secretsRoot, 'cross_accounts.local.json'), accountSecrets
      .filter(row => row.accountId !== 'fixture-missing-server')
      .map(row => ({ id: row.accountId, regionId: 900, serverId: 1001 })))

    const password = `FixtureAdmin-${randomBytes(16).toString('hex')}`
    const fixture = await start(directory, password)
    child = fixture.child

    const anonymous = await fixture.request('/local-admin/guixu/accounts')
    expect(anonymous.status).toBe(401)
    await anonymous.arrayBuffer()

    // Invalid inputs never reach the collector; exceeding the former eight-request
    // window still returns validation errors, not an admin frequency quota.
    for (let index = 0; index < 20; index += 1) {
      const invalid = await fixture.adminRequest('/local-admin/guixu/collections', {
        method: 'POST', headers: { Origin: fixture.base, 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: 'invalid' }),
      })
      expect(invalid.status).toBe(400)
      expect(invalid.headers.get('Retry-After')).toBeNull()
      await invalid.arrayBuffer()
    }

    const initialSummaryResponse = await fixture.adminRequest('/local-admin/guixu')
    expect(initialSummaryResponse.status).toBe(200)
    const initialSummary = await initialSummaryResponse.json() as { jobs: unknown[]; activeJobId: string | null; localMumuAvailable: boolean }
    expect(initialSummary).toMatchObject({ jobs: [], activeJobId: null })
    expect(typeof initialSummary.localMumuAvailable).toBe('boolean')

    const accountsResponse = await fixture.adminRequest('/local-admin/guixu/accounts')
    expect(accountsResponse.status).toBe(200)
    const accountBody = await accountsResponse.json() as { rows: Array<Record<string, unknown>> }
    expect(accountBody.rows.filter(row => row.ready === true).map(row => row.accountId).sort())
      .toEqual(['fixture-hold', 'fixture-partial', 'fixture-success'])
    expect(accountBody.rows.find(row => row.accountId === 'fixture-missing-server'))
      .toMatchObject({ ready: false, status: 'missing_known_server' })
    const accountJson = JSON.stringify(accountBody)
    for (const credential of accountSecrets) {
      expect(accountJson).not.toContain(credential.account)
      expect(accountJson).not.toContain(credential.password)
    }
    expect(accountBody.rows.every(row => !('account' in row) && !('password' in row))).toBe(true)

    const missingServerStart = await fixture.adminRequest('/local-admin/guixu/collections', {
      method: 'POST',
      headers: { Origin: fixture.base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'pool', accountId: 'fixture-missing-server' }),
    })
    expect(missingServerStart.status).toBe(400)
    await missingServerStart.arrayBuffer()
    const afterMissingServer = await fixture.adminRequest('/local-admin/guixu')
    expect(await afterMissingServer.json()).toMatchObject({ activeJobId: null, jobs: [] })

    const authDatabase = new DatabaseSync(path.join(directory, 'auth.sqlite3'))
    try {
      authDatabase.prepare("update site_users set base_role='user' where username='fixtureadmin'").run()
      const ordinary = await fixture.adminRequest('/local-admin/guixu')
      expect(ordinary.status).toBe(403)
      await ordinary.arrayBuffer()
      authDatabase.prepare("update site_users set base_role='admin' where username='fixtureadmin'").run()
    } finally {
      authDatabase.prepare("update site_users set base_role='admin' where username='fixtureadmin'").run()
      authDatabase.close()
    }

    const crossOrigin = await fixture.adminRequest('/local-admin/guixu/collections', {
      method: 'POST',
      headers: { Origin: 'http://attacker.invalid', 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'pool', accountId: 'fixture-success' }),
    })
    expect(crossOrigin.status).toBe(403)
    await crossOrigin.arrayBuffer()

    const invalidAccount = await fixture.adminRequest('/local-admin/guixu/collections', {
      method: 'POST',
      headers: { Origin: fixture.base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'pool', accountId: 'not-in-the-private-catalog' }),
    })
    expect(invalidAccount.status).toBe(400)
    await invalidAccount.arrayBuffer()

    const startResponse = await fixture.adminRequest('/local-admin/guixu/collections', {
      method: 'POST',
      headers: { Origin: fixture.base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'pool', accountId: 'fixture-success' }),
    })
    const started = await startResponse.json() as { ok: boolean; jobId: string; status: string }
    expect(startResponse.status).toBe(202)
    expect(started).toMatchObject({ ok: true, status: 'queued' })
    expect(started.jobId).toMatch(/^[0-9a-f-]{36}$/i)
    const successfulJob = await waitForStatus(fixture, started.jobId, 'success')
    expect(successfulJob).toMatchObject({
      type: 'guixu-collection', source: 'pool', status: 'success', stage: 'done',
      allianceCount: 16, collectedAllianceCount: 16, workbookReady: true,
      optionalFailedCount: 1, groupId: 'fixture-group-77',
    })
    expect(successfulJob).not.toHaveProperty('accountId')
    expect(successfulJob).not.toHaveProperty('outputPath')
    expect(successfulJob).not.toHaveProperty('loginMaterialPath')
    const publicJobJson = JSON.stringify(successfulJob)
    for (const credential of accountSecrets) {
      expect(publicJobJson).not.toContain(credential.account)
      expect(publicJobJson).not.toContain(credential.password)
    }

    const download = await fixture.adminRequest(`/local-admin/guixu/jobs/${started.jobId}/workbook`)
    expect(download.status).toBe(200)
    expect(download.headers.get('content-type')).toContain('spreadsheetml.sheet')
    expect(download.headers.get('content-disposition')).toContain('filename*=UTF-8\'\'')
    const workbookBytes = Buffer.from(await download.arrayBuffer())
    expect(workbookBytes.subarray(0, 2)).toEqual(Buffer.from([0x50, 0x4b]))
    const downloadedFile = path.join(directory, 'downloaded.xlsx')
    await writeFile(downloadedFile, workbookBytes)
    const workbookReport = JSON.parse(execFileSync(python, ['-X', 'utf8', '-c', String.raw`
import json, sys
from openpyxl import load_workbook
workbook = load_workbook(sys.argv[1], data_only=False, read_only=False)
try:
    summary = workbook['汇总']
    levels = workbook['等级表']
    target = next(sheet for sheet in workbook.worksheets[2:] if str(sheet['A1'].value).startswith('妖盟：fixture大数妖盟'))
    report = {
        'sheetCount': len(workbook.sheetnames),
        'levelTab': workbook.sheetnames[1],
        'levelNickname': levels['A3'].value,
        'levelNicknameType': levels['A3'].data_type,
        'levelValue': levels['B3'].value,
        'levelBlank': levels['D3'].value,
        'summaryUnionId': summary['C2'].value,
        'summaryPower': summary['E2'].value,
        'playerId': target['A3'].value,
        'nickname': target['B3'].value,
        'nicknameType': target['B3'].data_type,
        'fightPower': target['C3'].value,
        'zeroExp': target['D3'].value,
        'zeroReviveCount': target['F3'].value,
        'nullSeasonExp': target['N3'].value,
        'bodyFightValues': target['O3'].value,
        'guixuLevelHeader': target['P2'].value,
        'guixuLevel': target['P3'].value,
    }
    print(json.dumps(report, ensure_ascii=False))
finally:
    workbook.close()
`, downloadedFile], { encoding: 'utf8', windowsHide: true })) as Record<string, unknown>
    expect(workbookReport).toMatchObject({
      sheetCount: 18,
      levelTab: '等级表',
      levelNickname: '=HYPERLINK("https://example.invalid","fixture")',
      levelNicknameType: 's',
      levelValue: 1,
      levelBlank: null,
      summaryUnionId: '9007199254740993000000000',
      summaryPower: '9007199254740993123456789012345',
      playerId: '900719925474099312345678901234567',
      nickname: '=HYPERLINK("https://example.invalid","fixture")',
      nicknameType: 's',
      fightPower: '9007199254740993123456789012345',
      zeroExp: 0,
      zeroReviveCount: 0,
      nullSeasonExp: null,
      bodyFightValues: '0, 900719925474099312345',
      guixuLevelHeader: '归墟等级',
      guixuLevel: 1,
    })

    const partialStart = await fixture.adminRequest('/local-admin/guixu/collections', {
      method: 'POST',
      headers: { Origin: fixture.base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'pool', accountId: 'fixture-partial' }),
    })
    const partialAccepted = await partialStart.json() as { jobId: string; status: string }
    expect(partialStart.status).toBe(202)
    expect(partialAccepted.status).toBe('queued')
    const partialJob = await waitForStatus(fixture, partialAccepted.jobId, 'partial')
    expect(partialJob).toMatchObject({
      status: 'partial', allianceCount: 16, collectedAllianceCount: 15, workbookReady: false,
    })
    const partialDownload = await fixture.adminRequest(`/local-admin/guixu/jobs/${partialAccepted.jobId}/workbook`)
    expect(partialDownload.status).toBe(409)
    const partialError = await partialDownload.json() as { error: string }
    expect(partialError.error).toBe('guixu_workbook_unavailable')
    await waitForIdle(fixture)

    const heldStart = await fixture.adminRequest('/local-admin/guixu/collections', {
      method: 'POST',
      headers: { Origin: fixture.base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'pool', accountId: 'fixture-hold' }),
    })
    const held = await heldStart.json() as { jobId: string }
    expect(heldStart.status).toBe(202)
    const busy = await fixture.adminRequest('/local-admin/guixu/collections', {
      method: 'POST',
      headers: { Origin: fixture.base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'pool', accountId: 'fixture-hold' }),
    })
    expect(busy.status).toBe(409)
    const busyError = await busy.json() as { error: string }
    expect(busyError.error).toBe('collection_busy')

    const registrationBusy = await fixture.request('/api/registration/discovery', {
      method: 'POST',
      headers: { Origin: fixture.base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ unionId: '91234567890' }),
    })
    expect(registrationBusy.status).not.toBe(409)
    const registrationBusyError = await registrationBusy.json() as { error?: string }
    expect(registrationBusyError.error).not.toBe('collection_busy')

    await waitForStatus(fixture, held.jobId, 'success')
    await waitForIdle(fixture)

    const summaryResponse = await fixture.adminRequest('/local-admin/guixu')
    expect(summaryResponse.status).toBe(200)
    const summary = await summaryResponse.json() as { activeJobId: string | null; jobs: Array<Record<string, unknown>> }
    expect(summary.activeJobId).toBeNull()
    expect(summary.jobs.map(job => job.id)).toEqual(expect.arrayContaining([started.jobId, partialAccepted.jobId, held.jobId]))
    for (const job of summary.jobs) {
      expect(job).not.toHaveProperty('accountId')
      expect(job).not.toHaveProperty('password')
    }
  } finally {
    if (child) await stop(child)
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)
