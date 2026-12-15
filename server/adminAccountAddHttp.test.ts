import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

const root = fileURLToPath(new URL('../', import.meta.url))

// Use a fresh app, database, and loopback port. No collectors or live account files are available.
it('persists groups, rejects conflicting additions and keeps two regions of one account distinct', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wendingtai-cross-add-'))
  const runtime = path.join(directory, 'runtime')
  const scripts = path.join(runtime, 'scripts')
  try {
    for (const sub of ['config', 'scripts', 'data', 'secrets', 'outputs']) await mkdir(path.join(runtime, sub), { recursive: true })
    await writeFile(path.join(runtime, 'config/jiuyou_schedule.json'), JSON.stringify({ enabled: false, scheduleMode: 'manual' }))
    await writeFile(path.join(directory, 'regions.json'), JSON.stringify([{ id: 8, name: '蓬莱', bid: 311185, eid: 311216 }]))
    await writeFile(path.join(directory, 'mountains.json'), '{}')
    await copyFile(path.join(root, 'runtime/scripts/account_task_lock.py'), path.join(scripts, 'account_task_lock.py'))
    await writeFile(path.join(scripts, 'private_accounts_workbook.py'), '# Isolated CSV fixture: no external workbook.\n')
    await build({ entryPoints: ['application', 'crossProjectionWorker', 'crossProjectionStoreWorker'].map(name => path.join(root, 'server', `${name}.ts`)),
      bundle: true, platform: 'node', format: 'esm', target: 'node22', outdir: directory, outExtension: { '.js': '.mjs' }, logLevel: 'silent' })
    const check = `
      import assert from 'node:assert/strict'
      import { createServer } from 'node:http'
      import { once } from 'node:events'
      import { readFile } from 'node:fs/promises'
      import path from 'node:path'
      import { createWendingtaiApplication } from './application.mjs'
      const app = createWendingtaiApplication()
      const server = createServer((req, res) => app.handler(req, res))
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      try {
        const origin = 'http://127.0.0.1:' + server.address().port
        const headers = { Origin: origin, 'Content-Type': 'application/json' }
        const post = (url, data) => fetch(origin + url, { method: 'POST', headers, body: JSON.stringify(data) })
        const login = await post('/api/user/login', { username: 'fixtureadmin', password: process.env.WENDINGTAI_ADMIN_PASSWORD })
        assert.equal(login.status, 200)
        headers.Cookie = login.headers.get('set-cookie').split(';')[0]
        const data = { createOnly: true, source: 'catalog', account: 'fixture', password: 'test-only-field', groupName: ' 一期 ' }
        const route = '/local-admin/cross-regions/8/accounts'
        const first = await post(route, data)
        assert.equal(first.status, 201)
        const receipt = await first.json()
        assert.equal(receipt.account.groupName, '一期')
        assert.equal(receipt.account.serverId, null)
        assert.equal(receipt.account.hasLoginMaterial, false)
        assert.ok(!JSON.stringify(receipt).includes(data.password))
        assert.equal((await post(route, { ...data, groupName: '二期' })).status, 409)
        assert.equal((await post(route, { ...data, account: 'too-long', groupName: 'x'.repeat(65) })).status, 400)
        const other = await post('/local-admin/cross-regions/12/accounts', { ...data, source: 'manual',
          crossServerName: '昆仑', groupName: '二期', serverRange: '1200001-1200020', serverStart: 1200001, serverEnd: 1200020 })
        assert.equal(other.status, 201)
        assert.notEqual((await other.json()).accountId, receipt.accountId)
        const pool = await fetch(origin + '/local-admin/cross-accounts', { headers })
        assert.equal(pool.status, 200)
        const { rows } = await pool.json()
        assert.deepEqual(rows.map(row => [row.regionId, row.groupName]), [[8, '一期'], [12, '二期']])
        assert.ok(!JSON.stringify(rows).includes(data.password))
        const switchRoute = '/local-admin/cross-accounts/' + receipt.accountId + '/login-method'
        assert.equal((await post(switchRoute, { loginMethod: 'authorized_resume' })).status, 400)
        assert.equal((await post(switchRoute, { loginMethod: 'NI' })).status, 400)
        assert.equal((await post('/local-admin/cross-accounts/missing-account/login-method', { loginMethod: 'ni' })).status, 404)
        const switched = await post(switchRoute, { loginMethod: 'ni' })
        assert.equal(switched.status, 200)
        const switchedBody = await switched.json()
        assert.equal(switchedBody.account.loginMethod, 'ni')
        assert.equal(switchedBody.rows.find(row => row.id === receipt.accountId).loginMethod, 'ni')
        const storedAccounts = JSON.parse(await readFile(path.join(process.env.XDDQ_SECRETS_ROOT, 'cross_accounts.local.json'), 'utf8'))
        assert.equal(storedAccounts.find(row => row.id === receipt.accountId).loginMethod, 'ni')
        const switchedPool = await (await fetch(origin + '/local-admin/cross-accounts', { headers })).json()
        assert.equal(switchedPool.rows.find(row => row.id === receipt.accountId).loginMethod, 'ni')
        assert.equal((await post(switchRoute, { loginMethod: 'legacy' })).status, 200)
        console.log('cross-add-ok')
      } finally {
        server.closeAllConnections()
        server.close()
        await app.close()
      }
    `
    await writeFile(path.join(directory, 'check.mjs'), check)
    const { stdout } = await promisify(execFile)(process.execPath, ['check.mjs'], { cwd: directory, windowsHide: true, timeout: 25000,
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(XDDQ|WENDINGTAI)_/i.test(key))),
        NODE_ENV: 'test', WENDINGTAI_PROJECT_ROOT: directory, XDDQ_RUNTIME_ROOT: runtime, XDDQ_SCRIPTS_ROOT: scripts,
        XDDQ_SECRETS_ROOT: path.join(runtime, 'secrets'), XDDQ_OUTPUTS_ROOT: path.join(runtime, 'outputs'),
        XDDQ_REGIONS_FILE: path.join(directory, 'regions.json'), XDDQ_MOUNTAIN_CATALOG_FILE: path.join(directory, 'mountains.json'),
        WENDINGTAI_ADMIN_SEED: path.join(directory, 'no-seed.json'), WENDINGTAI_AUTH_DB: path.join(runtime, 'data/auth.sqlite3'),
        WENDINGTAI_ADMIN_USERNAME: 'fixtureadmin', WENDINGTAI_ADMIN_PASSWORD: `Fixture-${randomBytes(16).toString('hex')}`,
        WENDINGTAI_MEMBER_ID_SECRET: randomBytes(32).toString('base64url'), WENDINGTAI_AUDIT_ROOT: path.join(directory, 'audit'),
        WENDINGTAI_ALLOWED_HOSTS: '127.0.0.1,localhost', WENDINGTAI_REQUIRE_ORIGIN: 'true',
      } })
    expect(stdout).toContain('cross-add-ok')
  } finally {
    if (path.dirname(directory) === path.resolve(os.tmpdir()) && path.basename(directory).startsWith('wendingtai-cross-add-')) {
      await rm(directory, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}, 35000)
