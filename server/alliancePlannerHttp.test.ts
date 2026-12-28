import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes, createHash } from 'node:crypto'
import { cp, copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import type { PlannerReadiness } from '../shared/alliancePlanner.ts'
import type { SimulationRoster } from '../shared/mergeSimulation.ts'
import { SiteAuthService } from './siteAuth.ts'
import { plannerShanghaiDay } from './alliancePlannerReadiness.ts'

it('mounts protected readiness without upstream traffic and reaps disconnected and shutdown workers', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'planner-http-'))
  let child: ChildProcess | undefined
  const plannerPids = new Set<number>()
  const put = async (relative: string, value: unknown) => {
    const file = path.join(dir, relative)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify(value), 'utf8')
  }
  try {
    const scripts = path.join(dir, 'scripts')
    await mkdir(scripts)
    for (const name of ['planner_local_data.py', 'history_db.py', 'rating_merge_epochs.py']) {
      await copyFile(path.resolve('runtime/scripts', name), path.join(scripts, name))
    }
    const union = '3100010101'
    const peer = '3100170102'
    const day = plannerShanghaiDay()
    const stamp = day + ' 10:00:00'
    const artifact = 'runtime/outputs/full_union_pool/full_union_data_latest.json'
    await put('regions.json', [{ id: 101, name: '合成测试山1-16', bid: 310001, eid: 310016,
      min_sid: 1, max_sid: 1, size: 16, band_label: '16合区', sort_order: 1 },
      // The second plane only has a reference-index boundary, not native bid/eid.
      { id: 102, name: '合成测试山17-32',
        min_sid: 1, max_sid: 1, size: 16, band_label: '16合区', sort_order: 2 }])
    await put('mountains.json', { mountains: [{ sid: 1, name: '合成测试山', bid: 310001, eid: 310032, serverCount: 32 }] })
    await put('runtime/outputs/reference_union_index/reference_union_index_latest.json', { regions: [{
      id: 101, size: 16, min_sid: 1, max_sid: 1, label: '合成测试山1-16', alliances: [{ union_id: union }],
    }, {
      id: 102, size: 16, min_sid: 1, max_sid: 1, label: '合成测试山17-合成测试山32', alliances: [{ union_id: peer }],
    }] })
    await put(artifact, { status: 'complete', results: [{ status: 'success', union_id: union, source_region_id: 101,
      server_id: 310001, alliance_name: '合成测试盟', member_count: 3, total_power_raw: '240', queried_at: stamp,
      grade_list: [4, 3, 2, 1].map(rate => ({ rate, limit: 1 })) },
      { status: 'success', union_id: peer, source_region_id: 102, server_id: 310017,
        alliance_name: '合成对面盟', member_count: 1, total_power_raw: '300', queried_at: stamp }] })
    execFileSync('python', ['-B', path.resolve('runtime/scripts/history_db.py'), '--db-path', path.join(dir, 'history.sqlite3'),
      'import-full-union-pool', '--artifact', path.join(dir, artifact)], { windowsHide: true })
    // Two of three members lack power evidence. Planning must keep their seats
    // and still reach data-ready/model-blocked, then succeed after model approval
    // through the real HTTP, scope, worker and read-only database chain.
    execFileSync('python', ['-B', '-c', `import sqlite3,sys
from contextlib import closing
db,union,day,stamp=sys.argv[1:]
with closing(sqlite3.connect(db)) as c,c:
 c.execute("INSERT INTO member_union_status(region_id,union_id,player_id,server_id,last_power,first_seen_at,last_seen_at) VALUES(101,?,'synthetic-http-1',310001,'100',?,?)",(union,stamp,stamp))
 c.execute("INSERT INTO member_daily_history(player_id,recorded_day,recorded_at,region_id,union_id,server_id,fight_power) VALUES('synthetic-http-1',?,?,101,?,310001,'100')",(day,stamp,union))
 c.execute("INSERT INTO member_monthly_ratings(rating_month,region_id,union_id,player_id,rate,first_success_at,source) VALUES(?,101,?,'synthetic-http-1',0,?,'full-member')",(day[:7],union,stamp))
 for player in ['no-proof-1','no-proof-2']:
  c.execute("INSERT INTO member_union_status(region_id,union_id,player_id,server_id,last_power,first_seen_at,last_seen_at) VALUES(101,?,?,310001,'70',?,?)",(union,player,stamp,stamp))
  c.execute("INSERT INTO member_daily_history(player_id,recorded_day,recorded_at,region_id,union_id,server_id,fight_power) VALUES(?,?,?,101,?,310001,'70')",(player,day,stamp,union))
  c.execute("INSERT INTO member_monthly_ratings(rating_month,region_id,union_id,player_id,rate,first_success_at,source) VALUES(?,101,?,?,0,?,'full-member')",(day[:7],union,player,stamp))
 c.execute("INSERT INTO member_union_collection_runs VALUES(101,?,?,3)",(union,stamp))
 c.execute("INSERT INTO member_union_status(region_id,union_id,player_id,player_name,server_id,last_power,first_seen_at,last_seen_at) VALUES(102,'${peer}','31001712345','FixturePlayer',310017,'300',?,?)",(stamp,stamp))
 c.execute("INSERT INTO member_monthly_ratings(rating_month,region_id,union_id,player_id,rate,first_success_at,source) VALUES(?,102,'${peer}','31001712345',4,?,'full-member')",(day[:7],stamp))
 c.execute("INSERT INTO member_latest_attributes(player_id,server_id,region_id,union_id,damage_buff,updated_at) VALUES('31001712345',310017,102,'${peer}','123',?)",(stamp,))
`, path.join(dir, 'history.sqlite3'), union, day, stamp], { windowsHide: true })
    await put(`runtime/outputs/full_member_pool/full_member_data_${day.replaceAll('-', '')}_synthetic.json`, {
      status: 'complete', members: [{ player_id: 'synthetic-http-1', region_id: 101, union_id: union,
        server_id: 310001, fight_power: '100', recorded_at: stamp }],
    })
    for (const name of ['application', 'crossProjectionWorker', 'crossProjectionStoreWorker']) {
      await build({ entryPoints: [path.resolve(`server/${name}.ts`)], bundle: true, platform: 'node',
        format: 'esm', target: 'node22', outfile: path.join(dir, `${name}.mjs`), logLevel: 'silent' })
    }
    await writeFile(path.join(dir, 'bootstrap.mjs'), `
      import http from 'node:http'; import https from 'node:https';
      import {syncBuiltinESMExports} from 'node:module';
      const deny=()=>{throw Error('outbound_disabled')};
      globalThis.fetch=deny; http.request=deny; https.request=deny; syncBuiltinESMExports();
      const {createWendingtaiApplication}=await import(${JSON.stringify(pathToFileURL(path.join(dir, 'application.mjs')).href)});
      const app=createWendingtaiApplication();
      const server=http.createServer((req,res)=>app.handler(req,res,()=>{res.statusCode=404;res.end('{}')}));
      server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:server.address().port})));
      process.stdin.once('data',async()=>{await app.close();server.closeAllConnections();server.close(()=>process.exit(0))});
    `)
    const password = randomBytes(18).toString('hex')
    child = spawn(process.execPath, [path.join(dir, 'bootstrap.mjs')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_'))),
      NODE_ENV: 'test', WENDINGTAI_PROJECT_ROOT: dir, XDDQ_RUNTIME_ROOT: path.join(dir, 'runtime'),
      XDDQ_SCRIPTS_ROOT: scripts, XDDQ_REGIONS_FILE: path.join(dir, 'regions.json'),
      XDDQ_MOUNTAIN_CATALOG_FILE: path.join(dir, 'mountains.json'), XDDQ_HISTORY_DB: path.join(dir, 'history.sqlite3'),
      WENDINGTAI_AUTH_DB: path.join(dir, 'auth.sqlite3'), WENDINGTAI_ADMIN_SEED: path.join(dir, 'synthetic-seed.json'),
      WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin', WENDINGTAI_ADMIN_PASSWORD: password, WENDINGTAI_AUDIT_ROOT: path.join(dir, 'logs'),
      XDDQ_PYTHON: 'python',
    } })
    const running = child
    const port = await new Promise<number>((resolve, reject) => {
      let output = ''
      const timer = setTimeout(() => reject(new Error('fixture_start_timeout')), 20000)
      running.stdout!.on('data', chunk => { output += String(chunk); const match = output.match(/\{"port":(\d+)\}/)
        if (match) { clearTimeout(timer); resolve(Number(match[1])) } })
      running.stderr!.on('data', () => undefined)
      running.once('error', () => { clearTimeout(timer); reject(new Error('fixture_start_failed')) })
      running.once('exit', () => { clearTimeout(timer); reject(new Error('fixture_exit')) })
    })
    const base = `http://127.0.0.1:${port}`
    const route = '/local-data/alliance-planner/readiness'
    expect((await fetch(base + route)).status).toBe(401)
    const login = await fetch(base + '/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: 'fixtureadmin', password }) })
    expect(login.status).toBe(200)
    const headers = { Cookie: login.headers.get('set-cookie')!.split(';')[0] }
    const response = await fetch(`${base}${route}?regionId=101&unionId=${union}`, { headers, signal: AbortSignal.timeout(25000) })
    expect(response.status).toBe(200)
    const report = await response.json() as PlannerReadiness
    expect(report.dataState).toBe('ready')
    expect(report.status).toBe('blocked')
    expect(report.counts).toMatchObject({ activeMembers: 1, ratedMembers: 1, ownMembers: 1,
      unprovenPoints: 2, missingMembers: 2, reservedOwn: 2 })
    // Unlike task planning, this read-only simulation needs neither a growth model nor an entry quota.
    const simulate = base + '/local-data/cross/merge-simulation?regionId=101&peerId=102'
    expect((await fetch(simulate)).status).toBe(401)
    const simulation = await fetch(simulate, { headers })
    expect(simulation.status).toBe(200)
    expect(simulation.headers.get('cache-control')).toContain('no-store')
    const team = await simulation.json() as SimulationRoster
    expect(team.members).toHaveLength(4) // simulation only requires same-day member status
    expect(JSON.stringify(team)).not.toMatch(/synthetic-http-|31001712345/)
    expect(team.analysis?.values[team.members.find(m=>m.unionId===peer)!.id]).toMatchObject({rate:4,damageBuff:123})
    expect(team.analysis?.forecast).toBe(true)
    const result = await fetch(simulate,{method:'POST',headers:{ ...headers,Origin:base,'Content-Type':'application/json' },
      body:JSON.stringify({ version:team.version,ids:team.members.map(m=>m.id) })})
    expect(result.status).toBe(200)
    expect(result.headers.get('x-wendingtai-points')).toBeNull()
    expect(await result.json()).toMatchObject({averages:expect.arrayContaining([{key:'damageBuff',count:1,mean:12.3}])})
    const fixtureAuth = new SiteAuthService({authDbPath:path.join(dir,'auth.sqlite3'), historyDbPath:path.join(dir,'history.sqlite3')})
    let memberCookie = '', memberBearer = ''
    try {
      const username = 'fixture_points'
      const pass = 'Test' + randomBytes(10).toString('hex') + '9'
      const registered = fixtureAuth.register({username, password:pass, gameRoleId:'31001712345', gameRoleName:'FixturePlayer',
        alliance:{allianceId:102,allianceName:'合成对面盟',regionId:102,regionName:'合成测试山17-32',unionId:peer}})
      const signedIn = await fetch(base+'/api/user/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
        body:JSON.stringify({username,password:pass})})
      expect(signedIn.status).toBe(200)
      const account = {Cookie:signedIn.headers.get('set-cookie')!.split(';')[0],Origin:base}
      expect((await fetch(simulate,{headers:account})).status).toBe(403)
      const guest = fixtureAuth.issueMiniToken('simulation-fixture')
      const mini = base + '/api/mini/data'
      const miniHeaders = {Authorization:'Bearer '+guest.token, 'Content-Type':'application/json'}
      const miniPlan = mini + '/alliance-planner'
      const miniSim = mini + '/cross/merge-simulation?regionId=101&peerId=102'
      expect((await fetch(miniPlan+'/members', {headers})).status).toBe(401)
      expect((await fetch(miniPlan+'/members', {headers:miniHeaders})).status).toBe(403)
      const pairList = await fetch(mini+'/cross/regions?limit=1',{headers:miniHeaders})
      expect(await pairList.json()).toMatchObject({rows:[{mergePreviewLabel:'32合预览 · 01'}]})
      const board = await fetch(mini+'/cross/regions?pairId=102',{headers:miniHeaders})
      expect(board.headers.has('x-wendingtai-points')).toBe(false)
      expect(await board.json()).toMatchObject({label:'32合预览 · 01',sides:[{id:101},{id:102}]})
      const freeList = await fetch(miniSim,{headers:miniHeaders})
      expect(freeList.status).toBe(200)
      expect(await freeList.json()).toEqual({members:team.members,version:team.version,day:team.day})
      const miniPost = await fetch(miniSim,{method:'POST',headers:{...miniHeaders,'x-wendingtai-visit':randomBytes(12).toString('hex')},
        body:JSON.stringify({version:team.version,ids:[team.members[0].id]})})
      expect(miniPost.status).toBe(200)
      expect(miniPost.headers.get('x-wendingtai-points')).toBe('charged')
      const boundSession = fixtureAuth.loginMiniAccount(guest.token,username,pass)
      miniHeaders.Authorization = 'Bearer '+boundSession.token
      memberCookie = account.Cookie
      memberBearer = miniHeaders.Authorization
      expect((await fetch(miniPlan+'/members',{headers:miniHeaders})).status).toBe(403)
      const free = await fetch(simulate,{headers:account})
      expect(free.status).toBe(200)
      expect(free.headers.has('x-wendingtai-points')).toBe(false)
      expect(await free.json()).toEqual({members:team.members,version:team.version,day:team.day})
      const simulationPost = (ids:string[]) => fetch(simulate,{method:'POST',
        headers:{...account,'Content-Type':'application/json','x-wendingtai-visit':randomBytes(12).toString('hex')},
        body:JSON.stringify({version:team.version,ids})})
      const ids = team.members.map(m=>m.id)
      expect((await simulationPost(['member_'+'x'.repeat(32)])).status).toBe(409)
      const charged = await simulationPost(ids)
      expect(charged.status).toBe(200)
      expect(charged.headers.get('x-wendingtai-points')).toBe('charged')
      expect(charged.headers.get('x-wendingtai-points-remaining')).toBe('3') // two different selections
      const replay = await fetch(miniSim,{method:'POST',headers:{...miniHeaders,'x-wendingtai-visit':randomBytes(12).toString('hex')},
        body:JSON.stringify({version:team.version,ids:[...ids].reverse()})})
      expect(replay.status).toBe(200)
      expect(replay.headers.has('x-wendingtai-points')).toBe(false)
      const repeat = await simulationPost([...ids].reverse())
      expect(repeat.headers.has('x-wendingtai-points')).toBe(false)
      expect(await repeat.json()).toEqual(await charged.json())
      // Reuse the same points-enabled cookie before and after a membership change.
      const planner = base + '/local-data/alliance-planner'
      const memberTarget = '?regionId=101&unionId=' + union
      const denied = await fetch(planner + '/members' + memberTarget, {headers:account})
      expect(denied.status).toBe(403)
      expect(denied.headers.has('x-wendingtai-points')).toBe(false)
      expect(await denied.json()).toEqual({error:'membership_required'})
      const actor = fixtureAuth.login('fixtureadmin', password).user
      fixtureAuth.renewPersonalMembership(actor, registered.user.id, {kind:'week'})
      const granted = await fetch(planner + '/members' + memberTarget, {headers:account})
      expect(granted.status).toBe(200)
      expect(granted.headers.has('x-wendingtai-points')).toBe(false)
      expect(await granted.json()).toMatchObject({members:[{unionId:union,own:true}]})
      const saved = await fetch(planner + '/saved', {headers:account})
      expect(saved.status).toBe(200)
      expect(await saved.json()).toEqual({job:null})
      const miniRoster = await fetch(miniPlan+'/members'+memberTarget, {headers:miniHeaders})
      expect(miniRoster.status).toBe(200)
      expect(await miniRoster.json()).toMatchObject({members:[{unionId:union,own:true}],
        readiness:{counts:{unprovenPoints:2,reservedOwn:2}}})
      const posted = await fetch(miniPlan+'/jobs'+memberTarget, {method:'POST',headers:miniHeaders,body:JSON.stringify({
        snapshotVersion:report.snapshotVersion,mode:'counts',counts:[0,0,0,0,1],namedIds:[],protectedIds:[],capacity:65,currentQuota:null,
      })})
      expect(posted.status).toBe(202)
      const task = await posted.json() as {id:string}
      const path = miniPlan+'/jobs/'+task.id+memberTarget
      expect((await fetch(path,{headers:miniHeaders})).status).toBe(200)
      expect((await fetch(path,{headers:miniHeaders,method:'DELETE'})).status).toBe(200)
      expect((await fetch(miniPlan+'/saved',{headers:miniHeaders})).status).toBe(200)
    } finally { fixtureAuth.close() }
    expect(report.issues.map((i: { code: string }) => i.code)).toContain('growth_unavailable')
    expect(JSON.stringify(report)).not.toMatch(/player_id|dbPath|source_path|合成测试盟|synthetic-http-1/)
    const jobStart = await fetch(`${base}/local-data/alliance-planner/jobs?regionId=101&unionId=${union}`, { method: 'POST',
      headers: { ...headers, Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshotVersion: report.snapshotVersion, mode: 'counts', counts: [0,0,0,0,1], namedIds: [], protectedIds: [], capacity: 65, currentQuota: null }) })
    expect(jobStart.status).toBe(202)
    const started = await jobStart.json() as { id: string }
    let jobStatus = 'running'
    // Match the browser's active polling interval.
    for (let n=0;n<15 && jobStatus==='running';n++) {
      await new Promise(r=>setTimeout(r,1000))
      const poll = await fetch(`${base}/local-data/alliance-planner/jobs/${started.id}?regionId=101&unionId=${union}`, { headers })
      expect(poll.status).toBe(200)
      jobStatus = (await poll.json() as { status: string }).status
    }
    expect(jobStatus).toBe('blocked')
    const membersResponse = await fetch(`${base}/local-data/alliance-planner/members?regionId=101&unionId=${union}`, { headers })
    expect(membersResponse.status).toBe(200)
    const roster = await membersResponse.json() as { members: Array<{id:string}> }
    expect(roster.members).toHaveLength(1)
    expect(roster.members[0].id).toMatch(/^member_[A-Za-z0-9_-]{32}$/)
    expect(roster.members[0]).toMatchObject({ unionId: union, unionName: '合成测试盟', own: true,
      regionLabel: expect.stringMatching(/\S/), serverLabel: expect.stringMatching(/\S/) })
    expect(roster.members[0]).not.toHaveProperty('playerId')
    expect(JSON.stringify(roster)).not.toContain('synthetic-http-1')
    // Capture only the synthetic fixture's resolved scope. No production data,
    // candidate or configuration is opened, copied, promoted or written here.
    const scopeFile = path.join(dir, 'scope.json')
    await copyFile(path.join(scripts, 'planner_local_data.py'), path.join(scripts, 'planner_original.py'))
    const captureFixtureScope = async () => {
      await writeFile(path.join(scripts, 'planner_local_data.py'), `import sys,json,io,runpy
from pathlib import Path
raw=sys.stdin.buffer.read(65537)
Path(${JSON.stringify(scopeFile)}).write_text(json.dumps(json.loads(raw)['scope']),encoding='utf-8')
sys.stdin=io.TextIOWrapper(io.BytesIO(raw),encoding='utf-8')
runpy.run_path(${JSON.stringify(path.join(scripts, 'planner_original.py'))},run_name='__main__')
`)
      try {
        for (let n = 0; n < 8; n++) {
          const scoped = await fetch(`${base}${route}?regionId=101&unionId=${union}`, { headers })
          expect(scoped.status).toBe(200); await scoped.arrayBuffer()
          const captured = JSON.parse(await readFile(scopeFile,'utf8')) as { scopeKey: string; physicalBounds: unknown; guilds: unknown[] }
          // A DB mutation asynchronously refreshes the real projection cache.
          // Wait for its authoritative scope instead of approving last-good data.
          if (captured.physicalBounds && captured.guilds.length) return captured
          await new Promise(r => setTimeout(r, 500))
        }
        throw new Error('fixture_scope_refresh_timeout')
      } finally {
        await copyFile(path.resolve('runtime/scripts/planner_local_data.py'), path.join(scripts, 'planner_local_data.py'))
      }
    }
    const captured = await captureFixtureScope()
    const syntheticBundle = JSON.parse(execFileSync('python',['-B','-c',
      'import json;from test_planner_local_policies import bundle;print(json.dumps(bundle()))'], { cwd:path.resolve('runtime/scripts'),encoding:'utf8',windowsHide:true }))
    syntheticBundle.scopeKeys=[captured.scopeKey]
    const encoded=JSON.stringify(syntheticBundle)
    await put('runtime/outputs/alliance_planner/models/synthetic.json', syntheticBundle)
    await put('runtime/config/alliance_planner_models.json', {schemaVersion:1,activeBundle:{file:'synthetic.json',sha256:createHash('sha256').update(encoded).digest('hex')}})
    for (const name of ['local_alliance_planner.py','planner_local_policies.py']) await copyFile(path.resolve('runtime/scripts',name),path.join(scripts,name))
    await cp(path.resolve('runtime/scripts/alliance_planner/xddq_planner'),path.join(scripts,'alliance_planner/xddq_planner'),{recursive:true})
    const readyResponse = await fetch(`${base}${route}?regionId=101&unionId=${union}`, { headers })
    expect(readyResponse.status).toBe(200)
    const approved = await readyResponse.json() as PlannerReadiness
    expect(approved.status).toBe('ready')
    expect(approved.snapshotVersion).not.toBe(report.snapshotVersion)
    const displayRoster = async () => {
      const response = await fetch(`${base}/local-data/alliance-planner/members?regionId=101&unionId=${union}`, { headers })
      expect(response.status).toBe(200)
      return await response.json() as { readiness: PlannerReadiness; members: unknown[] }
    }
    // Same public roster, two authorized sessions, simultaneous independent audit.
    const [beforeProof,miniRead,parallelAudit] = await Promise.all([
      displayRoster(),
      fetch(`${base}/api/mini/data/alliance-planner/members?regionId=101&unionId=${union}`,{headers:{Authorization:memberBearer}}),
      fetch(`${base}${route}?regionId=101&unionId=${union}`,{headers}),
    ])
    expect(miniRead.status).toBe(200)
    expect(await miniRead.json()).toEqual(beforeProof)
    expect(parallelAudit.status).toBe(200)
    expect(await parallelAudit.json()).toMatchObject({status:'ready'})
    expect(beforeProof.readiness.status).toBe('ready')
    const proofFile = path.join(dir, 'runtime/outputs/full_member_pool/full_member_proof_latest.json')
    await writeFile(proofFile, JSON.stringify({ status: 'complete', members: [] }))
    try {
      expect((await displayRoster()).readiness.snapshotVersion).not.toBe(beforeProof.readiness.snapshotVersion)
    } finally {
      await rm(proofFile)
    }
    // A real mini member task must be visible on the same account on the web.
    const positive = await fetch(`${base}/api/mini/data/alliance-planner/jobs?regionId=101&unionId=${union}`, { method:'POST',
      headers:{Authorization:memberBearer,'Content-Type':'application/json'},body:JSON.stringify({snapshotVersion:approved.snapshotVersion,
        mode:'counts',counts:[0,0,0,0,1],namedIds:[],protectedIds:[],capacity:65,currentQuota:null}) })
    expect(positive.status).toBe(202)
    const positiveJob=await positive.json() as {id:string}
    let finished: {status:string;result?:{verification:Record<string,boolean>}} = {status:'running'}
    for(let n=0;n<15 && finished.status==='running';n++) {
      await new Promise(r=>setTimeout(r,1000))
      const poll=await fetch(`${base}/api/mini/data/alliance-planner/jobs/${positiveJob.id}?regionId=101&unionId=${union}`,{headers:{Authorization:memberBearer}})
      expect(poll.status).toBe(200);finished=await poll.json() as typeof finished
    }
    expect(finished.status).toBe('succeeded')
    expect(finished.result?.verification.admissionsAndSlotsChecked).toBe(true)
    expect(finished.result).toMatchObject({ advice:{ coverage:{ missingMembers:2, reservedOwn:2 } } })
    const saved = await fetch(`${base}/local-data/alliance-planner/saved?regionId=101&unionId=${union}`,{headers:{Cookie:memberCookie}})
    expect(saved.status).toBe(200)
    expect(saved.headers.get('cache-control')).toContain('no-store')
    const restored = await saved.json() as {job:{id:string;result:unknown}}
    expect(restored.job.id).toBe(positiveJob.id)
    expect(restored.job.result).toEqual(finished.result)
    expect(JSON.stringify(restored)).not.toMatch(/synthetic-http-1|baseQuotas|scopeKeys|reportSha256|dbPath/)
    expect(JSON.stringify(finished)).not.toMatch(/synthetic-http-1|baseQuotas|scopeKeys|reportSha256|dbPath/)
    // A real collected rating is mandatory even after an approved model has
    // succeeded. A direct POST with manual quota must re-audit, not reuse
    // the former roster or treat missing rating as zero.
    execFileSync('python', ['-B', '-c', `import sqlite3,sys
from contextlib import closing
with closing(sqlite3.connect(sys.argv[1])) as c,c:
 c.execute('DELETE FROM member_monthly_ratings')
`, path.join(dir, 'history.sqlite3')], { windowsHide: true })
    const unratedResponse = await fetch(`${base}/local-data/alliance-planner/members?regionId=101&unionId=${union}&quota=1,1,1,1`, { headers })
    expect(unratedResponse.status).toBe(200)
    const unrated = await unratedResponse.json() as { readiness: PlannerReadiness; members: unknown[] }
    expect(unrated.readiness.status).toBe('blocked')
    expect(unrated.readiness.dataState).toBe('blocked')
    expect(unrated.members).toEqual([])
    const rejectedStart = await fetch(`${base}/local-data/alliance-planner/jobs?regionId=101&unionId=${union}`, { method: 'POST',
      headers: { Cookie:memberCookie, Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshotVersion: approved.snapshotVersion, mode: 'counts', counts: [0,0,0,0,1],
        namedIds: [], protectedIds: [], capacity: 65, currentQuota: [1,1,1,1] }) })
    expect(rejectedStart.status).toBe(202)
    const rejectedJob = await rejectedStart.json() as { id: string }
    let rejected: { status: string; result?: unknown; error?: string } = { status: 'running' }
    for (let n = 0; n < 15 && rejected.status === 'running'; n++) {
      await new Promise(r => setTimeout(r, 1000))
      const poll = await fetch(`${base}/local-data/alliance-planner/jobs/${rejectedJob.id}?regionId=101&unionId=${union}`, { headers:{Cookie:memberCookie} })
      expect(poll.status).toBe(200)
      rejected = await poll.json() as typeof rejected
    }
    expect(rejected.status).toBe('failed')
    expect(rejected.error).toBe('planner_snapshot_changed')
    expect(rejected.result).toBeUndefined()
    const preserved = await fetch(base + '/api/mini/data/alliance-planner/saved',{headers:{Authorization:memberBearer}})
    expect(preserved.status).toBe(200)
    expect(await preserved.json()).toMatchObject({job:{id:positiveJob.id,status:'succeeded'}})
    // Revoking the disposable approved fixture restores fail-closed behavior.
    await rm(path.join(dir,'runtime/config/alliance_planner_models.json'))
    expect((await fetch(base + '/local-data/alliance-planner/unknown', { headers })).status).toBe(404)
    // Replace only the disposable configured test worker, not project source.
    // Both HTTP disconnect and app shutdown must reap a real child.
    const pidFile = path.join(dir, 'planner-child.pid')
    const sleepingWorker = `import os,sys,time
from pathlib import Path
sys.stdin.read()
Path(${JSON.stringify(pidFile)}).write_text(str(os.getpid()))
time.sleep(60)
`
    const waitForWorker = async () => {
      let pid = 0
      const deadline = Date.now() + 5000
      while (!pid && Date.now() < deadline) {
        pid = Number(await readFile(pidFile, 'utf8').catch(() => '0'))
        if (!pid) await new Promise(resolve => setTimeout(resolve, 25))
      }
      if (pid) plannerPids.add(pid)
      expect(pid).toBeGreaterThan(0)
      return pid
    }
    const alive = (pid: number) => {
      try { process.kill(pid, 0); return true } catch { return false }
    }
    await writeFile(path.join(scripts, 'planner_local_data.py'), sleepingWorker)
    const controller = new AbortController()
    const disconnected = fetch(`${base}${route}?regionId=101&unionId=${union}`, {
      headers, signal: controller.signal,
    }).catch(() => null)
    const disconnectedPid = await waitForWorker()
    controller.abort()
    await disconnected
    const disconnectDeadline = Date.now() + 5000
    while (alive(disconnectedPid) && Date.now() < disconnectDeadline) {
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    expect(alive(disconnectedPid)).toBe(false)
    plannerPids.delete(disconnectedPid)
    // A disconnected worker no longer prevents another real audit from starting.
    await copyFile(path.resolve('runtime/scripts/planner_local_data.py'), path.join(scripts, 'planner_local_data.py'))
    const recovered = await fetch(`${base}${route}?regionId=101&unionId=${union}`, { headers, signal: AbortSignal.timeout(25000) })
    expect(recovered.status).toBe(200)
    expect((await recovered.json() as PlannerReadiness).status).toBe('blocked')
    await rm(pidFile)
    await writeFile(path.join(scripts, 'planner_local_data.py'), sleepingWorker)
    const live = fetch(`${base}${route}?regionId=101&unionId=${union}`, { headers }).catch(() => null)
    const plannerPid = await waitForWorker()
    const exited = once(running, 'exit')
    const closingAt = Date.now()
    running.stdin!.end('stop\n')
    await exited
    await live
    expect(Date.now() - closingAt).toBeLessThan(5000)
    expect(() => process.kill(plannerPid, 0)).toThrow()
    plannerPids.delete(plannerPid)
    child = undefined
  } finally {
    for (const pid of plannerPids) { try { process.kill(pid) } catch { /* Already reaped. */ } }
    if (child && child.exitCode === null) { const exited = once(child, 'exit'); child.kill(); await exited }
    await rm(dir, { recursive: true, force: true })
  }
}, 60000)
