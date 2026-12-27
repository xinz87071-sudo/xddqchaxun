import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')

async function putJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value), 'utf8')
}

async function exists(file: string) {
  try { await access(file); return true } catch { return false }
}

async function waitFor(check: () => Promise<boolean>, description: string, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(`fixture timeout: ${description}`)
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
}

async function stop(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.stdin?.end('stop\n')
  const timer = setTimeout(() => child.kill(), 4000)
  try { await exited } finally { clearTimeout(timer) }
}

function assertFixtureCleanupTarget(directory: string) {
  const tmpRoot = path.resolve(os.tmpdir())
  if (path.dirname(path.resolve(directory)) !== tmpRoot || !path.basename(directory).startsWith('xddq-manual-rating-blocks-http-')) {
    throw new Error('unsafe fixture cleanup target')
  }
}

// Only the external game collector protocol is replaced: the launcher, target
// snapshots, block account selection, child scheduling, persistence and HTTP
// read models use the real application.
const fakeCollector = `
import argparse, json, os, time
from pathlib import Path
parser = argparse.ArgumentParser()
for flag in ['job-id', 'target-snapshot', 'accounts-file', 'db', 'output-root',
             'state-file', 'jobs-dir', 'max-account-concurrency', 'request-timeout',
             'request-sleep', 'account-id']:
    parser.add_argument('--' + flag, required=True)
parser.add_argument('--ignore-account-scope', action='store_true')
args = parser.parse_args()
markers = Path(os.environ['XDDQ_TEST_CHILD_MARKERS'])
markers.mkdir(parents=True, exist_ok=True)
snapshot = json.loads(Path(args.target_snapshot).read_text(encoding='utf-8'))
job_dir = Path(args.output_root) / args.job_id
job_dir.mkdir(parents=True, exist_ok=True)
started = {
    'jobId': args.job_id,
    'accountId': args.account_id,
    'ignoreAccountScope': args.ignore_account_scope,
    'minSid': snapshot['requestedMinSid'],
    'maxSid': snapshot['requestedMaxSid'],
    'targets': [{'unionId': row['targetUnionId'], 'serverId': row['targetServerId'], 'sid': row['targetSid']} for row in snapshot['targets']],
}
(markers / (args.job_id + '.started.json')).write_text(json.dumps(started), encoding='utf-8')
release = markers / (args.job_id + '.release')
done = markers / (args.job_id + '.done')
def finish():
    total = len(snapshot['targets'])
    now = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    job = {
        'schemaVersion': 1, 'type': 'manual-rating-backfill', 'jobId': args.job_id,
        'status': 'completed', 'phase': 'summarizing', 'createdAt': now, 'updatedAt': now, 'finishedAt': now,
        'requestedMinSid': snapshot['requestedMinSid'], 'requestedMaxSid': snapshot['requestedMaxSid'],
        'targetSnapshotSha256': snapshot['sha256'],
        'targetMountainTotal': len({row['targetSid'] for row in snapshot['targets']}),
        'targetUnionTotal': total, 'targetUnionCompleted': total, 'targetUnionSuccess': total,
        'targetUnionFailed': 0, 'attemptTotal': total, 'attemptCompleted': total,
        'requestSentCount': total, 'successWithoutRateCount': 0, 'serverRejectedCount': 0,
        'suspectedRateLimitCount': 0, 'notExecutedAfterStopCount': 0, 'loginUnavailableCount': 0,
        'validMemberRatingCount': total * 10, 'persistedMemberRatingCount': total * 10,
        'completeMissingMountainRanges': [], 'noTargetMountainRanges': [], 'unassignedMountainRanges': [],
        'participatingAccountCount': 1, 'participatingAccounts': [], 'stateUpdated': True,
    }
    tmp = job_dir / 'job.tmp'
    tmp.write_text(json.dumps(job), encoding='utf-8')
    tmp.replace(job_dir / 'job.json')
    done.write_text('done', encoding='utf-8')
if 'XDDQ_TEST_RELEASE_IMMEDIATELY' in os.environ:
    finish()
else:
    deadline = time.monotonic() + 25
    while not release.exists():
        if time.monotonic() > deadline:
            raise SystemExit(19)
        time.sleep(0.02)
    finish()
`

