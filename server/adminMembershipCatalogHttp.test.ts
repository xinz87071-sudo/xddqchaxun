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
import type {
  AllianceMembershipHistoryPage,
  AllianceMembershipRow,
  UserAllianceMembershipHistoryPage,
} from '../src/api/types.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const regionId = 372
const unionId = '3100547131'
const observedAt = '2026-10-30T02:00:31+08:00'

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

it('keeps guild renewals independent of a personal membership granted through the real website session', async () => {
  // Real HTTP, authentication and database; all files and credentials are synthetic.
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-membership-catalog-'))
  let child: ChildProcess | undefined
  try {
    const runtime = path.join(directory, 'runtime')
    const outputs = path.join(runtime, 'outputs')
    const password = `Fixture-${randomBytes(16).toString('hex')}`
    const authPath = path.join(directory, 'auth.sqlite3')
    const historyPath = path.join(directory, 'history.sqlite3')
    const history = new DatabaseSync(historyPath)
    try {
      history.exec(`create table member_union_status (
        region_id integer, union_id text, player_id text, player_name text, union_name text, server_id integer,
        last_seen_at text, departed_at text
      )`)
      history.prepare('insert into member_union_status values (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(regionId, unionId, '300000001', '历史成员', '采集新妖盟名', 310054, '2026-11-30 01:00:00', '2026-11-30 02:00:00')
    } finally { history.close() }
    const referenceRows = [
      { union_id: unionId, alliance_name: '旧妖盟名', total_power: '100' },
      { union_id: '3100555082', alliance_name: '失败保留名', total_power: '200' },
      { union_id: '3100405175', alliance_name: '占位保留名', total_power: '300' },
    ].map(row => ({ ...row, region_id: regionId, alliance_id: 8, region_label: '测试山头', captured_at: '2026-08-16T11:06:32+08:00' }))
    await putJson(path.join(directory, 'regions.json'), [{ id: regionId, name: '测试山头', bid: 310033, eid: 310064 }])
    await putJson(path.join(directory, 'mountains.json'), { mountains: [] })
    await putJson(path.join(outputs, 'reference_union_index', 'reference_union_index_latest.json'), { unions: referenceRows })
    const artifactPath = path.join(outputs, 'full_union_pool', 'full_union_data_latest.json')
    const results = [
      { union_id: unionId, status: 'success', alliance_name: '采集新妖盟名', source_alliance_name: '旧妖盟名', total_power_raw: '400' },
      { union_id: '3100555082', status: 'failed', alliance_name: '失败请求不可覆盖', total_power_raw: '0' },
      { union_id: '3100405175', status: 'success', alliance_name: '妖盟 #3100405175', source_alliance_name: '更旧源名', total_power_raw: '500' },
    ].map(row => ({ ...row, source_region_id: regionId, server_id: Number(row.union_id.slice(0, 6)), member_count: 65, queried_at: observedAt }))
    await putJson(artifactPath, { completedAt: observedAt, results })
    for (const name of ['application', 'crossProjectionWorker', 'crossProjectionStoreWorker']) {
      await build({ entryPoints: [path.join(root, 'server', `${name}.ts`)], bundle: true,
        platform: 'node', format: 'esm', target: 'node22', outfile: path.join(directory, `${name}.mjs`), logLevel: 'silent' })
    }
    await writeFile(path.join(directory, 'bootstrap.mjs'), `
import { createServer } from 'node:http';
import { createWendingtaiApplication } from ${JSON.stringify(pathToFileURL(path.join(directory, 'application.mjs')).href)};
const app = createWendingtaiApplication();
const server = createServer(app.handler);
server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ port: server.address().port })));
process.stdin.once('data', () => { const stopped = app.close(); server.closeAllConnections(); server.close(async () => { await stopped; process.exit(0); }); });
`, 'utf8')
    child = spawn(process.execPath, [path.join(directory, 'bootstrap.mjs')], {
      windowsHide: true,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(XDDQ_|WENDINGTAI_)/.test(key))),
        NODE_ENV: 'test', WENDINGTAI_PROJECT_ROOT: directory, XDDQ_RUNTIME_ROOT: runtime,
        XDDQ_OUTPUTS_ROOT: outputs, XDDQ_SCRIPTS_ROOT: path.join(directory, 'no-collectors'),
        XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'),
        XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
        XDDQ_HISTORY_DB: historyPath,
        WENDINGTAI_AUTH_DB: authPath, WENDINGTAI_ADMIN_SEED: path.join(directory, 'no-admin-seed.json'),
        WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin', WENDINGTAI_ADMIN_PASSWORD: password,
        WENDINGTAI_REQUIRE_ORIGIN: 'true', WENDINGTAI_AUDIT_ROOT: path.join(directory, 'logs'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = '', stderr = ''
    child.stderr?.on('data', chunk => { stderr += String(chunk) })
    const processChild = child
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => { processChild.kill(); reject(new Error(`fixture start timeout: ${stderr.slice(-500)}`)) }, 15000)
      processChild.once('error', error => { clearTimeout(timer); reject(error) })
      processChild.once('exit', () => { clearTimeout(timer); reject(new Error(`fixture exited: ${stderr.slice(-500)}`)) })
      processChild.stdout?.on('data', chunk => {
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
    const request = (route: string, init: RequestInit = {}) => fetch(`${base}${route}`, {
      ...init, headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(20000),
    })
    const historyRoute = `/api/admin/memberships/history?regionId=${regionId}&unionId=${unionId}`
    const readHistory = async (route = historyRoute) => {
      const response = await request(route)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      return await response.json() as AllianceMembershipHistoryPage
    }
    const db = new DatabaseSync(authPath)
    const expiry = '2099-01-01T00:00:00.000Z'
    try {
      db.prepare(`insert into site_alliance_memberships
        (region_id, union_id, alliance_id, alliance_name, expires_at, updated_at)
        values (?, ?, 8, '旧妖盟名', ?, ?)`).run(regionId, unionId, expiry, observedAt)
      expect(await readHistory()).toEqual({ rows: [], nextBeforeId: null })
      const response = await request('/api/admin/memberships')
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const { rows } = await response.json() as { rows: AllianceMembershipRow[] }
      expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ unionId, regionId, allianceName: '采集新妖盟名', totalPower: '400', active: true, expiresAt: expiry }),
        expect.objectContaining({ unionId: '3100555082', allianceName: '失败保留名', totalPower: '200' }),
        expect.objectContaining({ unionId: '3100405175', allianceName: '占位保留名', totalPower: '500' }),
      ]))
      // A second successful collection must be visible without restarting the process.
      results[0].alliance_name = '再次更名'
      results[0].total_power_raw = '600'
      await putJson(artifactPath, { completedAt: observedAt, results })
      const searched = await request(`/api/admin/memberships?q=${encodeURIComponent('再次更名')}`)
      expect(searched.status).toBe(200)
      expect((await searched.json() as { rows: AllianceMembershipRow[] }).rows).toEqual([
        expect.objectContaining({ unionId, regionId, allianceName: '再次更名', totalPower: '600', active: true, expiresAt: expiry }),
      ])
      expect(db.prepare('select expires_at from site_alliance_memberships where region_id=? and union_id=?')
        .get(regionId, unionId)).toMatchObject({ expires_at: expiry })
      const renewed = await request('/api/admin/memberships/renew', {
        method: 'POST', body: JSON.stringify({ regionId, unionId, kind: 'custom-days', days: 1 }),
      })
      expect(renewed.status).toBe(200)
      expect((await renewed.json() as { expiresAt: string }).expiresAt).toBe('2099-01-02T00:00:00.000Z')
      expect(db.prepare('select region_id,union_id,alliance_name from site_alliance_memberships').all())
        .toEqual([expect.objectContaining({ region_id: regionId, union_id: unionId, alliance_name: '再次更名' })])
      const historyAfterRenewal = {
        rows: [expect.objectContaining({
          operation: 'renew', duration: 1, unit: 'day', previousExpiresAt: expiry,
          expiresAt: '2099-01-02T00:00:00.000Z', operator: 'fixtureadmin',
        })],
        nextBeforeId: null,
      }
      expect(await readHistory()).toEqual(historyAfterRenewal)
      expect(await readHistory(`/api/admin/memberships/history?regionId=${regionId}&unionId=3100555082`))
        .toEqual({ rows: [], nextBeforeId: null })
      expect(await readHistory(`/api/admin/memberships/history?regionId=${regionId + 1}&unionId=${unionId}`))
        .toEqual({ rows: [], nextBeforeId: null })

      const insert = db.prepare(`insert into site_users (
        username, password_hash, base_role, game_role_id, game_role_name,
        alliance_id, alliance_name, region_id, region_name, union_id, created_at, updated_at
      ) select ?, password_hash, 'user', ?, ?, 8, '旧妖盟名', ?, '测试山头', ?, ?, ?
        from site_users where username = 'fixtureadmin'`)
      const selectedId = Number(insert.run('fixtureFormerMember', '300000001', '历史成员', regionId, unionId, observedAt, observedAt).lastInsertRowid)
      const otherId = Number(insert.run('fixtureBystander', '300000002', '其他用户', regionId, unionId, observedAt, observedAt).lastInsertRowid)
      const account = async (username: string) => {
        const response = await fetch(`${base}/api/user/login`, {
          method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        })
        expect(response.status).toBe(200)
        const accountCookie = response.headers.get('set-cookie')?.split(';')[0] || ''
        await response.arrayBuffer()
        return (route: string, init: RequestInit = {}) => fetch(`${base}${route}`, {
          ...init, headers: { Cookie: accountCookie, Origin: base, 'Content-Type': 'application/json' },
        })
      }
      const memberRequest = await account('fixtureFormerMember')
      const otherRequest = await account('fixtureBystander')

      // Two real website sessions in the same guild must have independent column preferences.
      const preferencesRoute = '/api/user/preferences/attribute-trend'
      const preferenceWrite = (accountId: number, columns: string[]): RequestInit => ({
        method: 'PUT', body: JSON.stringify({ accountId, columns }),
      })
      const assertPreferences = async (response: Response, accountId: number, columns: string[] | null) => {
        expect(response.status, await response.clone().text()).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(await response.json()).toEqual({ accountId, columns })
      }
      for (const init of [{}, preferenceWrite(selectedId, [])]) {
        const unauthenticated = await fetch(`${base}${preferencesRoute}`, {
          ...init, headers: { Origin: base, 'Content-Type': 'application/json' },
        })
        expect(unauthenticated.status).toBe(401)
        expect(await unauthenticated.json()).toMatchObject({ error: 'authentication_required' })
      }
      const selectedColumns = ['healDelta', 'spiritDelta', 'resistanceDelta', 'offenseDelta', 'damage_buff.current']
      await assertPreferences(await memberRequest(preferencesRoute), selectedId, null)
      await assertPreferences(await memberRequest(preferencesRoute, preferenceWrite(selectedId, selectedColumns)), selectedId, selectedColumns)
      await assertPreferences(await otherRequest(preferencesRoute), otherId, null)
      const stale = await otherRequest(preferencesRoute, preferenceWrite(selectedId, ['bonusDelta']))
      expect(stale.status).toBe(409)
      expect(await stale.json()).toMatchObject({ error: 'account_changed' })
      await assertPreferences(await otherRequest(preferencesRoute), otherId, null)
      const invalid = await memberRequest(preferencesRoute, preferenceWrite(selectedId, ['not_a_column']))
      expect(invalid.status).toBe(400)
      expect(await invalid.json()).toMatchObject({ error: 'invalid_attribute_trend_columns' })
      await assertPreferences(await otherRequest(preferencesRoute, preferenceWrite(otherId, [])), otherId, [])
      const otherNewSession = await account('fixtureBystander')
      await assertPreferences(await otherNewSession(preferencesRoute), otherId, [])
      expect(db.prepare('select columns_json from site_user_attribute_trend_preferences where user_id = ?').get(otherId))
        .toMatchObject({ columns_json: '[]' })
      await assertPreferences(await memberRequest(preferencesRoute), selectedId, selectedColumns)

      const historyDenied = await memberRequest(historyRoute)
      expect(historyDenied.status).toBe(403)
      await historyDenied.arrayBuffer()
      const route = `/api/admin/users/${selectedId}/personal-membership`
      const readMe = async (r: typeof memberRequest) => {
        const response = await r('/api/user/me')
        expect(response.status).toBe(200)
        return (await response.json() as { user: unknown }).user
      }
      expect(await readMe(memberRequest)).toMatchObject({ role: 'user' })
      const denied = await memberRequest(route, { method: 'POST', body: JSON.stringify({ kind: 'week' }) })
      expect(denied.status).toBe(403)
      await denied.arrayBuffer()
      const options = await request(route)
      expect(options.status).toBe(200)
      expect(options.headers.get('cache-control')).toBe('no-store')
      expect(await options.json()).toMatchObject({
        defaultGuild: { regionId, unionId }, candidates: [{ regionId, unionId, current: false }],
      })
      const granted = await request(route, { method: 'POST', body: JSON.stringify({ kind: 'week' }) })
      expect(granted.status).toBe(200)
      expect(await granted.json()).toMatchObject({ membership: { active: true, regionId, unionId } })
      expect(await readMe(memberRequest)).toMatchObject({
        role: 'member', region_id: regionId, union_id: unionId, personal_membership: { active: true },
      })
      expect(await readMe(otherRequest)).toMatchObject({ role: 'user' })
      expect(db.prepare('select expires_at from site_alliance_memberships where region_id=? and union_id=?')
        .get(regionId, unionId)).toMatchObject({ expires_at: '2099-01-02T00:00:00.000Z' })
      expect(await readHistory()).toEqual(historyAfterRenewal)

      const myHistoryRoute = '/api/user/membership-history'
      const readMyHistory = async (route = myHistoryRoute) => {
        const response = await memberRequest(route)
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        return await response.json() as UserAllianceMembershipHistoryPage
      }
      expect((await fetch(`${base}${myHistoryRoute}`)).status).toBe(401)
      const unavailable = await memberRequest(myHistoryRoute)
      expect(unavailable.status).toBe(404)
      expect(await unavailable.json()).toMatchObject({ error: 'current_alliance_not_found' })

      const firstEntry = (await readHistory()).rows[0]
      const otherUnion = '3100555082'
      const memberHistory = new DatabaseSync(historyPath)
      try {
        memberHistory.prepare(`update member_union_status set departed_at=null
          where player_id=? and region_id=? and union_id=?`).run('300000001', regionId, unionId)
        db.prepare('update site_alliance_memberships set expires_at=? where region_id=? and union_id=?')
          .run('2000-01-01T00:00:00.000Z', regionId, unionId)
        const { operator, ...userEntry } = firstEntry
        expect(operator).toBe('fixtureadmin')
        expect(await readMyHistory(`${myHistoryRoute}?regionId=${regionId}&unionId=${otherUnion}`))
          .toEqual({ allianceName: '采集新妖盟名', rows: [userEntry], nextBeforeId: null })

        const movedRegionId = regionId + 1
        memberHistory.prepare(`update member_union_status set region_id=?
          where player_id=? and region_id=? and union_id=?`)
          .run(movedRegionId, '300000001', regionId, unionId)
        expect(await readMyHistory()).toEqual({
          allianceName: '采集新妖盟名', rows: [userEntry], nextBeforeId: null,
        })
        expect(await readMyHistory(`${myHistoryRoute}?beforeId=${userEntry.id}`))
          .toMatchObject({ rows: [], nextBeforeId: null })

        memberHistory.prepare(`insert into member_union_status values (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(regionId, otherUnion, '300000001', '历史成员', '新妖盟', 310055, '2026-12-01 02:00:00', null)
        // Two simultaneously active guilds are not proof of either scope.
        expect((await memberRequest(myHistoryRoute)).status).toBe(404)
        memberHistory.prepare(`update member_union_status set departed_at=?
          where player_id=? and region_id=? and union_id=?`)
          .run('2026-12-01 01:30:00', '300000001', movedRegionId, unionId)
        expect(await readMyHistory()).toEqual({ allianceName: '新妖盟', rows: [], nextBeforeId: null })

        const newGuildRenewal = await request('/api/admin/memberships/renew', {
          method: 'POST', body: JSON.stringify({ regionId, unionId: otherUnion, kind: 'custom-days', days: 3 }),
        })
        expect(newGuildRenewal.status).toBe(200)
        await newGuildRenewal.arrayBuffer()
        expect(await readMyHistory(`${myHistoryRoute}?unionId=${unionId}`)).toMatchObject({
          allianceName: '新妖盟',
          rows: [{ operation: 'open', duration: 3, unit: 'day' }],
          nextBeforeId: null,
        })
        expect((await memberRequest(`${myHistoryRoute}?beforeId=${firstEntry.id}`)).status).toBe(400)
        expect((await memberRequest(`${myHistoryRoute}?beforeId=0`)).status).toBe(400)

        const insertHistory = db.prepare(`insert into site_alliance_membership_history
          (region_id,union_id,operation,unit,duration,previous_expires_at,expires_at,occurred_at,operator)
          values (?,?,'renew','day',1,?,?,?,'fixtureadmin')`)
        for (let i = 0; i < 20; i++) {
          insertHistory.run(regionId, otherUnion, expiry, '2099-01-02T00:00:00.000Z', observedAt)
        }
        const firstPage = await readMyHistory()
        expect(firstPage.rows).toHaveLength(20)
        expect(firstPage.nextBeforeId).toBe(firstPage.rows[19].id)
        expect(firstPage.rows.every(row => !('operator' in row))).toBe(true)
        expect(await readMyHistory(`${myHistoryRoute}?beforeId=${firstPage.nextBeforeId}`)).toMatchObject({
          rows: [{ duration: 3 }], nextBeforeId: null,
        })
        memberHistory.prepare(`update member_union_status set departed_at=?
          where player_id=? and region_id=? and union_id=?`)
          .run('2026-12-01 03:00:00', '300000001', regionId, otherUnion)
        expect((await memberRequest(myHistoryRoute)).status).toBe(404)
      } finally {
        memberHistory.close()
      }

      const deleteRoute = `/api/admin/users/${selectedId}`
      const deniedDelete = await otherRequest(deleteRoute, { method: 'DELETE' })
      expect(deniedDelete.status).toBe(403)
      await deniedDelete.arrayBuffer()
      const originDenied = await fetch(`${base}${deleteRoute}`, {
        method: 'DELETE', headers: { Cookie: cookie, Origin: 'https://other.invalid' },
      })
      expect(originDenied.status).toBe(403)
      await originDenied.arrayBuffer()
      expect(await readMe(memberRequest)).toMatchObject({ role: 'member' })

      const deleted = await request(deleteRoute, { method: 'DELETE' })
      expect(deleted.status).toBe(200)
      expect(await deleted.json()).toEqual({ ok: true, userId: selectedId, revokedSessions: 1 })
      const revokedSession = await memberRequest('/api/user/me')
      expect(revokedSession.status).toBe(401)
      await revokedSession.arrayBuffer()
      expect(await readMe(otherRequest)).toMatchObject({ role: 'user' })
      const duplicateDelete = await request(deleteRoute, { method: 'DELETE' })
      expect(duplicateDelete.status).toBe(404)
      await duplicateDelete.arrayBuffer()
      expect(await readHistory()).toEqual(historyAfterRenewal)

      const bulkPreviewRoute = '/api/admin/memberships/bulk-preview'
      const bulkRenewRoute = '/api/admin/memberships/bulk-renew'
      const post = (data: object): RequestInit => ({ method: 'POST', body: JSON.stringify(data) })
      const bulk = { scope: 'all', days: 3 }
      for (const path of [bulkPreviewRoute, bulkRenewRoute]) {
        const deniedBulk = await otherRequest(path, post(bulk))
        expect(deniedBulk.status).toBe(403)
        await deniedBulk.arrayBuffer()
      }
      const invalidBulk = await request(bulkPreviewRoute, post({ ...bulk, days: 1.5 }))
      expect(invalidBulk.status).toBe(400)
      await invalidBulk.arrayBuffer()
      const previewResponse = await request(`${bulkPreviewRoute}?q=${encodeURIComponent('再次更名')}`, post(bulk))
      expect(previewResponse.status).toBe(200)
      const preview = await previewResponse.json() as { previewToken: string }
      expect(preview).toMatchObject({ ...bulk, total: 3, active: 1, expired: 1, unopened: 1 })
      expect(await readHistory()).toEqual(historyAfterRenewal)
      const confirmBulk = post({ ...bulk, previewToken: preview.previewToken })
      const [firstBulk, duplicateBulk] = await Promise.all([
        request(bulkRenewRoute, confirmBulk), request(bulkRenewRoute, confirmBulk),
      ])
      expect([firstBulk.status, duplicateBulk.status].sort()).toEqual([200, 409])
      const applied = firstBulk.ok ? firstBulk : duplicateBulk
      const rejected = firstBulk.ok ? duplicateBulk : firstBulk
      expect(await applied.json()).toEqual({ updated: 3 })
      expect(await rejected.json()).toMatchObject({ error: 'membership_preview_stale' })
      expect((await readHistory()).rows[0]).toMatchObject({ operation: 'renew', duration: 3, unit: 'day' })
      expect((await readHistory(`/api/admin/memberships/history?regionId=${regionId}&unionId=3100405175`)).rows)
        .toEqual([expect.objectContaining({ operation: 'open', duration: 3, unit: 'day' })])
    } finally { db.close() }
    const anonymous = await fetch(`${base}/api/admin/memberships`)
    expect(anonymous.status).toBe(403)
    await anonymous.arrayBuffer()
  } finally {
    if (child) await stop(child)
    if (path.dirname(directory) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith('xddq-membership-catalog-')) {
      throw new Error('unsafe fixture cleanup')
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}, 60000)
