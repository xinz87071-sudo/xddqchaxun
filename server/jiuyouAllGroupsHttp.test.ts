import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { importJiuyouLocalPackage } from './jiuyou.ts'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const route = '/local-admin/jiuyou/all-group-captures'

const fixtureAccounts = [
  { id: 'fixture-ready-a', regionId: 901, crossServerName: '测试跨服甲', serverRange: '9001001-9001099', account: 'fixture-login-a-not-real', password: 'fixture-password-a-not-real' },
  { id: 'fixture-ready-b', regionId: 902, crossServerName: '测试跨服乙', serverRange: '902001-902099', account: 'fixture-login-b-not-real', password: 'fixture-password-b-not-real' },
  { id: 'fixture-missing-password', regionId: 903, crossServerName: '测试缺密跨服', serverRange: '903001-903099', account: 'fixture-login-c-not-real', password: '' },
  { id: 'fixture-duplicate', regionId: 904, crossServerName: '测试重复跨服', serverRange: '904001-904099', account: 'fixture-login-d1-not-real', password: 'fixture-password-d1-not-real' },
  { id: 'fixture-duplicate', regionId: 904, crossServerName: '测试重复跨服', serverRange: '904001-904099', account: 'fixture-login-d2-not-real', password: 'fixture-password-d2-not-real' },
  { id: 'fixture-catalog-only', regionId: 906, crossServerName: '仅私密目录账号', serverRange: '906001-906099', account: 'fixture-login-e-not-real', password: 'fixture-password-e-not-real' },
]

const storedAccounts = [
  ...fixtureAccounts
    .filter((account) => account.id !== 'fixture-catalog-only')
    .filter((account, index, accounts) => accounts.findIndex((candidate) => candidate.id === account.id) === index)
    .map((account) => ({
      id: account.id,
      regionId: account.regionId,
      crossServerName: account.crossServerName,
      serverRange: account.serverRange,
      serverStart: Number(account.serverRange.split('-')[0]),
      serverEnd: Number(account.serverRange.split('-')[1]),
      serverId: Number(account.serverRange.split('-')[0]),
    })),
  { id: 'fixture-stored-only', regionId: 905, crossServerName: '仅存储库账号', serverRange: '905001-905099', serverStart: 905001, serverEnd: 905099, serverId: 905001 },
]

const pythonSource = String.raw`
import argparse
import json
import os
from pathlib import Path
import sys
import time

parser = argparse.ArgumentParser()
parser.add_argument('--plan-file', required=True)
parser.add_argument('--job-id', required=True)
parser.add_argument('--concurrency', type=int, required=True)
parser.add_argument('--interval-seconds', type=float, required=True)
args = parser.parse_args()

plan_path = Path(args.plan_file)
if not plan_path.name.endswith('.plan.json'):
    raise SystemExit('unexpected plan filename')
plan = json.loads(plan_path.read_text(encoding='utf-8'))
capture_root = Path(os.environ['XDDQ_TEST_CAPTURE_DIR'])
capture_root.mkdir(parents=True, exist_ok=True)
capture_path = capture_root / (args.job_id + '.json')
job_path = Path(os.environ['XDDQ_OUTPUTS_ROOT']) / 'jiuyou_jobs' / (args.job_id + '.json')

def atomic_json(path, value):
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')
    temporary.replace(path)

# This is a test-only copy of the generated plan and CLI contract. The plan is
# deliberately credential-free; private fixture credentials remain in the
# temporary account CSV and are never passed in argv or written to the plan.
atomic_json(capture_path, {'argv': sys.argv[1:], 'plan': plan})

failure_marker = capture_root / 'fail-next-child'
if failure_marker.exists():
    failure_marker.unlink()
    raise SystemExit(17)

# Keep the child alive so the HTTP test can exercise mutual exclusion while the
# batch parent job is active. No network, ADB, game account, or external service.
time.sleep(0.9)
planned = plan['accounts']
ready = [row for row in planned if row['status'] == 'queued']
skipped = [row for row in planned if row['status'] == 'skipped']
results = []
for index, row in enumerate(planned):
    item = {
        'index': row['index'],
        'label': row['label'],
        **({'scopeKey': row['scopeKey'], 'progress': 45} if row.get('scopeKey') else {}),
        'status': row['status'],
        # Adversarial fields verify that the HTTP poll serializer strips all
        # account identifiers and credentials, including nested objects.
        'accountId': row['accountId'],
        'account': 'fixture-nested-login-must-not-escape',
        'password': 'fixture-nested-password-must-not-escape',
        'credentials': {'accountId': row['accountId'], 'account': 'nested-secret', 'password': 'nested-secret'},
    }
    if row['status'] == 'skipped':
        item['message'] = row.get('message', 'fixture skipped')
        item['failureCode'] = row.get('reasonCode', 'fixture_skipped')
    elif index == next(i for i, candidate in enumerate(planned) if candidate['status'] == 'queued'):
        item.update({'status': 'success', 'groupCount': 2, 'message': 'fixture collected',
                     'powerCollectedCount': 24, 'powerMissingCount': 0, 'missingRankCount': 0,
                     'partial': False, 'settlementState': 'settled'})
    else:
        item.update({'status': 'failed', 'message': 'fixture failure', 'failureCode': 'fixture_failure'})
    results.append(item)

for item in results:
    if item['status'] == 'success':
        item['capturedScopes'] = [
            {'zone': 1, 'half': 'final'},
            {'zone': 1, 'half': 'final', 'loginMaterialPath': 'runtime/secrets/fake.json'},
            {'zone': -1, 'half': 'upper'},
        ]
    elif item['status'] == 'failed':
        # Failed rows must never claim locations even if a child leaves stale scopes behind.
        item['capturedScopes'] = [{'zone': 7, 'half': 'lower'}]

success = sum(row['status'] == 'success' for row in results)
failed = sum(row['status'] == 'failed' for row in results)
skipped_count = sum(row['status'] == 'skipped' for row in results)
now = '2026-10-09T00:00:00.000Z'
atomic_json(job_path, {
    'id': args.job_id,
    'type': 'jiuyou-all-group-capture',
    'status': 'success',
    'createdAt': now,
    'finishedAt': now,
    'message': 'offline fixture partial result',
    'progress': 100,
    'concurrency': args.concurrency,
    'intervalSeconds': args.interval_seconds,
    'activeAccountCount': 0,
    'accountTotal': len(planned),
    'accountCompleted': len(planned),
    'accountSuccess': success,
    'accountFailed': failed,
    'accountSkipped': skipped_count,
    'groupCount': 2,
    'addedGroupCount': 1,
    'duplicateGroupCount': 1,
    'partial': True,
    'powerCollectedCount': 24,
    'powerMissingCount': 0,
    'missingRankCount': 0,
    'updatedCount': 1,
    'settlementState': 'settled',
    'fullySettledGroupCount': 2,
    'partialSettlementGroupCount': 0,
    'pendingSettlementGroupCount': 0,
    'requiresAdminAttention': True,
    'capturedScopes': [
        # The first scope reflects the successful account row above; the next
        # is a forged job-only value and must not be surfaced.
        {'zone': 1, 'half': 'final'},
        {'zone': 2, 'half': 'lower', 'token': 'fixture-scope-token'},
        {'zone': 2, 'half': 'lower'},
        {'zone': 0, 'half': 'upper'},
        {'zone': 3, 'half': 'not-a-half'},
        {'zone': 100, 'half': 'final'},
    ],
    'accounts': results,
    'plan': plan,
    'credentials': {'account': 'top-level nested secret', 'password': 'top-level nested secret'},
})
`

