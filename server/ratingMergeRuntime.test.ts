import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { currentManualRatingMonth } from './manualRatingBackfill.ts'

// This covers fixed local guild invalidation and current cross-guild rating
// refresh over HTTP. Broader cross-detail/export contracts remain covered by
// ratingMergeApplicationContract.test.ts.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const ownGuild = {
  path: 'shushan_union_members_direct_latest.json',
  unionId: '8800',
  serverId: 310001,
  player1: '1',
  player2: '2',
} as const

const pythonFixtureMutation = String.raw`
import json
import sqlite3
import sys

sys.dont_write_bytecode = True
db_path, scripts_root, action, month, timestamp = sys.argv[1:]
sys.path.insert(0, scripts_root)
from history_db import (
    import_full_member_rows, init_rating_merge_schema,
    persist_game_ratings, query_union_rating_state,
    record_cross_region_observation, store_monthly_rating,
)
from rating_merge_epochs import seed_rating_merge_baseline

connection = sqlite3.connect(db_path)
connection_open = True
try:
    connection.execute('''
        create table if not exists member_monthly_ratings (
          rating_month text not null,
          region_id integer not null,
          union_id text not null,
          player_id text not null,
          rate integer not null check(rate between 0 and 4),
          first_success_at text not null,
          source text,
          primary key (rating_month, region_id, union_id, player_id)
        )
    ''')
    init_rating_merge_schema(connection)
    if timestamp[:7] != month:
        raise ValueError('fixture timestamp must remain in the current Beijing rating month')
    if action == 'baseline16':
        ok = seed_rating_merge_baseline(
            connection, region_id=8800, server_ids=range(310001, 310017),
            recorded_at=timestamp, source_path='fixture-direct-baseline-16',
        )
        if not ok:
            raise AssertionError('direct 16-server baseline was not inserted')
        result = {'ok': True, 'status': 'baseline', 'mergeSize': 16}
    elif action == 'merge32':
        event = record_cross_region_observation(
            connection, region_id=8801, server_ids=range(310001, 310033),
            recorded_at=timestamp, response_ret=0, source_path='fixture-direct-observation-32',
        )
        if event.get('status') != 'upgrade' or event.get('mergeSize') != 32:
            raise AssertionError('real 32-server observation did not produce a merge upgrade')
        result = {'ok': True, 'status': event['status'], 'mergeSize': event['mergeSize']}
    elif action == 'freshZero':
        written = store_monthly_rating(
            connection, rating_month=month, region_id=8800, union_id='8800',
            player_id='1', rate=0, first_success_at=timestamp,
            source='fixture-post-merge-zero', server_id=310001,
        )
        if written != 1:
            raise AssertionError('fresh zero monthly rating was not recorded')
        result = {'ok': True, 'status': 'fresh-rating', 'written': written}
    elif action == 'merge64':
        event = record_cross_region_observation(
            connection, region_id=8801, server_ids=range(310001, 310065),
            recorded_at=timestamp, response_ret=0, source_path='fixture-direct-observation-64',
        )
        if event.get('status') != 'upgrade' or event.get('mergeSize') != 64:
            raise AssertionError('real 64-server observation did not produce a second merge upgrade')
        result = {'ok': True, 'status': event['status'], 'mergeSize': event['mergeSize']}
    elif action == 'seedCurrent4':
        connection.commit()
        connection.close()
        connection_open = False
        imported = import_full_member_rows(
            [{
                'region_id': 8800, 'union_id': '88000000001', 'player_id': '1',
                'server_id': 8800000, 'player_name': 'fixture-player-1',
                'union_name': 'fixture-cross-guild', 'fight_power': '2000000',
                'rate': 4, 'attrs_ok': False,
            }],
            recorded_at=timestamp,
            successful_unions=[{'region_id': 8800, 'union_id': '88000000001'}],
            db_path=db_path,
        )
        if imported.get('membershipUnions') != 1:
            raise AssertionError('full-member fixture did not create active guild membership')
        result = {'ok': True, 'status': 'seeded-current-4', 'membershipUnions': imported['membershipUnions']}
    elif action == 'game3':
        connection.commit()
        connection.close()
        connection_open = False
        written = persist_game_ratings(
            [{'playerId': '1', 'rate': 3}], region_id=8800, union_id='88000000001',
            recorded_at=timestamp, job_id='fixture-game-refresh', attempt_sequence=1,
            db_path=db_path,
        )
        if written.get('observed') != 1:
            raise AssertionError('real game-rating writer did not observe the active fixture member')
        result = {
            'ok': True, 'status': 'game-rating',
            'observed': written['observed'], 'monthlyUpdated': written['monthlyUpdated'],
        }
    elif action == 'missingFullMember':
        connection.commit()
        connection.close()
        connection_open = False
        imported = import_full_member_rows(
            [{
                'region_id': 8800, 'union_id': '88000000001', 'player_id': '1',
                'server_id': 8800000, 'player_name': 'fixture-player-1',
                'union_name': 'fixture-cross-guild', 'fight_power': '2000000',
                'rate': None, 'attrs_ok': False,
            }],
            recorded_at=timestamp,
            successful_unions=[{'region_id': 8800, 'union_id': '88000000001'}],
            db_path=db_path,
        )
        result = {'ok': True, 'status': 'missing-full-member', 'membershipUnions': imported['membershipUnions']}
    elif action == 'inspectCurrentRating':
        monthly = connection.execute(
            '''select rate, first_success_at from member_monthly_ratings
               where rating_month = ? and region_id = 8800 and union_id = '88000000001' and player_id = '1' ''',
            (month,),
        ).fetchone()
        merge_events = connection.execute('select count(*) from rating_merge_events').fetchone()[0]
        state = query_union_rating_state(
            db_path, region_ids=[8800], union_id='88000000001', rating_month=month,
            server_ids=[8800000],
        )
        result = {
            'ok': True, 'status': 'current-rating-state',
            'monthlyRate': monthly[0] if monthly else None,
            'firstSuccessAt': monthly[1] if monthly else None,
            'mergeEvents': merge_events,
            'invalidatedAt': state.get('invalidatedAt'),
        }
    else:
        raise ValueError('unknown fixture mutation')
    if connection_open:
        connection.commit()
    print(json.dumps(result, separators=(',', ':')))
except Exception:
    if connection_open:
        connection.rollback()
    raise
finally:
    if connection_open:
        connection.close()
`