it('previews rating blocks, starts scoped block jobs and serializes shared login identities', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'xddq-manual-rating-blocks-http-'))
  assertFixtureCleanupTarget(directory)
  const runtime = path.join(directory, 'runtime')
  const outputs = path.join(runtime, 'outputs')
  const secrets = path.join(runtime, 'secrets')
  const scripts = path.join(directory, 'fake-scripts')
  const markers = path.join(directory, 'child-markers')
  const loginRoot = path.join(secrets, 'login_materials')
  const accountFile = path.join(secrets, 'cross_accounts.local.json')
  const password = `Fixture${randomBytes(16).toString('hex')}`
  const tokenSentinel = `fixture-token-${randomBytes(12).toString('hex')}`
  const loginSentinel = `fixture-login-${randomBytes(6).toString('hex')}`
  const now = new Date().toISOString()
  let child: ChildProcess | undefined

  try {
    await mkdir(scripts, { recursive: true })
    await mkdir(markers, { recursive: true })
    await writeFile(path.join(scripts, 'collect_manual_rating_account.py'), fakeCollector, 'utf8')
    const maintained = JSON.parse(await readFile(path.join(repositoryRoot, 'samples', 'mountains.json'), 'utf8'))
    await putJson(path.join(directory, 'mountains.json'), maintained)
    const regions = [{ id: 901, name: '测试大区', display_name: '测试大区', bid: 310001, eid: 3199999 }]
    await putJson(path.join(directory, 'regions.json'), regions)
    await putJson(path.join(outputs, 'reference_union_index', 'reference_union_index_latest.json'), {
      capturedAt: now,
      mountains: maintained.mountains,
      regions,
      unions: [
        // Block 1: mountain 1 and the first half of boundary mountain 103.
        { union_id: '3100010001', region_id: 901, alliance_name: '一区甲盟' },
        { union_id: '3120480001', region_id: 901, alliance_name: '边界山103甲盟' },
        // Block 2: second half of boundary mountain 103 and mountain 104.
        { union_id: '3120490001', region_id: 901, alliance_name: '边界山103乙盟' },
        { union_id: '3121000001', region_id: 901, alliance_name: '二区乙盟' },
        // Block 3 has a target but no usable account: the launcher must report it.
        { union_id: '3140970001', region_id: 901, alliance_name: '三区缺号盟' },
        // Block 12 tail.
        { union_id: '31199690001', region_id: 901, alliance_name: '十三区甲盟' },
      ],
    })
    const loginPath = async (name: string, playerId: number) => {
      const file = path.join(loginRoot, `${name}.secrets.json`)
      await putJson(file, { results: [{ parsed: {
        ret: 0, playerId, token: `${tokenSentinel}-${name}`, wsAddress: 'wss://fixture.invalid/ws',
      } }] })
      return file
    }
    const account = async (id: string, label: string, serverId: number, playerId: number, loginFile: string, overrides: Record<string, unknown> = {}) => ({
      id, label, regionId: 901, serverId, playerId, tokenStatus: 'valid',
      loginMaterialPath: loginFile, ...overrides,
    })
    const accounts = [
      await account('block1-account', '区块1账号', 310001, 3110001, await loginPath('block1', 3110001)),
      await account('block2-account', '区块2账号', 312050, 3110002, await loginPath('block2', 3110002)),
      await account('block13-account', '十三区账号', 3119969, 3110013, await loginPath('block13', 3110013)),
      await account('expired-account', '过期账号', 314097, 3110003, await loginPath('expired', 3110003), { tokenStatus: 'expired' }),
      await account('missing-json-account', '缺登录账号', 3120501, 3110013, path.join(loginRoot, 'absent.json')),
    ]
    await putJson(accountFile, accounts)
    // Blocks 1 and 2 only have accounts sharing one login identity; the scheduler
    // must serialize those two blocks even when concurrency is 2.
    const privateHeader = 'account_id,region_id,cross_server_name,server_range,account,password,device_profile_id,top_n,login_material_path,player_id,token_status,last_verified_at,note'
    const privateRows = [
      `block1-account,901,区块1跨服,310001-310020,${loginSentinel}-shared,fixture-pass-a,,3,,3110001,valid,,`,
      `block2-account,901,区块2跨服,312041-312060,${loginSentinel}-shared,fixture-pass-b,,3,,3110002,valid,,`,
      `block13-account,901,十三区跨服,3119969-3120000,${loginSentinel}-tail,fixture-pass-c,,3,,3110013,valid,,`,
    ].join('\n')
    await writeFile(path.join(secrets, 'cross_accounts.private.csv'), `${privateHeader}\n${privateRows}\n`, 'utf8')
    for (const name of ['application', 'crossProjectionWorker', 'crossProjectionStoreWorker']) {
      await build({ entryPoints: [path.join(repositoryRoot, 'server', `${name}.ts`)], bundle: true,
        platform: 'node', format: 'esm', target: 'node22',
        outfile: path.join(directory, `${name}.mjs`), logLevel: 'silent' })
    }
    await writeFile(path.join(directory, 'bootstrap.mjs'), `
      import {createServer} from 'node:http';
      import {createWendingtaiApplication} from ${JSON.stringify(pathToFileURL(path.join(directory, 'application.mjs')).href)};
      const app=createWendingtaiApplication();
      const server=createServer((req,res)=>app.handler(req,res));
      server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({port:server.address().port})));
      process.stdin.once('data',()=>{server.closeAllConnections();server.close(()=>{app.close();process.exit(0)})});
    `, 'utf8')
    child = spawn(process.execPath, [path.join(directory, 'bootstrap.mjs')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => (
          !key.startsWith('XDDQ_') && !key.startsWith('WENDINGTAI_')
        ))),
        NODE_ENV: 'test', WENDINGTAI_PROJECT_ROOT: directory,
        XDDQ_RUNTIME_ROOT: runtime, XDDQ_OUTPUTS_ROOT: outputs, XDDQ_SECRETS_ROOT: secrets,
        XDDQ_SCRIPTS_ROOT: scripts, XDDQ_TEST_CHILD_MARKERS: markers, XDDQ_PYTHON: python,
        XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'),
        XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
        WENDINGTAI_AUTH_DB: path.join(runtime, 'data', 'site-auth.sqlite3'),
        WENDINGTAI_ADMIN_SEED: path.join(directory, 'absent-seed.json'),
        WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin', WENDINGTAI_ADMIN_PASSWORD: password,
        WENDINGTAI_AUDIT_ROOT: path.join(runtime, 'logs', 'security'),
      },
    })
    let stdout = '', stderr = ''
    child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`fixture startup timeout: ${stderr}`)), 20000)
      child!.once('error', (error) => { clearTimeout(timer); reject(error) })
      child!.once('exit', () => { clearTimeout(timer); reject(new Error(`fixture exited: ${stderr}`)) })
      child!.stdout?.on('data', (chunk) => {
        stdout += String(chunk)
        const match = stdout.match(/\{"port":(\d+)\}/)
        if (match) { clearTimeout(timer); resolve(Number(match[1])) }
      })
    })
    const base = `http://127.0.0.1:${port}`
    const anonymousPreview = await fetch(`${base}/local-admin/manual-rating/blocks`)
    expect([401, 403]).toContain(anonymousPreview.status)
    await anonymousPreview.arrayBuffer()
    const login = await fetch(`${base}/api/user/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ username: 'fixtureadmin', password }),
    })
    expect(login.status).toBe(200)
    await login.arrayBuffer()
    const cookie = login.headers.get('set-cookie')?.split(';')[0] || ''
    async function request(pathname: string, init: { method?: string; body?: unknown } = {}) {
      const response = await fetch(`${base}${pathname}`, {
        method: init.method || 'GET',
        headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json' },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(15000),
      })
      const text = await response.text()
      expect(text).not.toContain(tokenSentinel)
      expect(text).not.toContain(password)
      expect(text).not.toContain(loginSentinel)
      expect(text).not.toMatch(/shared-login|fixture-pass/u)
      return { status: response.status, data: JSON.parse(text) as Record<string, any> }
    }

    const preview = await request('/local-admin/manual-rating/blocks')
    expect(preview.status).toBe(200)
    expect(preview.data).toMatchObject({
      ok: true, blockCount: 15, totalServers: 21230, catalogMaxSid: 1064,
      missingBlocks: [3], concurrencyMax: 12,
    })
    expect(preview.data.noTargetBlocks).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15])
    const previewBlocks = preview.data.blocks as Array<Record<string, any>>
    expect(previewBlocks).toHaveLength(15)
    expect(previewBlocks[0]).toMatchObject({
      block: 1, minSid: 1, maxSid: 103, targetUnionCount: 2, targetMountainCount: 2,
      account: { id: 'block1-account', label: '区块1账号' },
    })
    expect(previewBlocks[1]).toMatchObject({
      block: 2, minSid: 103, maxSid: 205, targetUnionCount: 2, targetMountainCount: 2,
      account: { id: 'block2-account', label: '区块2账号' },
    })
    expect(previewBlocks[2]).toMatchObject({ block: 3, targetUnionCount: 1, account: null })
    expect(previewBlocks[12]).toMatchObject({
      block: 13, targetUnionCount: 1, targetMountainCount: 1,
      account: { id: 'block13-account', label: '十三区账号' },
    })

    expect((await request('/local-admin/manual-rating/block-batches', { method: 'POST', body: { blocks: [16] } })).status).toBe(400)
    expect((await request('/local-admin/manual-rating/block-batches', { method: 'POST', body: { concurrency: 13 } })).status).toBe(400)
    expect((await request('/local-admin/manual-rating/block-batches', { method: 'POST', body: { unknown: true } })).status).toBe(400)
    const missingStart = await request('/local-admin/manual-rating/block-batches', { method: 'POST', body: { blocks: [3] } })
    expect(missingStart.status).toBe(400)
    expect(missingStart.data.message).toContain('区块3')
    const allStart = await request('/local-admin/manual-rating/block-batches', { method: 'POST', body: {} })
    expect(allStart.status).toBe(400)
    expect(allStart.data.message).toContain('区块3')
    const emptyStart = await request('/local-admin/manual-rating/block-batches', { method: 'POST', body: { blocks: [4] } })
    expect(emptyStart.status).toBe(400)
    expect(await exists(path.join(outputs, 'manual_rating_block_batches'))).toBe(false)

    const started = await request('/local-admin/manual-rating/block-batches', {
      method: 'POST', body: { blocks: [1, 2], concurrency: 2 },
    })
    expect(started.status).toBe(202)
    expect(started.data).toMatchObject({ ok: true, status: 'running', concurrency: 2, blockCount: 2, blockNumbers: [1, 2] })
    const batchId = String(started.data.batchId)
    const markerFiles = async () => (await readdir(markers)).filter((name) => name.endsWith('.started.json'))
    const startedEntries = async () => Promise.all((await markerFiles()).map(async (name) => (
      JSON.parse(await readFile(path.join(markers, name), 'utf8')) as {
        jobId: string; accountId: string; ignoreAccountScope: boolean; minSid: number; maxSid: number;
        targets: Array<{ unionId: string; serverId: number; sid: number }>
      }
    )))
    await waitFor(async () => (await markerFiles()).length === 1, 'first block child starts')
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(await markerFiles()).toHaveLength(1)
    const runningBatch = await request(`/local-admin/manual-rating/block-batches/${batchId}`)
    expect(runningBatch.status).toBe(200)
    expect(runningBatch.data.batch).toMatchObject({ batchId, status: 'running', concurrency: 2, blockCount: 2 })
    expect((runningBatch.data.batch.blocks as Array<Record<string, any>>).map((row) => row.status).sort())
      .toEqual(['queued', 'running'])
    expect(await request('/local-admin/manual-rating/block-batches', {
      method: 'POST', body: { blocks: [1] },
    })).toMatchObject({ status: 409 })

    const first = (await startedEntries())[0]
    expect(first.ignoreAccountScope).toBe(true)
    if (first.accountId === 'block1-account') {
      expect([first.minSid, first.maxSid]).toEqual([1, 103])
      expect(first.targets.map((row) => row.unionId).sort()).toEqual(['3100010001', '3120480001'])
      expect(first.targets.every((row) => row.serverId === 310001 || row.serverId === 312048)).toBe(true)
    } else {
      expect(first.accountId).toBe('block2-account')
      expect([first.minSid, first.maxSid]).toEqual([103, 205])
      expect(first.targets.map((row) => row.unionId).sort()).toEqual(['3120490001', '3121000001'])
    }
    await writeFile(path.join(markers, `${first.jobId}.release`), 'release', 'utf8')
    await waitFor(async () => (await markerFiles()).length === 2, 'second shared-login child starts after first exits')
    const entriesAfterFirst = await startedEntries()
    const second = entriesAfterFirst.find((row) => row.jobId !== first.jobId)!
    expect(new Set([first.accountId, second.accountId])).toEqual(new Set(['block1-account', 'block2-account']))
    expect(second.ignoreAccountScope).toBe(true)
    // The first job must already be finished before the shared-login sibling launches.
    expect(await exists(path.join(markers, `${first.jobId}.done`))).toBe(true)
    expect(await exists(path.join(markers, `${second.jobId}.done`))).toBe(false)
    if (second.accountId === 'block1-account') {
      expect([second.minSid, second.maxSid]).toEqual([1, 103])
      expect(second.targets.map((row) => row.unionId).sort()).toEqual(['3100010001', '3120480001'])
    } else {
      expect(second.accountId).toBe('block2-account')
      expect([second.minSid, second.maxSid]).toEqual([103, 205])
      expect(second.targets.map((row) => row.unionId).sort()).toEqual(['3120490001', '3121000001'])
    }
    const midBatch = await request(`/local-admin/manual-rating/block-batches/${batchId}`)
    expect((midBatch.data.batch.blocks as Array<Record<string, any>>).find((row) => row.status === 'completed'))
      .toMatchObject({ status: 'completed', attemptCompleted: 2, persistedMemberRatingCount: 20, stateUpdated: true })
    await writeFile(path.join(markers, `${second.jobId}.release`), 'release', 'utf8')
    await waitFor(async () => {
      const response = await request(`/local-admin/manual-rating/block-batches/${batchId}`)
      return response.data.batch.status === 'completed'
    }, 'batch completes')
    const finished = (await request(`/local-admin/manual-rating/block-batches/${batchId}`)).data.batch
    expect(finished).toMatchObject({
      status: 'completed', completedBlockCount: 2, failedBlockCount: 0, skippedBlockCount: 0,
      concurrency: 2, blockCount: 2,
    })
    expect(finished.finishedAt).toBeTruthy()
    expect((finished.blocks as Array<Record<string, any>>).map((row) => ({
      block: row.block, status: row.status, accountId: row.accountId, targetUnionCount: row.targetUnionCount,
      targetUnionCompleted: row.targetUnionCompleted, attemptCompleted: row.attemptCompleted,
      requestSentCount: row.requestSentCount, persistedMemberRatingCount: row.persistedMemberRatingCount,
      successWithoutRateCount: row.successWithoutRateCount, message: row.message,
    }))).toEqual([
      { block: 1, status: 'completed', accountId: 'block1-account', targetUnionCount: 2, targetUnionCompleted: 2,
        attemptCompleted: 2, requestSentCount: 2, persistedMemberRatingCount: 20, successWithoutRateCount: 0, message: null },
      { block: 2, status: 'completed', accountId: 'block2-account', targetUnionCount: 2, targetUnionCompleted: 2,
        attemptCompleted: 2, requestSentCount: 2, persistedMemberRatingCount: 20, successWithoutRateCount: 0, message: null },
    ])
    const batchFile = path.join(outputs, 'manual_rating_block_batches', `${batchId}.json`)
    const stored = JSON.parse(await readFile(batchFile, 'utf8'))
    expect(stored).toMatchObject({ type: 'manual-rating-block-batch', batchId, status: 'completed', concurrency: 2 })
    const storedText = await readFile(batchFile, 'utf8')
    expect(storedText).not.toContain(tokenSentinel)
    expect(storedText).not.toContain(loginSentinel)
    expect(storedText).not.toMatch(/shared-login|fixture-pass/u)
    const previewAfter = await request('/local-admin/manual-rating/blocks')
    expect(previewAfter.data.latestBatch).toMatchObject({ batchId, status: 'completed', blockCount: 2 })

    // A batch artifact left non-terminal by a process restart must surface as
    // interrupted/failed instead of polling as running forever.
    const staleId = 'stale-batch-fixture'
    await putJson(path.join(outputs, 'manual_rating_block_batches', `${staleId}.json`), {
      schemaVersion: 1, type: 'manual-rating-block-batch', batchId: staleId,
      status: 'running', concurrency: 2, createdAt: now, updatedAt: now, finishedAt: null,
      blocks: [
        { block: 1, rankStart: 1, rankEnd: 2048, serverStart: 310001, serverEnd: 312048, minSid: 1, maxSid: 103,
          targetUnionCount: 2, targetMountainCount: 2, jobId: null, accountId: null, accountLabel: null,
          status: 'running', message: null, startedAt: now, finishedAt: null },
        { block: 2, rankStart: 2049, rankEnd: 4096, serverStart: 312049, serverEnd: 314096, minSid: 103, maxSid: 205,
          targetUnionCount: 2, targetMountainCount: 2, jobId: null, accountId: null, accountLabel: null,
          status: 'queued', message: null, startedAt: null, finishedAt: null },
      ],
    })
    const stale = await request(`/local-admin/manual-rating/block-batches/${staleId}`)
    expect(stale.status).toBe(200)
    expect(stale.data.batch).toMatchObject({ batchId: staleId, status: 'failed', failedBlockCount: 2 })
    expect((stale.data.batch.blocks as Array<Record<string, any>>).every((row) => (
      row.status === 'failed' && String(row.message).includes('中断')
    ))).toBe(true)
    expect((await request('/local-admin/manual-rating/block-batches/not-found')).status).toBe(404)
  } finally {
    await stop(child)
    assertFixtureCleanupTarget(directory)
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}, 60000)
