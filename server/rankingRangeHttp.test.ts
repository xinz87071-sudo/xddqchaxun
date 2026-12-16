import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

// This integration runs the real application handler in a child process, but
// every database, projection input, cache, login identity, and log is generated
// under this test's own temporary root.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const observedAt = '2026-10-01T00:00:00.000Z'
const fixturePrefix = 'xddq-ranking-range-http-'

interface FixtureGuild {
  regionId: number
  unionId: string
  name: string
  serverId: number
  totalPower: string
  memberCount: number
}

interface RankingRow {
  unionId: string
  playerName?: string
  totalPower?: string
}

interface RankingResponse {
  rows: RankingRow[]
  limited: boolean
  limit: number
  mountains?: { minSid: number; maxSid: number; names: string[] }
  selectedMountainRange?: { minSid: number; maxSid: number }
}

async function putJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value), 'utf8')
}

function createHistoryFixture(file: string, guilds: readonly FixtureGuild[]) {
  const db = new DatabaseSync(file)
  try {
    db.exec(`
      create table union_power_history (
        region_id integer, union_id text, union_name text, total_power text,
        member_count integer, leader_name text, recorded_at text
      );
      create table member_union_status (
        region_id integer, union_id text, player_id text, server_id integer,
        player_name text, union_name text, last_power text, realm_id integer,
        first_seen_at text, last_seen_at text, departed_at text
      );
      create table member_latest_attributes (
        player_id text, damage_buff text, damage_reduction text, updated_at text
      );
    `)

    const alliance = db.prepare(`
      insert into union_power_history
        (region_id, union_id, union_name, total_power, member_count, leader_name, recorded_at)
      values (?, ?, ?, ?, ?, ?, ?)
    `)
    const member = db.prepare(`
      insert into member_union_status
        (region_id, union_id, player_id, server_id, player_name, union_name,
         last_power, realm_id, first_seen_at, last_seen_at, departed_at)
      values (?, ?, ?, ?, ?, ?, ?, 200, ?, ?, null)
    `)
    const attributes = db.prepare(`
      insert into member_latest_attributes (player_id, damage_buff, damage_reduction, updated_at)
      values (?, '0', '0', ?)
    `)

    for (const guild of guilds) {
      alliance.run(
        guild.regionId,
        guild.unionId,
        guild.name,
        guild.totalPower,
        guild.memberCount,
        `${guild.name}主`,
        observedAt,
      )
    }

    // The first out-of-range guild supplies 100 members that outrank the one
    // in-range member. This makes a post-limit range filter return no rows.
    const firstGuild = guilds[0]
    for (let index = 0; index < 100; index += 1) {
      const serverId = 3120137 + Math.floor(index / 25)
      const playerId = `fixture-out-${String(index + 1).padStart(3, '0')}`
      member.run(
        firstGuild.regionId,
        firstGuild.unionId,
        playerId,
        serverId,
        `范围外高排名成员${index + 1}`,
        firstGuild.name,
        String(9_000_000 - index),
        observedAt,
        observedAt,
      )
      attributes.run(playerId, observedAt)
    }

    // Give the other nine out-of-range alliances current member identities so
    // the projection can resolve their ownership. Their power stays below
    // the 100-member block and does not affect the member top-100 assertion.
    for (const [index, guild] of guilds.slice(1, -1).entries()) {
      const playerId = `fixture-extra-${index + 1}`
      member.run(
        guild.regionId,
        guild.unionId,
        playerId,
        3120137,
        `范围外辅助成员${index + 1}`,
        guild.name,
        '1000',
        observedAt,
        observedAt,
      )
      attributes.run(playerId, observedAt)
    }

    const targetGuild = guilds[guilds.length - 1]
    const targetPlayerId = 'fixture-in-range-low'
    member.run(
      targetGuild.regionId,
      targetGuild.unionId,
      targetPlayerId,
      targetGuild.serverId,
      '范围内低排名成员',
      targetGuild.name,
      '1',
      observedAt,
      observedAt,
    )
    attributes.run(targetPlayerId, observedAt)
  } finally {
    db.close()
  }
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null) return
  const exited = once(child, 'exit')
  child.stdin?.end('stop\n')
  const timer = setTimeout(() => child.kill(), 4000)
  try { await exited } finally { clearTimeout(timer) }
}

