import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createGuildOverviewService,
  GuildOverviewError,
  type GuildOverviewRunner,
  type GuildOverviewSnapshot,
} from './guildOverview.ts'
import {
  guildOverviewAccountGeneration,
  type GuildOverviewAccountInput,
  type GuildOverviewAccountReference,
  type GuildOverviewAccountStore,
} from './guildOverviewAccounts.ts'
import { createGuildOverviewRecordsStore } from './guildOverviewRecords.ts'
import type { OverviewRecordInput } from '../shared/guildOverviewRecords.ts'

const tempRoots: string[] = []

async function createRoots() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guild-overview-test-'))
  tempRoots.push(root)
  const secretsRoot = path.join(root, 'secrets')
  const outputsRoot = path.join(root, 'outputs')
  const scriptsRoot = path.join(root, 'scripts')
  const runtimeRoot = path.join(root, 'runtime')
  await Promise.all([secretsRoot, outputsRoot, scriptsRoot, runtimeRoot].map((item) => fs.mkdir(item, { recursive: true })))
  const pool = new Map<string, { regionId: number; input: GuildOverviewAccountInput }>()
  const defaults = new Map<number, Set<string>>()
  const stableIdFor = (target: { regionId: number; unionId: string }) =>
    `account-${target.regionId}-${Buffer.from(target.unionId, 'utf8').toString('base64url')}`
  const accountStore: GuildOverviewAccountStore = {
    async resolve(target, reference) {
      let accountId: string
      let selectionGeneration = ''
      if (reference) {
        accountId = reference.accountId
        const entry = pool.get(accountId)
        if (!entry || entry.regionId !== target.regionId) return null
        selectionGeneration = reference.selectionGeneration
      } else {
        const ids = [...(defaults.get(target.regionId) ?? [])]
        if (ids.length !== 1) return null
        accountId = ids[0]
      }
      const entry = pool.get(accountId)
      if (!entry || entry.regionId !== target.regionId) return null
      const account = { ...entry.input, accountId }
      return { ...account, generation: guildOverviewAccountGeneration(account, selectionGeneration) }
    },
    async save(target, input) {
      const accountId = stableIdFor(target)
      pool.set(accountId, { regionId: target.regionId, input: { ...input } })
      return { accountId, serverId: input.serverId }
    },
  }
  const setDefaultAccount = (regionId: number, input: GuildOverviewAccountInput) => {
    const accountId = `default-${regionId}-${defaults.get(regionId)?.size ?? 0}`
    pool.set(accountId, { regionId, input: { ...input } })
    const ids = defaults.get(regionId) ?? new Set<string>()
    ids.add(accountId)
    defaults.set(regionId, ids)
    return accountId
  }
  return { root, secretsRoot, outputsRoot, scriptsRoot, runtimeRoot, accountStore, pool, setDefaultAccount }
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

const credentials = { username: 'test-user-secret', password: 'test-password-secret', serverId: 311176, label: '只读账号' }

function snapshot(
  regionId = 411,
  unionId = 'union-411',
  activity: 'wanmeng' | 'weiyang' = 'wanmeng',
): GuildOverviewSnapshot {
  return {
    activity,
    regionId,
    unionId,
    queriedAt: '2026-10-16T00:00:00.000Z',
    roundId: '20261016',
    roundLabel: '第 10 期',
    tables: [{ id: 'rank', title: '妖盟榜', columns: ['名次', '妖盟', '积分'], rows: [[1, '测试妖盟', 10]] }],
    warnings: [],
  }
}

function successOutput(value: GuildOverviewSnapshot, suffix = '') {
  const json = JSON.stringify({ status: 'success', snapshot: value, ignored: { password: 'should-not-publish', path: 'C:\\private\\secret' } })
  return suffix ? json.replace('"warnings":[]', `"warnings":[],"extra":${suffix}`) : json
}

async function configure(service: ReturnType<typeof createGuildOverviewService>, regionId = 411, unionId = 'union-411') {
  await service.setEnabled(regionId, unionId, true, '测试妖盟')
  await service.configureAccount(regionId, unionId, credentials)
}

async function waitUntilIdle(service: ReturnType<typeof createGuildOverviewService>, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs
  while (service.isBusy() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5))
  expect(service.isBusy()).toBe(false)
}

async function writeLatestFixture(
  roots: Awaited<ReturnType<typeof createRoots>>,
  target: { regionId: number; unionId: string },
  value: GuildOverviewSnapshot,
) {
  const stored = JSON.parse(await fs.readFile(path.join(roots.secretsRoot, 'guild_overviews.local.json'), 'utf8')) as {
    guilds: Array<{ regionId: number; unionId: string; account: GuildOverviewAccountReference | null }>
  }
  const guild = stored.guilds.find((entry) => entry.regionId === target.regionId && entry.unionId === target.unionId)
  if (!guild) throw new Error('test fixture guild missing')
  const account = await roots.accountStore.resolve(target, guild.account)
  if (!account) throw new Error('test fixture account missing')
  const guildDigest = createHash('sha256').update(`${target.regionId}\0${target.unionId}`).digest('hex')
  const file = path.join(roots.outputsRoot, 'guild_overviews', String(target.regionId), guildDigest, account.generation, `${value.activity}.json`)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(value), 'utf8')
}

