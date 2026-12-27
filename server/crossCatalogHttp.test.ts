import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { applyLocalSearchChunk, readLocalSearchProgress } from '../src/localData/searchProgress.ts'
import type { LocalSearchResponse, OwnGuildTrendResponse } from '../src/localData/types.ts'
import type { GuildSupremeLinesData } from '../shared/supremeLines.ts'
import { isMemberPublicId } from './memberPublicId.ts'
import { loadSupremeInferredCatalog } from './supremeInferredCatalog.ts'
import { createSupremeDailyStore } from './supremeDailyStore.ts'
import { selectSupremeScope, unavailableSupremeLines } from './supremeLinesService.ts'
import { supremeShanghaiDay } from './supremeDailyLinesService.ts'

// Every database, output and login identity below is a generated fixture.
// The child cannot read the checkout's runtime or start external collectors.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const observedAt = '2026-10-01T00:00:00.000Z'
const guilds = [
  { regionId: 900, unionId: '31201379940', name: 'fixture豪门A', first: 3120137, last: 3120140 },
  { regionId: 900, unionId: '31201389941', name: 'fixture同区C', first: 3120137, last: 3120140 },
  { regionId: 1561, unionId: '31201419942', name: 'fixture另区B', first: 3120141, last: 3120144 },
  { regionId: 1558, unionId: '31201381234', name: 'fixture单服升级D', first: 3120138, last: 3120138 },
]
interface Card {
  nextRegionId?: number
  id: number; label: string; size: number; bandLabel: string
  minSid: number | null; maxSid: number | null
  alliances: Array<{ unionId: string; sourceRegionId: number; allianceTag: { name: string; color: string } | null }>
}
interface CrossResponse {
  rows: Card[]
  mergeRegions: Array<{ size: number | null; minSid: number | null; maxSid: number | null }>
  projection: { builtAt: string; refreshing: boolean; refreshFailed: boolean; persisted: boolean }
}
interface Detail {
  guild: { region_id: number; region_name: string }
  joined: Array<{ id: string; role_name: string; joined_power: string; joined_at: string; current_member: boolean | null }>
  access: { premium: boolean }
  members: Array<{
    id: string; role_name: string; parry: string | null; reduce_parry: string | null
    breaking_armor: string | null; reduce_breaking_armor: string | null
  }>
}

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

async function start(directory: string, password: string) {
  const child = spawn(process.execPath, [path.join(directory, 'bootstrap.mjs')], {
    windowsHide: true,
    // Do not let a developer's real runtime overrides leak into a fixture.
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => (
        !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_')
      ))),
      NODE_ENV: 'test', WENDINGTAI_PROJECT_ROOT: directory,
      XDDQ_RUNTIME_ROOT: path.join(directory, 'runtime'),
      XDDQ_SCRIPTS_ROOT: path.join(root, 'runtime', 'scripts'),
      XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'),
      XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
      XDDQ_HISTORY_DB: path.join(directory, 'history.sqlite3'),
      XDDQ_REGION_MERGE_STATE_FILE: path.join(directory, 'merge-state.json'),
      XDDQ_SUPREME_LINES_MODE: 'daily',
      WENDINGTAI_AUTH_DB: path.join(directory, 'auth.sqlite3'),
      WENDINGTAI_ADMIN_SEED: path.join(directory, 'no-real-admin-seed.json'),
      WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin', WENDINGTAI_ADMIN_PASSWORD: password,
      WENDINGTAI_AUDIT_ROOT: path.join(directory, 'logs'), XDDQ_PYTHON: python,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error(`fixture start timeout: ${stderr}`)) }, 15000)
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
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ username: 'fixtureadmin', password }),
  })
  if (login.status !== 200) {
    const message = await login.text()
    await stop(child)
    throw new Error(`fixture login status ${login.status}: ${message}`)
  }
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || ''
  const request = (route: string, method = 'GET') => fetch(`${base}${route}`, {
    method, headers: { Cookie: cookie, ...(method === 'POST' ? { Origin: base } : {}) },
    signal: AbortSignal.timeout(20000),
  })
  return { child, request, base }
}

