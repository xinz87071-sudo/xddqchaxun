import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { SiteAuthService } from './siteAuth.ts'
import { DatabaseSync } from 'node:sqlite'

// Clean generated runtime only. No real WeChat login, credentials or collection.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const prefix = 'wendingtai-mini-review-http-'
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')

async function removeFixture(directory: string) {
  if (path.dirname(directory) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith(prefix)) throw new Error('Refusing non-fixture cleanup')
  await rm(directory, { recursive: true, force: true })
}

it('reuses one review code through real HTTP handlers, serves reads and denies writes/exports before mutation', async () => {
  const directory = path.resolve(await mkdtemp(path.join(os.tmpdir(), prefix)))
  let child: ChildProcess | undefined
  let auth: SiteAuthService | undefined
  try {
    const runtime = path.join(directory, 'runtime')
    const output = path.join(runtime, 'outputs', 'full_union_pool')
    await mkdir(output, { recursive: true })
    const observedAt = new Date().toISOString()
    const guild = { regionId: 1, regionName: 'fixture山1-山20', unionId: '3100019999', allianceName: 'fixture榜一盟' }
    const visitingGuild = { unionId: '3100018888', allianceName: 'fixture乙盟', memberName: 'fixture乙盟成员' }
    await writeFile(path.join(directory, 'regions.json'), JSON.stringify([{ id: 1, name: guild.regionName, bid: 310001, eid: 310020, size: 20 }]))
    await writeFile(path.join(directory, 'mountains.json'), JSON.stringify({ mountains: [{ sid: 1, name: 'fixture山', bid: 310001, eid: 310020 }] }))
    const artifact = path.join(output, 'full_union_data_latest.json')
    await writeFile(artifact, JSON.stringify({ completedAt: observedAt, results: [
      { status: 'success', union_id: guild.unionId, server_id: 310001, source_region_id: 1, alliance_name: guild.allianceName, total_power_raw: '999000000', member_count: 1, queried_at: observedAt },
      { status: 'success', union_id: visitingGuild.unionId, server_id: 310001, source_region_id: 1, alliance_name: visitingGuild.allianceName, total_power_raw: '500000000', member_count: 0, queried_at: observedAt },
    ] }))
    const historyDbPath = path.join(directory, 'history.sqlite3')
    execFileSync(python, [path.join(root, 'runtime/scripts/history_db.py'), '--db-path', historyDbPath, 'import-full-union-pool', '--artifact', artifact], { windowsHide: true })
    const db = new DatabaseSync(historyDbPath)
    db.prepare(`insert into member_union_status
      (region_id,union_id,player_id,server_id,player_name,union_name,last_power,first_seen_at,last_seen_at)
      values (1,?,'31000112345',310001,'fixture成员',?,'999000000',?,?)`).run(guild.unionId, guild.allianceName, observedAt, observedAt)
    const extraAttributes = { attack: '9007199254740993123456789', dodge: '0', resist_crit: '23161' }
    db.prepare(`insert into member_latest_attributes
      (player_id,region_id,union_id,updated_at,extra_attributes)
      values ('31000112345',1,?,?,?)`).run(guild.unionId, observedAt,
        JSON.stringify({ 攻击: extraAttributes.attack, 闪避: 0, 抗暴击: '23161', 未知: '55' }))
    db.close()
    const authDbPath = path.join(directory, 'auth.sqlite3')
    const adminSeedPath = path.join(directory, 'fixture-admin.json')
    await writeFile(adminSeedPath, JSON.stringify({ username: 'review_fixture_admin', password: 'FixtureAdmin12345', displayName: 'fixture管理员' }))
    auth = new SiteAuthService({ authDbPath, historyDbPath, adminSeedPath, miniIdentitySecret: 'fixture-only-review-secret' })
    const review = auth.createMiniReviewBindingCode(guild)
    const tokens = Array.from({ length: 3 }, (_, i) => auth!.issueMiniToken(`fixture-openid-${i}`).token)
    const registrationGuest = auth.issueMiniToken('fixture-registration-openid')
    const accountGuest = auth.issueMiniToken('fixture-existing-account-openid')
    const otherGuest = auth.issueMiniToken('fixture-other-openid')
    for (const name of ['application', 'crossProjectionWorker', 'crossProjectionStoreWorker']) {
      await build({ entryPoints: [path.join(root, 'server', `${name}.ts`)], outfile: path.join(directory, `${name}.mjs`), bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent' })
    }
    await writeFile(path.join(directory, 'bootstrap.mjs'), `
      import { createServer } from 'node:http';
      import { createWendingtaiApplication } from ${JSON.stringify(pathToFileURL(path.join(directory, 'application.mjs')).href)};
      const app=createWendingtaiApplication(); const server=createServer(app.handler);
      server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:server.address().port})));
      process.stdin.once('data',()=>{server.closeAllConnections();server.close(()=>{app.close();process.exit(0)})});
    `)
    child = spawn(process.execPath, [path.join(directory, 'bootstrap.mjs')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_'))),
        NODE_ENV: 'test', WENDINGTAI_PROJECT_ROOT: directory, XDDQ_RUNTIME_ROOT: runtime,
        XDDQ_SCRIPTS_ROOT: path.join(root, 'runtime/scripts'), XDDQ_PYTHON: python,
        XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'), XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
        XDDQ_HISTORY_DB: historyDbPath, WENDINGTAI_AUTH_DB: authDbPath,
        WENDINGTAI_ADMIN_SEED: path.join(directory, 'no-admin.json'),
        WENDINGTAI_MINI_IDENTITY_SECRET: 'fixture-only-review-secret',
        WENDINGTAI_MINI_REWARDED_AD_UNIT_ID: 'adunit-fixture',
        WENDINGTAI_REQUIRE_ORIGIN: 'true',
        WENDINGTAI_AUDIT_ROOT: path.join(directory, 'logs'),
      },
    })
    const running = child
    let stderr = ''
    running.stderr!.on('data', chunk => { stderr += String(chunk) })
    const port = await new Promise<number>((resolve, reject) => {
      let stdout = ''
      const timer = setTimeout(() => reject(new Error(`fixture timeout: ${stderr}`)), 20_000)
      running.once('error', error => { clearTimeout(timer); reject(error) })
      running.once('exit', () => { clearTimeout(timer); reject(new Error(`fixture exited: ${stderr}`)) })
      running.stdout!.on('data', chunk => {
        stdout += String(chunk)
        const match = stdout.match(/\{"port":(\d+)\}/)
        if (match) { clearTimeout(timer); resolve(Number(match[1])) }
      })
    })
    const base = `http://127.0.0.1:${port}`
    const request = (route: string, token: string, method = 'GET', body?: unknown, cookie?: string) => fetch(`${base}${route}`, {
      method, headers: { Authorization: `Bearer ${token}`, Origin: base, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20_000),
    })
    for (const token of tokens) {
      for (let repeat = 0; repeat < 2; repeat += 1) {
        const claim = await request('/api/mini/binding/claim', token, 'POST', { code: review.code })
        expect(claim.status).toBe(200)
      }
      const me = await request('/api/mini/me', token)
      expect(me.status).toBe(200)
      expect(await me.json()).toMatchObject({ identity: { bound: true, reviewAccess: true, siteUser: { username: '绑定账号', alliance_name: guild.allianceName, region_id: guild.regionId, union_id: guild.unionId } } })
    }
    expect(auth.getMiniReviewBindingCode(review.id)?.identityCount).toBe(3)
    const ranking = await request('/api/mini/data/rankings?board=leader_power', tokens[0])
    expect(ranking.status, await ranking.clone().text()).toBe(200)
    const ranked = await ranking.json() as { board: string; rows: Array<{ playerId: string }> }
    expect(ranked.board).toBe('leader_power')
    expect(ranked.rows).toHaveLength(1)
    expect(ranked.rows[0].playerId).toBeTruthy()
    const detail = await request(`/api/mini/data/cross/1/union/${guild.unionId}`, tokens[0])
    expect(detail.status, await detail.clone().text()).toBe(200)
    expect(await detail.json()).toMatchObject({ access: { premium: true, ownGuild: false, canExportMembers: false, canConfigureRatingAccount: false, exportOptions: [] } })
    for (const [route, method] of [
      [`/api/mini/data/cross/1/union/${guild.unionId}/export`, 'GET'],
      [`/local-data/cross/1/union/${guild.unionId}/export`, 'GET'],
      [`/api/mini/data/cross/1/union/${guild.unionId}/rating-account`, 'POST'],
      [`/local-data/cross/1/union/${guild.unionId}/rating-account`, 'POST'],
      ['/local-admin/daily-update-status', 'GET'],
      ['/api/mini/data/guild/trends', 'GET'],
      ['/api/mini/data/alliance-planner/members', 'GET'],
      ['/api/mini/data/alliance-planner/saved', 'GET'],
      ['/api/mini/data/alliance-planner/jobs', 'POST'],
      ['/api/mini/data/cross/merge-simulation', 'GET'],
      ['/api/mini/data/cross/merge-simulation', 'POST'],
      [`/api/mini/data/guild/trends?regionId=1&unionId=${visitingGuild.unionId}`, 'GET'],
      ['/api/mini/data/guild/supreme-lines?regionId=1&unionId=3100019999', 'GET'],
      ['/api/mini/account/membership-history', 'GET'],
      ['/api/mini/account/password', 'POST'],
      ['/api/mini/preferences/attribute-trend', 'GET'],
      ['/api/mini/preferences/attribute-trend', 'POST'],
      ['/api/mini/registration/discovery', 'POST'],
    ]) {
      const denied = await request(route, tokens[0], method, method === 'POST' ? {} : undefined)
      expect(denied.status).toBe(403)
      expect(await denied.json()).toMatchObject({ error: 'mini_review_read_only' })
    }
    const deniedWebsite = await request('/api/mini/binding/code', tokens[0], 'POST', {})
    expect(deniedWebsite.status).toBe(401)
    const login = await fetch(`${base}/api/user/login`, {
      method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'review_fixture_admin', password: 'FixtureAdmin12345' }),
    })
    expect(login.status).toBe(200)
    const cookie = login.headers.get('set-cookie')!.split(';')[0]
    const mixedDetail = await request(`/api/mini/data/cross/1/union/${guild.unionId}`, tokens[0], 'GET', undefined, cookie)
    const mixedData = await mixedDetail.json() as { access: { canExportMembers: boolean; canConfigureRatingAccount: boolean }; manualRatingManagement?: unknown }
    expect(mixedData.access).toMatchObject({ canExportMembers: false, canConfigureRatingAccount: false })
    expect(mixedData.manualRatingManagement).toBeUndefined()
    const mixedAdmin = await request('/local-admin/daily-update-status', tokens[0], 'GET', undefined, cookie)
    expect(mixedAdmin.status).toBe(403)
    const mixedDiscovery = await fetch(`${base}/api/mini/registration/discovery`, {
      method: 'POST', headers: { Authorization: `Bearer ${tokens[0]}`, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ unionId: guild.unionId }),
    })
    expect(mixedDiscovery.status).toBe(403)
    expect(await mixedDiscovery.json()).toMatchObject({ error: 'mini_review_read_only' })
    auth.revokeMiniReviewBindingCode(review.id)
    const revoked = await request('/api/mini/me', tokens[1])
    expect(await revoked.json()).toMatchObject({ identity: { bound: false, siteUser: null } })
    const lostRead = await fetch(`${base}/api/mini/data/rankings?board=leader_power`, {
      headers: { Authorization: `Bearer ${tokens[1]}`, 'x-wendingtai-visit': 'fixture-downgrade-visit' },
    })
    expect(lostRead.status).toBe(200)
    const downgradedPoints = await request('/api/mini/points', tokens[1])
    expect(await downgradedPoints.json()).toMatchObject({ points: { base: 3, remaining: 2, unlimited: false } })
    const retry = await request('/api/mini/binding/claim', tokens[2], 'POST', { code: review.code })
    expect(retry.status).toBe(410)

    const miniRequest = (route: string, token?: string, body?: unknown) => fetch(`${base}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    })
    const anonymousPoints = await miniRequest('/api/mini/points')
    expect(anonymousPoints.status).toBe(401)
    expect(await anonymousPoints.json()).toMatchObject({ error: 'authentication_required' })
    const regions = await miniRequest('/api/registration/regions')
    expect(regions.status).toBe(200)
    expect(await regions.json()).toMatchObject({ rows: expect.arrayContaining([expect.objectContaining({ id: guild.regionId })]) })
    const alliances = await miniRequest(`/api/registration/regions/${guild.regionId}/alliances`)
    expect(alliances.status).toBe(200)
    expect(await alliances.json()).toMatchObject({ rows: expect.arrayContaining([expect.objectContaining({ unionId: guild.unionId })]) })
    const role = { regionId: guild.regionId, unionId: guild.unionId, gameRoleId: '31000112345', gameRoleName: 'fixture成员' }
    const credentials = { username: 'mini_http_fixture', password: 'FixtureRegistration123' }
    const miniPoints = async (token: string) => (await miniRequest('/api/mini/points', token)).json()
    const preferences = '/api/mini/preferences/attribute-trend'
    const guestOwner = { identityId: registrationGuest.identity.identityId, accountId: null }
    const guestColumns = ['damage_buff.current', 'healDelta']
    expect((await miniRequest(preferences)).status).toBe(401)
    expect((await miniRequest(preferences, undefined, {})).status).toBe(401)
    const initial = await miniRequest(preferences, registrationGuest.token)
    expect(initial.headers.get('cache-control')).toBe('no-store')
    expect(await initial.json()).toEqual({ ...guestOwner, columns: null })
    const guestWrite = { ...guestOwner, columns: guestColumns }
    expect((await miniRequest(preferences, registrationGuest.token, guestWrite)).status).toBe(200)
    expect((await miniRequest(preferences, otherGuest.token, guestWrite)).status).toBe(409)
    expect(await (await miniRequest(preferences, otherGuest.token)).json()).toMatchObject({ columns: null })
    expect(await (await miniRequest(preferences, registrationGuest.token)).json()).toEqual(guestWrite)
    expect((await miniRequest(preferences, registrationGuest.token, { ...guestOwner, columns: ['unknown'] })).status).toBe(400)
    expect((await miniRequest(preferences, registrationGuest.token, { ...guestOwner, columns: null })).status).toBe(400)
    const visitHeaders = { 'x-wendingtai-visit': 'fixture-points-visit' }
    const guestData = (route: string, token = registrationGuest.token) => fetch(`${base}/api/mini/data${route}`, {
      headers: { Authorization: `Bearer ${token}`, ...visitHeaders }, signal: AbortSignal.timeout(20_000),
    })
    expect(await miniPoints(registrationGuest.token)).toMatchObject({ points: { base: 3, remaining: 3, adUnitId: 'adunit-fixture' } })
    expect((await guestData('/rankings?board=alliance_power&preview=1')).status).toBe(200)
    expect((await guestData('/cross/regions')).status).toBe(200)
    expect((await guestData('/cross/1/union/no-such-guild')).status).toBe(404)
    expect(await miniPoints(registrationGuest.token)).toMatchObject({ points: { remaining: 3 } })
    const guildRoute = `/cross/1/union/${guild.unionId}`
    const guestDetail = await guestData(guildRoute)
    expect(guestDetail.status, await guestDetail.clone().text()).toBe(200)
    expect(await guestDetail.json()).toMatchObject({
      access: { premium: false, pointsRead: true, canExportMembers: false },
      members: [{ id: expect.any(String) }],
    })
    expect((await guestData(guildRoute)).status).toBe(200)
    expect((await guestData(`/cross/1/${guild.unionId}/power-history`)).status).toBe(200)
    expect((await guestData(`${guildRoute}/export`)).status).toBe(403)
    expect(await miniPoints(registrationGuest.token)).toMatchObject({ points: { remaining: 2 } })
    const checked = await miniRequest('/api/mini/registration/member/verify', registrationGuest.token, role)
    expect(checked.status, await checked.clone().text()).toBe(200)
    expect(await checked.json()).toEqual({ ok: true })
    const registered = await miniRequest('/api/mini/auth/register', registrationGuest.token, { ...role, ...credentials })
    expect(registered.status, await registered.clone().text()).toBe(201)
    expect(registered.headers.get('set-cookie')).toBeNull()
    const result = await registered.json() as { token: string; identity: { identityId: number; siteUser: { id: number } } }
    expect(result.identity).toMatchObject({
      identityId: registrationGuest.identity.identityId,
      bound: true,
      siteUser: { username: credentials.username, role_id: role.gameRoleId },
    })
    expect((await miniRequest('/api/mini/me', registrationGuest.token)).status).toBe(401)
    const me = await miniRequest('/api/mini/me', result.token)
    expect(me.status).toBe(200)
    expect(await me.json()).toMatchObject({ identity: result.identity })
    const websiteLogin = await fetch(`${base}/api/user/login`, {
      method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials), signal: AbortSignal.timeout(20_000),
    })
    expect(websiteLogin.status, await websiteLogin.clone().text()).toBe(200)
    expect(websiteLogin.headers.get('set-cookie')).toBeTruthy()
    expect(await websiteLogin.json()).toMatchObject({ ok: true, user: result.identity.siteUser })
    const webCookie = websiteLogin.headers.get('set-cookie')!.split(';')[0]
    const accountId = result.identity.siteUser.id
    const boundOwner = { ...guestOwner, accountId }
    const webPreferences = (columns?: string[]) => fetch(`${base}/api/user/preferences/attribute-trend`, {
      method: columns ? 'PUT' : 'GET',
      headers: { Cookie: webCookie, Origin: base, 'Content-Type': 'application/json' },
      ...(columns ? { body: JSON.stringify({ accountId, columns }) } : {}),
    })
    // A guest's draft must not be written into the newly bound website account.
    expect((await miniRequest(preferences, result.token, guestWrite)).status).toBe(409)
    expect(await (await miniRequest(preferences, result.token)).json()).toEqual({ ...boundOwner, columns: null })
    const pairs = ['healDelta', 'spiritDelta', 'resistanceDelta', 'offenseDelta']
    expect((await webPreferences(pairs)).status).toBe(200)
    expect(await (await miniRequest(preferences, result.token)).json()).toEqual({ ...boundOwner, columns: pairs })
    const cleared = await miniRequest(preferences, result.token, { ...boundOwner, columns: [] })
    expect(cleared.headers.get('x-wendingtai-points')).toBeNull()
    expect(await cleared.json()).toEqual({ ...boundOwner, columns: [] })
    expect(await (await webPreferences()).json()).toEqual({ accountId, columns: [] })
    const webData = (route: string, visit = 'fixture-website-visit') => fetch(`${base}/local-data${route}`, {
      headers: { Cookie: webCookie, 'x-wendingtai-visit': visit }, signal: AbortSignal.timeout(20_000),
    })
    const webPoints = async () => (await fetch(`${base}/api/user/points`, { headers: { Cookie: webCookie } })).json()
    expect(await webPoints()).toMatchObject({ points: { base: 5, remaining: 4 } })
    for (const route of ['/status?home=1', '/rankings?board=alliance_power&preview=1']) {
      const response = await webData(route)
      expect(response.status).toBe(200)
      expect(response.headers.get('x-wendingtai-points')).toBeNull()
      await response.json()
    }
    expect(await webPoints()).toMatchObject({ points: { remaining: 4 } })
    expect(await miniPoints(result.token)).toEqual(expect.objectContaining({ points: expect.objectContaining({ remaining: 4 }) }))
    // The same guest identity already paid for this guild before binding.
    const reopened = await webData(guildRoute, 'another-browser-visit')
    expect(reopened.status).toBe(200)
    expect(reopened.headers.get('x-wendingtai-points')).toBeNull()
    const search = await webData('/search?q=fixture&scope=all&stream=1')
    expect(search.headers.get('x-wendingtai-points')).toBe('charged')
    expect(search.headers.get('x-wendingtai-points-remaining')).toBe('3')
    expect(search.status, await search.clone().text()).toBe(200)
    expect(await search.text()).toContain('"type":"done"')
    expect((await webData('/cross/regions?q=fixture&search=1')).status).toBe(200)
    expect((await webData('/search?q=fixture&scope=members&offset=50')).status).toBe(200)
    expect(await miniPoints(result.token)).toMatchObject({ points: { remaining: 3 } })
    expect((await guestData('/search?q=FIXTURE&scope=members', result.token)).headers.get('x-wendingtai-points')).toBeNull()
    const empty = await webData('/search?q=other&scope=members')
    expect(empty.status).toBe(200)
    expect(await empty.json()).toMatchObject({ members: [], alliances: [], regions: [] })
    expect(empty.headers.get('x-wendingtai-points')).toBeNull()
    const emptyStream = await webData('/search?q=noSuchUserHere&scope=all&stream=1')
    expect(await emptyStream.text()).toContain('"type":"done"')
    expect(emptyStream.headers.get('x-wendingtai-points')).toBeNull()
    expect((await webData('/cross/regions?q=noSuchGuild&search=1')).headers.get('x-wendingtai-points')).toBeNull()
    expect(await webPoints()).toMatchObject({ points: { remaining: 3, adEnabled: true } })
    const ownPaid = await guestData('/guild/trends', result.token)
    expect(ownPaid.status, await ownPaid.clone().text()).toBe(200)
    expect(ownPaid.headers.get('x-wendingtai-points')).toBe('charged')
    expect(ownPaid.headers.get('x-wendingtai-points-remaining')).toBe('2')
    const ownReopened = await webData(`/guild/trends?regionId=1&unionId=${guild.unionId}`)
    expect(ownReopened.status).toBe(200)
    expect(ownReopened.headers.get('x-wendingtai-points')).toBeNull()
    expect(await miniPoints(result.token)).toMatchObject({ points: { remaining: 2 } })

    const trendQuery = `?regionId=1&unionId=${visitingGuild.unionId}`
    const miniTrendPath = `/api/mini/data/guild/trends${trendQuery}`
    expect((await miniRequest(miniTrendPath, otherGuest.token)).status).toBe(200)
    expect(await miniPoints(otherGuest.token)).toMatchObject({ points: { remaining: 3 } })

    const trendDb = new DatabaseSync(historyDbPath)
    try {
      trendDb.prepare(`insert into member_union_status
        (region_id,union_id,player_id,server_id,player_name,union_name,last_power,first_seen_at,last_seen_at)
        values (1,?,'31000167890',310001,?,?,'500000000',?,?)`)
        .run(visitingGuild.unionId, visitingGuild.memberName, visitingGuild.allianceName, observedAt, observedAt)
    } finally {
      trendDb.close()
    }
    const freeSelection = await webData(`${guildRoute}?selection=1`)
    const secondSelection = await webData(`/cross/1/union/${visitingGuild.unionId}?selection=1`)
    expect(freeSelection.status).toBe(200)
    expect(secondSelection.status, await secondSelection.clone().text()).toBe(200)
    const firstMember = (await freeSelection.json() as { members: Array<{ id: string }> }).members[0]
    expect(firstMember).not.toHaveProperty('extra_attributes')
    const secondMember = (await secondSelection.json() as { members: Array<{ id: string }> }).members[0]
    expect(firstMember).not.toHaveProperty('damage_buff')
    expect(secondMember).not.toHaveProperty('damage_buff')
    expect(await webPoints()).toMatchObject({ points: { remaining: 2 } })
    const comparison = new URLSearchParams([
      ['player', `1/${guild.unionId}/${firstMember.id}`],
      ['player', `1/${visitingGuild.unionId}/${secondMember.id}`],
    ])
    expect((await webData('/compare?player=invalid')).status).toBe(400)
    const compared = await webData(`/compare?${comparison}`)
    expect(compared.status, await compared.clone().text()).toBe(200)
    expect(await compared.json()).toMatchObject({ rows: [{ member: { id: firstMember.id } }, { member: { id: secondMember.id } }] })
    expect(compared.headers.get('x-wendingtai-points-remaining')).toBe('1')
    const reversed = new URLSearchParams([...comparison.entries()].reverse())
    const repeated = await guestData(`/compare?${reversed}`, result.token)
    expect(repeated.status).toBe(200)
    expect(repeated.headers.get('x-wendingtai-points')).toBeNull()
    expect(await miniPoints(result.token)).toMatchObject({ points: { remaining: 1 } })
    expect((await guestData(`/guild/trends${trendQuery}`, result.token)).status).toBe(200)
    expect(await webPoints()).toMatchObject({ points: { remaining: 0 } })
    expect((await miniRequest(preferences, result.token, { ...boundOwner, columns: pairs })).status).toBe(200)
    expect(await (await webPreferences()).json()).toEqual({ accountId, columns: pairs })
    expect(await webPoints()).toMatchObject({ points: { remaining: 0 } })
    expect((await guestData('/cross/regions', result.token)).status).toBe(200)
    const exhausted = await webData('/rankings?board=leader_power')
    expect(exhausted.status).toBe(429)
    expect(exhausted.headers.get('x-wendingtai-points')).toBe('exhausted')
    expect(exhausted.headers.get('x-wendingtai-points-ads')).toBe('5')
    expect((await webData(guildRoute, 'at-zero-same-guild')).status).toBe(200)
    expect((await webData('/search?q=noSuchPlayer&scope=members')).status).toBe(200)
    expect(await exhausted.json()).toMatchObject({ error: 'personal_points_exhausted', points: { remaining: 0 } })
    const startAd = await miniRequest('/api/mini/points/ad/start', result.token, {})
    expect(startAd.status).toBe(200)
    const { attempt } = await startAd.json() as { attempt: string }
    expect((await miniRequest('/api/mini/points/ad/complete', result.token, { attempt, isEnded: false })).status).toBe(409)
    expect((await miniRequest('/api/mini/points/ad/complete', otherGuest.token, { attempt, isEnded: true })).status).toBe(409)
    for (let repeat = 0; repeat < 2; repeat++) {
      expect((await miniRequest('/api/mini/points/ad/complete', result.token, { attempt, isEnded: true })).status).toBe(200)
    }
    expect(await webPoints()).toMatchObject({ points: { remaining: 5, adClaims: 1 } })
    // Expire just the local fixture's initial guild receipt to test non-member own-guild charging.
    const ledger = new DatabaseSync(authDbPath)
    try {
      const expired = ledger.prepare(`UPDATE mini_point_spends SET created_at = ? WHERE identity_id = ? AND activity = ?`)
        .run(Date.now() - 301_000, result.identity.identityId, `guild:1:${guild.unionId}`)
      expect(expired.changes).toBe(1)
    } finally { ledger.close() }
    const ownDetail = await webData(guildRoute, 'own-guild-after-five-minutes')
    expect(ownDetail.headers.get('x-wendingtai-points-remaining')).toBe('4')
    expect(await ownDetail.json()).toMatchObject({ access: { ownGuild: true }, members: [{ extra_attributes: extraAttributes }] })
    const ownMini = await guestData(guildRoute, result.token)
    expect(ownMini.status).toBe(200)
    expect(await ownMini.json()).toMatchObject({ members: [{ extra_attributes: extraAttributes }] })
    expect(ownMini.headers.get('x-wendingtai-points')).toBeNull()
    expect(await miniPoints(result.token)).toMatchObject({ points: { remaining: 4 } })
    const fixtureAdmin = auth.login('review_fixture_admin', 'FixtureAdmin12345').user
    auth.renewPersonalMembership(fixtureAdmin, result.identity.siteUser.id, { kind: 'week' })
    const memberState = await miniRequest('/api/mini/me', result.token)
    expect(await memberState.json()).toMatchObject({ identity: { siteUser: { role: 'member', union_id: guild.unionId } } })
    expect(await webPoints()).toMatchObject({ points: { unlimited: true, remaining: 4, adEnabled: false } })
    expect(await miniPoints(result.token)).toMatchObject({ points: { unlimited: true, adUnitId: '' } })
    const historyFixture = new DatabaseSync(historyDbPath)
    try {
      historyFixture.prepare(`insert into member_daily_history
        (player_id, recorded_day, recorded_at, region_id, union_id, server_id, player_name, fight_power, extra_attributes)
        values ('31000112345', ?, ?, 1, ?, 310001, 'fixture成员', '999000000', ?)`)
        .run(observedAt.slice(0, 10), observedAt, guild.unionId, JSON.stringify({ 闪避: '0', 生命: '9007199254740993123' }))
    } finally {
      historyFixture.close()
    }
    const historyRoute = `/cross/1/${guild.unionId}/member/${firstMember.id}/history?days=30`
    const detailed = await webData(historyRoute + '&all=1')
    expect(await detailed.json()).toMatchObject({ rows: [{ extra_attributes: { dodge: '0', hp: '9007199254740993123' } }] })
    const chart = await guestData(historyRoute, result.token)
    const chartRows = (await chart.json() as { rows: unknown[] }).rows
    expect(chartRows).toHaveLength(1)
    expect(chartRows[0]).not.toHaveProperty('extra_attributes')
    const attributeSearch = await webData('/search?q=fixture&scope=members')
    // Both seeded player names contain "fixture". Check the intended player, not a singleton search result.
    expect(await attributeSearch.json()).toMatchObject({ members: expect.arrayContaining([
      expect.objectContaining({name:'fixture成员', extraAttributes}),
    ]) })
    const visitingTrend = await miniRequest(miniTrendPath, result.token)
    expect(visitingTrend.status, await visitingTrend.clone().text()).toBe(200)
    expect(await visitingTrend.json()).toMatchObject({
      guildName: visitingGuild.allianceName, memberCount: 1,
      power: { rows: [{ name: visitingGuild.memberName }] },
    })
    const ownTrend = await miniRequest('/api/mini/data/guild/trends', result.token)
    expect(ownTrend.status).toBe(200)
    expect(await ownTrend.json()).toMatchObject({ guildName: guild.allianceName })
    const missingTarget = await miniRequest('/api/mini/data/guild/trends?regionId=1', result.token)
    expect(missingTarget.status).toBe(400)
    expect(await missingTarget.json()).toMatchObject({ error: 'invalid_guild_target' })
    const websiteTrend = await fetch(`${base}/local-data/guild/trends${trendQuery}`, {
      headers: { Cookie: websiteLogin.headers.get('set-cookie')!.split(';')[0] },
      signal: AbortSignal.timeout(20_000),
    })
    expect(websiteTrend.status).toBe(200)
    expect(await websiteTrend.json()).toMatchObject({
      guildName: visitingGuild.allianceName, memberCount: 1,
      power: { rows: [{ name: visitingGuild.memberName }] },
    })

    const membershipHistory = '/api/mini/account/membership-history'
    const passwordPath = '/api/mini/account/password'
    const history = await miniRequest(membershipHistory, result.token)
    expect(history.status, await history.clone().text()).toBe(200)
    expect(await history.json()).toMatchObject({ allianceName: guild.allianceName, rows: [], nextBeforeId: null })
    expect((await miniRequest(membershipHistory, otherGuest.token)).status).toBe(403)
    const supreme = await miniRequest('/api/mini/data/guild/supreme-lines?regionId=1&unionId=3100019999', result.token)
    expect(supreme.status, await supreme.clone().text()).toBe(200)
    expect(await supreme.json()).toMatchObject({ today: expect.any(Object), nextMonth: expect.any(Object) })
    expect((await miniRequest('/api/mini/data/guild/supreme-lines', result.token)).status).toBe(400)
    const newPassword = 'FixtureNewPassword456'
    const invalidPassword = await miniRequest(passwordPath, result.token, { currentPassword: 'incorrect', newPassword })
    expect(invalidPassword.status).toBe(422)
    const updatedPassword = await miniRequest(passwordPath, result.token, {
      currentPassword: credentials.password, newPassword, userId: 1,
    })
    expect(updatedPassword.status, await updatedPassword.clone().text()).toBe(200)
    expect(() => auth!.login(credentials.username, credentials.password)).toThrow()
    expect(auth.login(credentials.username, newPassword).user.id).toBe(result.identity.siteUser.id)
    const priorWebSession = await fetch(`${base}/api/user/me`, {
      headers: { Cookie: websiteLogin.headers.get('set-cookie')!.split(';')[0] },
      signal: AbortSignal.timeout(20_000),
    })
    expect(priorWebSession.status).toBe(401)
    expect((await miniRequest('/api/mini/me', result.token)).status).toBe(200)

    const accountPath = '/api/mini/auth/login-account'
    const existingCredentials = { username: 'review_fixture_admin', password: 'FixtureAdmin12345' }
    const wrongPassword = await miniRequest(accountPath, accountGuest.token, { ...existingCredentials, password: 'wrong-password' })
    expect(wrongPassword.status).toBe(401)
    expect(await wrongPassword.json()).toMatchObject({ error: 'invalid_credentials' })
    expect(await (await miniRequest('/api/mini/me', accountGuest.token)).json()).toMatchObject({ identity: { bound: false } })

    const existingAccount = await login.json() as { user: { id: number } }
    const linked = await miniRequest(accountPath, accountGuest.token, existingCredentials)
    expect(linked.status, await linked.clone().text()).toBe(200)
    expect(linked.headers.get('set-cookie')).toBeNull()
    const linkedSession = await linked.json() as { token: string; identity: unknown }
    expect(linkedSession.identity).toMatchObject({
      identityId: accountGuest.identity.identityId,
      bound: true,
      siteUser: { id: existingAccount.user.id, username: existingCredentials.username },
    })
    expect((await miniRequest('/api/mini/me', accountGuest.token)).status).toBe(401)
    expect(await (await miniRequest('/api/mini/me', linkedSession.token)).json()).toMatchObject({ identity: linkedSession.identity })

    const conflict = await miniRequest(accountPath, otherGuest.token, existingCredentials)
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toMatchObject({ error: 'site_user_already_bound' })
    expect(await (await miniRequest('/api/mini/me', otherGuest.token)).json()).toMatchObject({ identity: { bound: false } })
    // Unbinding restores only the original guest selection, never the site's columns.
    expect((await miniRequest('/api/mini/binding/unbind-self', result.token, {})).status).toBe(200)
    const returningGuest = auth.issueMiniToken('fixture-registration-openid')
    expect(await (await miniRequest(preferences, returningGuest.token)).json()).toEqual(guestWrite)
    expect((await miniRequest(preferences, returningGuest.token, { ...boundOwner, columns: [] })).status).toBe(409)
    expect(auth.getAttributeTrendColumns(accountId)).toEqual(pairs)
  } finally {
    if (child && child.exitCode === null) {
      const exited = once(child, 'exit')
      child.stdin?.end('stop\n')
      const timer = setTimeout(() => child!.kill(), 4000)
      try { await exited } finally { clearTimeout(timer) }
    }
    auth?.close()
    await removeFixture(directory)
  }
}, 120_000)
