import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { beijingCalendarDate, type OverviewRecord, type OverviewRecordSummary } from '../shared/guildOverviewRecords.ts'
import type { GuildOverviewSnapshot } from './guildOverview.ts'

// A real application, real cookie sessions and real subprocess transport, but
// ONLY synthetic game data. No real runtime, account pool, game request or ADB.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const regionId = 407
const unionId = '3111542378'
const playerId = '31117648468'
const overviewPath = `/local-data/cross/${regionId}/union/${unionId}/overview`
const adminPath = `/local-admin/guild-overviews/${regionId}/${unionId}`
const observedAt = new Date().toISOString()

interface FixtureBody {
  error?: string
  access: { canOpenOverview: boolean }
  account: { configured: boolean }
  snapshots: Record<'wanmeng' | 'weiyang', {
    activity: string
    warnings?: string[]
    tables: Array<{ id?: string; title?: string; columns: string[]; rows: Array<Array<string | number | null>> }>
  }>
  job: { id: string; status: string; message: string }
  snapshot: { warnings?: string[]; tables: Array<{ id?: string; title?: string; columns: string[]; rows: Array<Array<string | number | null>> }> }
  records: OverviewRecordSummary[]
  record: OverviewRecord<GuildOverviewSnapshot>
}

async function putJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value), 'utf8')
}

function fixtureCleanupTarget(directory: string) {
  const absolute = path.resolve(directory)
  if (path.dirname(absolute) !== path.resolve(os.tmpdir()) || !path.basename(absolute).startsWith('xddq-overview-http-')) {
    throw new Error('unsafe fixture cleanup')
  }
  return absolute
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null) return
  const exited = once(child, 'exit')
  child.stdin?.end('stop\n')
  const timer = setTimeout(() => child.kill(), 4000)
  try { await exited } finally { clearTimeout(timer) }
}

async function start(directory: string, password: string) {
  const runtime = path.join(directory, 'runtime')
  const child = spawn(process.execPath, [path.join(directory, 'bootstrap.mjs')], {
    windowsHide: true,
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(XDDQ_|WENDINGTAI_)/.test(key))),
      NODE_ENV: 'test',
      WENDINGTAI_PROJECT_ROOT: directory,
      XDDQ_RUNTIME_ROOT: runtime,
      XDDQ_OUTPUTS_ROOT: path.join(runtime, 'outputs'),
      XDDQ_SECRETS_ROOT: path.join(runtime, 'secrets'),
      XDDQ_SCRIPTS_ROOT: path.join(directory, 'scripts'),
      XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'),
      XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
      XDDQ_HISTORY_DB: path.join(runtime, 'data', 'history.sqlite3'),
      WENDINGTAI_AUTH_DB: path.join(runtime, 'data', 'auth.sqlite3'),
      WENDINGTAI_ADMIN_SEED: path.join(runtime, 'secrets', 'no-admin-seed.json'),
      WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin',
      WENDINGTAI_ADMIN_PASSWORD: password,
      WENDINGTAI_REQUIRE_ORIGIN: 'true',
      WENDINGTAI_AUDIT_ROOT: path.join(runtime, 'logs'),
      WENDINGTAI_MEMBER_ID_SECRET: randomBytes(32).toString('base64url'),
      XDDQ_PYTHON: python,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = '', stderr = ''
  child.stderr?.on('data', chunk => { stderr += String(chunk) })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('overview fixture start timeout')) }, 20000)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`overview fixture exited: ${stderr.slice(-500)}`)) })
    child.stdout?.on('data', chunk => {
      stdout += String(chunk)
      const match = stdout.match(/\{"port":(\d+)\}/)
      if (match) { clearTimeout(timer); resolve(Number(match[1])) }
    })
  })
  const base = `http://127.0.0.1:${port}`
  const login = await fetch(`${base}/api/user/login`, {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'fixtureadmin', password }),
  })
  expect(login.status).toBe(200)
  const cookie = login.headers.get('set-cookie')?.split(';')[0] || ''
  await login.arrayBuffer()
  const request = (route: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    headers.set('Cookie', cookie)
    if (!headers.has('Origin')) headers.set('Origin', base)
    if (init.body) headers.set('Content-Type', 'application/json')
    return fetch(`${base}${route}`, { ...init, headers, signal: AbortSignal.timeout(20000) })
  }
  const json = async (route: string, init?: RequestInit) => {
    const response = await request(route, init)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await response.json() as FixtureBody
    return { status: response.status, body }
  }
  return { child, base, request, json, output: () => stdout + stderr }
}