describe('guild overview service', () => {
  it('publishes only sanitized gateway stage evidence, including error results', async () => {
    const roots = await createRoots()
    const runner: GuildOverviewRunner = async () => JSON.stringify({ status: 'error',
      loginDiagnostics: { version: 1, stages: { captcha: { status: 'failed', at: '2026-10-19T10:00:00Z', substage: 'tdc_execute', token: 'PRIVATE' } },
        lastFailure: { phase: 'captcha', status: 'failed', at: '2026-10-19T10:00:00Z', substage: 'tdc_execute', password: 'PRIVATE' } },
      token: 'PRIVATE', loginMaterialPath: 'PRIVATE' })
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner })
    await configure(service)
    const job = await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    await waitUntilIdle(service)
    const result = await service.getJob(411, 'union-411', job.id)
    expect(result?.job.loginDiagnostics?.lastFailure).toMatchObject({ phase: 'captcha', status: 'failed', substage: 'tdc_execute' })
    expect(JSON.stringify(result)).not.toContain('PRIVATE')
    await service.close()
  })

  it('persists only a shared-pool reference and per-guild toggle, never private account credentials', async () => {
    const roots = await createRoots()
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner: async () => '' })
    await expect(service.configureAccount(411, 'union-411', credentials)).rejects.toMatchObject({ code: 'guild_disabled' })
    await service.setEnabled(411, 'union-411', true, '测试妖盟')
    await service.configureAccount(411, 'union-411', credentials)

    const state = await service.getState(411, 'union-411')
    const list = await service.listGuilds()
    const secretsFile = path.join(roots.secretsRoot, 'guild_overviews.local.json')
    const privateText = await fs.readFile(secretsFile, 'utf8')
    const privateStats = await fs.stat(secretsFile)

    expect(state).toMatchObject({ enabled: true, account: { configured: true, label: '只读账号', serverId: 311176 } })
    expect(state.activities.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: 'weiyang', name: '未央仙境' },
      { id: 'wanmeng', name: '万盟争锋' },
    ])
    expect(JSON.stringify(state)).not.toContain(credentials.username)
    expect(JSON.stringify(state)).not.toContain(credentials.password)
    expect(JSON.stringify(list)).not.toContain(credentials.username)
    expect(JSON.stringify(list)).not.toContain(credentials.password)
    expect(list).toEqual([{
      regionId: 411,
      unionId: 'union-411',
      guildName: '测试妖盟',
      enabled: true,
      accountConfigured: true,
      updatedAt: expect.any(String),
    }])
    expect(privateText).not.toContain(credentials.username)
    expect(privateText).not.toContain(credentials.password)
    const stored = JSON.parse(privateText) as {
      version: number
      guilds: Array<{ account: { accountId: string; serverId: string; label?: string; selectionGeneration: string } | null; accountDetached: boolean }>
    }
    expect(stored.version).toBe(2)
    expect(stored.guilds[0]).toMatchObject({
      account: {
        accountId: expect.any(String),
        serverId: '311176',
        label: '只读账号',
        selectionGeneration: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      },
      accountDetached: false,
    })
    expect(Object.keys(stored.guilds[0].account!).sort()).toEqual([
      'accountId', 'label', 'selectionGeneration', 'serverId',
    ])
    expect(roots.pool.get(stored.guilds[0].account!.accountId)?.input).toEqual({
      username: credentials.username,
      password: credentials.password,
      serverId: '311176',
      label: credentials.label,
    })
    if (process.platform !== 'win32') expect(privateStats.mode & 0o777).toBe(0o600)
    await service.close()
  })

  it('uses the cross-server default account login server for credentials-only input', async () => {
    const roots = await createRoots()
    roots.setDefaultAccount(411, { ...credentials, username: 'region-default', serverId: '311176' })
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner: async () => '' })
    await service.setEnabled(411, 'union-new-account', true, '测试妖盟')

    const state = await service.configureAccount(411, 'union-new-account', {
      username: 'new-login', password: 'new-password',
    })
    const saved = [...roots.pool.values()].find(({ input }) => input.username === 'new-login')

    expect(state.account).toMatchObject({ configured: true, serverId: 311176, label: '共用评级账号' })
    expect(saved?.input).toEqual({ username: 'new-login', password: 'new-password', serverId: '311176', label: '共用评级账号' })
    expect(JSON.stringify(state)).not.toContain('new-login')
    await service.close()
  })

  it('does not guess a login server from guild identity when the cross-server has no known default', async () => {
    const roots = await createRoots()
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner: async () => '' })
    await service.setEnabled(411, 'union-without-default', true, '测试妖盟')

    await expect(service.configureAccount(411, 'union-without-default', {
      username: 'new-login', password: 'new-password',
    })).rejects.toMatchObject({ status: 409, code: 'account_server_unknown' })
    expect(roots.pool.size).toBe(0)
    await service.close()
  })

  it('keeps the resolved cross-server login server on password rotation and changed login', async () => {
    const roots = await createRoots()
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner: async () => '' })
    await configure(service)

    const rotated = await service.configureAccount(411, 'union-411', {
      username: ` ${credentials.username} `, password: 'rotated-password',
    })
    expect(rotated.account).toMatchObject({ configured: true, serverId: 311176, label: '只读账号' })
    expect([...roots.pool.values()].find(({ input }) => input.username === credentials.username)?.input).toEqual({
      username: credentials.username,
      password: 'rotated-password',
      serverId: '311176',
      label: '只读账号',
    })

    const changed = await service.configureAccount(411, 'union-411', {
      username: 'replacement-login', password: 'replacement-password',
    })
    expect(changed.account).toMatchObject({ configured: true, serverId: 311176, label: '共用评级账号' })
    expect([...roots.pool.values()].find(({ input }) => input.username === 'replacement-login')?.input.serverId).toBe('311176')
    expect(JSON.stringify(changed)).not.toContain('replacement-login')
    await service.close()
  })

  it('reuses the region unique rating account when a new guild has no detached account reference', async () => {
    const roots = await createRoots()
    roots.setDefaultAccount(411, { ...credentials, serverId: String(credentials.serverId) })
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner: async () => '' })
    await service.setEnabled(411, 'union-default', true, '默认账号妖盟')

    const state = await service.getState(411, 'union-default')
    expect(state.account).toMatchObject({ configured: true, label: '只读账号', serverId: 311176 })
    expect(await service.listGuilds()).toMatchObject([{ unionId: 'union-default', accountConfigured: true }])
    const stored = JSON.parse(await fs.readFile(path.join(roots.secretsRoot, 'guild_overviews.local.json'), 'utf8')) as {
      guilds: Array<{ account: unknown; accountDetached: boolean }>
    }
    expect(stored.guilds[0]).toMatchObject({ account: null, accountDetached: false })
    expect(JSON.stringify(state)).not.toContain(credentials.username)
    expect(JSON.stringify(state)).not.toContain(credentials.password)
    await service.close()
  })

  it('invalidates prior snapshots when a referenced shared-pool password changes', async () => {
    const roots = await createRoots()
    const runner: GuildOverviewRunner = async (request) => successOutput(snapshot(request.regionId, request.unionId, request.activity))
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner })
    await configure(service)
    const job = await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    await waitUntilIdle(service)
    expect((await service.getState(411, 'union-411')).snapshots.wanmeng).not.toBeNull()

    await roots.accountStore.save({ regionId: 411, unionId: 'union-411' }, {
      ...credentials,
      serverId: String(credentials.serverId),
      password: 'rotated-password',
    })

    const state = await service.getState(411, 'union-411')
    expect(state.account.configured).toBe(true)
    expect(state.snapshots).toEqual({ wanmeng: null, weiyang: null })
    expect(await service.getJob(411, 'union-411', job.id)).toMatchObject({ job: { status: 'success' } })
    expect((await service.getJob(411, 'union-411', job.id))?.snapshot).toBeUndefined()
    await service.close()
  })

  it('marks a running query as error and refuses its result when the shared-pool password changes', async () => {
    const roots = await createRoots()
    let resolveRunner!: (value: string) => void
    const runner: GuildOverviewRunner = () => new Promise((resolve) => { resolveRunner = resolve })
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner })
    await configure(service)
    const job = await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    await roots.accountStore.save({ regionId: 411, unionId: 'union-411' }, {
      ...credentials,
      serverId: String(credentials.serverId),
      password: 'rotated-password',
    })
    resolveRunner(successOutput(snapshot()))
    await waitUntilIdle(service)

    const state = await service.getState(411, 'union-411')
    expect(state.job).toMatchObject({ id: job.id, status: 'error', message: '查询失败，请稍后重试' })
    expect(state.snapshots).toEqual({ wanmeng: null, weiyang: null })
    await service.close()
  })

  it('detaches an account reference without deleting the shared-pool account', async () => {
    const roots = await createRoots()
    roots.setDefaultAccount(411, { ...credentials, serverId: String(credentials.serverId) })
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner: async () => '' })
    await service.setEnabled(411, 'union-detach', true, '解绑测试妖盟')
    await service.configureAccount(411, 'union-detach', credentials)
    const before = JSON.parse(await fs.readFile(path.join(roots.secretsRoot, 'guild_overviews.local.json'), 'utf8')) as {
      guilds: Array<{ account: { accountId: string; serverId: string; label?: string; selectionGeneration: string } }>
    }
    const reference = before.guilds[0].account

    await service.deleteAccount(411, 'union-detach')
    const state = await service.getState(411, 'union-detach')
    expect(state.account.configured).toBe(false)
    expect(await roots.accountStore.resolve({ regionId: 411, unionId: 'union-detach' }, reference)).toMatchObject({
      username: credentials.username,
      password: credentials.password,
    })
    const after = JSON.parse(await fs.readFile(path.join(roots.secretsRoot, 'guild_overviews.local.json'), 'utf8')) as {
      guilds: Array<{ account: unknown; accountDetached: boolean }>
    }
    expect(after.guilds[0]).toMatchObject({ account: null, accountDetached: true })
    await service.close()
  })

  it('ignores v1 private credentials and keeps migrated rows detached from shared-pool defaults', async () => {
    const roots = await createRoots()
    const legacyUsername = 'legacy-user-secret'
    const legacyPassword = 'legacy-password-secret'
    roots.setDefaultAccount(411, { ...credentials, serverId: String(credentials.serverId) })
    await fs.writeFile(path.join(roots.secretsRoot, 'guild_overviews.local.json'), JSON.stringify({
      version: 1,
      guilds: [{
        regionId: 411,
        unionId: 'union-v1',
        guildName: '旧配置妖盟',
        enabled: true,
        updatedAt: '2026-10-16T00:00:00.000Z',
        account: { username: legacyUsername, password: legacyPassword, serverId: '311176', generation: 'legacy' },
      }],
    }), 'utf8')
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner: async () => '' })

    const migratedState = await service.getState(411, 'union-v1')
    expect(migratedState).toMatchObject({ enabled: true, account: { configured: false } })
    expect(await service.listGuilds()).toMatchObject([{ unionId: 'union-v1', guildName: '旧配置妖盟', accountConfigured: false }])
    await service.setEnabled(411, 'union-v1', true, '旧配置妖盟')

    const privateText = await fs.readFile(path.join(roots.secretsRoot, 'guild_overviews.local.json'), 'utf8')
    const stored = JSON.parse(privateText) as {
      version: number
      guilds: Array<{ account: unknown; accountDetached: boolean }>
    }
    expect(stored.version).toBe(2)
    expect(stored.guilds[0]).toMatchObject({ account: null, accountDetached: true })
    expect(privateText).not.toContain(legacyUsername)
    expect(privateText).not.toContain(legacyPassword)
    expect([...roots.pool.values()].some(({ input }) => input.username === legacyUsername)).toBe(false)
    await service.close()
  })

  it('returns an empty disabled state and rejects disabled query/job access', async () => {
    const roots = await createRoots()
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner: async () => '' })
    await configure(service)
    await service.setEnabled(411, 'union-411', false, '测试妖盟')

    expect(await service.isEnabled(411, 'union-411')).toBe(false)
    await expect(service.configureAccount(411, 'union-411', credentials)).rejects.toMatchObject({ code: 'guild_disabled' })
    await expect(service.deleteAccount(411, 'union-411')).rejects.toMatchObject({ code: 'guild_disabled' })
    expect(await service.getState(411, 'union-411')).toMatchObject({
      enabled: false,
      account: { configured: false },
      snapshots: { wanmeng: null, weiyang: null },
      job: null,
    })
    await expect(service.startQuery(411, 'union-411', 'wanmeng', 311154)).rejects.toMatchObject({
      status: 409,
      code: 'guild_disabled',
      message: '请先启用该妖盟概览',
    })
    await expect(service.getJob(411, 'union-411', 'some-job')).rejects.toBeInstanceOf(GuildOverviewError)
    await service.close()
  })

  it('keeps grants visible and permits local unlink/revocation when the shared pool cannot be read', async () => {
    const roots = await createRoots()
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner: async () => '' })
    await configure(service)
    const poolSize = roots.pool.size
    roots.accountStore.resolve = async () => { throw new Error('private-path secret-account-unavailable') }
    const list = await service.listGuilds()
    expect(list).toMatchObject([{ regionId: 411, unionId: 'union-411', enabled: true, accountConfigured: false }])
    expect(JSON.stringify(list)).not.toContain('secret-account-unavailable')
    expect((await service.deleteAccount(411, 'union-411')).account.configured).toBe(false)
    expect(roots.pool.size).toBe(poolSize)
    expect((await service.setEnabled(411, 'union-411', false, '测试妖盟')).enabled).toBe(false)
    await service.close()
  })

  it('preserves safe pool validation errors while hiding unknown save failures', async () => {
    const roots = await createRoots()
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner: async () => '' })
    await service.setEnabled(411, 'union-411', true, '测试妖盟')
    roots.accountStore.save = async () => { throw new GuildOverviewError(400, 'invalid_account', '账号服号无效') }
    await expect(service.configureAccount(411, 'union-411', credentials)).rejects.toMatchObject({ status: 400, code: 'invalid_account' })
    roots.accountStore.save = async () => { throw new Error('secret-save-failure') }
    await expect(service.configureAccount(411, 'union-411', credentials)).rejects.toMatchObject({ status: 500, code: 'storage_failure', message: '妖盟查询服务暂不可用' })
    await service.close()
  })

  it('normalizes a successful response, preserves large integer tokens, and persists one snapshot per activity', async () => {
    const roots = await createRoots()
    const runner: GuildOverviewRunner = async (_request) => {
      const result = snapshot()
      result.tables[0].rows[0][2] = '9007199254740997'
      return successOutput(result)
    }
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner })
    await configure(service)
    const job = await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    expect(job).toMatchObject({ status: 'running', activity: 'wanmeng', message: '正在查询该妖盟活动数据' })
    await waitUntilIdle(service)

    const state = await service.getState(411, 'union-411')
    expect(state.job).toMatchObject({ id: job.id, status: 'success', message: '查询完成' })
    expect(state.snapshots.wanmeng?.tables[0].rows[0]).toEqual([1, '测试妖盟', '9007199254740997'])
    expect(state.snapshots.weiyang).toBeNull()
    expect(JSON.stringify(state)).not.toContain('should-not-publish')
    expect(JSON.stringify(state)).not.toContain('C:\\private')
    const result = await service.getJob(411, 'union-411', job.id)
    expect(result?.snapshot?.tables[0].rows[0][2]).toBe('9007199254740997')
    await service.close()
  })

  it('passes the authoritative union home server separately from the dedicated collector account server', async () => {
    const roots = await createRoots()
    let capturedUnionServerId: number | undefined
    let capturedAccountServerId: number | undefined
    const runner: GuildOverviewRunner = async (request) => {
      capturedUnionServerId = request.unionServerId
      capturedAccountServerId = request.account.serverId
      return successOutput(snapshot(request.regionId, request.unionId, request.activity))
    }
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner })
    await configure(service)

    const storeFile = path.join(roots.secretsRoot, 'guild_overviews.local.json')
    const stored = JSON.parse(await fs.readFile(storeFile, 'utf8')) as {
      guilds: Array<{ account: { serverId: string } }>
    }
    stored.guilds[0].account.serverId = '311154'
    await fs.writeFile(storeFile, JSON.stringify(stored), 'utf8')
    expect((await service.getState(411, 'union-411')).account).toMatchObject({ configured: true, serverId: 311176 })

    await expect(service.startQuery(411, 'union-411', 'wanmeng', undefined as unknown as number)).rejects.toMatchObject({
      status: 400,
      code: 'invalid_union_server_id',
      message: '妖盟服务器标识无效',
    })
    const job = await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    expect(capturedUnionServerId).toBe(311154)
    expect(capturedAccountServerId).toBe(311176)
    await waitUntilIdle(service)
    expect((await service.getState(411, 'union-411')).job).toMatchObject({ id: job.id, status: 'success' })
    await service.close()
  })

  it('rejects cross-guild snapshots and malformed table schemas without replacing the prior successful snapshot', async () => {
    const roots = await createRoots()
    let now = Date.parse('2026-10-16T00:00:00Z')
    let output = successOutput(snapshot())
    const runner: GuildOverviewRunner = async () => output
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner, clock: () => now })
    await configure(service)
    const first = await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    await waitUntilIdle(service)
    expect((await service.getState(411, 'union-411')).snapshots.wanmeng).not.toBeNull()

    output = successOutput(snapshot(411, 'other-union', 'weiyang'))
    now += 30_001
    const second = await service.startQuery(411, 'union-411', 'weiyang', 311154)
    await waitUntilIdle(service)
    expect((await service.getState(411, 'union-411')).job).toMatchObject({ id: second.id, status: 'error', message: '查询失败，请稍后重试' })
    expect((await service.getState(411, 'union-411')).snapshots.wanmeng).not.toBeNull()
    expect((await service.getState(411, 'union-411')).snapshots.weiyang).toBeNull()
    expect(await service.getJob(411, 'union-411', first.id)).toBeNull()

    output = successOutput({ ...snapshot(411, 'union-411', 'weiyang'), tables: [{ id: 'bad', title: 'bad', columns: ['a', 'b'], rows: [['one']] }] })
    now += 30_001
    const third = await service.startQuery(411, 'union-411', 'weiyang', 311154)
    await waitUntilIdle(service)
    expect((await service.getState(411, 'union-411')).job).toMatchObject({ id: third.id, status: 'error' })
    expect((await service.getState(411, 'union-411')).snapshots.wanmeng).not.toBeNull()
    await service.close()
  })

  it('isolates job ids to their guild and preserves snapshots on account replacement only by generation', async () => {
    const roots = await createRoots()
    const runner: GuildOverviewRunner = async (request) => successOutput(snapshot(request.regionId, request.unionId, request.activity))
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner })
    await configure(service, 411, 'union-a')
    await configure(service, 412, 'union-b')
    const job = await service.startQuery(411, 'union-a', 'wanmeng', 311154)
    await waitUntilIdle(service)
    expect(await service.getJob(412, 'union-b', job.id)).toBeNull()
    expect((await service.getState(411, 'union-a')).snapshots.wanmeng).not.toBeNull()

    await service.configureAccount(411, 'union-a', { ...credentials, username: 'replacement' })
    const replaced = await service.getState(411, 'union-a')
    expect(replaced.snapshots).toEqual({ wanmeng: null, weiyang: null })
    expect(replaced.job).toBeNull()
    const base = path.join(roots.outputsRoot, 'guild_overviews', '411')
    const files = await fs.readdir(base).catch(() => [])
    expect(files).toHaveLength(1)
    const generations = await fs.readdir(path.join(base, files[0])).catch(() => [])
    expect(generations).toEqual([])
    await service.close()
  })

  it('serializes the global query, rejects account mutation while running, and rate-limits per guild', async () => {
    const roots = await createRoots()
    let now = Date.parse('2026-10-16T00:00:00Z')
    let resolveRunner!: (value: string) => void
    const runner: GuildOverviewRunner = () => new Promise((resolve) => { resolveRunner = resolve })
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner, clock: () => now })
    await configure(service)
    const first = await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    expect(service.isBusy()).toBe(true)
    await expect(service.startQuery(411, 'union-411', 'weiyang', 311154)).rejects.toMatchObject({ code: 'query_busy' })
    await expect(service.configureAccount(411, 'union-411', credentials)).rejects.toMatchObject({ code: 'guild_query_busy', status: 409 })
    await expect(service.deleteAccount(411, 'union-411')).rejects.toMatchObject({ code: 'guild_query_busy', status: 409 })
    resolveRunner(successOutput(snapshot()))
    await waitUntilIdle(service)
    await expect(service.startQuery(411, 'union-411', 'weiyang', 311154)).rejects.toMatchObject({ code: 'rate_limited', status: 429 })
    now += 30_001
    const second = await service.startQuery(411, 'union-411', 'weiyang', 311154)
    expect(second.status).toBe('running')
    expect(first.id).not.toBe(second.id)
    resolveRunner(successOutput(snapshot(411, 'union-411', 'weiyang')))
    await waitUntilIdle(service)
    await service.close()
  })

  it('does not publish a result from a query invalidated by disable, even if it resolves afterward', async () => {
    const roots = await createRoots()
    let resolveRunner!: (value: string) => void
    let capturedSignal: AbortSignal | undefined
    const runner: GuildOverviewRunner = (_request, context) => {
      capturedSignal = context.signal
      return new Promise((resolve) => { resolveRunner = resolve })
    }
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner })
    await configure(service)
    await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    expect(service.isBusy()).toBe(true)
    await service.setEnabled(411, 'union-411', false, '测试妖盟')
    expect(capturedSignal?.aborted).toBe(true)
    await service.setEnabled(411, 'union-411', true, '测试妖盟')
    resolveRunner(successOutput(snapshot()))
    await waitUntilIdle(service)
    const state = await service.getState(411, 'union-411')
    expect(state.snapshots).toEqual({ wanmeng: null, weiyang: null })
    expect(state.job).toBeNull()
    await service.close()
  })

  it('runs different accounts together and does not release another account when one finishes', async () => {
    const roots = await createRoots()
    const releases = new Map<string, (value: string) => void>()
    const runner: GuildOverviewRunner = request => new Promise(resolve => { releases.set(request.unionId, resolve) })
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner })
    try {
      await configure(service)
      await service.setEnabled(412, 'union-b', true, 'B')
      await service.configureAccount(412, 'union-b', { ...credentials, username: 'other-fixture-user' })
      await service.setEnabled(413, 'union-alias', true, 'alias')
      await service.configureAccount(413, 'union-alias', { ...credentials, username: 'other-fixture-user' })
      await service.startQuery(411, 'union-411', 'wanmeng', 311154)
      await service.startQuery(412, 'union-b', 'wanmeng', 311154)
      expect(releases.size).toBe(2)
      await expect(service.startQuery(413, 'union-alias', 'wanmeng', 311154)).rejects.toMatchObject({ code: 'query_busy' })
      releases.get('union-411')!(successOutput(snapshot()))
      for (let n = 0; n < 100 && (await service.getState(411, 'union-411')).job?.status === 'running'; n++) {
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      expect((await service.getState(411, 'union-411')).job?.status).toBe('success')
      expect(service.isBusy()).toBe(true)
      await expect(service.startQuery(413, 'union-alias', 'wanmeng', 311154)).rejects.toMatchObject({ code: 'query_busy' })
      releases.get('union-b')!(successOutput(snapshot(412, 'union-b')))
      await waitUntilIdle(service)
    } finally {
      for (const [union, resolve] of releases) resolve(successOutput(snapshot(union === 'union-b' ? 412 : 411, union)))
      await service.close()
    }
  })

  it('waits for the injected runner to stop on close and keeps the busy lock until it exits', async () => {
    const roots = await createRoots()
    const runner: GuildOverviewRunner = (_request, context) => new Promise((_resolve, reject) => {
      context.signal.addEventListener('abort', () => reject(new Error('must not escape')), { once: true })
    })
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner })
    await configure(service)
    await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    const closePromise = service.close()
    expect(service.isBusy()).toBe(true)
    await closePromise
    expect(service.isBusy()).toBe(false)
    await expect(service.isEnabled(411, 'union-411')).rejects.toMatchObject({ code: 'service_closed' })
  })

  it('fails closed when a legacy collector becomes busy during startup', async () => {
    const roots = await createRoots()
    let externalBusy = false
    const runner: GuildOverviewRunner = async () => {
      externalBusy = true
      return successOutput(snapshot())
    }
    const service = createGuildOverviewService({
      ...roots,
      pythonCommand: 'unused',
      runner,
      isExternalBusy: () => externalBusy,
    })
    await configure(service)
    externalBusy = true
    await expect(service.startQuery(411, 'union-411', 'wanmeng', 311154)).rejects.toMatchObject({ code: 'query_busy' })
    expect(service.isBusy()).toBe(false)
    await service.close()
  })

  it('maps default child timeout and nonzero exit to fixed error jobs without exposing process output', async () => {
    const timeoutRoots = await createRoots()
    await fs.writeFile(path.join(timeoutRoots.scriptsRoot, 'collect_guild_overview.py'), 'setTimeout(() => {}, 2_000)\n', 'utf8')
    const timed = createGuildOverviewService({
      ...timeoutRoots,
      pythonCommand: process.execPath,
      timeoutMs: 30,
    })
    await configure(timed)
    const timedJob = await timed.startQuery(411, 'union-411', 'wanmeng', 311154)
    await waitUntilIdle(timed)
    expect((await timed.getState(411, 'union-411')).job).toMatchObject({
      id: timedJob.id,
      status: 'error',
      message: '查询失败，请稍后重试',
    })
    await timed.close()

    const failRoots = await createRoots()
    await fs.writeFile(path.join(failRoots.scriptsRoot, 'collect_guild_overview.py'), 'process.stderr.write("secret path C:\\\\private"); process.exit(9)\n', 'utf8')
    const failed = createGuildOverviewService({ ...failRoots, pythonCommand: process.execPath })
    await configure(failed)
    const failedJob = await failed.startQuery(411, 'union-411', 'wanmeng', 311154)
    await waitUntilIdle(failed)
    const failedState = await failed.getState(411, 'union-411')
    expect(failedState.job).toMatchObject({ id: failedJob.id, status: 'error', message: '查询失败，请稍后重试' })
    expect(JSON.stringify(failedState)).not.toContain('private')
    await failed.close()
  })

  it('passes the shared collection-lock path to the child process through its explicit environment', async () => {
    const roots = await createRoots()
    const collectionLockFile = path.join(roots.root, 'custom-locks', 'collector.lock')
    const markerFile = path.join(roots.root, 'observed-lock-path.txt')
    const script = [
      `require('node:fs').writeFileSync(${JSON.stringify(markerFile)}, process.env.XDDQ_COLLECTION_LOCK_FILE || '')`,
      `process.stdout.write('{"status":"unavailable"}')`,
    ].join('; ')
    await fs.writeFile(path.join(roots.scriptsRoot, 'collect_guild_overview.py'), script, 'utf8')

    const service = createGuildOverviewService({
      ...roots,
      pythonCommand: process.execPath,
      collectionLockFile,
    })
    await configure(service)
    const job = await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    await waitUntilIdle(service)

    expect(await fs.readFile(markerFile, 'utf8')).toBe(path.resolve(collectionLockFile))
    expect((await service.getState(411, 'union-411')).job).toMatchObject({ id: job.id, status: 'unavailable' })
    await service.close()
  })

  it('enforces snapshot caps and rejects raw unsafe numeric tokens instead of publishing rounded values', async () => {
    const roots = await createRoots()
    let now = Date.parse('2026-10-16T00:00:00Z')
    let output = JSON.stringify({
      status: 'success',
      snapshot: { ...snapshot(), tables: [{ id: 'rank', title: '榜', columns: ['count'], rows: [[Number.MAX_SAFE_INTEGER + 1]] }] },
    })
    const runner: GuildOverviewRunner = async () => output
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner, clock: () => now })
    await configure(service)
    const job = await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    await waitUntilIdle(service)
    expect((await service.getState(411, 'union-411')).job).toMatchObject({ id: job.id, status: 'error' })
    expect((await service.getState(411, 'union-411')).snapshots.wanmeng).toBeNull()

    now += 30_001
    const overTableLimit = {
      ...snapshot(),
      tables: Array.from({ length: 33 }, (_, index) => ({ id: String(index), title: '榜', columns: [], rows: [] })),
    }
    output = successOutput(overTableLimit)
    const tooManyTables = await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    await waitUntilIdle(service)
    expect((await service.getState(411, 'union-411')).job).toMatchObject({ id: tooManyTables.id, status: 'error' })

    now += 30_001
    output = successOutput({
      ...snapshot(),
      tables: [{ id: 'rows', title: '榜', columns: ['member'], rows: Array.from({ length: 2_001 }, (_, index) => [String(index)]) }],
    })
    const tooManyRows = await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    await waitUntilIdle(service)
    expect((await service.getState(411, 'union-411')).job).toMatchObject({ id: tooManyRows.id, status: 'error' })

    now += 30_001
    output = ' '.repeat(3 * 1024 * 1024 + 1)
    const tooMuchOutput = await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    await waitUntilIdle(service)
    expect((await service.getState(411, 'union-411')).job).toMatchObject({ id: tooMuchOutput.id, status: 'error' })
    await service.close()
  })

  it('validates manual activity dates, immutable activity types, duplicate labels, invalid ids, and disabled/cross-guild reads', async () => {
    const roots = await createRoots()
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner: async () => '' })
    await configure(service, 411, 'union-records-a')
    await configure(service, 411, 'union-records-b')
    const valid = {
      activity: 'wanmeng',
      label: '第 1 轮',
      startDate: '2026-10-16',
      endDate: '2026-10-19',
      seasonName: '2026 秋季赛',
      seasonStartDate: '2026-10-01',
      seasonEndDate: '2026-10-31',
    } as const
    const record = await service.saveRecord(411, 'union-records-a', valid)

    await expect(service.saveRecord(411, 'union-records-a', { ...valid, startDate: '2026-02-29' }))
      .rejects.toMatchObject({ code: 'overview_record_invalid', message: '活动档案信息无效' })
    await expect(service.saveRecord(411, 'union-records-a', { ...valid, startDate: '2026-10-20', endDate: '2026-10-19' }))
      .rejects.toMatchObject({ code: 'overview_record_invalid' })
    await expect(service.saveRecord(411, 'union-records-a', { ...valid, seasonEndDate: '2026-10-18' }))
      .rejects.toMatchObject({ code: 'overview_record_invalid' })
    await expect(service.saveRecord(411, 'union-records-a', { ...valid, label: '第 1 轮' }))
      .rejects.toMatchObject({ code: 'overview_record_duplicate', message: '该活动期次档案已存在' })
    await expect(service.saveRecord(411, 'union-records-a', { ...valid, activity: 'weiyang' }, record.id))
      .rejects.toMatchObject({ code: 'overview_record_invalid' })
    await expect(service.getRecord(411, 'union-records-a', '../bad-id'))
      .rejects.toMatchObject({ code: 'overview_record_invalid' })
    expect(await service.getRecord(411, 'union-records-b', record.id)).toBeNull()
    expect(await service.listRecords(411, 'union-records-b')).toEqual([])
    expect(await service.getRecord(411, 'union-records-a', record.id)).toMatchObject({
      id: record.id,
      activity: 'wanmeng',
      snapshot: null,
      legacy: false,
    })

    await service.setEnabled(411, 'union-records-a', false, '测试妖盟')
    await expect(service.listRecords(411, 'union-records-a')).rejects.toMatchObject({ code: 'overview_record_not_found' })
    await expect(service.getRecord(411, 'union-records-a', record.id)).rejects.toMatchObject({ code: 'overview_record_not_found' })
    await service.close()
  })

  it('binds each live query to one record, isolates period snapshots, and retains prior record/latest data after failure', async () => {
    const roots = await createRoots()
    let now = Date.parse('2026-10-16T04:00:00.000Z')
    let marker = 'round-one-v1'
    let fail = false
    const runner: GuildOverviewRunner = async (request) => {
      if (fail) return JSON.stringify({ status: 'error', message: 'private runner error' })
      const current = snapshot(request.regionId, request.unionId, request.activity)
      current.queriedAt = new Date(now).toISOString()
      current.roundLabel = marker
      current.tables[0].rows[0][2] = marker
      return successOutput(current)
    }
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner, clock: () => now })
    await configure(service)
    const calendar = {
      activity: 'wanmeng' as const,
      startDate: '2026-10-16',
      endDate: '2026-10-20',
      seasonName: '2026 秋季赛',
      seasonStartDate: '2026-10-01',
      seasonEndDate: '2026-10-31',
    }
    const first = await service.saveRecord(411, 'union-411', { ...calendar, label: '第 1 轮' })
    const second = await service.saveRecord(411, 'union-411', { ...calendar, label: '第 2 轮' })

    const firstJob = await service.startQuery(411, 'union-411', 'wanmeng', 311154, first.id)
    expect(firstJob).toMatchObject({ status: 'running', recordId: first.id })
    await waitUntilIdle(service)
    const firstJobResult = await service.getJob(411, 'union-411', firstJob.id)
    marker = 'round-two-v2'
    now += 30_001
    const secondJob = await service.startQuery(411, 'union-411', 'wanmeng', 311154, second.id)
    expect(secondJob).toMatchObject({ recordId: second.id })
    await waitUntilIdle(service)

    expect((await service.getRecord(411, 'union-411', first.id))?.snapshot?.tables[0].rows[0][2]).toBe('round-one-v1')
    expect((await service.getRecord(411, 'union-411', second.id))?.snapshot?.tables[0].rows[0][2]).toBe('round-two-v2')
    expect(firstJobResult?.snapshot?.tables[0].rows[0][2]).toBe('round-one-v1')
    expect((await service.getState(411, 'union-411')).snapshots.wanmeng?.tables[0].rows[0][2]).toBe('round-two-v2')

    fail = true
    now += 30_001
    const failed = await service.startQuery(411, 'union-411', 'wanmeng', 311154, first.id)
    await waitUntilIdle(service)
    expect((await service.getState(411, 'union-411')).job).toMatchObject({ id: failed.id, recordId: first.id, status: 'error' })
    expect((await service.getRecord(411, 'union-411', first.id))?.snapshot?.tables[0].rows[0][2]).toBe('round-one-v1')
    expect((await service.getState(411, 'union-411')).snapshots.wanmeng?.tables[0].rows[0][2]).toBe('round-two-v2')
    await service.close()
  })

  it('deduplicates implicit legacy imports and preserves account-independent records across detach/restart', async () => {
    const roots = await createRoots()
    let now = Date.parse('2026-10-16T00:00:00.000Z')
    const runner: GuildOverviewRunner = async (request) => {
      const current = snapshot(request.regionId, request.unionId, request.activity)
      current.queriedAt = new Date(now).toISOString()
      return successOutput(current)
    }
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner, clock: () => now })
    await configure(service)
    const legacyJob = await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    expect(legacyJob.recordId).toBeUndefined()
    await waitUntilIdle(service)
    const afterQuery = await service.listRecords(411, 'union-411')
    expect(afterQuery).toHaveLength(1)
    expect(afterQuery[0]).toMatchObject({ legacy: true, startDate: null, endDate: null, queriedAt: new Date(now).toISOString() })
    await service.getState(411, 'union-411')
    expect(await service.listRecords(411, 'union-411')).toHaveLength(1)

    const named = await service.saveRecord(411, 'union-411', {
      activity: 'wanmeng', label: '待确认后第 1 轮', startDate: '2026-10-16', endDate: '2026-10-17',
      seasonName: '2026 秋季赛', seasonStartDate: '2026-10-01', seasonEndDate: '2026-10-31',
    })
    await service.attachLatestToRecord(411, 'union-411', named.id)
    const countBeforeAccountChange = (await service.listRecords(411, 'union-411')).length
    await service.configureAccount(411, 'union-411', { ...credentials, username: 'replacement-login', password: 'replacement-password' })
    expect((await service.listRecords(411, 'union-411')).length).toBe(countBeforeAccountChange)
    await service.close()

    const restarted = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner, clock: () => now })
    expect(await restarted.listRecords(411, 'union-411')).toHaveLength(countBeforeAccountChange)
    expect((await restarted.getRecord(411, 'union-411', named.id))?.snapshot?.tables[0].rows[0][2]).toBe(10)
    await restarted.deleteAccount(411, 'union-411')
    expect((await restarted.getRecord(411, 'union-411', named.id))?.snapshot?.tables[0].rows[0][2]).toBe(10)
    await restarted.setEnabled(411, 'union-411', false, '测试妖盟')
    await expect(restarted.getRecord(411, 'union-411', named.id)).rejects.toMatchObject({ code: 'overview_record_not_found' })
    await restarted.close()
  })

  it('migrates pre-existing latest snapshots before account generation cleanup and unlink', async () => {
    const roots = await createRoots()
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner: async () => '' })
    const targetA = { regionId: 411, unionId: 'union-migrate-account' }
    const targetB = { regionId: 411, unionId: 'union-migrate-delete' }
    await configure(service, targetA.regionId, targetA.unionId)
    await configure(service, targetB.regionId, targetB.unionId)
    const oldA = { ...snapshot(targetA.regionId, targetA.unionId), queriedAt: '2026-10-15T00:00:00.000Z' }
    const oldB = { ...snapshot(targetB.regionId, targetB.unionId, 'weiyang'), queriedAt: '2026-10-14T00:00:00.000Z' }
    await writeLatestFixture(roots, targetA, oldA)
    await writeLatestFixture(roots, targetB, oldB)

    await service.configureAccount(targetA.regionId, targetA.unionId, {
      ...credentials, username: 'new-account-login', password: 'new-account-password',
    })
    await service.deleteAccount(targetB.regionId, targetB.unionId)

    const migratedA = await service.listRecords(targetA.regionId, targetA.unionId)
    const migratedB = await service.listRecords(targetB.regionId, targetB.unionId)
    expect(migratedA).toHaveLength(1)
    expect(migratedA[0]).toMatchObject({ activity: 'wanmeng', legacy: true, startDate: null, queriedAt: oldA.queriedAt })
    expect(migratedB).toHaveLength(1)
    expect(migratedB[0]).toMatchObject({ activity: 'weiyang', legacy: true, startDate: null, queriedAt: oldB.queriedAt })
    expect((await service.getRecord(targetA.regionId, targetA.unionId, migratedA[0].id))?.snapshot).toMatchObject({ queriedAt: oldA.queriedAt })
    expect((await service.getRecord(targetB.regionId, targetB.unionId, migratedB[0].id))?.snapshot).toMatchObject({ queriedAt: oldB.queriedAt })
    await service.close()
  })

  it('fails closed on an unreadable records database without returning its path or diagnostics', async () => {
    const roots = await createRoots()
    const service = createGuildOverviewService({ ...roots, pythonCommand: 'unused', runner: async () => '' })
    await configure(service)
    await fs.mkdir(path.join(roots.outputsRoot, 'guild_overview_records.sqlite3'))

    await expect(service.listRecords(411, 'union-411')).rejects.toMatchObject({
      status: 500,
      code: 'overview_record_storage_failure',
      message: '活动档案存储暂不可用',
    })
    await service.close()
  })

  it('attaches latest only when its activity and Beijing query date fit a manually entered record, with no runner call', async () => {
    const roots = await createRoots()
    let queryCalls = 0
    const runner: GuildOverviewRunner = async (request) => {
      queryCalls += 1
      const current = snapshot(request.regionId, request.unionId, request.activity)
      current.queriedAt = '2026-10-16T00:00:00.000Z'
      return successOutput(current)
    }
    const service = createGuildOverviewService({
      ...roots,
      pythonCommand: 'unused',
      runner,
      clock: () => Date.parse('2026-10-16T00:00:00.000Z'),
    })
    await configure(service)
    const record = await service.saveRecord(411, 'union-411', {
      activity: 'wanmeng', label: '第 1 轮', startDate: '2026-10-16', endDate: '2026-10-16',
      seasonName: '2026 秋季赛', seasonStartDate: '2026-10-01', seasonEndDate: '2026-10-31',
    })
    await service.startQuery(411, 'union-411', 'wanmeng', 311154)
    await waitUntilIdle(service)
    const latestRecord = await service.attachLatestToRecord(411, 'union-411', record.id)
    expect(latestRecord.snapshot).toMatchObject({ activity: 'wanmeng', queriedAt: '2026-10-16T00:00:00.000Z' })
    expect(queryCalls).toBe(1)

    const outside = await service.saveRecord(411, 'union-411', {
      activity: 'wanmeng', label: '第 2 轮', startDate: '2026-10-17', endDate: '2026-10-17',
      seasonName: '2026 秋季赛', seasonStartDate: '2026-10-01', seasonEndDate: '2026-10-31',
    })
    await expect(service.attachLatestToRecord(411, 'union-411', outside.id))
      .rejects.toMatchObject({ code: 'overview_record_not_current' })
    await expect(service.startQuery(411, 'union-411', 'wanmeng', 311154, outside.id))
      .rejects.toMatchObject({ code: 'overview_record_not_current' })
    await expect(service.startQuery(411, 'union-411', 'beiming' as 'wanmeng', 311154))
      .rejects.toMatchObject({ code: 'overview_record_unsupported' })
    expect(queryCalls).toBe(1)
    await service.close()
  })

  it('enforces the inclusive seven-day activity date limit for create and edit at save time without writing rejected input', async () => {
    const roots = await createRoots()
    let now = Date.parse('2026-10-16T04:00:00.000Z') // Beijing 2026-10-16
    const service = createGuildOverviewService({
      ...roots,
      pythonCommand: 'unused',
      runner: async () => '',
      clock: () => now,
    })
    await configure(service)

    const boundary: OverviewRecordInput = {
      activity: 'wanmeng',
      label: '边界轮次',
      startDate: '2026-10-16',
      endDate: '2026-10-23',
      seasonName: '跨年长赛季',
      seasonStartDate: '2026-10-01',
      seasonEndDate: '2028-12-31',
    }
    const created = await service.saveRecord(411, 'union-411', boundary)
    expect(created).toMatchObject({ label: '边界轮次', startDate: '2026-10-16', endDate: '2026-10-23' })

    const historical = await service.saveRecord(411, 'union-411', {
      activity: 'weiyang',
      label: '历史活动',
      startDate: '2020-02-28',
      endDate: '2020-03-01',
      seasonName: null,
      seasonStartDate: null,
      seasonEndDate: null,
    })
    expect(historical.startDate).toBe('2020-02-28')

    const tooFar: OverviewRecordInput = { ...boundary, label: '超期新建', endDate: '2026-10-24' }
    await expect(service.saveRecord(411, 'union-411', tooFar)).rejects.toMatchObject({
      status: 400,
      code: 'overview_record_date_too_far',
      message: '活动日期不能超过北京时间今天之后7天',
    })
    expect((await service.listRecords(411, 'union-411')).map((record) => record.label)).toEqual(['边界轮次', '历史活动'])

    await expect(service.saveRecord(411, 'union-411', { ...boundary, endDate: '2026-10-24' }, created.id))
      .rejects.toMatchObject({ status: 400, code: 'overview_record_date_too_far' })
    expect(await service.getRecord(411, 'union-411', created.id)).toMatchObject({
      id: created.id,
      label: '边界轮次',
      startDate: '2026-10-16',
      endDate: '2026-10-23',
    })
    expect((await service.listRecords(411, 'union-411')).map((record) => record.label)).toEqual(['边界轮次', '历史活动'])

    // The injected clock is consulted at the actual save boundary, not request parsing time.
    now = Date.parse('2026-10-17T04:00:00.000Z') // Beijing 2026-10-17, so Oct 24 is now valid.
    const newlyInRange = await service.saveRecord(411, 'union-411', tooFar)
    expect(newlyInRange.endDate).toBe('2026-10-24')
    await service.close()
  })

  it('continues to read and list previously stored future records beyond the new save limit', async () => {
    const roots = await createRoots()
    const now = Date.parse('2026-10-16T04:00:00.000Z')
    const service = createGuildOverviewService({
      ...roots,
      pythonCommand: 'unused',
      runner: async () => '',
      clock: () => now,
    })
    await configure(service)

    const futureRecord: OverviewRecordInput = {
      activity: 'wanmeng',
      label: '既有未来档案',
      startDate: '2026-11-01',
      endDate: '2026-11-03',
      seasonName: '未来长赛季',
      seasonStartDate: '2026-10-01',
      seasonEndDate: '2026-12-31',
    }
    const stored = createGuildOverviewRecordsStore(roots.outputsRoot)
      .saveMetadata({ regionId: 411, unionId: 'union-411' }, futureRecord, null, new Date(now).toISOString())

    expect(await service.listRecords(411, 'union-411')).toEqual([expect.objectContaining({
      id: stored.id,
      label: '既有未来档案',
      startDate: '2026-11-01',
      endDate: '2026-11-03',
    })])
    expect(await service.getRecord(411, 'union-411', stored.id)).toMatchObject({
      id: stored.id,
      label: '既有未来档案',
      startDate: '2026-11-01',
      endDate: '2026-11-03',
    })
    await service.close()
  })
})