async function putJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value), 'utf8')
}

function assertFixtureCleanupTarget(directory: string) {
  const tmpRoot = path.resolve(os.tmpdir())
  const resolved = path.resolve(directory)
  const relative = path.relative(tmpRoot, resolved)
  if (
    path.dirname(resolved) !== tmpRoot
    || !path.basename(resolved).startsWith('xddq-rating-merge-http-')
    || !relative
    || relative.startsWith('..')
    || path.isAbsolute(relative)
  ) {
    throw new Error('rating_merge_fixture_cleanup_target_invalid')
  }
}

function baseFixtureEnv(directory: string) {
  const runtime = path.join(directory, 'runtime')
  const outputs = path.join(runtime, 'outputs')
  const secrets = path.join(runtime, 'secrets')
  const data = path.join(runtime, 'data')
  const withoutProjectOverrides = Object.fromEntries(Object.entries(process.env).filter(([key]) => (
    !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_')
  )))
  return {
    ...withoutProjectOverrides,
    NODE_ENV: 'test',
    PYTHONDONTWRITEBYTECODE: '1',
    WENDINGTAI_PROJECT_ROOT: directory,
    XDDQ_RUNTIME_ROOT: runtime,
    XDDQ_OUTPUTS_ROOT: outputs,
    XDDQ_SECRETS_ROOT: secrets,
    XDDQ_SCRIPTS_ROOT: path.join(root, 'runtime', 'scripts'),
    XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'),
    XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
    XDDQ_HISTORY_DB: path.join(data, 'fixture-history.sqlite3'),
    XDDQ_REGION_MERGE_STATE_FILE: path.join(data, 'region-merge.json'),
    XDDQ_COLLECTION_LOCK_FILE: path.join(data, 'collection.lock'),
    XDDQ_JIUYOU_DB: path.join(data, 'jiuyou.sqlite3'),
    XDDQ_PRIVATE_WORKBOOK_FILE: path.join(secrets, 'cross_accounts.private.xlsx'),
    XDDQ_PYTHON: python,
    // Registration refresh is currently hard-disabled in source; the fixture
    // also advertises that it must not start even if an env switch is restored.
    XDDQ_REGISTRATION_CATALOG_AUTO_REFRESH: '0',
  }
}

function shanghaiTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date)
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === name)?.value || ''
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}:${part('second')}`
}

async function timestampAfter(previous: string | undefined, month: string) {
  for (;;) {
    const now = new Date()
    const stamp = shanghaiTimestamp(now)
    if (stamp.slice(0, 7) !== month) throw new Error('rating_merge_fixture_month_changed')
    if (!previous || stamp > previous) return stamp
    // The Python API stores second precision. Wait only until the next second
    // so merge cutoffs and fresh evidence are strictly ordered, never future.
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

function safeError(error: unknown, directory: string, password: string) {
  const message = error instanceof Error ? error.message : String(error)
  return message.replaceAll(directory, '<fixture>').replaceAll(password, '<fixture-password>')
}

async function runPythonMutation(
  directory: string,
  database: string,
  action: 'baseline16' | 'merge32' | 'freshZero' | 'merge64'
    | 'seedCurrent4' | 'game3' | 'missingFullMember' | 'inspectCurrentRating',
  month: string,
  timestamp: string,
) {
  const env = baseFixtureEnv(directory)
  const child = spawn(python, [
    '-c', pythonFixtureMutation, database, env.XDDQ_SCRIPTS_ROOT, action, month, timestamp,
  ], { cwd: directory, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout?.on('data', (chunk) => { stdout += String(chunk) })
  child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
  const [code] = await once(child, 'exit') as [number | null, NodeJS.Signals | null]
  if (code !== 0) throw new Error(`rating_merge_python_fixture_failed:${action}:${stderr.slice(-1500)}`)
  const result = JSON.parse(stdout.trim()) as {
    ok?: boolean; status?: string; mergeSize?: number; written?: number
    membershipUnions?: number; observed?: number; monthlyUpdated?: number
    monthlyRate?: number | null; firstSuccessAt?: string | null
    mergeEvents?: number; invalidatedAt?: string | null
  }
  expect(result.ok).toBe(true)
  return result
}

async function freeLoopbackPort() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const probe = createServer()
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject)
      probe.listen(0, '127.0.0.1', () => resolve())
    })
    const address = probe.address()
    if (!address || typeof address === 'string') throw new Error('rating_merge_fixture_port_unavailable')
    const port = address.port
    await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
    if (port !== 5199) return port
  }
  throw new Error('rating_merge_fixture_port_unavailable')
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const timer = setTimeout(() => {
    // This is the test's own server child only; never a name-based process kill.
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }, 5000)
  try { await exited } finally { clearTimeout(timer) }
}

async function start(directory: string, password: string, entrypoint: string) {
  const baseEnv = baseFixtureEnv(directory)
  const data = path.join(directory, 'runtime', 'data')
  const env = {
    ...baseEnv,
    WENDINGTAI_AUTH_DB: path.join(data, 'site-auth.sqlite3'),
    WENDINGTAI_ADMIN_SEED: path.join(directory, 'no-fixture-admin-seed.json'),
    WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin',
    WENDINGTAI_ADMIN_PASSWORD: password,
    WENDINGTAI_MEMBER_ID_SECRET: `fixture-only-member-id-${randomBytes(24).toString('hex')}`,
    WENDINGTAI_MINI_IDENTITY_SECRET: `fixture-only-mini-identity-${randomBytes(24).toString('hex')}`,
    WENDINGTAI_ALERT_WEBHOOK: '',
    WENDINGTAI_CREDENTIAL_VIEW_PASSWORD_HASH: '',
    WENDINGTAI_AUDIT_ROOT: path.join(directory, 'runtime', 'logs', 'security'),
  }
  let child: ChildProcess | undefined
  let base = ''
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const port = await freeLoopbackPort()
    child = spawn(process.execPath, [entrypoint], {
      cwd: directory, env: { ...env, WENDINGTAI_PORT: String(port), WENDINGTAI_HOST: '127.0.0.1' },
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('rating_merge_fixture_start_timeout')), 20_000)
        child!.on('error', (error) => { clearTimeout(timer); reject(error) })
        child!.on('exit', () => {
          clearTimeout(timer)
          reject(new Error(`rating_merge_fixture_server_exited:${stderr.slice(-1200)}`))
        })
        child!.stdout?.on('data', () => {
          if (stdout.includes(`listening on http://127.0.0.1:${port}`)) {
            clearTimeout(timer)
            resolve()
          }
        })
      })
      base = `http://127.0.0.1:${port}`
      const login = await fetch(`${base}/api/user/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ username: 'fixtureadmin', password }),
        signal: AbortSignal.timeout(20_000),
      })
      await login.arrayBuffer()
      if (login.status !== 200) throw new Error(`rating_merge_fixture_admin_login_failed:${login.status}`)
      const cookie = login.headers.get('set-cookie')?.split(';')[0] || ''
      if (!cookie) throw new Error('rating_merge_fixture_admin_cookie_missing')
      return {
        child,
        base,
        request: (route: string) => fetch(`${base}${route}`, {
          headers: { Cookie: cookie }, signal: AbortSignal.timeout(25_000),
        }),
      }
    } catch (error) {
      await stop(child)
      const message = safeError(error, directory, password)
      if (attempt < 2 && /EADDRINUSE|address already in use/i.test(message)) continue
      throw new Error(message)
    }
  }
  throw new Error('rating_merge_fixture_server_start_failed')
}

async function responseJson<T>(response: Response) {
  const body = await response.json() as T
  expect(response.status, JSON.stringify(body)).toBe(200)
  return body
}

async function ownGuildState(request: (route: string) => Promise<Response>) {
  const [memberResponse, currentResponse] = await Promise.all([
    request('/local-data/guild/members'),
    request('/local-data/guild/current'),
  ])
  const memberBody = await responseJson<{ rows: Array<{ id: string; role_name: string; rate: number | string | null }>; meta?: unknown }>(memberResponse)
  const currentBody = await responseJson<{ guild: { id: number; has_rating?: boolean; grade_s_num: number }; meta?: unknown }>(currentResponse)
  return { members: memberBody.rows, guild: currentBody.guild }
}

async function crossGuildState(request: (route: string) => Promise<Response>) {
  const response = await request('/local-data/cross/8800/union/88000000001')
  const body = await responseJson<{
    members: Array<{ role_name: string; rate: number | string | null }>
    guild: { id: number; has_rating?: boolean; grade_a_num: number; grade_s_num: number }
  }>(response)
  return { members: body.members, guild: body.guild }
}

it('invalidates cached own-guild legacy ratings after real 32/64-server merge events over HTTP', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-rating-merge-http-'))
  assertFixtureCleanupTarget(directory)
  const month = currentManualRatingMonth()
  const database = path.join(directory, 'runtime', 'data', 'fixture-history.sqlite3')
  const outputFile = path.join(directory, 'runtime', 'outputs', ownGuild.path)
  const staticOutput = {
    createdAt: shanghaiTimestamp(),
    unionId: ownGuild.unionId,
    serverId: ownGuild.serverId,
    memberCount: 2,
    members: [
      { playerId: ownGuild.player1, serverId: ownGuild.serverId, name: 'fixture-player-1', rate: 4, fight_raw: '2000000', realmsId: 1 },
      { playerId: ownGuild.player2, serverId: ownGuild.serverId, name: 'fixture-player-2', rate: 3, fight_raw: '1900000', realmsId: 1 },
    ],
  }
  const staticJson = JSON.stringify(staticOutput)
  const password = `Fixture${randomBytes(12).toString('hex')}`
  let child: ChildProcess | undefined

  try {
    await mkdir(path.dirname(database), { recursive: true })
    await mkdir(path.dirname(outputFile), { recursive: true })
    await mkdir(path.join(directory, 'runtime', 'secrets'), { recursive: true })
    await putJson(path.join(directory, 'regions.json'), [])
    await putJson(path.join(directory, 'mountains.json'), { mountains: [] })
    await writeFile(outputFile, staticJson, 'utf8')

    // Compile the current application source to the isolated fixture, not the
    // checked-in/prebuilt release artifact, so `npm test` works before builds
    // and can never silently exercise an older server bundle.
    const appOutputRoot = path.join(directory, 'app')
    await mkdir(appOutputRoot, { recursive: true })
    const entrypoint = path.join(appOutputRoot, 'index.mjs')
    await build({
      entryPoints: [path.join(root, 'server', 'index.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22', outfile: entrypoint, logLevel: 'silent',
    })
    await build({
      entryPoints: [path.join(root, 'server', 'crossProjectionWorker.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22',
      outfile: path.join(appOutputRoot, 'crossProjectionWorker.mjs'), logLevel: 'silent',
    })
    await build({
      entryPoints: [path.join(root, 'server', 'crossProjectionStoreWorker.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22',
      outfile: path.join(appOutputRoot, 'crossProjectionStoreWorker.mjs'), logLevel: 'silent',
    })

    const baselineAt = await timestampAfter(undefined, month)
    const baseline = await runPythonMutation(directory, database, 'baseline16', month, baselineAt)
    expect(baseline).toMatchObject({ status: 'baseline', mergeSize: 16 })

    const running = await start(directory, password, entrypoint)
    child = running.child
    const before = await ownGuildState(running.request)
    expect(before.members.map(({ role_name, rate }) => ({ role_name, rate }))).toEqual([
      { role_name: 'fixture-player-1', rate: 4 }, { role_name: 'fixture-player-2', rate: 3 },
    ])
    expect(before.guild).toMatchObject({ id: 8800, has_rating: true, grade_s_num: 1 })

    const merge32At = await timestampAfter(baselineAt, month)
    const merge32 = await runPythonMutation(directory, database, 'merge32', month, merge32At)
    expect(merge32).toMatchObject({ status: 'upgrade', mergeSize: 32 })
    const invalidated = await ownGuildState(running.request)
    expect(invalidated.members.map(({ role_name, rate }) => ({ role_name, rate }))).toEqual([
      { role_name: 'fixture-player-1', rate: null }, { role_name: 'fixture-player-2', rate: null },
    ])
    expect(invalidated.guild).toMatchObject({ id: 8800, has_rating: false, grade_s_num: 0 })
    // Same scope is requested again: the invalidation remains stable after the
    // admin query cache has observed the DB revision, without an app restart.
    expect((await ownGuildState(running.request)).members.map(({ rate }) => rate)).toEqual([null, null])
    expect(await readFile(outputFile, 'utf8')).toBe(staticJson)

    const freshAt = await timestampAfter(merge32At, month)
    const freshZero = await runPythonMutation(directory, database, 'freshZero', month, freshAt)
    expect(freshZero).toMatchObject({ status: 'fresh-rating', written: 1 })
    const partiallyRestored = await ownGuildState(running.request)
    expect(partiallyRestored.members.map(({ role_name, rate }) => ({ role_name, rate }))).toEqual([
      { role_name: 'fixture-player-1', rate: 0 }, { role_name: 'fixture-player-2', rate: null },
    ])
    expect(partiallyRestored.guild).toMatchObject({ id: 8800, has_rating: true, grade_s_num: 0 })
    expect(await readFile(outputFile, 'utf8')).toBe(staticJson)

    const merge64At = await timestampAfter(freshAt, month)
    const merge64 = await runPythonMutation(directory, database, 'merge64', month, merge64At)
    expect(merge64).toMatchObject({ status: 'upgrade', mergeSize: 64 })
    const invalidatedAgain = await ownGuildState(running.request)
    expect(invalidatedAgain.members.map(({ role_name, rate }) => ({ role_name, rate }))).toEqual([
      { role_name: 'fixture-player-1', rate: null }, { role_name: 'fixture-player-2', rate: null },
    ])
    expect(invalidatedAgain.guild).toMatchObject({ id: 8800, has_rating: false, grade_s_num: 0 })
    expect((await ownGuildState(running.request)).members.map(({ rate }) => rate)).toEqual([null, null])
    expect(await readFile(outputFile, 'utf8')).toBe(staticJson)
  } finally {
    if (child) await stop(child)
    await rm(directory, { recursive: true, force: true })
  }
})

it('refreshes current cross-guild ratings from the real game writer over HTTP without restart or merge cutoff', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-rating-merge-http-'))
  assertFixtureCleanupTarget(directory)
  const month = currentManualRatingMonth()
  const database = path.join(directory, 'runtime', 'data', 'fixture-history.sqlite3')
  const outputRoot = path.join(directory, 'runtime', 'outputs')
  const password = `Fixture${randomBytes(12).toString('hex')}`
  let child: ChildProcess | undefined

  try {
    await mkdir(path.dirname(database), { recursive: true })
    await mkdir(path.join(directory, 'runtime', 'secrets'), { recursive: true })
    await putJson(path.join(directory, 'regions.json'), [
      { id: 8800, name: 'fixture跨服', bid: 8800000, eid: 8800000, size: 1 },
    ])
    await putJson(path.join(directory, 'mountains.json'), { mountains: [] })
    await putJson(path.join(outputRoot, 'reference_union_index', 'reference_union_index_latest.json'), {
      capturedAt: shanghaiTimestamp(), mountains: [], regions: [{
        id: 8800, label: 'fixture跨服', min_sid: 1, max_sid: 1, size: 1,
        alliances: [{ union_id: '88000000001' }],
      }],
    })
    await putJson(path.join(outputRoot, 'full_union_pool', 'full_union_data_latest.json'), {
      completedAt: shanghaiTimestamp(), results: [{
        status: 'success', union_id: '88000000001', server_id: 8800000,
        source_region_id: 8800, alliance_name: 'fixture-cross-guild',
        total_power_raw: '2000000', member_count: 1, queried_at: shanghaiTimestamp(),
      }],
    })

    const seedAt = await timestampAfter(undefined, month)
    const seeded = await runPythonMutation(directory, database, 'seedCurrent4', month, seedAt)
    expect(seeded).toMatchObject({ status: 'seeded-current-4', membershipUnions: 1 })

    // Use the actual current source plus its projection workers against only
    // the isolated fixture files, then keep this single server process alive
    // while the Python persistence path mutates the same temp database.
    const appOutputRoot = path.join(directory, 'app')
    await mkdir(appOutputRoot, { recursive: true })
    const entrypoint = path.join(appOutputRoot, 'index.mjs')
    await build({
      entryPoints: [path.join(root, 'server', 'index.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22', outfile: entrypoint, logLevel: 'silent',
    })
    await build({
      entryPoints: [path.join(root, 'server', 'crossProjectionWorker.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22',
      outfile: path.join(appOutputRoot, 'crossProjectionWorker.mjs'), logLevel: 'silent',
    })
    await build({
      entryPoints: [path.join(root, 'server', 'crossProjectionStoreWorker.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22',
      outfile: path.join(appOutputRoot, 'crossProjectionStoreWorker.mjs'), logLevel: 'silent',
    })

    const running = await start(directory, password, entrypoint)
    child = running.child
    expect((await crossGuildState(running.request)).members.map(({ role_name, rate }) => ({ role_name, rate })))
      .toEqual([{ role_name: 'fixture-player-1', rate: 4 }])

    const gameAt = await timestampAfter(seedAt, month)
    const game = await runPythonMutation(directory, database, 'game3', month, gameAt)
    expect(game).toMatchObject({ status: 'game-rating', observed: 1, monthlyUpdated: 1 })
    // Same HTTP process, same API identity: its next response must observe the
    // updated current month even though there was no region-merge cutoff.
    expect((await crossGuildState(running.request)).members.map(({ role_name, rate }) => ({ role_name, rate })))
      .toEqual([{ role_name: 'fixture-player-1', rate: 3 }])

    const missingAt = await timestampAfter(gameAt, month)
    const missing = await runPythonMutation(directory, database, 'missingFullMember', month, missingAt)
    expect(missing).toMatchObject({ status: 'missing-full-member', membershipUnions: 1 })
    expect((await crossGuildState(running.request)).members.map(({ rate }) => rate)).toEqual([3])

    const state = await runPythonMutation(directory, database, 'inspectCurrentRating', month, missingAt)
    expect(state).toMatchObject({
      status: 'current-rating-state', monthlyRate: 3, firstSuccessAt: gameAt,
      mergeEvents: 0, invalidatedAt: null,
    })
  } finally {
    if (child) await stop(child)
    await rm(directory, { recursive: true, force: true })
  }
})