it('enforces per-guild grants through real sessions and persists both activity snapshots without leaking credentials', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-overview-http-'))
  let fixture: Awaited<ReturnType<typeof start>> | undefined
  const password = `FixtureAdmin-${randomBytes(16).toString('hex')}`
  const account = { username: 'fixture-channel-account-secret', password: 'fixture-channel-password-secret', serverId: 311176, label: '活动专用号' }
  const configuredAccount = { username: 'fixture-overview-input-secret', password: 'fixture-overview-input-password' }
  try {
    const runtime = path.join(directory, 'runtime')
    const outputs = path.join(runtime, 'outputs')
    await mkdir(path.join(runtime, 'data'), { recursive: true })
    await mkdir(path.join(directory, 'scripts'), { recursive: true })
    for (const name of await readdir(path.join(root, 'runtime', 'scripts'))) {
      if (name.endsWith('.py')) await copyFile(path.join(root, 'runtime', 'scripts', name), path.join(directory, 'scripts', name))
    }
    await putJson(path.join(directory, 'regions.json'), [{ id: regionId, name: 'fixture跨服', bid: 311154, eid: 311185 }])
    await putJson(path.join(directory, 'mountains.json'), { mountains: [] })
    const artifact = path.join(outputs, 'full_union_pool', 'full_union_data_latest.json')
    await putJson(artifact, { completedAt: observedAt, results: [{ status: 'success', union_id: unionId,
      source_region_id: regionId, server_id: 311154, alliance_name: 'fixture浮生梦', total_power_raw: '100000000', member_count: 1, queried_at: observedAt }] })
    const history = path.join(runtime, 'data', 'history.sqlite3')
    execFileSync(python, [path.join(root, 'runtime', 'scripts', 'history_db.py'), '--db-path', history,
      'import-full-union-pool', '--artifact', artifact], { windowsHide: true, stdio: 'ignore' })
    const historyDb = new DatabaseSync(history)
    historyDb.prepare(`insert into member_union_status
      (region_id,union_id,player_id,server_id,player_name,union_name,last_power,first_seen_at,last_seen_at)
      values (?,?,?,?,?,?,'100000000',?,?)`).run(regionId, unionId, playerId, 311176, 'fixture角色', 'fixture浮生梦', observedAt, observedAt)
    historyDb.close()
    // Existing shared rating pool, not a second activity credential file.
    await putJson(path.join(runtime, 'secrets', 'cross_accounts.local.json'), [{
      id: 'fixture-shared-rating', regionId, serverId: account.serverId, playerId: Number(playerId),
      label: 'private login label must not be returned', ratingAccount: true, tokenStatus: 'pending', createdAt: observedAt,
    }])
    await mkdir(path.join(runtime, 'secrets'), { recursive: true })
    await writeFile(path.join(runtime, 'secrets', 'cross_accounts.private.csv'),
      `account_id,region_id,cross_server_name,server_range,account,password\nfixture-shared-rating,${regionId},fixture,311154-311185,${account.username},${account.password}\n`, 'utf8')
    await writeFile(path.join(directory, 'scripts', 'collect_guild_overview.py'), `
import json, sys, time
from datetime import datetime, timezone
value = json.load(sys.stdin)
assert value['account']['username'] == ${JSON.stringify(configuredAccount.username)}
assert value['account']['password'] == ${JSON.stringify(configuredAccount.password)}
assert value['account']['serverId'] == 311176
assert value['unionServerId'] == 311154
assert len(sys.argv) == 1
time.sleep(0.2)
activity = value['activity']
if activity == 'wanmeng':
 titles = ['本盟积分排名', '对手积分排名', '战况汇总', '盟级累计任务']
 columns = ['排名', '成员', '积分', '任务ID', '玩家ID']
 rows = [[1, 'fixture角色', '9007199254740993', '4', '90071992547409931234'],
         [2, 'fixture角色', '9007199254740992', '5', '90071992547409931235']]
 warnings = ['离线夹具，不代表真实活动数据', '存在昵称重复；相关玩家ID及跨表对照已留空，未按昵称强行合并。',
             '万盟争锋数据来自本次只读响应；f6字段语义未知且未展示。', '逐成员逐任务完成状态无可验证只读字段，未构造该数据。']
else:
 titles = ['发放记录', '领取记录', '发放领取对照']
 columns = ['排名', '成员', '仙阶灵羽石', '玄阶灵羽石', '尘阶灵羽石', '合计件数', '折算成长值', '占比', '领取率', '缺口（共享池基准）', 'playerId']
 rows = [[1, 'fixture角色', 31, 21, 11, 6, 60, '75%', '50%', 5, '90071992547409931234'],
         [2, 'fixture角色', 32, 22, 12, 7, 70, '80%', '60%', 4, '90071992547409931235']]
 warnings = ['离线夹具，不代表真实活动数据', '存在昵称重复；相关玩家ID及跨表对照已留空，未按昵称强行合并。',
             '领取率与缺口只按本盟共享池总发放成长值作基准；未验证个人额度或实际可领上限。', '其他有效警告']
snapshot = {'activity': activity, 'regionId': value['regionId'], 'unionId': value['unionId'],
 'queriedAt': datetime.now(timezone.utc).isoformat(), 'roundId': None, 'roundLabel': '离线测试快照',
 'tables': [{'id': str(i), 'title': title, 'columns': columns, 'rows': rows} for i, title in enumerate(titles)],
 'warnings': warnings}
print(json.dumps({'status': 'success', 'snapshot': snapshot}, ensure_ascii=False))
`, 'utf8')
    // Worker bundles are included to keep the ordinary projection path intact.
    for (const name of ['application', 'crossProjectionWorker', 'crossProjectionStoreWorker']) {
      await build({ entryPoints: [path.join(root, 'server', `${name}.ts`)], bundle: true, platform: 'node',
        format: 'esm', target: 'node22', outfile: path.join(directory, `${name}.mjs`), logLevel: 'silent' })
    }
    await writeFile(path.join(directory, 'bootstrap.mjs'), `
import { createServer } from 'node:http';
import { createWendingtaiApplication } from ${JSON.stringify(pathToFileURL(path.join(directory, 'application.mjs')).href)};
const app = createWendingtaiApplication();
const server = createServer(app.handler);
server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ port: server.address().port })));
process.stdin.once('data', () => { const stopped = app.close(); server.closeAllConnections(); server.close(async () => { await stopped; process.exit(0); }); });
`, 'utf8')
    fixture = await start(directory, password)
    // Warm and verify the projection before exercising overview routes. The
    // application starts its projection worker asynchronously after listening;
    // account configuration must never depend on the first-request timing.
    const snapshotsReady = await fixture.request('/local-data/cross/snapshots')
    expect(snapshotsReady.status).toBe(200)
    const snapshotsBody = await snapshotsReady.json() as {
      rows?: Array<{ output?: { topUnions?: Array<{ unionId?: string | number; serverId?: number | string }> } }>
    }
    expect(snapshotsBody.rows?.flatMap((row) => row.output?.topUnions || []))
      .toEqual(expect.arrayContaining([expect.objectContaining({ unionId, serverId: 311154 })]))
    const downloadWorkbook = async (route: string, expectedTables: number, expectedHeaders: string[]) => {
      const response = await fixture!.request(route)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename\*=UTF-8''.+\.xlsx$/)
      const file = path.join(directory, `download-${randomBytes(4).toString('hex')}.xlsx`)
      await writeFile(file, Buffer.from(await response.arrayBuffer()))
      const workbook = JSON.parse(execFileSync(python, ['-c', `
import json, sys
from openpyxl import load_workbook
sys.stdout.reconfigure(encoding='utf-8')
book = load_workbook(sys.argv[1], data_only=False)
print(json.dumps({'sheets': book.sheetnames, 'rows': [[list(row) for row in sheet.iter_rows(values_only=True)] for sheet in book]}, ensure_ascii=False))
`, file], { windowsHide: true, encoding: 'utf8' })) as { sheets: string[]; rows: Array<Array<Array<string | number | null>>> }
      expect(workbook.sheets).toHaveLength(expectedTables + 1)
      expect(workbook.sheets.at(-1)).toBe('导出说明')
      expect(JSON.stringify(workbook)).not.toContain(playerId)
      expect(JSON.stringify(workbook)).not.toContain('f6字段')
      expect(JSON.stringify(workbook)).not.toContain('未构造该数据')
      for (const secret of [account.username, account.password, configuredAccount.username, configuredAccount.password]) expect(JSON.stringify(workbook)).not.toContain(secret)
      for (const sheet of workbook.rows.slice(0, expectedTables)) expect(sheet[0]).toEqual(expectedHeaders)
      return workbook
    }
    const anonymous = await fetch(`${fixture.base}${overviewPath}`)
    expect(anonymous.status).toBe(401)
    await anonymous.arrayBuffer()
    const anonymousExport = await fetch(`${fixture.base}${overviewPath}/exports/wanmeng`)
    expect(anonymousExport.status).toBe(401)
    await anonymousExport.arrayBuffer()
    expect((await fixture.json(overviewPath)).status).toBe(403)
    const crossOrigin = await fixture.json(adminPath, { method: 'PUT', headers: { Origin: 'https://foreign.invalid' }, body: '{"enabled":true}' })
    expect(crossOrigin.status).toBe(403)
    expect((await fixture.json(adminPath, { method: 'PUT', body: '{"enabled":true}' })).status).toBe(200)
    const today = beijingCalendarDate()
    const seasonEnd = beijingCalendarDate(Date.now() + 45 * 86400000)
    const recordInput = { activity: 'wanmeng', label: '人工第一轮', startDate: today, endDate: today,
      seasonName: '人工秋季赛', seasonStartDate: today, seasonEndDate: seasonEnd }
    expect((await fixture.json(`${overviewPath}/records`, { method: 'POST', headers: { Origin: 'https://foreign.invalid' },
      body: JSON.stringify(recordInput) })).status).toBe(403)
    const created = await fixture.json(`${overviewPath}/records`, { method: 'POST', body: JSON.stringify(recordInput) })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const recordId = created.body.record.id
    expect(created.body.record.queriedAt).toBeNull()
    const beforeQuery = await fixture.json(`${overviewPath}/records/${recordId}`)
    expect(beforeQuery.body.record.snapshot).toBeNull()
    // The HTTP write routes enforce the same Beijing-day boundary as the picker;
    // a long Wanmeng season remains valid, but its round cannot bypass the limit.
    const limitDate = beijingCalendarDate(Date.now() + 7 * 86400000)
    const beyondLimitDate = beijingCalendarDate(Date.now() + 8 * 86400000)
    const boundaryRecord = await fixture.json(`${overviewPath}/records`, { method: 'POST', body: JSON.stringify({
      activity: 'tianmo', label: '一周边界', startDate: limitDate, endDate: limitDate,
      seasonName: null, seasonStartDate: null, seasonEndDate: null,
    }) })
    expect(boundaryRecord.status, JSON.stringify(boundaryRecord.body)).toBe(201)
    const recordsBeforeRejectedWrite = await fixture.json(`${overviewPath}/records`)
    const futureCreate = await fixture.json(`${overviewPath}/records`, { method: 'POST', body: JSON.stringify({
      ...recordInput, label: '超出一周的轮次', startDate: beyondLimitDate, endDate: beyondLimitDate,
    }) })
    expect(futureCreate.status).toBe(400)
    expect(futureCreate.body.error).toBe('overview_record_date_too_far')
    const futureEdit = await fixture.json(`${overviewPath}/records/${recordId}`, { method: 'PUT', body: JSON.stringify({
      ...recordInput, endDate: beyondLimitDate,
    }) })
    expect(futureEdit.status).toBe(400)
    expect(futureEdit.body.error).toBe('overview_record_date_too_far')
    expect((await fixture.json(`${overviewPath}/records/${recordId}`)).body.record).toEqual(beforeQuery.body.record)
    expect((await fixture.json(`${overviewPath}/records`)).body.records).toEqual(recordsBeforeRejectedWrite.body.records)
    expect((await fixture.json(`${overviewPath}/records/${recordId}/export`)).status).toBe(409)
    const calendarOnly = await fixture.json(`${overviewPath}/records`, { method: 'POST', body: JSON.stringify({
      activity: 'beiming', label: '北冥开放记录', startDate: today, endDate: today,
      seasonName: null, seasonStartDate: null, seasonEndDate: null,
    }) })
    expect(calendarOnly.status).toBe(201)
    const inherited = await fixture.json(overviewPath)
    expect(inherited.body.account).toMatchObject({ configured: true, serverId: account.serverId, label: '共用评级账号' })
    expect((await fixture.json(`${overviewPath}/exports/wanmeng`)).status).toBe(409)
    for (const secret of [account.username, account.password, 'private login label must not be returned']) {
      expect(JSON.stringify(inherited.body)).not.toContain(secret)
    }
    const detail = await fixture.json(`/local-data/cross/${regionId}/union/${unionId}`)
    expect(detail.status, JSON.stringify(detail.body)).toBe(200)
    expect(detail.body.access.canOpenOverview).toBe(true)
    const configured = await fixture.json(`${overviewPath}/account`, { method: 'PUT', body: JSON.stringify(configuredAccount) })
    expect(configured.status, JSON.stringify(configured.body)).toBe(200)
    expect(configured.body.account).toMatchObject({ configured: true, label: '共用评级账号', serverId: account.serverId })
    for (const secret of [account.username, account.password, configuredAccount.username, configuredAccount.password]) expect(JSON.stringify(configured.body)).not.toContain(secret)
    const sharedPool = JSON.parse(await readFile(path.join(runtime, 'secrets', 'cross_accounts.local.json'), 'utf8')) as Array<{ id: string; ratingAccount: boolean; serverId: number }>
    expect(sharedPool).toHaveLength(2)
    expect(sharedPool.find((row) => row.id === 'fixture-shared-rating')).toMatchObject({ ratingAccount: false, serverId: account.serverId })
    expect(sharedPool.find((row) => row.ratingAccount)).toMatchObject({ serverId: account.serverId })
    const configuredPoolAccountId = sharedPool.find((row) => row.ratingAccount)?.id
    expect(configuredPoolAccountId).toBeTruthy()
    expect((await fixture.json(`${overviewPath}/queries`, { method: 'POST', body: '{"activity":"not-allowed"}' })).status).toBe(400)
    const started = await fixture.json(`${overviewPath}/queries`, { method: 'POST', body: JSON.stringify({ activity: 'wanmeng', recordId }) })
    expect(started.status, JSON.stringify(started.body)).toBe(202)
    const jobId = started.body.job.id
    const wait = async (id: string) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const polled = await fixture!.json(`${overviewPath}/jobs/${id}`)
        expect(polled.status).toBe(200)
        if (polled.body.job.status !== 'running') return polled.body
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      throw new Error('overview fixture did not finish')
    }
    const result = await wait(jobId)
    expect(result.job.status, result.job.message).toBe('success')
    expect(result.snapshot.tables).toHaveLength(4)
    const wanmengHeaders = ['排名', '成员', '积分', '任务ID']
    expect(result.snapshot.tables[0].columns).toEqual(wanmengHeaders)
    expect(result.snapshot.tables[0].rows[0]).toEqual([1, 'fixture角色', '9007199254740993', '4'])
    expect(result.snapshot.tables[0].rows).toHaveLength(2)
    expect(JSON.stringify(result)).not.toContain(playerId)
    expect(JSON.stringify(result)).not.toContain('f6字段')
    expect(JSON.stringify(result)).not.toContain('未构造该数据')
    expect(JSON.stringify(result)).not.toContain('成员标识')
    expect(result.snapshot.warnings).toEqual([
      '离线夹具，不代表真实活动数据',
      '存在昵称重复；相关玩家ID及跨表对照已留空，未按昵称强行合并。',
    ])
    const wanmengWorkbook = await downloadWorkbook(`${overviewPath}/exports/wanmeng`, 4, wanmengHeaders)
    expect(wanmengWorkbook.rows[0][1]).toEqual([1, 'fixture角色', '9007199254740993', '4'])
    const wanmengSingle = await downloadWorkbook(`${overviewPath}/exports/wanmeng/tables/0`, 1, wanmengHeaders)
    expect(wanmengSingle.rows[0][1]).toEqual([1, 'fixture角色', '9007199254740993', '4'])
    const savedRecord = await fixture.json(`${overviewPath}/records/${recordId}`)
    expect(savedRecord.body.record).toMatchObject({ ...recordInput, legacy: false })
    expect(savedRecord.body.record.snapshot?.tables[0].columns).toEqual(wanmengHeaders)
    expect(JSON.stringify(savedRecord.body)).not.toContain(playerId)
    const recordWorkbook = await downloadWorkbook(`${overviewPath}/records/${recordId}/export`, 4, wanmengHeaders)
    expect(recordWorkbook.rows.at(-1)).toContainEqual(['期次／轮次', '人工第一轮'])
    expect(recordWorkbook.rows.at(-1)).toContainEqual(['活动开始日期（北京时间）', today])
    const records = await fixture.json(`${overviewPath}/records`)
    expect(records.body.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: recordId, queriedAt: expect.any(String) }),
      expect.objectContaining({ id: calendarOnly.body.record.id, queriedAt: null }),
    ]))
    expect(JSON.stringify(records.body)).not.toContain('tables')
    expect((await fixture.json(`${overviewPath}/queries`, { method: 'POST', body: '{"activity":"wanmeng"}' })).status).toBe(429)

    const authDb = new DatabaseSync(path.join(runtime, 'data', 'auth.sqlite3'))
    try {
      authDb.prepare(`update site_users set base_role='user',game_role_id=?,region_id=?,union_id=? where username='fixtureadmin'`).run(playerId, regionId, unionId)
      authDb.prepare(`insert into site_alliance_memberships (region_id,union_id,alliance_id,alliance_name,expires_at,updated_at)
        values (?,?,1,'fixture浮生梦','2099-01-01T00:00:00Z',?)`).run(regionId, unionId, observedAt)
      const memberState = await fixture.json(overviewPath)
      expect(memberState.status).toBe(200)
      expect(memberState.body.snapshots.wanmeng.tables[0].columns).toEqual(wanmengHeaders)
      expect(memberState.body.snapshots.wanmeng.tables[0].rows[0]).toEqual([1, 'fixture角色', '9007199254740993', '4'])
      expect(memberState.body.snapshots.wanmeng.tables[0].columns).not.toContain('成员标识')
      expect(JSON.stringify(memberState.body)).not.toContain(playerId)
      const memberJob = await fixture.json(`${overviewPath}/jobs/${jobId}`)
      expect(memberJob.body.snapshot.tables[0].columns).toEqual(wanmengHeaders)
      expect(memberJob.body.snapshot.tables[0].rows[0]).toEqual([1, 'fixture角色', '9007199254740993', '4'])
      expect(JSON.stringify(memberJob.body)).not.toContain(playerId)
      await downloadWorkbook(`${overviewPath}/exports/wanmeng/tables/0`, 1, wanmengHeaders)
      expect((await fixture.json(`${overviewPath}/records/${recordId}`)).status).toBe(200)
      expect((await fixture.json(`/local-data/cross/${regionId}/union/3111549999/overview/records/${recordId}`)).status).toBe(403)
      expect((await fixture.json(`${overviewPath}/exports/wanmeng/tables/missing`)).status).toBe(404)
      expect((await fixture.json(adminPath, { method: 'PUT', body: '{"enabled":false}' })).status).toBe(403)
      expect((await fixture.json(`/local-data/cross/${regionId}/union/3111549999/overview/jobs/${jobId}`)).status).toBe(403)
      expect((await fixture.json(`/local-data/cross/${regionId}/union/3111549999/overview/exports/wanmeng`)).status).toBe(403)
      authDb.prepare("update site_alliance_memberships set expires_at='2000-01-01T00:00:00Z'").run()
      expect((await fixture.json(overviewPath)).status).toBe(403)
      expect((await fixture.json(`${overviewPath}/exports/wanmeng`)).status).toBe(403)
      expect((await fixture.json(`${overviewPath}/records/${recordId}/export`)).status).toBe(403)
      authDb.prepare("update site_users set base_role='admin' where username='fixtureadmin'").run()
    } finally { authDb.close() }

    for (const secret of [account.username, account.password, configuredAccount.username, configuredAccount.password]) expect(fixture.output()).not.toContain(secret)
    await stop(fixture.child)
    fixture = await start(directory, password)
    const restored = await fixture.json(overviewPath)
    expect(restored.body.snapshots.wanmeng.tables).toHaveLength(4)
    expect(restored.body.snapshots.wanmeng.tables[0].columns).toEqual(wanmengHeaders)
    expect(restored.body.snapshots.wanmeng.tables[0].rows[0]).toEqual([1, 'fixture角色', '9007199254740993', '4'])
    expect(JSON.stringify(restored.body)).not.toContain(playerId)
    expect(restored.body.account.configured).toBe(true)
    const restoredRecord = await fixture.json(`${overviewPath}/records/${recordId}`)
    expect(restoredRecord.body.record.snapshot?.tables[0].rows[0]).toEqual([1, 'fixture角色', '9007199254740993', '4'])
    const other = await fixture.json(`${overviewPath}/queries`, { method: 'POST', body: '{"activity":"weiyang"}' })
    expect(other.status).toBe(202)
    const weiyang = await wait(other.body.job.id)
    expect(weiyang.job.status, weiyang.job.message).toBe('success')
    const weiyangHeaders = ['排名', '成员', '仙阶灵羽石', '玄阶灵羽石', '尘阶灵羽石']
    expect(weiyang.snapshot.tables).toHaveLength(2)
    expect(weiyang.snapshot.tables.every(table => table.columns.join('|') === weiyangHeaders.join('|'))).toBe(true)
    expect(weiyang.snapshot.tables[0].rows).toEqual([
      [1, 'fixture角色', 31, 21, 11],
      [2, 'fixture角色', 32, 22, 12],
    ])
    expect(weiyang.snapshot.warnings).toEqual([
      '离线夹具，不代表真实活动数据',
      '存在昵称重复；记录按原始条目保留，未按昵称强行合并。',
      '其他有效警告',
    ])
    expect(JSON.stringify(weiyang)).not.toContain(playerId)
    for (const removedHeader of ['playerId', '成员标识', '合计件数', '折算成长值', '占比', '领取率', '缺口（共享池基准）']) {
      expect(JSON.stringify(weiyang)).not.toContain(removedHeader)
    }
    const weiyangWorkbook = await downloadWorkbook(`${overviewPath}/exports/weiyang`, 2, weiyangHeaders)
    expect(weiyangWorkbook.sheets).toEqual(['发放记录', '领取记录', '导出说明'])
    expect(weiyangWorkbook.rows[0][1]).toEqual([1, 'fixture角色', 31, 21, 11])
    expect(weiyangWorkbook.rows[0]).toHaveLength(3)
    expect(JSON.stringify(weiyangWorkbook)).not.toContain('领取率与缺口只按本盟共享池总发放成长值作基准；未验证个人额度或实际可领上限。')
    const weiyangSingle = await downloadWorkbook(`${overviewPath}/exports/weiyang/tables/0`, 1, weiyangHeaders)
    expect(weiyangSingle.rows[0][1]).toEqual([1, 'fixture角色', 31, 21, 11])
    expect((await fixture.json(`${overviewPath}/exports/weiyang/tables/2`)).status).toBe(404)
    const both = await fixture.json(overviewPath)
    expect(both.body.snapshots.wanmeng.activity).toBe('wanmeng')
    expect(both.body.snapshots.weiyang.activity).toBe('weiyang')
    expect(both.body.snapshots.wanmeng.tables).toHaveLength(4)
    expect(both.body.snapshots.weiyang.tables).toHaveLength(2)
    expect((await fixture.json(adminPath, { method: 'PUT', body: '{"enabled":false}' })).status).toBe(200)
    expect((await fixture.json(`${overviewPath}/jobs/${other.body.job.id}`)).status).toBe(403)
    expect((await fixture.json(`${overviewPath}/exports/weiyang`)).status).toBe(403)
    expect((await fixture.json(`/local-data/cross/${regionId}/union/${unionId}`)).body.access.canOpenOverview).toBe(false)
    const persisted = await readFile(path.join(runtime, 'secrets', 'guild_overviews.local.json'), 'utf8')
    expect(persisted).not.toContain(account.username)
    expect(persisted).not.toContain(account.password)
    expect(persisted).toContain(configuredPoolAccountId!)
    const persistedCredentials = await readFile(path.join(runtime, 'secrets', 'cross_accounts.private.csv'), 'utf8')
    expect(persistedCredentials).toContain(account.password)
    expect(persistedCredentials).toContain(configuredAccount.password)
    for (const secret of [account.username, account.password]) expect(JSON.stringify(both.body)).not.toContain(secret)
    expect((await fixture.json(adminPath, { method: 'PUT', body: '{"enabled":true}' })).status).toBe(200)
    const sharedCsvPath = path.join(runtime, 'secrets', 'cross_accounts.private.csv')
    const sharedJsonPath = path.join(runtime, 'secrets', 'cross_accounts.local.json')
    const sharedWorkbookPath = path.join(runtime, 'secrets', 'cross_accounts.private.xlsx')
    const [sharedCsvBefore, sharedJsonBefore, sharedWorkbookBefore] = await Promise.all([
      readFile(sharedCsvPath), readFile(sharedJsonPath), readFile(sharedWorkbookPath),
    ])
    // Corrupt only this disposable fixture's workbook: credential resolution
    // must fail, but the real HTTP unlink route must remain usable.
    await writeFile(sharedWorkbookPath, 'invalid synthetic workbook fixture')
    const brokenPool = await fixture.json(overviewPath)
    expect(brokenPool.status).toBe(500)
    expect(brokenPool.body.error).toBe('storage_failure')
    const detached = await fixture.json(`${overviewPath}/account`, { method: 'DELETE' })
    expect(detached.status).toBe(200)
    expect(detached.body.account.configured).toBe(false)
    expect(detached.body.snapshots).toEqual({ wanmeng: null, weiyang: null })
    const detachedRecord = await fixture.json(`${overviewPath}/records/${recordId}`)
    expect(detachedRecord.status).toBe(200)
    expect(detachedRecord.body.record.snapshot?.tables[0].rows[0]).toEqual([1, 'fixture角色', '9007199254740993', '4'])
    await downloadWorkbook(`${overviewPath}/records/${recordId}/export/tables/0`, 1, wanmengHeaders)
    const detachedCredentials = await readFile(path.join(runtime, 'secrets', 'cross_accounts.private.csv'), 'utf8')
    expect(detachedCredentials).toContain(account.password)
    expect(detachedCredentials).toContain(configuredAccount.password)
    expect((JSON.parse(await readFile(path.join(runtime, 'secrets', 'cross_accounts.local.json'), 'utf8')) as unknown[])).toHaveLength(2)
    expect(await readFile(sharedCsvPath)).toEqual(sharedCsvBefore)
    expect(await readFile(sharedJsonPath)).toEqual(sharedJsonBefore)
    await writeFile(sharedWorkbookPath, sharedWorkbookBefore)
  } finally {
    if (fixture) await stop(fixture.child)
    await rm(fixtureCleanupTarget(directory), { recursive: true, force: true })
  }
}, 120000)
