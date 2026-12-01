import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, stat, writeFile, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import type { AdminRatingManagement } from '../src/localData/ratingManagement.ts'
import { currentManualRatingMonth } from './manualRatingBackfill.ts'
import type { AdminDailyUpdateStatus } from '../src/localData/types.ts'

// All runtime/data/outputs/secrets below belong to this randomly named fixture.
// The child process is isolated from inherited XDDQ/WENDINGTAI configuration and
// uses the repository's real read-only Python coverage query.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const observedAt = new Date().toISOString()

const fixtureUnions = {
  partial: { regionId: 900, unionId: '31200011001', name: 'fixture部分妖盟', serverId: 3120001 },
  statusOnly: { regionId: 900, unionId: '31200011002', name: 'fixture仅状态评级妖盟', serverId: 3120001 },
  unknown: { regionId: 902, unionId: '31200331003', name: 'fixture无名单妖盟', serverId: 3120033 },
  previousMonthOnly: { regionId: 901, unionId: '31200171004', name: 'fixture仅上月评级妖盟', serverId: 3120017 },
} as const

async function putJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value), 'utf8')
}

function previousMonth(month: string): string {
  const [year, part] = month.split('-').map(Number)
  const date = new Date(Date.UTC(year, part - 2, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

function assertFixtureCleanupTarget(directory: string) {
  const tmpRoot = path.resolve(os.tmpdir())
  const resolved = path.resolve(directory)
  const relative = path.relative(tmpRoot, resolved)
  if (
    path.dirname(resolved) !== tmpRoot
    || !path.basename(resolved).startsWith('xddq-rating-http-')
    || !relative
    || relative.startsWith('..')
    || path.isAbsolute(relative)
  ) {
    throw new Error('rating_http_fixture_cleanup_target_invalid')
  }
}

function assertNoSensitiveFixtureLeak(value: string, sentinels: readonly string[]) {
  for (const sentinel of sentinels) expect(value).not.toContain(sentinel)
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null) return
  const exited = once(child, 'exit')
  child.stdin?.end('stop\n')
  const timer = setTimeout(() => child.kill(), 4000)
  try { await exited } finally { clearTimeout(timer) }
}

async function start(directory: string, password: string, historyDbPath: string) {
  const child = spawn(process.execPath, [path.join(directory, 'bootstrap.mjs')], {
    windowsHide: true,
    // Prevent any real project/runtime override from entering this test process.
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => (
        !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_')
      ))),
      NODE_ENV: 'test',
      WENDINGTAI_PROJECT_ROOT: directory,
      XDDQ_RUNTIME_ROOT: path.join(directory, 'runtime'),
      XDDQ_OUTPUTS_ROOT: path.join(directory, 'runtime', 'outputs'),
      XDDQ_SECRETS_ROOT: path.join(directory, 'runtime', 'secrets'),
      XDDQ_SCRIPTS_ROOT: path.join(root, 'runtime', 'scripts'),
      XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'),
      XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
      XDDQ_HISTORY_DB: historyDbPath,
      XDDQ_REGION_MERGE_STATE_FILE: path.join(directory, 'runtime', 'data', 'region-merge.json'),
      WENDINGTAI_AUTH_DB: path.join(directory, 'runtime', 'data', 'site-auth.sqlite3'),
      WENDINGTAI_ADMIN_SEED: path.join(directory, 'no-real-admin-seed.json'),
      WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin',
      WENDINGTAI_ADMIN_PASSWORD: password,
      WENDINGTAI_AUDIT_ROOT: path.join(directory, 'runtime', 'logs', 'security'),
      XDDQ_PYTHON: python,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`rating fixture start timeout: ${stderr}`))
    }, 20000)
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('exit', () => { clearTimeout(timer); reject(new Error(`rating fixture exited: ${stderr}`)) })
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
    body: JSON.stringify({ username: 'fixtureadmin', password }),
  })
  if (login.status !== 200) {
    await stop(child)
    throw new Error(`rating fixture admin login failed (${login.status})`)
  }
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || ''
  const request = (route: string) => fetch(`${base}${route}`, {
    headers: { Cookie: cookie }, signal: AbortSignal.timeout(25000),
  })
  return { child, request, base }
}