async function start(directory: string, password: string) {
  const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
  const child = spawn(process.execPath, [path.join(directory, 'bootstrap.mjs')], {
    windowsHide: true,
    // Do not let developer runtime overrides or credentials leak into the fixture.
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => (
        !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_')
      ))),
      NODE_ENV: 'test',
      WENDINGTAI_PROJECT_ROOT: directory,
      XDDQ_RUNTIME_ROOT: path.join(directory, 'runtime'),
      XDDQ_SCRIPTS_ROOT: path.join(root, 'runtime', 'scripts'),
      XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'),
      XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
      XDDQ_HISTORY_DB: path.join(directory, 'history.sqlite3'),
      XDDQ_REGION_MERGE_STATE_FILE: path.join(directory, 'merge-state.json'),
      WENDINGTAI_AUTH_DB: path.join(directory, 'auth.sqlite3'),
      WENDINGTAI_ADMIN_SEED: path.join(directory, 'no-real-admin-seed.json'),
      WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin',
      WENDINGTAI_ADMIN_PASSWORD: password,
      WENDINGTAI_AUDIT_ROOT: path.join(directory, 'logs'),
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
      reject(new Error(`fixture start timeout: ${stderr}`))
    }, 20_000)
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('exit', () => { clearTimeout(timer); reject(new Error(`fixture exited: ${stderr}`)) })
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
    const message = await login.text()
    await stop(child)
    throw new Error(`fixture login status ${login.status}: ${message}`)
  }
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || ''
  const request = (route: string) => fetch(`${base}${route}`, {
    headers: { Cookie: cookie },
    signal: AbortSignal.timeout(20_000),
  })
  return { child, request, base }
}

async function removeFixtureRoot(directory: string) {
  const target = path.resolve(directory)
  const tempRoot = path.resolve(os.tmpdir())
  if (path.dirname(target) !== tempRoot || !path.basename(target).startsWith(fixturePrefix)) {
    throw new Error(`refusing to remove non-fixture path: ${target}`)
  }
  await rm(target, { recursive: true, force: true })
}