const singleCapturePythonSource = String.raw`
import json
import os
from pathlib import Path
import sys

args = sys.argv[1:]
account_id = args[args.index('--account-id') + 1]
job_id = args[args.index('--job-id') + 1]
outputs = Path(os.environ['XDDQ_OUTPUTS_ROOT'])
if (Path(os.environ['XDDQ_TEST_CAPTURE_DIR']) / 'hold-single-capture').exists():
    import time
    time.sleep(2)
captures_path = outputs / 'jiuyou_admin' / 'captures.json'
job_path = outputs / 'jiuyou_jobs' / (job_id + '.json')
captures_path.parent.mkdir(parents=True, exist_ok=True)
job_path.parent.mkdir(parents=True, exist_ok=True)

capture = {
    'id': 'fixture-saved-capture',
    'accountId': account_id,
    'eventMonth': '2026-10',
    'weekIndex': 1,
    'resultWeekIndex': 0,
    'createdAt': '2026-10-10T00:00:00.000Z',
    'reviewedAt': None,
    'status': 'pending_review',
    # These administrator-editable fields deliberately disagree with the real groups.
    'zone': 9,
    'half': 'upper',
    'detectedZone': 1,
    'detectedHalf': 'lower',
    'primaryGameType': 3,
    'primaryGroupId': 200001,
    'hasSettledScores': False,
    'groups': [] if (Path(os.environ['XDDQ_TEST_CAPTURE_DIR']) / 'single-capture-empty-groups').exists() else [
        {'gameType': 3, 'groupId': 200001, 'groupLabel': '群英对决', 'tier': 'elite', 'alliances': []},
        {'gameType': 1, 'groupId': 300001, 'groupLabel': '精锐A', 'tier': 'elite', 'alliances': []},
        # Valid-looking group IDs outside the explicitly supported gameType domain must not contribute scopes.
        {'gameType': 0, 'groupId': 500001, 'groupLabel': '无效类型甲', 'tier': 'elite', 'alliances': []},
        {'gameType': 5, 'groupId': 400001, 'groupLabel': '无效类型乙', 'tier': 'elite', 'alliances': []},
    ],
}
captures_path.write_text(json.dumps({'version': 1, 'captures': [capture]}), encoding='utf-8')

counter_path = Path(os.environ['XDDQ_TEST_CAPTURE_DIR']) / 'single-job-counter'
counter = int(counter_path.read_text(encoding='utf-8')) + 1 if counter_path.exists() else 1
counter_path.write_text(str(counter), encoding='utf-8')
job = {
    'id': job_id,
    'accountId': account_id,
    'type': 'jiuyou-group-capture',
    'status': 'success' if counter == 1 else 'duplicate',
    'createdAt': '2026-10-10T00:00:00.000Z',
    'finishedAt': '2026-10-10T00:00:01.000Z',
    'message': 'offline fixture capture result',
    'progress': 100,
    'captureId': 'fixture-saved-capture' if counter == 1 else None,
    'duplicateCaptureId': 'fixture-saved-capture' if counter != 1 else None,
    # Must be ignored in favor of actual saved capture group IDs.
    'capturedScopes': [{'zone': 99, 'half': 'final', 'token': 'fake-job-scope-token'}],
}
job_path.write_text(json.dumps(job), encoding='utf-8')
`

interface RunningFixture {
  child: ChildProcess
  base: string
  cookie: string
  directory: string
  captureRoot: string
  collectionLock: string
  request: (routePath: string, init?: RequestInit) => Promise<Response>
  adminRequest: (routePath: string, init?: RequestInit) => Promise<Response>
}

async function putJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value), 'utf8')
}

async function stop(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.stdin?.end('stop\n')
  const timer = setTimeout(() => child.kill(), 4000)
  try { await exited } finally { clearTimeout(timer) }
}

async function writeAccountCsv(file: string, rows: typeof fixtureAccounts) {
  const header = 'account_id,region_id,cross_server_name,server_range,account,password'
  const values = rows.map((row) => [row.id, row.regionId, row.crossServerName, row.serverRange, row.account, row.password]
    .map((value) => `"${String(value).replaceAll('"', '""')}"`).join(','))
  await writeFile(file, `\uFEFF${[header, ...values].join('\n')}\n`, 'utf8')
}

