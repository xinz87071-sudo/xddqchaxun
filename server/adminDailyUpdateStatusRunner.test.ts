import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AdminDailyUpdateStatusProcessError,
  createAdminDailyUpdateStatusRunner,
  queryAdminDailyUpdateStatusAsync,
} from './adminDailyUpdateStatusRunner.ts'

const roots: string[] = []

function createFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-daily-status-process-'))
  roots.push(root)
  const dbPath = path.join(root, 'history.sqlite3')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    create table union_power_history (
      region_id integer, union_id text, recorded_at text
    );
    create table member_union_status (
      region_id integer, union_id text, player_id text, departed_at text,
      rate integer, last_seen_at text
    );
    create table member_daily_history (
      region_id integer, union_id text, player_id text,
      recorded_day text, recorded_at text,
      fight_power text, realm_id integer,
      universe_level integer, divine_spinal_level integer
    );
    create table member_monthly_ratings (
      rating_month text, region_id integer, union_id text, player_id text,
      rate integer, first_success_at text
    );
    create table member_rating_observations (
      region_id integer, union_id text, player_id text,
      rate integer, recorded_at text
    );

    insert into union_power_history values (1, '100', '2026-08-02 10:00:00');
    insert into member_union_status values
      (1, '100', 'p-zero', null, null, null),
      (1, '100', 'p-observation', null, null, null);
    insert into member_daily_history values
      (1, '100', 'p-zero', '2026-08-02', '2026-08-02 10:10:00', '100', 1, 0, 0),
      (1, '100', 'p-observation', '2026-08-02', '2026-08-02 10:11:00', null, 1, 1, 1);
    insert into member_monthly_ratings values
      ('2026-08', 1, '100', 'p-zero', 0, '2026-08-01 10:00:00');
    insert into member_rating_observations values
      (1, '100', 'p-observation', 4, '2026-08-02 10:11:00');
  `)
  db.close()
  return { root, dbPath }
}

function writeChild(root: string, source: string) {
  const entryPath = path.join(root, `child-${Math.random().toString(16).slice(2)}.mjs`)
  fs.writeFileSync(entryPath, source, 'utf8')
  return entryPath
}

function expectSafeCode(error: unknown, code: string, forbiddenText: string[] = []) {
  expect(error).toBeInstanceOf(AdminDailyUpdateStatusProcessError)
  const processError = error as AdminDailyUpdateStatusProcessError
  expect(processError.code).toBe(code)
  for (const text of forbiddenText) {
    expect(processError.message).not.toContain(text)
  }
}

async function expectFailure(
  promise: Promise<unknown>,
  code: string,
  forbiddenText: string[] = [],
) {
  const error = await promise.then(
    () => new Error('Expected the child process request to fail.'),
    (value: unknown) => value,
  )
  expectSafeCode(error, code, forbiddenText)
}

afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

describe('admin daily update status process runner', () => {
  it('returns monthly zero and rescues current-month observation coverage through a read-only child process', async () => {
    const { dbPath } = createFixture()
    const status = await queryAdminDailyUpdateStatusAsync({
      dbPath,
      targets: [{ regionId: 1, unionId: '100', regionName: '战区', allianceName: '测试盟' }],
      today: '2026-08-02',
    })

    expect(status).toMatchObject({
      day: '2026-08-02',
      alliances: { updated: 1, total: 1, remaining: 0 },
      members: { updated: 1, total: 2, remaining: 1 },
      ratings: { updated: 2, total: 2, remaining: 0 },
    })
    expect(status.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)

    const verify = new DatabaseSync(dbPath, { readOnly: true })
    expect(verify.prepare('select rate from member_monthly_ratings where player_id = ?').get('p-zero'))
      .toMatchObject({ rate: 0 })
    verify.close()
  })

  it('enforces timeout and active abort with fixed, non-sensitive errors', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-daily-status-stop-'))
    roots.push(root)
    const entryPath = writeChild(root, `
      process.stderr.write('SECRET_STDERR_PATH=db-private-value')
      setInterval(() => {}, 1000)
    `)
    const runner = createAdminDailyUpdateStatusRunner({ entryPath })
    const base = { dbPath: 'private-db-path.sqlite3', targets: [] as const }

    await expectFailure(
      runner({ ...base, timeoutMs: 20 }),
      'ADMIN_DAILY_STATUS_TIMEOUT',
      ['SECRET_STDERR_PATH', 'private-db-path'],
    )

    const controller = new AbortController()
    const aborting = runner({ ...base, signal: controller.signal, timeoutMs: 15_000 })
    setTimeout(() => controller.abort(), 30)
    await expectFailure(
      aborting,
      'ADMIN_DAILY_STATUS_ABORTED',
      ['SECRET_STDERR_PATH', 'private-db-path'],
    )
  })

  it('escalates a CPU-bound child that cannot service SIGTERM and observes its exit', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-daily-status-busy-child-'))
    roots.push(root)
    const entryPath = writeChild(root, `
      const deadline = Date.now() + 30_000
      while (Date.now() < deadline) {}
      process.stdout.write('{}')
    `)
    let child: ChildProcessWithoutNullStreams | undefined
    const runner = createAdminDailyUpdateStatusRunner({
      entryPath,
      spawn: (command, args, options) => {
        child = nodeSpawn(command, args, options) as ChildProcessWithoutNullStreams
        return child
      },
    })
    const startedAt = Date.now()
    const timeoutMs = 100

    await expectFailure(
      runner({ dbPath: 'not-used.sqlite3', targets: [], timeoutMs }),
      'ADMIN_DAILY_STATUS_TIMEOUT',
      ['not-used.sqlite3'],
    )

    const elapsedMs = Date.now() - startedAt
    expect(child).toBeDefined()
    expect(child?.killed).toBe(true)
    expect(child?.exitCode !== null || child?.signalCode !== null).toBe(true)
    if (process.platform !== 'win32') {
      // Unix cannot dispatch a queued SIGTERM listener while this child's JS loop is busy;
      // the runner's one-second SIGKILL escalation must be what closes it.
      expect(elapsedMs).toBeGreaterThanOrEqual(timeoutMs + 850)
    }
  })

  it('terminates a child that exceeds the 16 KiB stderr cap without exposing stderr', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-daily-status-stderr-'))
    roots.push(root)
    const entryPath = writeChild(root, `
      process.stderr.write('SECRET_STDERR_PAYLOAD'.repeat(1000))
      setInterval(() => {}, 1000)
    `)
    const runner = createAdminDailyUpdateStatusRunner({ entryPath })

    await expectFailure(
      runner({ dbPath: 'private.sqlite3', targets: [], timeoutMs: 15_000 }),
      'ADMIN_DAILY_STATUS_OUTPUT_TOO_LARGE',
      ['SECRET_STDERR_PAYLOAD', 'private.sqlite3'],
    )
  })

  it('fails closed when targets are requested but the read-only database path is missing', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-daily-status-missing-db-'))
    roots.push(root)
    const dbPath = path.join(root, 'not-created.sqlite3')

    await expectFailure(
      queryAdminDailyUpdateStatusAsync({
        dbPath,
        targets: [{ regionId: 1, unionId: 'secret-union' }],
        today: '2026-08-02',
      }),
      'ADMIN_DAILY_STATUS_PROCESS_EXIT',
      [dbPath, 'secret-union', 'database-missing'],
    )
    expect(fs.existsSync(dbPath)).toBe(false)
  })

  it('kills a child whose stdout crosses the configured response cap', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-daily-status-output-'))
    roots.push(root)
    const entryPath = writeChild(root, `
      process.stdout.write('x'.repeat(4 * 1024 * 1024 + 32))
      setInterval(() => {}, 1000)
    `)
    const runner = createAdminDailyUpdateStatusRunner({ entryPath })

    await expectFailure(
      runner({ dbPath: 'hidden.sqlite3', targets: [], timeoutMs: 15_000 }),
      'ADMIN_DAILY_STATUS_OUTPUT_TOO_LARGE',
      ['hidden.sqlite3', 'xxxx'],
    )
  })

  it('maps spawn errors to a safe code without reflecting the executable path', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-daily-status-spawn-error-'))
    roots.push(root)
    const entryPath = writeChild(root, 'process.stdout.write("{}")')
    const missingExecutable = `definitely-not-a-node-executable-${Date.now()}`
    const runner = createAdminDailyUpdateStatusRunner({ entryPath, executablePath: missingExecutable })

    await expectFailure(
      runner({ dbPath: 'secret-db.sqlite3', targets: [] }),
      'ADMIN_DAILY_STATUS_PROCESS_ERROR',
      [missingExecutable, 'secret-db.sqlite3', 'ENOENT'],
    )
  })

  it('removes process listeners after a successful close', async () => {
    const { dbPath } = createFixture()
    let child: ChildProcessWithoutNullStreams | undefined
    const runner = createAdminDailyUpdateStatusRunner({
      spawn: (command, args, options) => {
        child = nodeSpawn(command, args, options) as ChildProcessWithoutNullStreams
        return child
      },
    })

    const status = await runner({
      dbPath,
      targets: [{ regionId: 1, unionId: '100' }],
      today: '2026-08-02',
    })

    expect(status.ratings).toMatchObject({ updated: 2, total: 2 })
    expect(child?.exitCode).toBe(0)
    expect(child?.stdout.listenerCount('data')).toBe(0)
    expect(child?.stderr.listenerCount('data')).toBe(0)
    expect(child?.stdin.listenerCount('error')).toBe(0)
  })
})