it('filters rankings before limit while preserving guest top 10 and returning the mountain directory', async () => {
  const directory = path.resolve(await mkdtemp(path.join(os.tmpdir(), fixturePrefix)))
  let child: ChildProcess | undefined
  try {
    const outputRoot = path.join(directory, 'runtime', 'outputs')
    const sourceRegion = { id: 900, name: '归隐9-飞羽20', bid: 3120129, eid: 3120160 }
    const outOfRangeGuilds: FixtureGuild[] = Array.from({ length: 10 }, (_, index) => {
      const suffix = String(index + 1).padStart(4, '0')
      return {
        regionId: 900,
        unionId: `3120137${suffix}`,
        name: `fixture范围外妖盟${index + 1}`,
        serverId: 3120137,
        totalPower: String(1_000_000 - index * 10_000),
        memberCount: index === 0 ? 100 : 41,
      }
    })
    const inRangeGuild: FixtureGuild = {
      regionId: 1561,
      unionId: '31201419942',
      name: 'fixture范围内妖盟',
      serverId: 3120141,
      totalPower: '1',
      memberCount: 42,
    }
    const guilds = [...outOfRangeGuilds, inRangeGuild]
    const mountains = [
      ...Array.from({ length: 6 }, (_, index) => ({
        sid: 1001 + index,
        name: `fixture山${index + 1}`,
        bid: 3120001 + index * 20,
        eid: 3120020 + index * 20,
      })),
      { sid: 1007, name: '归隐山', bid: 3120121, eid: 3120140 },
      { sid: 1008, name: '飞羽山', bid: 3120141, eid: 3120160 },
    ]
    const upgradedSingle = {
      id: 1558,
      label: '归隐山18服',
      size: 1,
      bandLabel: '不合区',
      min_sid: 1007,
      max_sid: 1007,
      alliances: [{ union_id: outOfRangeGuilds[0].unionId }],
    }
    const confirmedSingle = {
      id: 1561,
      label: '飞羽山1服',
      size: 1,
      bandLabel: '不合区',
      min_sid: 1008,
      max_sid: 1008,
      alliances: [{ union_id: inRangeGuild.unionId }],
    }

    await putJson(path.join(directory, 'regions.json'), [
      sourceRegion,
      { ...upgradedSingle, name: upgradedSingle.label },
      { ...confirmedSingle, name: confirmedSingle.label },
    ])
    await putJson(path.join(directory, 'mountains.json'), { mountains })
    await putJson(path.join(outputRoot, 'reference_union_index', 'reference_union_index_latest.json'), {
      capturedAt: observedAt,
      mountains,
      regions: [upgradedSingle, confirmedSingle],
      unions: [],
    })
    await putJson(path.join(outputRoot, 'full_union_pool', 'full_union_data_latest.json'), {
      completedAt: observedAt,
      results: guilds.map((guild) => ({
        status: 'success',
        union_id: guild.unionId,
        server_id: guild.serverId,
        source_region_id: guild.regionId,
        alliance_name: guild.name,
        total_power_raw: guild.totalPower,
        member_count: guild.memberCount,
        queried_at: observedAt,
      })),
    })
    createHistoryFixture(path.join(directory, 'history.sqlite3'), guilds)

    const compiled = path.join(directory, 'application.mjs')
    await build({
      entryPoints: [path.join(root, 'server', 'application.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile: compiled,
      logLevel: 'silent',
    })
    await build({
      entryPoints: [path.join(root, 'server', 'crossProjectionWorker.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile: path.join(directory, 'crossProjectionWorker.mjs'),
      logLevel: 'silent',
    })
    await build({
      entryPoints: [path.join(root, 'server', 'crossProjectionStoreWorker.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile: path.join(directory, 'crossProjectionStoreWorker.mjs'),
      logLevel: 'silent',
    })
    await writeFile(path.join(directory, 'bootstrap.mjs'), `
      import { createServer } from 'node:http';
      import { createWendingtaiApplication } from ${JSON.stringify(pathToFileURL(compiled).href)};
      const app = createWendingtaiApplication();
      const server = createServer((req, res) => app.handler(req, res));
      server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ port: server.address().port })));
      process.stdin.once('data', () => {
        server.closeAllConnections();
        server.close(() => { app.close(); process.exit(0); });
      });
    `, 'utf8')

    const password = `Fixture${randomBytes(12).toString('hex')}`
    const running = await start(directory, password)
    child = running.child

    const adminRange = await running.request('/local-data/rankings?board=leader_power&min_sid=1008')
    expect(adminRange.status).toBe(200)
    const filtered = await adminRange.json() as RankingResponse
    expect(filtered.mountains).toMatchObject({ minSid: 1001, maxSid: 1008 })
    expect(filtered.mountains?.names[1006]).toBe('归隐山')
    expect(filtered.mountains?.names[1007]).toBe('飞羽山')
    expect(filtered.selectedMountainRange).toEqual({ minSid: 1008, maxSid: 1008 })
    expect(filtered.limit).toBe(100)
    expect(filtered.rows).toEqual([
      expect.objectContaining({ unionId: inRangeGuild.unionId, playerName: '范围内低排名成员' }),
    ])

    const adminGlobal = await running.request('/local-data/rankings?board=leader_power')
    expect(adminGlobal.status).toBe(200)
    const globalMemberRows = await adminGlobal.json() as RankingResponse
    expect(globalMemberRows.rows).toHaveLength(100)
    expect(globalMemberRows.rows.some((row) => row.playerName === '范围内低排名成员')).toBe(false)

    const emptyMountain = await running.request(
      '/local-data/rankings?board=leader_power&min_sid=1001&max_sid=1001',
    )
    expect(emptyMountain.status).toBe(200)
    const emptyRange = await emptyMountain.json() as RankingResponse
    expect(emptyRange.selectedMountainRange).toEqual({ minSid: 1001, maxSid: 1001 })
    expect(emptyRange.rows).toEqual([])

    const guestGlobalResponse = await fetch(`${running.base}/local-data/rankings?board=alliance_power`)
    expect(guestGlobalResponse.status).toBe(200)
    const guestGlobal = await guestGlobalResponse.json() as RankingResponse
    const guestRangeResponse = await fetch(
      `${running.base}/local-data/rankings?board=alliance_power&min_sid=1008&max_sid=1008`,
    )
    expect(guestRangeResponse.status).toBe(200)
    const guestRange = await guestRangeResponse.json() as RankingResponse
    expect(guestGlobal).toMatchObject({ limited: true, limit: 10 })
    expect(guestGlobal.rows).toHaveLength(10)
    expect(guestRange).toMatchObject({ limited: true, limit: 10 })
    expect(guestRange.selectedMountainRange).toBeUndefined()
    expect(guestRange.rows.map((row) => row.unionId)).toEqual(guestGlobal.rows.map((row) => row.unionId))
    expect(guestRange.rows.some((row) => row.unionId === inRangeGuild.unionId)).toBe(false)

    const fullStatus = await fetch(`${running.base}/local-data/status`)
    expect(fullStatus.status).toBe(200)
    const { catalog } = await fullStatus.json() as { catalog: { allianceCount: number } }
    expect(catalog.allianceCount).toBeGreaterThan(0)
    const previewPath = '/rankings?board=alliance_power&preview=1'
    for (const prefix of ['/local-data', '/api/mini/data']) {
      const [summary, preview] = await Promise.all([
        fetch(running.base + prefix + '/status?home=1'),
        fetch(running.base + prefix + previewPath),
      ])
      expect(summary.status).toBe(200)
      expect(await summary.json()).toEqual({ catalog })
      expect(preview.status).toBe(200)
      expect(preview.headers.get('x-wendingtai-points')).toBeNull()
      const data = await preview.json() as RankingResponse
      expect(data).toMatchObject({ limit: 10, limited: true, allianceTags: [] })
      expect(data.mountains).toBeUndefined()
      expect(data.rows).toEqual(guestGlobal.rows)
    }
    const adminPreview = await running.request('/local-data' + previewPath)
    expect(await adminPreview.json()).toMatchObject({ rows: guestGlobal.rows, limited: true, limit: 10 })
    const adminFull = await running.request('/local-data/rankings?board=alliance_power')
    expect((await adminFull.json() as RankingResponse).rows).toHaveLength(guilds.length)

    // A policy change must immediately invalidate a warm top ten. The
    // excluded guild may be registered under a different, merged region.
    const policy = new DatabaseSync(path.join(directory, 'auth.sqlite3'))
    try {
      policy.prepare(`insert into site_managed_alliances (union_id, region_id, status, created_at, updated_at)
        values (?, ?, 'excluded', ?, ?)`).run(outOfRangeGuilds[0].unionId, 1558, observedAt, observedAt)
    } finally { policy.close() }
    const refreshed = await fetch(running.base + '/api/mini/data' + previewPath)
    expect((await refreshed.json() as RankingResponse).rows.map(row => row.unionId))
      .toEqual(guilds.slice(1).map(guild => guild.unionId))

    const restrictedBoard = await fetch(
      `${running.base}/local-data/rankings?board=leader_power&min_sid=1008&max_sid=1008`,
    )
    expect(restrictedBoard.status).toBe(403)
    expect(await restrictedBoard.json()).toMatchObject({ error: 'membership_required' })
  } finally {
    if (child) await stop(child)
    await removeFixtureRoot(directory)
  }
}, 60_000)