async function start(directory: string, adminPassword: string): Promise<RunningFixture> {
  const runtimeRoot = path.join(directory, 'runtime')
  const outputsRoot = path.join(runtimeRoot, 'outputs')
  const secretsRoot = path.join(runtimeRoot, 'secrets')
  const scriptsRoot = path.join(directory, 'fake-scripts')
  const captureRoot = path.join(directory, 'child-captures')
  const collectionLock = path.join(runtimeRoot, 'locks', 'daily-collection.lock')
  await mkdir(path.join(secretsRoot), { recursive: true })
  await mkdir(path.join(secretsRoot, 'login_materials'), { recursive: true })
  await mkdir(scriptsRoot, { recursive: true })
  await writeFile(path.join(scriptsRoot, 'account_task_lock.py'), await readFile(path.join(repositoryRoot, 'runtime/scripts/account_task_lock.py')))
  await mkdir(captureRoot, { recursive: true })
  await mkdir(path.dirname(collectionLock), { recursive: true })
  await writeAccountCsv(path.join(secretsRoot, 'cross_accounts.private.csv'), fixtureAccounts)
  const existingLoginPath = 'login_materials/fixture-stored-only.json'
  await putJson(path.join(secretsRoot, existingLoginPath), {
    serverId: 905001,
    results: [{ parsed: {
      ret: 0,
      playerId: 905001001,
      token: 'fixture-existing-json-token-not-real',
      wsAddress: 'wss://fixture.invalid/existing-login-not-real',
    } }],
  })
  await putJson(path.join(secretsRoot, 'cross_accounts.local.json'), storedAccounts.map((account) => (
    account.id === 'fixture-stored-only'
      ? { ...account, loginMaterialPath: existingLoginPath, tokenStatus: 'error', playerId: 905001001 }
      : account
  )))
  await putJson(path.join(directory, 'regions.json'), [
    { id: 901, name: '测试跨服甲', display_name: '测试跨服甲', bid: 9001001, eid: 9001099, min_sid: 1 },
    { id: 902, name: '测试跨服乙', display_name: '测试跨服乙', bid: 902001, eid: 902099, min_sid: 2 },
    { id: 903, name: '测试缺密跨服', display_name: '测试缺密跨服', bid: 903001, eid: 903099, min_sid: 3 },
    { id: 904, name: '测试重复跨服', display_name: '测试重复跨服', bid: 904001, eid: 904099, min_sid: 4 },
    { id: 905, name: '仅存储库账号', display_name: '仅存储库账号', bid: 905001, eid: 905099 },
    { id: 906, name: '仅私密目录账号', display_name: '仅私密目录账号', bid: 906001, eid: 906099, min_sid: 6 },
  ])
  await putJson(path.join(directory, 'mountains.json'), { mountains: [] })
  // The manual schedule selects only one primary account. The all-groups route
  // must use the configured runtime pool, not that single-account selection.
  await putJson(path.join(runtimeRoot, 'config', 'jiuyou_schedule.json'), {
    scheduleMode: 'manual', enabled: false, discoveryDay: 5, discoveryTime: '10:00',
    collectionWeekdays: [6], collectionTime: '21:30', collectionAt: '',
    disabledAccounts: ['fixture-ready-b', 'fixture-duplicate'],
    primaryAccounts: { '1:upper': 'fixture-ready-a' }, refreshLogin: false,
  })
  await writeFile(path.join(scriptsRoot, 'collect_jiuyou_all_groups.py'), pythonSource, 'utf8')
  await writeFile(path.join(scriptsRoot, 'collect_jiuyou_admin_groups.py'), singleCapturePythonSource, 'utf8')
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
  const child = spawn(process.execPath, [bootstrap], {
    windowsHide: true,
    env: {
      ...cleanEnvironment,
      NODE_ENV: 'test',
      WENDINGTAI_PROJECT_ROOT: directory,
      WENDINGTAI_AUTH_DB: path.join(directory, 'auth.sqlite3'),
      WENDINGTAI_ADMIN_SEED: path.join(secretsRoot, 'nonexistent-admin-seed.json'),
      WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin',
      WENDINGTAI_ADMIN_PASSWORD: adminPassword,
      WENDINGTAI_REQUIRE_ORIGIN: 'true',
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
      XDDQ_COLLECTION_LOCK_FILE: collectionLock,
      XDDQ_PRIVATE_WORKBOOK_FILE: path.join(secretsRoot, 'fixture-private.xlsx'),
      XDDQ_TEST_CAPTURE_DIR: captureRoot,
      XDDQ_PYTHON: python,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  let stdout = ''
  let stderr = ''
  child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('fixture server start timeout')) }, 20_000)
    child.once('error', (error) => { clearTimeout(timer); reject(error) })
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`fixture server exited: ${stderr.slice(-1000)}`)) })
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
      const match = stdout.match(/\{"port":(\d+)\}/)
      if (match) { clearTimeout(timer); resolve(Number(match[1])) }
    })
  })
  const base = `http://127.0.0.1:${port}`
  const login = await fetch(`${base}/api/user/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ username: 'fixtureadmin', password: adminPassword }),
    signal: AbortSignal.timeout(20_000),
  })
  if (login.status !== 200) {
    await login.arrayBuffer()
    await stop(child)
    throw new Error(`fixture login failed (${login.status})`)
  }
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || ''
  const request = (routePath: string, init?: RequestInit) => fetch(`${base}${routePath}`, {
    ...init, headers: init?.headers, signal: AbortSignal.timeout(20_000),
  })
  const adminRequest = (routePath: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    headers.set('Cookie', cookie)
    return fetch(`${base}${routePath}`, { ...init, headers, signal: AbortSignal.timeout(20_000) })
  }
  return { child, base, cookie, directory, captureRoot, collectionLock, request, adminRequest }
}

async function postAllGroups(fixture: RunningFixture, body: unknown = {}) {
  return fixture.adminRequest(route, {
    method: 'POST',
    headers: { Origin: fixture.base, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function postAccountExistingJson(fixture: RunningFixture, accountId: string, body: unknown = {}) {
  return fixture.adminRequest(`/local-admin/cross-accounts/${encodeURIComponent(accountId)}/jiuyou-group-captures`, {
    method: 'POST',
    headers: { Origin: fixture.base, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function getJob(fixture: RunningFixture, jobId: string) {
  const response = await fixture.adminRequest(`/local-admin/jiuyou/jobs/${jobId}`)
  const body = await response.json() as Record<string, unknown>
  expect(response.status, JSON.stringify(body)).toBe(200)
  return body
}

async function waitForStatus(fixture: RunningFixture, jobId: string, expected: string) {
  let lastStatus = 'missing'
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const job = await getJob(fixture, jobId)
    lastStatus = String(job.status || 'unknown')
    if (job.status === expected) return job
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`fixture all-groups job did not reach ${expected}; last status=${lastStatus}`)
}

async function waitForIdle(fixture: RunningFixture) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await fixture.adminRequest('/local-admin/jiuyou/captures')
    const body = await response.json() as { activeJobId?: string | null }
    if (response.status === 200 && body.activeJobId === null) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('fixture Jiuyou all-groups service did not become idle')
}

async function waitForFile(file: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { await access(file); return } catch { await new Promise((resolve) => setTimeout(resolve, 20)) }
  }
  throw new Error('fixture child did not write its invocation marker')
}

async function holdDailyLock(fixture: RunningFixture) {
  const readyFile = path.join(fixture.directory, 'daily-lock-ready')
  const source = String.raw`
import fcntl, pathlib, sys
with open(sys.argv[1], 'a', encoding='utf-8') as lock_file:
    fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
    pathlib.Path(sys.argv[2]).write_text('held', encoding='utf-8')
    sys.stdin.read()
`
  const child = spawn(python, ['-c', source, fixture.collectionLock, readyFile], {
    windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'],
  })
  await waitForFile(readyFile)
  return child
}

async function removeFixture(directory: string) {
  const resolved = path.resolve(directory)
  const tempRoot = path.resolve(os.tmpdir())
  const expectedPrefixes = [
    'xddq-jiuyou-all-groups-http-',
    'xddq-jiuyou-all-groups-json-http-',
    'xddq-jiuyou-capture-scope-http-',
    'xddq-jiuyou-empty-groups-scope-http-',
  ]
  if (!resolved.startsWith(`${tempRoot}${path.sep}`)
    || !expectedPrefixes.some(prefix => path.basename(resolved).startsWith(prefix))) {
    throw new Error('refusing to remove fixture directory outside its verified temporary prefix')
  }
  await rm(resolved, { recursive: true, force: true })
}

it('exercises the configured-pool all-groups HTTP contract with offline fixture children', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-jiuyou-all-groups-http-'))
  let serverChild: ChildProcess | undefined
  let lockChild: ChildProcess | undefined
  try {
    const secretsRoot = path.join(directory, 'runtime', 'secrets')
    const adminPassword = `FixtureAdmin-${randomBytes(16).toString('hex')}`
    const fixture = await start(directory, adminPassword)
    serverChild = fixture.child

    const anonymous = await fixture.request(route, {
      method: 'POST', headers: { Origin: fixture.base, 'Content-Type': 'application/json' }, body: '{}',
    })
    expect(anonymous.status).toBe(401)
    await anonymous.arrayBuffer()

    const missingOrigin = await fixture.adminRequest(route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    expect(missingOrigin.status).toBe(403)
    await missingOrigin.arrayBuffer()

    const crossOrigin = await fixture.adminRequest(route, {
      method: 'POST', headers: { Origin: 'http://attacker.invalid', 'Content-Type': 'application/json' }, body: '{}',
    })
    expect(crossOrigin.status).toBe(403)
    await crossOrigin.arrayBuffer()

    const authDatabase = new DatabaseSync(path.join(directory, 'auth.sqlite3'))
    try {
      authDatabase.prepare("update site_users set base_role='user' where username='fixtureadmin'").run()
      const ordinary = await postAllGroups(fixture)
      expect(ordinary.status).toBe(403)
      await ordinary.arrayBuffer()
    } finally {
      authDatabase.prepare("update site_users set base_role='admin' where username='fixtureadmin'").run()
      authDatabase.close()
    }

    for (const body of [
      { accountId: 'fixture-ready-a' },
      { password: 'fixture-forbidden-password' },
      { input: { accountQuery: 'fixture-ready-a' } },
      { concurrency: 0 },
      { concurrency: 1.5 },
      { concurrency: 17 },
      { concurrency: '4' },
      { intervalSeconds: -0.1 },
      { intervalSeconds: 300.1 },
      { intervalSeconds: '1' },
      { intervalSeconds: null },
      { existingLoginJsonOnly: 'true' },
      { unexpected: true },
      [],
      null,
    ]) {
      const invalid = await postAllGroups(fixture, body)
      expect(invalid.status, JSON.stringify(await invalid.clone().json())).toBe(400)
      await invalid.arrayBuffer()
    }

    const accountCatalogResponse = await fixture.adminRequest('/local-admin/jiuyou/accounts', {
      headers: { Origin: fixture.base },
    })
    const accountCatalog = await accountCatalogResponse.json() as {
      rows?: Array<{ accountId: string; minSid?: number | null; serverStart?: number | null }>
      batchRows?: Array<{ accountId: string; ready: boolean; minSid?: number | null; serverStart?: number | null }>
      existingJsonBatchRows?: Array<{ accountId: string; ready: boolean; status: string; minSid?: number | null; serverStart?: number | null }>
    }
    expect(accountCatalogResponse.status, JSON.stringify(accountCatalog)).toBe(200)
    expect(accountCatalog.rows?.some((row) => row.accountId === 'fixture-catalog-only')).toBe(true)
    expect(accountCatalog.batchRows?.map((row) => row.accountId)).toEqual([
      'fixture-ready-a', 'fixture-ready-b', 'fixture-missing-password', 'fixture-duplicate', 'fixture-stored-only',
    ])
    expect(accountCatalog.batchRows?.some((row) => row.accountId === 'fixture-catalog-only')).toBe(false)
    expect(accountCatalog.existingJsonBatchRows?.map((row) => row.accountId)).toEqual([
      'fixture-ready-a', 'fixture-ready-b', 'fixture-missing-password', 'fixture-duplicate', 'fixture-stored-only',
    ])
    expect(accountCatalog.existingJsonBatchRows?.filter((row) => row.ready).map((row) => row.accountId)).toEqual([
      'fixture-stored-only',
    ])
    expect(accountCatalog.rows?.find((row) => row.accountId === 'fixture-ready-a')).toMatchObject({ minSid: 1, serverStart: 9_001_001 })
    expect(accountCatalog.batchRows?.find((row) => row.accountId === 'fixture-ready-a')).toMatchObject({ minSid: 1, serverStart: 9_001_001 })
    expect(accountCatalog.existingJsonBatchRows?.find((row) => row.accountId === 'fixture-stored-only')).toMatchObject({ minSid: null, serverStart: 905_001 })
    expect(JSON.stringify(accountCatalog)).not.toContain('fixture-existing-json-token-not-real')
    expect(JSON.stringify(accountCatalog)).not.toContain('loginMaterialPath')

    const startedResponse = await postAllGroups(fixture)
    const started = await startedResponse.json() as { ok?: boolean; jobId?: string; status?: string }
    expect(startedResponse.status, JSON.stringify(started)).toBe(202)
    expect(started).toMatchObject({ ok: true, status: 'queued' })
    expect(started.jobId).toMatch(/^[0-9a-f-]{36}$/i)

    const invocationFile = path.join(fixture.captureRoot, `${started.jobId}.json`)
    await waitForFile(invocationFile)
    const queuedJob = await getJob(fixture, started.jobId!)
    expect(queuedJob).toMatchObject({
      id: started.jobId,
      type: 'jiuyou-all-group-capture',
      status: 'queued',
      concurrency: 16,
      intervalSeconds: 0,
      activeAccountCount: 0,
    })
    const invocation = JSON.parse(await readFile(invocationFile, 'utf8')) as {
      argv: string[]
      plan: { version: number; accounts: Array<Record<string, unknown>> }
    }
    expect(invocation.argv).toEqual([
      '--plan-file', expect.stringMatching(new RegExp(`${started.jobId}\\.plan\\.json$`)),
      '--job-id', started.jobId,
      '--concurrency', '16', '--interval-seconds', '0',
    ])
    expect(invocation.plan.version).toBe(1)
    expect(invocation.plan).not.toHaveProperty('loginMode')
    const plannedAccounts = invocation.plan.accounts
    expect(plannedAccounts.map((account) => account.accountId)).toEqual([
      'fixture-ready-a', 'fixture-ready-b', 'fixture-missing-password', 'fixture-duplicate', 'fixture-stored-only',
    ])
    expect(plannedAccounts.some((account) => account.accountId === 'fixture-catalog-only')).toBe(false)
    expect(plannedAccounts.map((account) => account.index)).toEqual([1, 2, 3, 4, 5])
    expect(new Set(plannedAccounts.map((account) => account.accountId)).size).toBe(plannedAccounts.length)
    expect(plannedAccounts.slice(0, 2).every((account) => account.status === 'queued')).toBe(true)
    expect(plannedAccounts[1]).toMatchObject({ accountId: 'fixture-ready-b', label: '测试跨服乙', status: 'queued' })
    expect(plannedAccounts[2]).toMatchObject({ accountId: 'fixture-missing-password', status: 'skipped', reasonCode: 'missing_password' })
    expect(plannedAccounts[3]).toMatchObject({ accountId: 'fixture-duplicate', status: 'skipped', reasonCode: 'duplicate_config' })
    expect(plannedAccounts[4]).toMatchObject({ accountId: 'fixture-stored-only', status: 'skipped', reasonCode: 'missing_private_config' })
    const planJson = JSON.stringify(invocation.plan)
    for (const account of fixtureAccounts) {
      if (account.account) expect(planJson).not.toContain(account.account)
      if (account.password) expect(planJson).not.toContain(account.password)
    }

    // Discovery is not rejected merely because an unrelated batch is running.
    const guildDiscovery = await fixture.request('/api/registration/discovery', {
      method: 'POST', headers: { Origin: fixture.base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ unionId: '31999999999' }),
    })
    expect(guildDiscovery.status).not.toBe(409)
    await guildDiscovery.arrayBuffer()

    const summaryJob = await waitForStatus(fixture, started.jobId!, 'success')
    expect(summaryJob).toMatchObject({
      id: started.jobId,
      type: 'jiuyou-all-group-capture',
      status: 'success',
      accountTotal: 5,
      accountCompleted: 5,
      accountSuccess: 1,
      accountFailed: 1,
      accountSkipped: 3,
      concurrency: 16,
      intervalSeconds: 0,
      activeAccountCount: 0,
      groupCount: 2,
      addedGroupCount: 1,
      duplicateGroupCount: 1,
      partial: true,
      powerCollectedCount: 24,
      powerMissingCount: 0,
      missingRankCount: 0,
      updatedCount: 1,
      settlementState: 'settled',
      fullySettledGroupCount: 2,
      capturedScopes: [{ zone: 1, half: 'final' }],
    })
    expect(summaryJob.accounts).toEqual([
      { index: 1, label: '测试跨服甲', status: 'success', groupCount: 2, message: 'fixture collected',
        capturedScopes: [{ zone: 1, half: 'final' }], powerCollectedCount: 24, powerMissingCount: 0,
        missingRankCount: 0, partial: false, settlementState: 'settled' },
      { index: 2, label: '测试跨服乙', status: 'failed', message: 'fixture failure', failureCode: 'fixture_failure' },
      { index: 3, label: '测试缺密跨服', status: 'skipped', message: '未配置游戏密码，已跳过', failureCode: 'missing_password' },
      { index: 4, label: '测试重复跨服', status: 'skipped', message: '账号配置重复，已跳过', failureCode: 'duplicate_config' },
      { index: 5, label: '仅存储库账号', status: 'skipped', message: '未配置采集登录信息，已跳过', failureCode: 'missing_private_config' },
    ])
    const publicJobJson = JSON.stringify(summaryJob)
    for (const forbidden of [
      ...fixtureAccounts.flatMap((account) => [account.account, account.password].filter(Boolean)),
      'fixture-ready-a', 'fixture-ready-b', 'fixture-missing-password', 'fixture-duplicate', 'fixture-stored-only',
      'fixture-nested-login-must-not-escape', 'fixture-nested-password-must-not-escape', 'nested-secret',
      'top-level nested secret', 'credentials', 'accountId', 'plan',
    ]) expect(publicJobJson).not.toContain(forbidden)
    expect(publicJobJson).not.toContain('fixture-scope-token')
    expect(publicJobJson).not.toContain('"zone":2')
    await waitForIdle(fixture)

    if (process.platform === 'linux') {
      lockChild = await holdDailyLock(fixture)
      const dailyLockResponse = await postAllGroups(fixture)
      expect(dailyLockResponse.status).toBe(202)
      const dailyConcurrent = await dailyLockResponse.json() as { jobId: string }
      await waitForStatus(fixture, dailyConcurrent.jobId, 'success')
      await stop(lockChild)
      lockChild = undefined
    }

    await writeFile(path.join(fixture.captureRoot, 'fail-next-child'), 'offline fixture switch', 'utf8')
    const failingStartResponse = await postAllGroups(fixture)
    const failingStart = await failingStartResponse.json() as { jobId?: string; status?: string }
    expect(failingStartResponse.status, JSON.stringify(failingStart)).toBe(202)
    expect(failingStart.jobId).toMatch(/^[0-9a-f-]{36}$/i)
    const failureInvocation = path.join(fixture.captureRoot, `${failingStart.jobId}.json`)
    await waitForFile(failureInvocation)
    const failedJob = await waitForStatus(fixture, failingStart.jobId!, 'failed')
    expect(failedJob).toMatchObject({
      type: 'jiuyou-all-group-capture', status: 'failed', failureCode: 'collector_interrupted',
      accountTotal: 5, accountCompleted: 5, accountSkipped: 5,
      concurrency: 16, activeAccountCount: 0, partial: true,
    })
    expect((failedJob.accounts as Array<Record<string, unknown>>).every((account) => account.status === 'skipped')).toBe(true)
    expect(JSON.stringify(failedJob)).not.toContain('accountId')
    expect(JSON.stringify(failedJob)).not.toContain('fixture-ready-a')
    await waitForIdle(fixture)
    await expect(access(path.join(directory, 'runtime', 'outputs', 'jiuyou_jobs', `${failingStart.jobId}.plan.json`))).rejects.toThrow()

    // An empty runtime pool must remain empty even with populated private-catalog
    // credentials; it must return before creating a job or starting a child.
    await writeAccountCsv(path.join(secretsRoot, 'cross_accounts.private.csv'), fixtureAccounts)
    await putJson(path.join(secretsRoot, 'cross_accounts.local.json'), [])
    const batchRowsBeforeEmptyPoolPost = await fixture.adminRequest('/local-admin/jiuyou/accounts', {
      headers: { Origin: fixture.base },
    })
    const emptyPoolCatalog = await batchRowsBeforeEmptyPoolPost.json() as {
      rows?: Array<{ accountId: string }>
      batchRows?: Array<{ accountId: string }>
    }
    expect(batchRowsBeforeEmptyPoolPost.status).toBe(200)
    expect(emptyPoolCatalog.rows?.some((row) => row.accountId === 'fixture-catalog-only')).toBe(true)
    expect(emptyPoolCatalog.batchRows).toEqual([])
    const invocationFilesBeforeEmptyPool = await readdir(fixture.captureRoot)
    const noUsableAccounts = await postAllGroups(fixture)
    const noUsableBody = await noUsableAccounts.json() as Record<string, unknown>
    expect(noUsableAccounts.status, JSON.stringify(noUsableBody)).toBe(400)
    expect(noUsableBody.error).toBe('jiuyou_accounts_unavailable')
    expect(await readdir(fixture.captureRoot)).toEqual(invocationFilesBeforeEmptyPool)
  } finally {
    if (lockChild) await stop(lockChild)
    await stop(serverChild)
    await removeFixture(directory)
  }
})

it('starts single-account and pool-wide existing-JSON captures from runtime fixtures only', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-jiuyou-all-groups-json-http-'))
  let serverChild: ChildProcess | undefined
  try {
    const adminPassword = `FixtureAdmin-${randomBytes(16).toString('hex')}`
    const fixture = await start(directory, adminPassword)
    serverChild = fixture.child
    const scriptsRoot = path.join(fixture.directory, 'fake-scripts')

    // A failing private-workbook sync is an observable guard: single-account
    // and bulk JSON-only endpoints must not consult the password catalog.
    await writeFile(path.join(scriptsRoot, 'private_accounts_workbook.py'), 'import sys\nsys.exit(17)\n', 'utf8')

    const accountCatalogResponse = await fixture.adminRequest('/local-admin/cross-accounts', {
      headers: { Origin: fixture.base },
    })
    const accountCatalog = await accountCatalogResponse.json() as {
      rows?: Array<{ id: string; canUseExistingLoginJson?: boolean; loginMaterialPath?: string }>
    }
    expect(accountCatalogResponse.status, JSON.stringify(accountCatalog)).toBe(200)
    expect(accountCatalog.rows?.find((row) => row.id === 'fixture-stored-only')?.canUseExistingLoginJson).toBe(true)
    expect(accountCatalog.rows?.some((row) => row.id === 'fixture-catalog-only')).toBe(false)
    expect(JSON.stringify(accountCatalog)).not.toContain('fixture-existing-json-token-not-real')
    expect(JSON.stringify(accountCatalog)).not.toContain('loginMaterialPath')

    const jsonCatalogResponse = await fixture.adminRequest('/local-admin/jiuyou/accounts', {
      headers: { Origin: fixture.base },
    })
    const jsonCatalog = await jsonCatalogResponse.json() as {
      existingJsonBatchRows?: Array<{ accountId: string; ready: boolean; status: string }>
    }
    expect(jsonCatalogResponse.status, JSON.stringify(jsonCatalog)).toBe(200)
    expect(jsonCatalog.existingJsonBatchRows?.map((row) => row.accountId)).toEqual([
      'fixture-ready-a', 'fixture-ready-b', 'fixture-missing-password', 'fixture-duplicate', 'fixture-stored-only',
    ])
    expect(jsonCatalog.existingJsonBatchRows?.filter((row) => row.ready).map((row) => row.accountId)).toEqual([
      'fixture-stored-only',
    ])
    expect(JSON.stringify(jsonCatalog)).not.toContain('fixture-existing-json-token-not-real')
    expect(JSON.stringify(jsonCatalog)).not.toContain('loginMaterialPath')

    for (const invalidMode of [
      { existingLoginJsonOnly: 'true' },
      { existingLoginJsonOnly: 1 },
      { existingLoginJsonOnly: null },
      { existingLoginJsonOnly: true, unexpected: 'fixture' },
    ]) {
      const invalid = await postAllGroups(fixture, invalidMode)
      expect(invalid.status, JSON.stringify(await invalid.clone().json())).toBe(400)
      await invalid.arrayBuffer()
    }

    const invalidTargetBody = await postAccountExistingJson(fixture, 'fixture-stored-only', { accountId: 'forbidden' })
    expect(invalidTargetBody.status).toBe(400)
    await invalidTargetBody.arrayBuffer()
    const unknownTarget = await postAccountExistingJson(fixture, 'fixture-not-in-runtime')
    expect(unknownTarget.status).toBe(404)
    await unknownTarget.arrayBuffer()
    const noJsonTarget = await postAccountExistingJson(fixture, 'fixture-ready-a')
    expect(noJsonTarget.status).toBe(400)
    await noJsonTarget.arrayBuffer()

    const singleJsonStartResponse = await postAccountExistingJson(fixture, 'fixture-stored-only')
    const singleJsonStart = await singleJsonStartResponse.json() as { jobId?: string; status?: string }
    expect(singleJsonStartResponse.status, JSON.stringify(singleJsonStart)).toBe(202)
    expect(singleJsonStart.jobId).toMatch(/^[0-9a-f-]{36}$/i)
    const singleJsonInvocationFile = path.join(fixture.captureRoot, `${singleJsonStart.jobId}.json`)
    await waitForFile(singleJsonInvocationFile)
    const singleJsonInvocation = JSON.parse(await readFile(singleJsonInvocationFile, 'utf8')) as {
      argv: string[]
      plan: { version: number; loginMode?: string; accounts: Array<Record<string, unknown>> }
    }
    expect(singleJsonInvocation.argv.slice(-4)).toEqual(['--concurrency', '1', '--interval-seconds', '0'])
    expect(await getJob(fixture, singleJsonStart.jobId!)).toMatchObject({ concurrency: 1, intervalSeconds: 0 })
    expect(singleJsonInvocation.plan.version).toBe(1)
    expect(singleJsonInvocation.plan.loginMode).toBe('existing_json')
    expect(singleJsonInvocation.plan.accounts).toHaveLength(1)
    expect(singleJsonInvocation.plan.accounts[0]).toMatchObject({
      accountId: 'fixture-stored-only',
      label: '仅存储库账号',
      status: 'queued',
    })
    const singlePlanJson = JSON.stringify(singleJsonInvocation.plan)
    expect(singlePlanJson).not.toContain('fixture-existing-json-token-not-real')
    expect(singlePlanJson).not.toContain('login_materials')
    expect(singlePlanJson).not.toContain('loginMaterialPath')

    // Capture jobs are serialized at HTTP admission: a batch or a single-account
    // capture while one is active is rejected with 409 collection_busy.
    const bulkDuringTarget = await postAllGroups(fixture, { existingLoginJsonOnly: true })
    expect(bulkDuringTarget.status).toBe(409)
    expect(await bulkDuringTarget.json()).toMatchObject({ ok: false, error: 'collection_busy' })
    const singleJsonJob = await waitForStatus(fixture, singleJsonStart.jobId!, 'success')
    expect(singleJsonJob).toMatchObject({ type: 'jiuyou-all-group-capture', accountSuccess: 1 })
    await waitForIdle(fixture)

    const existingJsonBatchResponse = await postAllGroups(fixture, {
      existingLoginJsonOnly: true,
      concurrency: 4,
      intervalSeconds: 2.5,
    })
    const existingJsonBatchStart = await existingJsonBatchResponse.json() as { jobId?: string; status?: string }
    expect(existingJsonBatchResponse.status, JSON.stringify(existingJsonBatchStart)).toBe(202)
    expect(existingJsonBatchStart.jobId).toMatch(/^[0-9a-f-]{36}$/i)
    const existingJsonBatchInvocationFile = path.join(fixture.captureRoot, `${existingJsonBatchStart.jobId}.json`)
    await waitForFile(existingJsonBatchInvocationFile)
    const existingJsonBatchInvocation = JSON.parse(await readFile(existingJsonBatchInvocationFile, 'utf8')) as {
      argv: string[]
      plan: { version: number; loginMode?: string; accounts: Array<Record<string, unknown>> }
    }
    expect(existingJsonBatchInvocation.argv.slice(-4)).toEqual(['--concurrency', '4', '--interval-seconds', '2.5'])
    expect(await getJob(fixture, existingJsonBatchStart.jobId!)).toMatchObject({ concurrency: 4, intervalSeconds: 2.5 })
    expect(existingJsonBatchInvocation.plan.version).toBe(1)
    expect(existingJsonBatchInvocation.plan.loginMode).toBe('existing_json')
    expect(existingJsonBatchInvocation.plan.accounts.map((account) => account.accountId)).toEqual([
      'fixture-ready-a', 'fixture-ready-b', 'fixture-missing-password', 'fixture-duplicate', 'fixture-stored-only',
    ])
    expect(existingJsonBatchInvocation.plan.accounts.filter((account) => account.status === 'queued').map((account) => account.accountId)).toEqual([
      'fixture-stored-only',
    ])
    expect(existingJsonBatchInvocation.plan.accounts.find((account) => account.accountId === 'fixture-stored-only'))
      .toMatchObject({ status: 'queued' })
    expect(existingJsonBatchInvocation.plan.accounts.filter((account) => account.accountId !== 'fixture-stored-only')
      .every((account) => account.status === 'skipped')).toBe(true)
    const existingBatchPlanJson = JSON.stringify(existingJsonBatchInvocation.plan)
    expect(existingBatchPlanJson).not.toContain('fixture-existing-json-token-not-real')
    expect(existingBatchPlanJson).not.toContain('login_materials')
    expect(existingBatchPlanJson).not.toContain('loginMaterialPath')
    const existingJsonBatchJob = await waitForStatus(fixture, existingJsonBatchStart.jobId!, 'success')
    expect(existingJsonBatchJob).toMatchObject({ type: 'jiuyou-all-group-capture', accountSuccess: 1, concurrency: 4, intervalSeconds: 2.5 })
    await waitForIdle(fixture)

    const invocationFilesBeforeUnreadyPost = await readdir(fixture.captureRoot)
    await unlink(path.join(fixture.directory, 'runtime', 'secrets', 'login_materials', 'fixture-stored-only.json'))
    const noReadyJsonResponse = await postAllGroups(fixture, { existingLoginJsonOnly: true })
    const noReadyJsonBody = await noReadyJsonResponse.json() as Record<string, unknown>
    expect(noReadyJsonResponse.status, JSON.stringify(noReadyJsonBody)).toBe(400)
    expect(noReadyJsonBody.error).toBe('jiuyou_accounts_unavailable')
    expect(await readdir(fixture.captureRoot)).toEqual(invocationFilesBeforeUnreadyPost)
  } finally {
    await stop(serverChild)
    await removeFixture(directory)
  }
})

it('resolves ordinary successful capture scopes from the saved capture IDs and group IDs only', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-jiuyou-capture-scope-http-'))
  let serverChild: ChildProcess | undefined
  try {
    const adminPassword = `FixtureAdmin-${randomBytes(16).toString('hex')}`
    const fixture = await start(directory, adminPassword)
    serverChild = fixture.child

    const startCapture = async () => fixture.adminRequest('/local-admin/jiuyou/captures', {
      method: 'POST',
      headers: { Origin: fixture.base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'fixture-ready-a' }),
    })
    const holdMarker = path.join(fixture.captureRoot, 'hold-single-capture')
    await writeFile(holdMarker, 'hold first child while the second request is rejected', 'utf8')
    let firstResponse: Response
    let first: { jobId?: string; status?: string }
    let blockedResponse: Response
    try {
      firstResponse = await startCapture()
      first = await firstResponse.json() as { jobId?: string; status?: string }
      expect(firstResponse.status, JSON.stringify(first)).toBe(202)
      expect(first.jobId).toMatch(/^[0-9a-f-]{36}$/i)
      // A second single-account capture while the first is active is rejected.
      blockedResponse = await startCapture()
    } finally {
      await unlink(holdMarker).catch(() => undefined)
    }
    expect(blockedResponse!.status).toBe(409)
    expect(await blockedResponse!.json()).toMatchObject({ ok: false, error: 'collection_busy' })
    const firstJob = await waitForStatus(fixture, first.jobId!, 'success')
    expect(firstJob).toMatchObject({
      type: 'jiuyou-group-capture',
      captureId: 'fixture-saved-capture',
      capturedScopes: [
        { zone: 1, half: 'final' },
        { zone: 2, half: 'upper' },
      ],
    })
    expect(JSON.stringify(firstJob)).not.toContain('fake-job-scope-token')
    expect(JSON.stringify(firstJob)).not.toContain('zone":99')
    await waitForIdle(fixture)

    const duplicateResponse = await startCapture()
    const duplicate = await duplicateResponse.json() as { jobId?: string; status?: string }
    expect(duplicateResponse.status, JSON.stringify(duplicate)).toBe(202)
    expect(duplicate.jobId).toMatch(/^[0-9a-f-]{36}$/i)
    const duplicateJob = await waitForStatus(fixture, duplicate.jobId!, 'duplicate')
    expect(duplicateJob).toMatchObject({
      type: 'jiuyou-group-capture',
      duplicateCaptureId: 'fixture-saved-capture',
      capturedScopes: [
        { zone: 1, half: 'final' },
        { zone: 2, half: 'upper' },
      ],
    })
    expect(JSON.stringify(duplicateJob)).not.toContain('fake-job-scope-token')
    expect(JSON.stringify(duplicateJob)).not.toContain('zone":99')
  } finally {
    await stop(serverChild)
    await removeFixture(directory)
  }
})

it('does not report a detected scope when the saved capture has no actual groups', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-jiuyou-empty-groups-scope-http-'))
  let serverChild: ChildProcess | undefined
  try {
    const adminPassword = `FixtureAdmin-${randomBytes(16).toString('hex')}`
    const fixture = await start(directory, adminPassword)
    serverChild = fixture.child
    await writeFile(path.join(fixture.captureRoot, 'single-capture-empty-groups'), 'offline fixture', 'utf8')

    const response = await fixture.adminRequest('/local-admin/jiuyou/captures', {
      method: 'POST',
      headers: { Origin: fixture.base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'fixture-ready-a' }),
    })
    const started = await response.json() as { jobId?: string }
    expect(response.status, JSON.stringify(started)).toBe(202)
    expect(started.jobId).toMatch(/^[0-9a-f-]{36}$/i)

    const job = await waitForStatus(fixture, started.jobId!, 'success')
    expect(job).toMatchObject({ type: 'jiuyou-group-capture', captureId: 'fixture-saved-capture' })
    expect(job).not.toHaveProperty('capturedScopes')
  } finally {
    await stop(serverChild)
    await removeFixture(directory)
  }
})

it('starts configured scopes without enabling the saved schedule and reloads the last run', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-jiuyou-scope-http-'))
  let serverChild: ChildProcess | undefined
  try {
    const fixture = await start(directory, `FixtureAdmin-${randomBytes(16).toString('hex')}`)
    serverChild = fixture.child
    const before = await (await fixture.adminRequest('/local-admin/jiuyou/schedule')).json() as { config: unknown }
    const post = (body: unknown) => fixture.adminRequest('/local-admin/jiuyou/schedule/runs', {
      method: 'POST', headers: { Origin: fixture.base, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    expect((await post({ primaryAccounts: { '0:upper': 'fixture-ready-a' } })).status).toBe(400)
    expect((await post({
      primaryAccounts: { '1:upper': 'fixture-ready-a', '1:lower': 'fixture-ready-b' }, refreshLogin: true, mode: 'block',
    })).status).toBe(400)
    expect((await post({ primaryAccounts: { '1:upper': 'fixture-ready-a' }, mode: 'unknown' })).status).toBe(400)
    const response = await post({ primaryAccounts: { '1:upper': 'fixture-ready-a', '2:upper': 'fixture-ready-a' }, refreshLogin: true })
    const started = await response.json() as { jobId: string }
    expect(response.status, JSON.stringify(started)).toBe(202)
    const concurrentResponse = await post({ primaryAccounts: { '3:upper': 'fixture-ready-b' }, refreshLogin: true })
    const concurrent = await concurrentResponse.json() as { ok?: boolean; error?: string }
    expect(concurrentResponse.status, JSON.stringify(concurrent)).toBe(409)
    expect(concurrent).toMatchObject({ ok: false, error: 'collection_busy' })
    await waitForStatus(fixture, started.jobId, 'success')
    const after = await (await fixture.adminRequest('/local-admin/jiuyou/schedule')).json() as { config: unknown; lastRun: { id: string; accounts: unknown[] } }
    expect(after.config).toEqual(before.config)
    expect(after.lastRun.id).toBe(started.jobId)
    const original = await (await fixture.adminRequest(`/local-admin/jiuyou/jobs/${started.jobId}`)).json() as typeof after.lastRun
    expect(original.accounts).toHaveLength(2)
    expect(original.accounts[0]).toMatchObject({ scopeKey: '1:upper', progress: 45 })
    expect(JSON.stringify(after.lastRun)).not.toContain('fixture-nested-password')
    // Real offline transport -> current collector -> batch archive -> HTTP
    // download -> existing importer. No live account or external connection.
    const archived = JSON.parse(execFileSync(python, ['-X', 'utf8', '-c', `
import asyncio, json, pathlib, sys
sys.path.insert(0, sys.argv[1])
from test_jiuyou_full_pool_flow import FullPoolFlowTests
import collect_jiuyou_admin_groups as collector
import collect_jiuyou_all_groups as batch
fixture = FullPoolFlowTests()
fixture.setUp()
try:
    fixture.patches()
    collector.OUTPUTS_ROOT = pathlib.Path(sys.argv[2])
    job = asyncio.run(batch.run_batch('offline-archive-flow', [
        {'accountId': 'fixture', 'index': 1, 'label': 'fixture', 'status': 'queued',
         'loginMode': 'existing_json', 'scopeKey': '1:upper'}], export_packages=True))
    assert job['accounts'][0]['status'] == 'success'
    print(json.dumps(job['accounts'][0], ensure_ascii=False))
finally:
    fixture.doCleanups()
`, path.join(repositoryRoot, 'runtime/scripts'), path.join(directory, 'runtime/outputs')],
    { encoding: 'utf8', windowsHide: true, timeout: 20000 }))
    const jobFile = path.join(directory, 'runtime/outputs/jiuyou_jobs', `${started.jobId}.json`)
    const persisted = JSON.parse(await readFile(jobFile, 'utf8'))
    Object.assign(persisted.accounts[0], archived)
    await writeFile(jobFile, JSON.stringify(persisted))
    const download = await fixture.adminRequest(`/local-admin/jiuyou/jobs/${started.jobId}/exports/1`)
    expect(download.status).toBe(200)
    expect(download.headers.get('content-disposition')).toContain('attachment;')
    expect(archived.exportRelativePath).toMatch(/^2026-10\/week2\//)
    const packageData = await download.json()
    expect(packageData).toMatchObject({ format: 'wendingtai-jiuyou-import' })
    expect(importJiuyouLocalPackage({ version: 1, captures: [] }, packageData, { id: 'download-test' }).capture.groups[0].alliances).toHaveLength(4)
    expect((await fixture.adminRequest(`/local-admin/jiuyou/jobs/${started.jobId}/exports/2`)).status).toBe(409)
    persisted.accounts[0].exportRelativePath = '../outside.json'
    await writeFile(jobFile, JSON.stringify(persisted))
    expect((await fixture.adminRequest(`/local-admin/jiuyou/jobs/${started.jobId}/exports/1`)).status).toBe(409)
  } finally { await stop(serverChild); await rm(directory, { recursive: true, force: true }) }
})