function createHistoryFixture(database: string, month: string) {
  const prior = previousMonth(month)
  // The detail route also reads attributes and roster events.
  execFileSync(python, [path.join(root, 'runtime', 'scripts', 'history_db.py'),
    '--db-path', database, 'init'], { windowsHide: true })
  const db = new DatabaseSync(database)
  try {
    const members = [
      { key: 'partial', playerId: 'fixture-player-a1', rate: null },
      { key: 'partial', playerId: 'fixture-player-a2', rate: 4 },
      { key: 'statusOnly', playerId: 'fixture-player-b1', rate: 4 },
      { key: 'previousMonthOnly', playerId: 'fixture-player-c1', rate: 4 },
    ] as const
    const status = db.prepare(`insert into member_union_status
      (region_id,union_id,player_id,server_id,player_name,union_name,last_power,
       first_seen_at,last_seen_at,departed_at,rate)
      values (?,?,?,?,?,?,'1000000',?,?,null,?)`)
    for (const member of members) {
      const union = fixtureUnions[member.key]
      status.run(union.regionId, union.unionId, member.playerId, union.serverId,
        `${member.playerId}角色`, union.name, observedAt, observedAt, member.rate)
    }

    const run = db.prepare(`insert into member_union_collection_runs
      (region_id,union_id,recorded_at,member_count) values (?,?,?,?)`)
    run.run(fixtureUnions.partial.regionId, fixtureUnions.partial.unionId, observedAt, 2)
    run.run(fixtureUnions.statusOnly.regionId, fixtureUnions.statusOnly.unionId, observedAt, 1)
    run.run(fixtureUnions.previousMonthOnly.regionId, fixtureUnions.previousMonthOnly.unionId, observedAt, 1)

    // Rate 0 is a valid current-month success even with null latest status and
    // daily values. A later failed job must not erase that committed snapshot.
    db.prepare(`insert into member_monthly_ratings
      (rating_month,region_id,union_id,player_id,rate,first_success_at,source)
      values (?,?,?,?,?,?,?)`).run(month, fixtureUnions.partial.regionId,
      fixtureUnions.partial.unionId, 'fixture-player-a1', 0, `${month}-01T02:00:00.000Z`, 'fixture-http')

    // A prior-month snapshot/observation and stale status/daily rate are not
    // evidence for the current month.
    db.prepare(`insert into member_monthly_ratings
      (rating_month,region_id,union_id,player_id,rate,first_success_at,source)
      values (?,?,?,?,?,?,?)`).run(prior, fixtureUnions.previousMonthOnly.regionId,
      fixtureUnions.previousMonthOnly.unionId, 'fixture-player-c1', 4, `${prior}-15T02:00:00.000Z`, 'fixture-http')
    db.prepare(`insert into member_rating_observations
      (job_id,attempt_sequence,region_id,union_id,player_id,rate,recorded_at)
      values (?,?,?,?,?,?,?)`).run('fixture-old-rating-observation', 1,
      fixtureUnions.previousMonthOnly.regionId, fixtureUnions.previousMonthOnly.unionId,
      'fixture-player-c1', 4, `${prior}-15T02:00:00.000Z`)
    const daily = db.prepare(`insert into member_daily_history
      (player_id,recorded_day,recorded_at,region_id,union_id,server_id,player_name,union_name,fight_power,rate)
      values (?,?,?,?,?,?,?,?,?,?)`)
    for (const member of members) {
      const union = fixtureUnions[member.key]
      daily.run(member.playerId, observedAt.slice(0, 10), observedAt, union.regionId,
        union.unionId, union.serverId, `${member.playerId}角色`, union.name, '1000000', member.rate)
    }
  } finally {
    db.close()
  }
}