it('serves standard groups consistently through cross cards, registration, details, search, exports and restart', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-catalog-http-'))
  let child: ChildProcess | undefined
  try {
    const outputRoot = path.join(directory, 'runtime', 'outputs')
    const source = { id: 900, name: '归隐9-飞羽20', bid: 3120129, eid: 3120160 }
    const upgradedSingle = { id: 1558, label: '归隐山18服', size: 1, bandLabel: '不合区', min_sid: 1007, max_sid: 1007, alliances: [{ union_id: guilds[3].unionId }] }
    const confirmedSingle = { id: 1561, label: '飞羽山1服', size: 1, bandLabel: '不合区', min_sid: 1008, max_sid: 1008, alliances: [{ union_id: guilds[2].unionId }] }
    const display = { id: 2252, label: '飞羽山11服', size: 1, bandLabel: '不合区', min_sid: 1008, max_sid: 1008 }
    const existing = {
      id: 700, name: 'fixture既有32跨服', bid: 3120097, eid: 3120128,
      size: 32, band_label: '32合区', sort_order: 700, min_sid: 1005, max_sid: 1007,
    }
    const existingGuild = {
      unionId: '31200971234', name: 'fixture普通32合',
      servers: [3120097, 3120100, 3120106, 3120110, 3120116],
    }
    const mountains = [
      ...Array.from({ length: 6 }, (_, index) => ({
        sid: 1001 + index, name: `fixture山${index + 1}`,
        bid: 3120001 + index * 20, eid: 3120020 + index * 20,
      })),
      { sid: 1007, name: '归隐山', bid: 3120121, eid: 3120140 },
      { sid: 1008, name: '飞羽山', bid: 3120141, eid: 3120160 },
    ]
    await putJson(path.join(directory, 'regions.json'), [existing, source, {
      id: 2252, name: '飞羽山11服', bid: 3120151, eid: 3120151, size: 1,
    }, { ...upgradedSingle, name: upgradedSingle.label }])
    await putJson(path.join(directory, 'mountains.json'), { mountains })
    await putJson(path.join(outputRoot, 'reference_union_index', 'reference_union_index_latest.json'), {
      capturedAt: observedAt, mountains, regions: [{
        ...existing, label: existing.name, bandLabel: '32合区',
      }, upgradedSingle, confirmedSingle, display], unions: [],
    })
    const artifact = path.join(outputRoot, 'full_union_pool', 'full_union_data_latest.json')
    await putJson(artifact, {
      completedAt: observedAt,
      results: [...guilds.map((guild) => ({
        status: 'success', union_id: guild.unionId, server_id: Number(guild.unionId.slice(0, 7)),
        source_region_id: guild.regionId, alliance_name: guild.name, total_power_raw: '100000000',
        member_count: 4, queried_at: observedAt,
      })), {
        status: 'success', union_id: existingGuild.unionId, server_id: 3120097,
        source_region_id: existing.id, alliance_name: existingGuild.name,
        total_power_raw: '100000000', member_count: 5, queried_at: observedAt,
      }],
    })
    const database = path.join(directory, 'history.sqlite3')
    execFileSync(python, [path.join(root, 'runtime', 'scripts', 'history_db.py'), '--db-path', database,
      'import-full-union-pool', '--artifact', artifact], { windowsHide: true })
    const db = new DatabaseSync(database)
    try {
      const insert = db.prepare(`insert into member_union_status
        (region_id,union_id,player_id,server_id,player_name,union_name,last_power,first_seen_at,last_seen_at)
        values (?,?,?,?,?,?,'1000000',?,?)`)
      for (const guild of guilds) {
        for (let server = guild.first; server <= guild.last; server++) {
          insert.run(guild.regionId, guild.unionId, `${server}${guild.unionId.slice(-4)}`, server,
            `fixture角色${server}`, guild.name, observedAt, observedAt)
          db.prepare(`insert into member_daily_history
            (player_id,recorded_day,recorded_at,region_id,union_id,server_id,player_name,union_name,fight_power)
            values (?,?,?,?,?,?,?,?,?)`).run(`${server}${guild.unionId.slice(-4)}`, observedAt.slice(0, 10),
              observedAt.replace('T', ' ').replace('.000Z', ''),
              guild.regionId, guild.unionId, server, `fixture角色${server}`, guild.name, '1000000')
        }
      }
      const otherGuild = guilds[1]
      const otherPlayerId = `${otherGuild.first}${otherGuild.unionId.slice(-4)}`
      db.prepare(`update member_daily_history set strong_heal='1000',weak_heal='2000'
        where player_id=? and recorded_day='2026-10-01'`).run(otherPlayerId)
      db.prepare(`insert into member_daily_history
        (player_id,recorded_day,recorded_at,region_id,union_id,server_id,player_name,union_name,
         fight_power,strong_heal,weak_heal)
        values (?,'2026-10-02','2026-10-02 00:00:00',?,?,?,?,?,'2000000','1350','2250')`)
        .run(otherPlayerId, otherGuild.regionId, otherGuild.unionId, otherGuild.first,
          `fixture角色${otherGuild.first}`, otherGuild.name)
      // A pre-transfer observation lives under another guild and source
      // region, before daily history began. The current opaque member URL
      // must still return it without changing membership or rating identity.
      db.prepare(`insert into member_attr_history
        (region_id,union_id,player_id,server_id,player_name,fight_power,damage_buff,
         damage_reduction,ok,recorded_at,source_path)
        values (901,'fixture-old-guild',?,?,?,'123456','100','0',1,?,?)`).run(
        `${guilds[0].first}${guilds[0].unionId.slice(-4)}`, guilds[0].first,
        `fixture角色${guilds[0].first}`, '2026-09-30 10:00:00', 'fixture-pre-transfer.json',
      )
      const insertExisting = db.prepare(`insert into member_union_status
        (region_id,union_id,player_id,server_id,player_name,union_name,last_power,first_seen_at,last_seen_at)
        values (700,?,?,?,?,?,'1000000',?,?)`)
      for (const server of existingGuild.servers) {
        insertExisting.run(existingGuild.unionId, `${server}1234`, server,
          `fixture普通角色${server}`, existingGuild.name, observedAt, observedAt)
      }
      // Dates are relative to the query clock; never depend on the real database.
      const joinedAt = new Date(Date.now() - 86400000).toISOString().slice(0, 19).replace('T', ' ')
      const event = db.prepare(`insert into member_union_events
        (region_id,union_id,player_id,event_type,event_at,player_name,last_power,realm_id)
        values (900,?,?,'joined',?,?,?,100)`)
      event.run(guilds[0].unionId, `${guilds[0].first}${guilds[0].unionId.slice(-4)}`,
        joinedAt, 'fixture新入盟', '1234567890123')
      event.run(guilds[0].unionId, '900719925474099312345', joinedAt, 'fixture状态待确认', '100')
    } finally { db.close() }
    // Replay a synthetic 109 wire response through the real decoder, collector
    // and SQLite importer. Never use a real game session or private runtime.
    execFileSync(python, ['-X', 'utf8', '-c', `
import json, sys
sys.path.insert(0, sys.argv[1])
import direct_member_attrs_ws as attrs
import collect_full_member_pool as collector
import history_db
guild = json.loads(sys.argv[3])
rows = []
for server in range(guild['first'], guild['last'] + 1):
    values = {21: '10000', 22: '9000', 25: '8000', 26: '7000', 27: '6000', 28: '5000'}
    if server == guild['first']:
        values.update({35: '0', 36: '1234', 37: '900719925474099312345', 38: '12.50'})
    detail = b''.join(attrs.base.enc_msg(2, attrs.base.enc_int(1, tp) + attrs.base.enc_str(2, raw))
                      for tp, raw in values.items())
    wire = attrs.base.enc_int(1, 0) + attrs.base.enc_msg(2, detail)
    response = attrs.decode_get_player_detail_resp(wire)
    member = {'region_id': guild['regionId'], 'union_id': guild['unionId'],
              'player_id': str(server) + guild['unionId'][-4:], 'server_id': server,
              'player_name': 'fixture角色' + str(server), 'union_name': guild['name'],
              'fight_power': '1000000', 'realm_id': 100}
    assert collector.apply_attribute_response(member, response, '')
    rows.append(member)
history_db.import_full_member_rows(rows, recorded_at=sys.argv[4], db_path=sys.argv[2])
`, path.join(root, 'runtime', 'scripts'), database, JSON.stringify(guilds[0]), observedAt],
    { windowsHide: true })
    const compiled = path.join(directory, 'application.mjs')
    await build({ entryPoints: [path.join(root, 'server', 'application.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22', outfile: compiled, logLevel: 'silent' })
    await build({ entryPoints: [path.join(root, 'server', 'crossProjectionWorker.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22',
      outfile: path.join(directory, 'crossProjectionWorker.mjs'), logLevel: 'silent' })
    await build({ entryPoints: [path.join(root, 'server', 'crossProjectionStoreWorker.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22',
      outfile: path.join(directory, 'crossProjectionStoreWorker.mjs'), logLevel: 'silent' })
    const job = path.join(directory, 'supremeDailyJob.real.mjs')
    const workerGate = path.join(directory, 'release-supreme-worker')
    const launches = path.join(directory, 'supreme-worker-launches')
    await build({ entryPoints: [path.join(root, 'server', 'supremeDailyJob.ts')], bundle: true,
      platform: 'node', format: 'esm', target: 'node22', outfile: job, logLevel: 'silent' })
    // Gate only worker startup; exercise the real CLI, Python model and store.
    await writeFile(path.join(directory, 'supremeDailyJob.mjs'), `
      import { appendFileSync, existsSync } from 'node:fs';
      import { setTimeout } from 'node:timers/promises';
      appendFileSync(${JSON.stringify(launches)}, 'started\\n');
      const deadline=Date.now()+10000;
      while(!existsSync(${JSON.stringify(workerGate)})) {
        if(Date.now()>deadline) process.exit(1);
        await setTimeout(20);
      }
      await import(${JSON.stringify(pathToFileURL(job).href)});
    `, 'utf8')
    await writeFile(path.join(directory, 'bootstrap.mjs'), `
      import { createServer } from 'node:http';
      import { createWendingtaiApplication } from ${JSON.stringify(pathToFileURL(compiled).href)};
      const app=createWendingtaiApplication();
      const server=createServer((req,res)=>app.handler(req,res));
      server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:server.address().port})));
      process.stdin.once('data',()=>{server.closeAllConnections();server.close(()=>{app.close();process.exit(0)})});
    `, 'utf8')
    const password = `Fixture${randomBytes(12).toString('hex')}`
    let running = await start(directory, password)
    child = running.child
    const json = async <T>(route: string): Promise<T> => {
      const response = await running.request(route)
      const result = await response.json()
      expect(response.status, `${route}: ${JSON.stringify(result)}`).toBe(200)
      return result as T
    }
    const initial = await json<CrossResponse>('/local-data/cross/regions?all=1')
    const cards = initial.rows
    expect(initial.mergeRegions).toEqual(expect.arrayContaining([
      { size: 32, minSid: 1005, maxSid: 1007 },
      { size: 4, minSid: 1007, maxSid: 1007 },
      { size: 4, minSid: 1008, maxSid: 1008 },
      { size: 1, minSid: 1008, maxSid: 1008 },
    ]))
    expect(initial.mergeRegions.some((metadata) => !cards.some((card) => (
      card.size === metadata.size
      && card.minSid === metadata.minSid
      && card.maxSid === metadata.maxSid
    )))).toBe(true)
    expect(initial.mergeRegions.every((metadata) => (
      Object.keys(metadata).sort().join(',') === 'maxSid,minSid,size'
    ))).toBe(true)
    expect(Number.isFinite(Date.parse(initial.projection.builtAt))).toBe(true)
    expect(initial.projection).toMatchObject({ refreshing: false, refreshFailed: false, persisted: true })
    expect(Object.keys(initial.projection).sort()).toEqual(['builtAt', 'persisted', 'refreshFailed', 'refreshing'])
    const hot = await json<CrossResponse>('/local-data/cross/regions?all=1')
    expect(hot.rows).toEqual(cards)
    expect(hot.projection.builtAt).toBe(initial.projection.builtAt)
    const anonymous = await fetch(`${running.base}/local-data/cross/regions?all=1`)
    expect(anonymous.status).toBe(401)
    await anonymous.arrayBuffer()
    const supremeEndpoint = `/local-data/guild/supreme-lines?regionId=${existing.id}&unionId=${existingGuild.unionId}`
    const trendsEndpoint = '/local-data/guild/trends'
    const trendRange = 'startDate=2026-10-02&endDate=2026-10-02'
    const otherTrendTarget = `regionId=900&unionId=${guilds[1].unionId}`
    const otherAttributeTrend = `${trendsEndpoint}?${otherTrendTarget}&view=bonus&${trendRange}`
    const otherPowerTrend = `${trendsEndpoint}?${otherTrendTarget}&view=power&${trendRange}`
    const adminTrend = await json<OwnGuildTrendResponse>(otherPowerTrend)
    expect(adminTrend.power.rows).toEqual(expect.arrayContaining([expect.objectContaining({ maxPower: '2000000' })]))
    const recalcEndpoint = '/local-admin/supreme-daily/recalculate'
    const anonymousSupreme = await fetch(`${running.base}${supremeEndpoint}`)
    expect(anonymousSupreme.status).toBe(401)
    await anonymousSupreme.arrayBuffer()
    const anonymousRecalc = await fetch(`${running.base}${recalcEndpoint}`, {
      method: 'POST', headers: { Origin: running.base },
    })
    expect(anonymousRecalc.status).toBe(401)
    await anonymousRecalc.arrayBuffer()
    // A cached base projection must not freeze mutable admin policy. All
    // SQL below changes only the isolated fixture auth database.
    const policy = new DatabaseSync(path.join(directory, 'auth.sqlite3'))
    try {
      policy.prepare(`insert into site_alliance_tags
        (region_id,union_id,alliance_name,tag_name,tag_color,updated_at)
        values (900,?,?,?,'#abcdef',?)`).run(guilds[0].unionId, guilds[0].name, 'fixture标签', observedAt)
      const tagged = await json<CrossResponse>('/local-data/cross/regions?all=1')
      expect(tagged.projection.builtAt).toBe(initial.projection.builtAt)
      expect(tagged.rows.flatMap((card) => card.alliances).find((guild) => guild.unionId === guilds[0].unionId)?.allianceTag)
        .toEqual({ name: 'fixture标签', color: '#abcdef' })
      policy.prepare(`insert into site_managed_alliances
        (union_id,region_id,alliance_name,status,created_at,updated_at)
        values (?,900,?,'excluded',?,?)`).run(guilds[0].unionId, guilds[0].name, observedAt, observedAt)
      const excluded = await json<CrossResponse>('/local-data/cross/regions?all=1')
      expect(excluded.projection.builtAt).toBe(initial.projection.builtAt)
      expect(excluded.rows.flatMap((card) => card.alliances).some((guild) => guild.unionId === guilds[0].unionId)).toBe(false)
      policy.prepare('delete from site_alliance_tags').run()
      policy.prepare('delete from site_managed_alliances').run()
      expect((await json<CrossResponse>('/local-data/cross/regions?all=1')).rows).toEqual(cards)
      policy.prepare("update site_users set base_role='user' where username='fixtureadmin'").run()
      const blocked = await running.request('/local-data/cross/regions?all=1')
      expect(blocked.status).toBe(403)
      await blocked.arrayBuffer()
      const blockedSupreme = await running.request(supremeEndpoint)
      expect(blockedSupreme.status).toBe(403)
      expect(await blockedSupreme.json()).toMatchObject({ error: 'membership_required' })
      for (const route of [otherAttributeTrend, otherPowerTrend]) {
        const blockedTrend = await running.request(route)
        expect(blockedTrend.status).toBe(403)
        expect(await blockedTrend.json()).toMatchObject({ error: 'membership_required' })
      }
      const blockedRecalc = await running.request(recalcEndpoint, 'POST')
      expect(blockedRecalc.status).toBe(403)
      expect(await blockedRecalc.json()).toMatchObject({ error: 'admin_required' })
      const restrictedDetail = await json<Detail>(`/local-data/cross/900/union/${guilds[0].unionId}`)
      expect(restrictedDetail.access.premium).toBe(false)
      expect(restrictedDetail.joined).toEqual([])
      expect(JSON.stringify(restrictedDetail)).not.toContain('fixture新入盟')
    } finally {
      policy.prepare("update site_users set base_role='admin' where username='fixtureadmin'").run()
      policy.close()
    }
    const ordinaryCards = cards.filter((card) => card.alliances.some((guild) => guild.unionId === existingGuild.unionId))
    expect(ordinaryCards).toHaveLength(1)
    expect(ordinaryCards[0]).toMatchObject({ id: existing.id, size: 32, bandLabel: '32合区', label: existing.name })
    const ordinaryRegistration = await json<{ rows: Array<{ unionId: string }> }>(`/api/registration/regions/${existing.id}/alliances`)
    expect(ordinaryRegistration.rows.map((row) => row.unionId)).toEqual([existingGuild.unionId])
    const ordinaryDetail = await json<Detail>(`/local-data/cross/${existing.id}/union/${existingGuild.unionId}`)
    expect(ordinaryDetail.guild).toMatchObject({ region_id: existing.id, region_name: existing.name })
    expect(ordinaryDetail.members).toHaveLength(5)
    const supreme = await json<GuildSupremeLinesData>(supremeEndpoint)
    expect(supreme.scope).toMatchObject({ id: existing.id, mergeSize: 32 })
    expect(supreme.today).toMatchObject({ targetDate: supreme.asOfDay, power: null })
    expect(supreme.nextMonth).toMatchObject({ targetDate: expect.stringMatching(/^\d{4}-\d{2}-01$/), power: null })
    const dailyFile = path.join(directory, 'runtime', 'data', 'supreme_daily.sqlite3')
    const tierFile = path.join(directory, 'runtime', 'data', 'supreme_inferred_tier_state.json')
    const modelCache = path.join(directory, 'runtime', 'cache', 'supreme_segment_model')
    expect(existsSync(dailyFile)).toBe(false)
    expect(existsSync(tierFile)).toBe(false)
    expect(existsSync(modelCache)).toBe(false)
    expect(await json(recalcEndpoint)).toEqual({
      enabled: true, day: supreme.asOfDay, status: 'idle', startedAt: null, finishedAt: null,
    })
    expect(existsSync(dailyFile)).toBe(false)
    expect(existsSync(launches)).toBe(false)
    // A background publication uses the same physical catalogue as the HTTP
    // reader. The request must consume this exact frozen DTO, even though this
    // fixture has no usable current-month model observations.
    const inferredCatalog = await loadSupremeInferredCatalog({
      regions: path.join(directory, 'regions.json'), mountains: path.join(directory, 'mountains.json'),
      reference: path.join(outputRoot, 'reference_union_index', 'reference_union_index_latest.json'),
      state: path.join(directory, 'merge-state.json'),
    })
    const inferredRegion = inferredCatalog.regions.find(region => region.id === existing.id)!
    const inferredScope = selectSupremeScope(inferredRegion)!
    const dailyScope = { ...inferredScope, sequenceKey: inferredRegion.sequenceKey! }
    const generatedAt = new Date()
    const fixedSupreme: GuildSupremeLinesData = {
      ...supreme, latestPowerAt: generatedAt.toISOString(), anchorAt: observedAt, anchorKind: 'monthly',
      sampleCount: 5, supremeCount: 1, growthSampleCount: 4,
      today: { ...supreme.today, status: 'estimated', power: '1234567890123', message: 'fixture daily fixed' },
      nextMonth: { ...supreme.nextMonth, status: 'estimated', power: '1350000000000', message: 'fixture daily fixed' },
    }
    const dailyStore = createSupremeDailyStore({ file: dailyFile })
    const yesterdayAt = new Date(generatedAt.getTime() - 86400_000)
    const yesterdayBase = unavailableSupremeLines(yesterdayAt, dailyScope, 'fixture yesterday')
    const yesterdaySupreme: GuildSupremeLinesData = {
      ...fixedSupreme, asOfDay: yesterdayBase.asOfDay, latestPowerAt: yesterdayAt.toISOString(),
      today: { ...fixedSupreme.today, targetDate: yesterdayBase.today.targetDate, power: '1122334455667' },
      nextMonth: { ...fixedSupreme.nextMonth, targetDate: yesterdayBase.nextMonth.targetDate },
    }
    const previousClaim = dailyStore.claim(yesterdayBase.asOfDay, yesterdayAt)
    if (previousClaim.status !== 'claimed') throw new Error('fixture yesterday claim failed')
    expect(dailyStore.publish(yesterdayBase.asOfDay, previousClaim.token, yesterdayAt,
      [{ scope: dailyScope, payload: yesterdaySupreme }])).toBe(true)
    const yesterdayBytes = await readFile(dailyFile)
    const fallback = { ...yesterdaySupreme, dailyFallback: { requestedDay: supreme.asOfDay } }
    expect(await json<GuildSupremeLinesData>(supremeEndpoint)).toEqual(fallback)
    expect(await readFile(dailyFile)).toEqual(yesterdayBytes)
    const claim = dailyStore.claim(supreme.asOfDay, generatedAt)
    if (claim.status !== 'claimed') throw new Error('fixture daily claim failed')
    expect(await json<GuildSupremeLinesData>(supremeEndpoint)).toEqual(fallback)
    expect(dailyStore.publish(supreme.asOfDay, claim.token, generatedAt,
      [{ scope: dailyScope, payload: fixedSupreme }])).toBe(true)
    const frozenBytes = await readFile(dailyFile)
    expect(await json<GuildSupremeLinesData>(supremeEndpoint)).toEqual(fixedSupreme)
    expect(await json<GuildSupremeLinesData>(supremeEndpoint)).toEqual(fixedSupreme)
    expect(await readFile(dailyFile)).toEqual(frozenBytes)
    expect(existsSync(tierFile)).toBe(false)
    expect(existsSync(modelCache)).toBe(false)
    const invalidSupreme = await running.request(`${supremeEndpoint}&asOf=2026-11-04`)
    expect(invalidSupreme.status).toBe(400)
    await invalidSupreme.arrayBuffer()
    const groupA = cards.find((card) => card.alliances.some((guild) => guild.unionId === guilds[0].unionId))!
    const groupB = cards.find((card) => card.alliances.some((guild) => guild.unionId === guilds[2].unionId))!
    expect(groupA).toMatchObject({ size: 4, bandLabel: '4合区', label: '归隐山17服-归隐山20服' })
    expect(groupB).toMatchObject({ size: 4, bandLabel: '4合区', label: '飞羽山1服-飞羽山4服' })
    expect(groupA.id).not.toBe(groupB.id)
    // The same 8-server window as the next-tier export, in both directions.
    expect(groupA.nextRegionId).toBe(groupB.id)
    expect(groupB.nextRegionId).toBe(groupA.id)
    expect(groupA.alliances.map((guild) => guild.unionId).sort()).toEqual(guilds.filter((guild) => guild.first <= 3120140).map((guild) => guild.unionId).sort())
    expect(groupA.alliances.find((guild) => guild.unionId === guilds[3].unionId)?.sourceRegionId).toBe(1558)
    expect(cards.filter(card=>card.alliances.some(guild=>guild.unionId===guilds[3].unionId))).toHaveLength(1)
    const upgradedDetail = await json<Detail>(`/local-data/cross/1558/union/${guilds[3].unionId}`)
    expect(upgradedDetail.guild.region_name).toBe(groupA.label)
    expect(upgradedDetail.members).toHaveLength(1)
    expect(cards.filter((card) => card.alliances.some((guild) => guild.sourceRegionId === 900))).toHaveLength(1)
    const registration = await json<{ rows: Array<{ unionId: string }> }>(`/api/registration/regions/${groupA.id}/alliances`)
    expect(registration.rows.map((row: { unionId: string }) => row.unionId).sort())
      .toEqual(guilds.filter((guild) => guild.first <= 3120140).map((guild) => guild.unionId).sort())
    const detail = await json<Detail>(`/local-data/cross/900/union/${guilds[0].unionId}`)
    expect(detail.guild).toMatchObject({ region_id: 900, region_name: groupA.label })
    expect(detail.members).toHaveLength(4)
    expect(detail.joined).toHaveLength(2)
    expect(detail.joined[0]).toMatchObject({ role_name: 'fixture新入盟', joined_power: '1234567890123', current_member: true })
    expect(detail.joined[1]).toMatchObject({ role_name: 'fixture状态待确认', current_member: null })
    expect(detail.joined.every(member => isMemberPublicId(member.id))).toBe(true)
    expect(detail.joined[0].id).toBe(detail.members.find(member => member.role_name === `fixture角色${guilds[0].first}`)!.id)
    expect(JSON.stringify(detail.joined)).not.toContain('900719925474099312345')
    const combatMember = detail.members.find(member => member.role_name === `fixture角色${guilds[0].first}`)!
    expect(combatMember).toMatchObject({
      parry: '0', reduce_parry: '1234', breaking_armor: '900719925474099312345', reduce_breaking_armor: '12.50',
    })
    const missingCombatMember = detail.members.find(member => member.role_name === `fixture角色${guilds[0].first + 1}`)!
    expect(missingCombatMember).toMatchObject({ parry: null, reduce_parry: null, breaking_armor: null, reduce_breaking_armor: null })
    const combatHistory = await json<{ rows: Array<Record<string, unknown>> }>(
      `/local-data/cross/900/${guilds[0].unionId}/member/${combatMember.id}/history?days=0`,
    )
    expect(combatHistory.rows).toEqual(expect.arrayContaining([expect.objectContaining({
      parry: '0', reduce_parry: '1234', breaking_armor: '900719925474099312345', reduce_breaking_armor: '12.50',
    })]))
    expect(combatHistory.rows).toContainEqual(expect.objectContaining({
      recorded_at: '2026-09-30 10:00:00', power: '123456', damage_buff: '100', damage_reduction: '0',
    }))
    expect(new Set(combatHistory.rows.map(row => String(row.recorded_at).slice(0, 10))).size)
      .toBe(combatHistory.rows.length)
    // The same decoder/collector/SQLite values must reach both new ranking
    // pairs through the normal authenticated endpoint, without percent scaling.
    for (const [mode, expected] of [
      ['parry', { attributeFirst: '0', attributeSecond: '1234', attributeSum: '1234' }],
      ['armor', {
        attributeFirst: '900719925474099312345', attributeSecond: '12.5',
        attributeSum: '900719925474099312357.5',
      }],
    ] as const) {
      for (const sort of ['sum', 'buff', 'reduction']) {
        const ranked = await json<{ attributeMode: string; rows: Array<Record<string, unknown>> }>(
          `/local-data/rankings?board=leader_bonus&attribute=${mode}&sort=${sort}`,
        )
        expect(ranked.attributeMode).toBe(mode)
        expect(ranked.rows).toContainEqual(expect.objectContaining({
          unionId: guilds[0].unionId, playerName: combatMember.role_name,
          attributeMode: mode, ...expected,
        }))
        expect(ranked.rows.some(row => row.playerName === missingCombatMember.role_name)).toBe(false)
      }
      const average = await json<{ attributeMode: string; rows: Array<Record<string, unknown>> }>(
        `/local-data/rankings?board=alliance_avg_bonus&attribute=${mode}&sort=sum`,
      )
      // This fixture has only four members. Individual rankings are available,
      // but the alliance board requires at least 41 in the latest roster.
      expect(average.attributeMode).toBe(mode)
      expect(average.rows.some(row => row.unionId === guilds[0].unionId)).toBe(false)
    }
    const aliasDetail = await json<Detail>(`/local-data/cross/2252/union/${guilds[0].unionId}`)
    expect(aliasDetail.guild.region_name).toBe(groupA.label)
    expect(aliasDetail.joined).toEqual(detail.joined)
    const standardDetail = await json<Detail>(`/local-data/cross/${groupA.id}/union/${guilds[0].unionId}`)
    expect(standardDetail.guild).toMatchObject({ region_id: 900, region_name: groupA.label })
    expect(standardDetail.members).toHaveLength(4)
    expect(standardDetail.joined).toEqual(detail.joined)
    const search = await json<{ alliances: Array<{ unionId: string; regionName: string }> }>(`/local-data/search?q=${guilds[0].unionId}&scope=alliances`)
    expect(search.alliances.find((row: { unionId: string }) => row.unionId === guilds[0].unionId)?.regionName)
      .toBe(groupA.label)
    const regionSearch = await json<{ regions: Array<{ id: number; displayName: string }> }>(`/local-data/search?q=${encodeURIComponent(groupA.label)}&scope=regions`)
    expect(regionSearch.regions).toContainEqual(expect.objectContaining({ id: groupA.id, displayName: groupA.label }))
    const streamPath = `/local-data/search?q=${encodeURIComponent('fixture角色')}&scope=all&limit=2&stream=1`
    const progressiveResponse = await running.request(streamPath)
    expect(progressiveResponse.headers.get('content-type')).toContain('application/x-ndjson')
    expect(progressiveResponse.headers.get('x-accel-buffering')).toBe('no')
    let combined: LocalSearchResponse | null = null
    const types: string[] = []
    await readLocalSearchProgress(progressiveResponse.body!, chunk => {
      types.push(chunk.type)
      combined = applyLocalSearchChunk(combined, chunk)
    })
    const jsonSearch = await json<LocalSearchResponse>(streamPath.replace('&stream=1', ''))
    expect(combined).toEqual(jsonSearch)
    expect(combined!.members).toHaveLength(2)
    expect(combined!.members.every(member => isMemberPublicId(member.playerId))).toBe(true)
    expect(combined!.members.every(member => member.regionName === groupA.label || member.regionName === groupB.label)).toBe(true)
    const combatSearch = await json<LocalSearchResponse>(
      `/local-data/search?q=${encodeURIComponent(combatMember.role_name)}&scope=members`,
    )
    expect(combatSearch.members.find(member => member.unionId === guilds[0].unionId)).toMatchObject({
      parry: '0', reduceParry: '1234', breakingArmor: '900719925474099312345', reduceBreakingArmor: '12.50',
    })
    expect(types.indexOf('members')).toBeLessThan(types.indexOf('member-total'))
    expect(types.at(-1)).toBe('done')
    const invalidStream = await running.request('/local-data/search?stream=1&filters=invalid')
    expect(invalidStream.status).toBe(400)
    expect(invalidStream.headers.get('content-type')).toContain('application/json')
    for (const scope of ['self', 'current', 'next']) {
      const response = await running.request(`/local-data/cross/900/union/${guilds[0].unionId}/export?scope=${scope}`)
      if (response.status !== 200) throw new Error(`${scope} export: ${response.status} ${await response.text()}`)
      expect(response.status, `${scope} export`).toBe(200)
      expect(response.headers.get('content-type')).toContain('spreadsheetml')
      const file = path.join(directory, `${scope}.xlsx`)
      await writeFile(file, Buffer.from(await response.arrayBuffer()))
      const texts = execFileSync(python, ['-X', 'utf8', '-c',
        'import sys,zipfile,xml.etree.ElementTree as E; z=zipfile.ZipFile(sys.argv[1]); print("\\n".join("".join(E.fromstring(z.read(n)).itertext()) for n in z.namelist() if n.endswith(".xml")))', file],
      { encoding: 'utf8', windowsHide: true })
      expect(texts).toContain(guilds[0].name)
      const combatRows = JSON.parse(execFileSync(python, ['-X', 'utf8', '-c', `
import json, sys
from openpyxl import load_workbook
w = load_workbook(sys.argv[1], read_only=True, data_only=True)
s = w['成员汇总']
data = list(s.values)
headers = list(data[0])
cols = ['角色名', '格挡', '抗格挡', '破甲', '抗破甲']
print(json.dumps([{k: row[headers.index(k)] for k in cols} for row in data[1:]], ensure_ascii=False))
w.close()
`, file], { encoding: 'utf8', windowsHide: true })) as Array<Record<string, unknown>>
      expect(combatRows.find(row => row['角色名'] === combatMember.role_name)).toEqual({
        角色名: combatMember.role_name, 格挡: '0', 抗格挡: '1234', 破甲: '900719925474099312345', 抗破甲: '12.50',
      })
      expect(combatRows.find(row => row['角色名'] === missingCombatMember.role_name)).toEqual({
        角色名: missingCombatMember.role_name, 格挡: null, 抗格挡: null, 破甲: null, 抗破甲: null,
      })
      if (scope === 'self') expect(texts).not.toContain(guilds[1].name)
      else expect(texts).toContain(guilds[1].name)
      if (scope === 'self') expect(texts).not.toContain(guilds[3].name)
      else expect(texts).toContain(guilds[3].name)
      if (scope === 'next') expect(texts).toContain(guilds[2].name)
      else expect(texts).not.toContain(guilds[2].name)
    }
    // The generated admin identity becomes a premium member. Trend reads may
    // select another visible guild; export and other permissions must not expand.
    const fixtureAuth = new DatabaseSync(path.join(directory, 'auth.sqlite3'))
    try {
      fixtureAuth.prepare(`update site_users set base_role='user',region_id=900,
        union_id=?,game_role_id=? where username='fixtureadmin'`)
        .run(guilds[0].unionId, guilds[0].unionId)
      fixtureAuth.prepare(`insert into site_alliance_memberships
        (region_id,union_id,alliance_id,alliance_name,expires_at,updated_at)
        values (900,?,1,?,'2099-01-01T00:00:00.000Z',?)`)
        .run(guilds[0].unionId, guilds[0].name, observedAt)
      const me = await json<{ user: { role: string } }>('/api/user/me')
      expect(me.user.role).toBe('member')
      const ownTrend = await json<OwnGuildTrendResponse>(`${trendsEndpoint}?month=2026-10`)
      expect(ownTrend.power.rows).toHaveLength(guilds[0].last - guilds[0].first + 1)
      const ownAliasTrend = await json<OwnGuildTrendResponse>(
        `${trendsEndpoint}?regionId=2252&unionId=${guilds[0].unionId}&view=bonus&month=2026-10`,
      )
      expect(ownAliasTrend.guildName).toBe(guilds[0].name)
      const attrs = await json<OwnGuildTrendResponse>(otherAttributeTrend)
      expect(attrs).toMatchObject({
        guildName: guilds[1].name, availableDates: ['2026-10-01', '2026-10-02'],
        bonusAvailableDates: ['2026-10-01', '2026-10-02'],
        bonus: { rows: expect.arrayContaining([expect.objectContaining({
          attributes: expect.objectContaining({
            strong_heal: expect.objectContaining({ delta: '350' }),
            weak_heal: expect.objectContaining({ delta: '250' }),
          }),
        })]) },
      })
      const memberTrend = await json<OwnGuildTrendResponse>(otherPowerTrend)
      expect(memberTrend).toEqual(adminTrend)
      expect(memberTrend.guildName).toBe(guilds[1].name)
      expect(attrs.power.rows).toEqual(memberTrend.power.rows)
      const partial = await running.request(`${trendsEndpoint}?regionId=900&view=bonus`)
      expect(partial.status).toBe(400)
      expect(await partial.json()).toMatchObject({ error: 'invalid_guild_target' })
      const repeated = await running.request(`${otherPowerTrend}&regionId=900`)
      expect(repeated.status).toBe(400)
      expect(await repeated.json()).toMatchObject({ error: 'invalid_guild_target' })
      const nonexistent = await running.request(`${trendsEndpoint}?regionId=900&unionId=99999999999&view=bonus`)
      expect(nonexistent.status).toBe(404)
      await nonexistent.arrayBuffer()
      fixtureAuth.prepare(`insert into site_managed_alliances
        (union_id,region_id,alliance_name,status,created_at,updated_at)
        values (?,900,?,'excluded',?,?)`).run(guilds[1].unionId, guilds[1].name, observedAt, observedAt)
      try {
        for (const route of [otherAttributeTrend, otherPowerTrend]) {
          const hidden = await running.request(route)
          expect(hidden.status).toBe(404)
          await hidden.arrayBuffer()
        }
      } finally {
        fixtureAuth.prepare('delete from site_managed_alliances where union_id=?').run(guilds[1].unionId)
      }
      expect((await json<GuildSupremeLinesData>(supremeEndpoint)).scope?.id).toBe(existing.id)
      const fixedLegacySupreme = await running.request('/local-data/guild/supreme-lines')
      expect(fixedLegacySupreme.status).toBe(403)
      expect(await fixedLegacySupreme.json()).toMatchObject({ error: 'admin_required' })
      const ownAlias = await running.request(`/local-data/cross/2252/union/${guilds[0].unionId}/export?scope=self`)
      expect(ownAlias.status).toBe(200)
      await ownAlias.arrayBuffer()
      for (const other of guilds.slice(1)) {
        const blocked = await running.request(`/local-data/cross/${groupA.id}/union/${other.unionId}/export?scope=self`)
        expect(blocked.status).toBe(403)
        const payload = await blocked.json() as { error?: string }
        expect(payload.error).toBe('own_guild_required')
      }
      const aliasOther = await running.request(`/local-data/cross/1558/union/${guilds[3].unionId}/export?scope=self`)
      expect(aliasOther.status).toBe(403)
      expect((await aliasOther.json() as { error?: string }).error).toBe('own_guild_required')
    } finally {
      fixtureAuth.prepare("update site_users set base_role='admin' where username='fixtureadmin'").run()
      fixtureAuth.close()
    }
    await stop(child)
    child = undefined
    running = await start(directory, password)
    child = running.child
    const restarted = await json<CrossResponse>('/local-data/cross/regions?all=1')
    expect(restarted.projection).toMatchObject({ builtAt: initial.projection.builtAt, persisted: true, refreshFailed: false })
    expect(restarted.mergeRegions).toEqual(initial.mergeRegions)
    const restartedCards = restarted.rows
    expect(restartedCards.map((card) => ({ id: card.id, label: card.label, size: card.size })))
      .toEqual(cards.map((card) => ({ id: card.id, label: card.label, size: card.size })))
    expect(await json<GuildSupremeLinesData>(supremeEndpoint)).toEqual(fixedSupreme)
    expect(await readFile(dailyFile)).toEqual(frozenBytes)
    expect(existsSync(tierFile)).toBe(false)
    expect(existsSync(modelCache)).toBe(false)
    type TestRecalc = { enabled: boolean; day: string; status: string; startedAt: string; finishedAt: string | null }
    const queueRecalculation = async () => {
      const response = await running.request(recalcEndpoint, 'POST')
      expect(response.status).toBe(202)
      const state = await response.json() as TestRecalc
      expect(state).toEqual({
        enabled: true, day: supreme.asOfDay, status: 'running', startedAt: expect.any(String), finishedAt: null,
      })
      return state
    }
    const waitForStatus = async (status: string) => {
      await expect.poll(async () => (await json<TestRecalc>(recalcEndpoint)).status, { timeout: 15_000 }).toBe(status)
      expect((await json<TestRecalc>(recalcEndpoint)).finishedAt).toEqual(expect.any(String))
    }

    const first = await queueRecalculation()
    expect(await queueRecalculation()).toEqual(first)
    expect(await json<GuildSupremeLinesData>(supremeEndpoint)).toEqual(fixedSupreme)
    await writeFile(workerGate, '')
    await waitForStatus('failed') // No usable grade 3/4 labels yet.
    expect(await json<GuildSupremeLinesData>(supremeEndpoint)).toEqual(fixedSupreme)
    expect(await readFile(launches, 'utf8')).toBe('started\n')

    // Supply a newly collected, same-month pair of labels after the first run.
    const now = new Date()
    const localAt = new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ')
    const month = supremeShanghaiDay(now).slice(0, 7)
    const updatedHistory = new DatabaseSync(database)
    try {
      for (const [rate, power] of [[3, '1500000000000'], [4, '1700000000000']] as const) {
        const player = `fixture-later-${rate}`
        updatedHistory.prepare(`insert into member_daily_history
          (player_id,recorded_day,recorded_at,region_id,union_id,server_id,player_name,union_name,fight_power)
          values (?,?,?,?,?,?,?,?,?)`).run(player, localAt.slice(0, 10), localAt, existing.id,
          existingGuild.unionId, existing.bid + rate, player, existingGuild.name, power)
        updatedHistory.prepare(`insert into member_monthly_ratings
          (rating_month,region_id,union_id,player_id,rate,first_success_at,source)
          values (?,?,?,?,?,?,'game')`).run(month, existing.id, existingGuild.unionId, player, rate, localAt)
      }
    } finally { updatedHistory.close() }
    const historyBeforeRecalc = await readFile(database)
    await queueRecalculation()
    await waitForStatus('complete')
    expect(await json<GuildSupremeLinesData>(supremeEndpoint)).toMatchObject({
      asOfDay: supreme.asOfDay, sampleCount: 2,
      today: { power: '1600000000000' }, nextMonth: { power: '1600000000000' },
    })
    expect(dailyStore.readPreviousDay(dailyScope, new Date())).toEqual(yesterdaySupreme)
    expect(await readFile(database)).toEqual(historyBeforeRecalc)
    expect(await readFile(launches, 'utf8')).toBe('started\nstarted\n')
  } finally {
    if (child) await stop(child)
    await rm(directory, { recursive: true, force: true })
  }
}, 60000)