function createUnavailableHistoryFixture(database: string) {
  // A readable but incomplete SQLite file exercises the same fail-closed branch
  // as a database whose rating schema is unavailable, without corrupting files
  // that the current-region projection also needs to read.
  const db = new DatabaseSync(database)
  try {
    db.exec(`
      create table member_union_status (
        region_id integer not null, union_id text not null, player_id text not null,
        server_id integer, player_name text, union_name text, last_power text,
        first_seen_at text, last_seen_at text not null, departed_at text, rate integer
      );
      create table union_power_history (
        region_id integer not null, union_id text not null, union_name text,
        total_power text, member_count integer, leader_name text, recorded_at text not null
      );
    `)
  } finally {
    db.close()
  }
}

it('serves current rating coverage over HTTP using the real read-only SQLite query', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-rating-http-'))
  assertFixtureCleanupTarget(directory)
  const ratingMonth = currentManualRatingMonth()
  const database = path.join(directory, 'runtime', 'data', 'fixture-history.sqlite3')
  const missingDatabase = path.join(directory, 'runtime', 'data', 'missing-history.sqlite3')
  const incompleteDatabase = path.join(directory, 'runtime', 'data', 'incomplete-history.sqlite3')
  const mountains = [{ sid: 1, name: 'fixture共用山头', bid: 3120001, eid: 3120048 }]
  const regionBounds = [
    { id: 900, name: 'fixture共用山头1服-共用山头16服', bid: 3120001, eid: 3120016, size: 16, band_label: '16合区', sort_order: 1, min_sid: 1, max_sid: 1, mountains },
    { id: 901, name: 'fixture共用山头1服-共用山头16服', bid: 3120017, eid: 3120032, size: 16, band_label: '16合区', sort_order: 2, min_sid: 1, max_sid: 1, mountains },
    { id: 902, name: 'fixture共用山头1服-共用山头16服', bid: 3120033, eid: 3120048, size: 16, band_label: '16合区', sort_order: 3, min_sid: 1, max_sid: 1, mountains },
  ]
  const referenceUnions = Object.values(fixtureUnions).map((union) => ({
    union_id: union.unionId,
    server_id: union.serverId,
    region_id: union.regionId,
    alliance_name: union.name,
    total_power_raw: '1000000',
    member_count: union.unionId === fixtureUnions.partial.unionId ? 2 : 1,
  }))
  const password = `Fixture${randomBytes(12).toString('hex')}`
  const fixtureToken = `FIXTURE_TOKEN_SENTINEL_${randomBytes(8).toString('hex')}`
  const fixturePath = `FIXTURE_PATH_SENTINEL_${randomBytes(8).toString('hex')}`
  const fixtureAccountId = `fixture-account-id-${randomBytes(8).toString('hex')}`
  let child: ChildProcess | undefined

  try {
    await putJson(path.join(directory, 'regions.json'), regionBounds)
    await putJson(path.join(directory, 'mountains.json'), { mountains })
    const outputs = path.join(directory, 'runtime', 'outputs')
    await putJson(path.join(outputs, 'reference_union_index', 'reference_union_index_latest.json'), {
      capturedAt: observedAt,
      mountains,
      regions: regionBounds.map((region) => ({
        id: region.id,
        label: region.name,
        size: region.size,
        bandLabel: region.band_label,
        min_sid: region.min_sid,
        max_sid: region.max_sid,
      })),
      unions: referenceUnions,
    })
    await putJson(path.join(outputs, 'full_union_pool', 'full_union_data_latest.json'), {
      status: 'partial',
      completedAt: observedAt,
      results: [{
        status: 'success', union_id: fixtureUnions.partial.unionId,
        source_region_id: fixtureUnions.partial.regionId, server_id: fixtureUnions.partial.serverId,
        member_count: 2, queried_at: observedAt, query_method: 'union_list_exact',
        grade_list: [4, 3, 2, 1].map((rate, index) => ({ rate, current: Number(index === 0), limit: [0, 3, 5, 5][index] })),
      }],
    })
    await putJson(path.join(directory, 'runtime', 'secrets', 'cross_accounts.local.json'), [{
      id: fixtureAccountId,
      label: 'fixture credential redaction check',
      ratingAccount: true,
      tokenStatus: 'expired',
      token: fixtureToken,
      loginMaterialPath: fixturePath,
      serverStart: 3120001,
      serverEnd: 3120016,
      manualRatingScope: { minSid: 1, maxSid: 1, updatedAt: observedAt },
    }])
    await putJson(path.join(outputs, 'collection_jobs', 'fixture-rating-latest.json'), {
      id: 'fixture-rating-latest',
      type: 'rating-monthly-update',
      mode: 'all-rating',
      status: 'failed',
      createdAt: observedAt,
      finishedAt: observedAt,
      message: 'fixture task failure only',
      total: 1,
      success: 0,
      failed: 1,
      skipped: 0,
      results: [{ union_id: fixtureUnions.partial.unionId, status: 'failed' }],
    })
    await mkdir(path.dirname(database), { recursive: true })
    createHistoryFixture(database, ratingMonth)

    const compiled = path.join(directory, 'application.mjs')
    await build({
      entryPoints: [path.join(root, 'server', 'application.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22', outfile: compiled, logLevel: 'silent',
    })
    await build({
      entryPoints: [path.join(root, 'server', 'crossProjectionWorker.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22',
      outfile: path.join(directory, 'crossProjectionWorker.mjs'), logLevel: 'silent',
    })
    await build({
      entryPoints: [path.join(root, 'server', 'crossProjectionStoreWorker.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22',
      outfile: path.join(directory, 'crossProjectionStoreWorker.mjs'), logLevel: 'silent',
    })
    const dailyProcess = path.join(directory, 'adminDailyUpdateStatusProcess.mjs')
    await build({
      entryPoints: [path.join(root, 'server', 'adminDailyUpdateStatusProcess.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22', outfile: dailyProcess, logLevel: 'silent',
    })
    await writeFile(path.join(directory, 'bootstrap.mjs'), `
      import { createServer } from 'node:http';
      import { createWendingtaiApplication } from ${JSON.stringify(pathToFileURL(compiled).href)};
      const app=createWendingtaiApplication();
      const server=createServer((req,res)=>app.handler(req,res));
      server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:server.address().port})));
      process.stdin.once('data',()=>{server.closeAllConnections();server.close(()=>{app.close();process.exit(0)})});
    `, 'utf8')

    let running = await start(directory, password, database)
    child = running.child
    const anonymous = await fetch(`${running.base}/local-admin/rating-management`)
    expect(anonymous.status).toBe(401)
    await anonymous.arrayBuffer()

    for (const parameter of ['month', 'ratingMonth']) {
      const rejected = await running.request(`/local-admin/rating-management?${parameter}=${previousMonth(ratingMonth)}`)
      const body = await rejected.json() as { error?: string }
      expect(rejected.status).toBe(400)
      expect(body.error).toBe('current_month_only')
    }

    const failedJobResponse = await running.request('/local-admin/rating-update/jobs/fixture-rating-latest')
    expect(failedJobResponse.status).toBe(200)
    const latestJob = await failedJobResponse.json() as { status?: string }
    expect(latestJob.status).toBe('failed')

    const coverageResponse = await running.request('/local-admin/rating-management')
    const coverageText = await coverageResponse.text()
    expect(coverageResponse.status).toBe(200)
    const secretSentinels = [password, fixtureToken, fixturePath, fixtureAccountId, directory]
    assertNoSensitiveFixtureLeak(coverageText, secretSentinels)
    const coverage = JSON.parse(coverageText) as AdminRatingManagement
    expect(coverage).toMatchObject({ ratingMonth, dataAvailable: true })
    expect(Object.keys(coverage).sort()).toEqual(['dataAvailable', 'generatedAt', 'message', 'ratingMonth', 'regions', 'summary'])

    const firstRange = coverage.regions.find((region) => region.serverStart === 3120001 && region.serverEnd === 3120016)
    const secondRange = coverage.regions.find((region) => region.serverStart === 3120017 && region.serverEnd === 3120032)
    const unknownRange = coverage.regions.find((region) => region.serverStart === 3120033 && region.serverEnd === 3120048)
    expect(firstRange).toBeDefined()
    expect(secondRange).toBeDefined()
    expect(unknownRange).toBeDefined()
    expect(firstRange).toMatchObject({ size: 16, minSid: 1, maxSid: 1 })
    expect(secondRange).toMatchObject({ size: 16, minSid: 1, maxSid: 1 })
    expect(firstRange!.regionId).not.toBe(secondRange!.regionId)

    const partialUnion = firstRange!.unions.find((union) => union.name === fixtureUnions.partial.name)
    expect(partialUnion).toMatchObject({
      rosterKnown: true,
      totalMembers: 2,
      ratedMembers: 1,
      missingMembers: 1,
      quotaStatus: 'complete', quotaLimits: [0, 3, 5, 5], backfillReason: 'rating_missing',
    })
    const statusOnlyUnion = firstRange!.unions.find((union) => union.name === fixtureUnions.statusOnly.name)
    expect(statusOnlyUnion).toMatchObject({
      rosterKnown: true,
      totalMembers: 1,
      ratedMembers: 0,
      missingMembers: 1,
      quotaStatus: 'missing', backfillReason: 'both_missing',
    })
    const unknownUnion = unknownRange!.unions.find((union) => union.name === fixtureUnions.unknown.name)
    expect(unknownUnion).toMatchObject({
      rosterKnown: false,
      totalMembers: 0,
      ratedMembers: 0,
      missingMembers: 0,
      quotaStatus: 'missing', backfillReason: 'unknown',
    })
    const oldOnlyUnion = secondRange!.unions.find((union) => union.name === fixtureUnions.previousMonthOnly.name)
    expect(oldOnlyUnion).toMatchObject({
      rosterKnown: true,
      totalMembers: 1,
      ratedMembers: 0,
      missingMembers: 1,
    })
    // Combined completeness is strict: member deficits and missing caps both
    // remain pending; the old member-only tolerance does not complete this cross.
    expect(firstRange).toMatchObject({
      state: 'partial',
      totalMembers: 3,
      ratedMembers: 1,
      missingMembers: 2,
      missingUnions: 2,
      suggestedAccountCount: 1,
    })
    expect(secondRange).toMatchObject({
      state: 'missing',
      totalMembers: 1,
      ratedMembers: 0,
      missingMembers: 1,
      missingUnions: 1,
      suggestedAccountCount: 1,
    })
    expect(unknownRange!.state).toBe('unknown')
    expect(unknownRange!.suggestedAccountCount).toBeNull()
    expect(coverage.summary.completeRegions).toBe(0)
    // The unknown-roster cross also has a confirmed cap gap, while its
    // account estimate remains unknown rather than adding a made-up account.
    expect(coverage.summary.missingRegions).toBe(3)
    expect(coverage.summary.estimatedAccounts).toBe(2)
    expect(coverage.summary.missingMembers).toBe(3)

    const manualResponse = await running.request('/local-admin/manual-rating/coverage?minSid=1&maxSid=1')
    expect(manualResponse.status).toBe(200)
    expect(await manualResponse.json()).toMatchObject({
      ratingMonth, uncheckedRanges: [], currentCompleteMissingRanges: [],
      pendingBackfillRanges: [{ minSid: 1, maxSid: 1 }],
    })

    const guildDetailRoute = `/local-data/cross/${fixtureUnions.partial.regionId}/union/${fixtureUnions.partial.unionId}`
    const beforeQuotaWrite = await running.request(guildDetailRoute)
    expect(beforeQuotaWrite.status).toBe(200)
    expect(await beforeQuotaWrite.json()).toMatchObject({
      guild: { has_rating: true, rating_has_quota: false },
    })

    const quotaArtifact = path.join(outputs, 'full_union_pool',
      `full_union_data_${ratingMonth.replace('-', '')}01_rating_quota.json`)
    const newLimits = [2, 4, 6, 0]
    await putJson(quotaArtifact, {
      status: 'partial',
      results: [{
        status: 'success', union_id: fixtureUnions.partial.unionId,
        source_region_id: fixtureUnions.partial.regionId, server_id: fixtureUnions.partial.serverId,
        member_count: 2, queried_at: new Date().toISOString(), query_method: 'union_detail_sum',
        grade_list: [4, 3, 2, 1].map((rate, index) => ({ rate, current: 0, limit: newLimits[index] })),
      }],
    })
    execFileSync(python, [path.join(root, 'runtime', 'scripts', 'history_db.py'),
      '--db-path', database, 'backfill-rating-quotas', '--rating-month', ratingMonth,
      '--outputs-root', outputs, '--apply'], { windowsHide: true })
    const afterQuotaWrite = await running.request(guildDetailRoute)
    expect(afterQuotaWrite.status).toBe(200)
    expect(await afterQuotaWrite.json()).toMatchObject({
      guild: {
        has_rating: true, rating_has_quota: true,
        grade_s_max: 2, grade_a_max: 4, grade_b_max: 6, grade_c_max: 0,
        grade_s_num: 0, grade_a_num: 0, grade_b_num: 0, grade_c_num: 0,
      },
    })

    const anonymousDaily = await fetch(`${running.base}/local-admin/daily-update-status`)
    expect(anonymousDaily.status).toBe(401)
    await anonymousDaily.arrayBuffer()
    const daily = await running.request('/local-admin/daily-update-status')
    expect(daily.status).toBe(200)
    const status = await daily.json() as AdminDailyUpdateStatus
    expect(status.ratings).toMatchObject({ total: 4, updated: 1, remaining: 3 })
    const cached = await running.request('/local-admin/daily-update-status')
    expect((await cached.json() as AdminDailyUpdateStatus).generatedAt).toBe(status.generatedAt)

    const changedDb = new DatabaseSync(database)
    try {
      changedDb.prepare(`insert into member_monthly_ratings
        (rating_month,region_id,union_id,player_id,rate,first_success_at,source)
        values (?,?,?,?,?,?,?)`).run(ratingMonth, fixtureUnions.statusOnly.regionId,
        fixtureUnions.statusOnly.unionId, 'fixture-player-b1', 0, `${ratingMonth}-01T03:00:00.000Z`, 'fixture-http-change')
    } finally { changedDb.close() }
    const changed = await running.request('/local-admin/daily-update-status')
    const changedStatus = await changed.json() as AdminDailyUpdateStatus
    expect(changed.status).toBe(200)
    expect(changedStatus.ratings).toMatchObject({ total: 4, updated: 2, remaining: 2 })
    expect(changedStatus.generatedAt).not.toBe(status.generatedAt)
    const unchangedAgain = await running.request('/local-admin/daily-update-status')
    expect((await unchangedAgain.json() as AdminDailyUpdateStatus).generatedAt).toBe(changedStatus.generatedAt)

    // Simulate native CPU-bound work inside the child, never inside the web
    // process. This uses only the temporary fixture's compiled entrypoint.
    await stop(child)
    child = undefined
    const originalDailyEntry = await readFile(dailyProcess, 'utf8')
    const realDailyProcess = path.join(directory, 'real-daily-process.mjs')
    await writeFile(realDailyProcess, originalDailyEntry)
    const marker = path.join(directory, 'daily-child-started')
    await writeFile(dailyProcess, `
      import {appendFileSync} from 'node:fs';
      appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify('started\n')});
      const until=Date.now()+1500; while(Date.now()<until){}
      await import(${JSON.stringify(pathToFileURL(realDailyProcess).href)});
    `)
    running = await start(directory, password, database)
    child = running.child
    const pendingFirst = running.request('/local-admin/daily-update-status')
    const pendingSecond = running.request('/local-admin/daily-update-status')
    const markerDeadline = Date.now() + 5000
    while (true) {
      try { await stat(marker); break } catch { /* wait for child startup */ }
      if (Date.now() > markerDeadline) throw new Error('daily fixture child did not start')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const lightStarted = performance.now()
    const lightResponse = await fetch(`${running.base}/healthz`, { signal: AbortSignal.timeout(700) })
    expect(lightResponse.status).toBe(200)
    await lightResponse.arrayBuffer()
    expect(performance.now() - lightStarted).toBeLessThan(600)
    const results = await Promise.all([pendingFirst, pendingSecond])
    expect(results.map((result) => result.status)).toEqual([200, 200])
    const firstStatus = await results[0].json() as AdminDailyUpdateStatus
    const secondStatus = await results[1].json() as AdminDailyUpdateStatus
    expect(firstStatus.generatedAt).toBe(secondStatus.generatedAt)
    expect(firstStatus.ratings).toMatchObject({ total: 4, updated: 2, remaining: 2 })
    expect((await readFile(marker, 'utf8')).trim().split('\n')).toHaveLength(1)

    // The web endpoint returns a safe 503 before the upstream deadline and
    // does not spin up repeated processes when an expensive query times out.
    await stop(child)
    child = undefined
    await writeFile(dailyProcess, `
      process.on('SIGTERM',()=>{});
      const until=Date.now()+20000; while(Date.now()<until){}
    `)
    running = await start(directory, password, database)
    child = running.child
    const timeoutStarted = performance.now()
    const unavailableDaily = await running.request('/local-admin/daily-update-status')
    expect(unavailableDaily.status).toBe(503)
    expect(await unavailableDaily.json()).toEqual({
      error: 'admin_statistics_unavailable', message: '更新统计暂时无法读取，请稍后刷新',
    })
    expect(performance.now() - timeoutStarted).toBeLessThan(14_000)
    const cooldownStarted = performance.now()
    const cooldown = await running.request('/local-admin/daily-update-status')
    expect(cooldown.status).toBe(503)
    await cooldown.arrayBuffer()
    expect(performance.now() - cooldownStarted).toBeLessThan(700)
    await writeFile(dailyProcess, originalDailyEntry)

    // A missing DB is unavailable, not a newly-created empty DB or a clean month.
    await stop(child)
    child = undefined
    running = await start(directory, password, missingDatabase)
    child = running.child
    const missingResponse = await running.request('/local-admin/rating-management')
    expect(missingResponse.status).toBe(200)
    const missingText = await missingResponse.text()
    assertNoSensitiveFixtureLeak(missingText, secretSentinels)
    const missing = JSON.parse(missingText) as AdminRatingManagement
    expect(missing.dataAvailable).toBe(false)
    expect(missing.regions.map((region) => region.state)).not.toContain('complete')
    expect(missing.regions.every((region) => region.state === 'unknown' || region.state === 'no_targets')).toBe(true)
    let missingDbExists = true
    try { await stat(missingDatabase) } catch { missingDbExists = false }
    expect(missingDbExists).toBe(false)
    const missingManual = await running.request('/local-admin/manual-rating/coverage?minSid=1&maxSid=1')
    expect(missingManual.status).toBe(200)
    expect(await missingManual.json()).toMatchObject({
      ratingMonth, uncheckedRanges: [{ minSid: 1, maxSid: 1 }], currentCompleteMissingRanges: [],
    })

    // An existing but incomplete schema must also fail closed instead of
    // interpreting missing rating tables as zero missing players/all-complete.
    await stop(child)
    child = undefined
    createUnavailableHistoryFixture(incompleteDatabase)
    running = await start(directory, password, incompleteDatabase)
    child = running.child
    const unavailableResponse = await running.request('/local-admin/rating-management')
    expect(unavailableResponse.status).toBe(200)
    const unavailableText = await unavailableResponse.text()
    assertNoSensitiveFixtureLeak(unavailableText, secretSentinels)
    const unavailable = JSON.parse(unavailableText) as AdminRatingManagement
    expect(unavailable.dataAvailable).toBe(false)
    expect(unavailable.regions.map((region) => region.state)).not.toContain('complete')
    expect(unavailable.regions.every((region) => region.state === 'unknown' || region.state === 'no_targets')).toBe(true)
  } finally {
    if (child) await stop(child)
    assertFixtureCleanupTarget(directory)
    await rm(directory, { recursive: true, force: true })
  }
}, 60_000)
