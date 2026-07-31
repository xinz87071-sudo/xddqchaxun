import type { Plugin } from 'vite'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createLocalAdminLoginResponse,
  extractBearerToken,
  isLocalAdminToken,
  localAdminMeResponse,
} from './src/localData/adminAuth.ts'
import {
  buildCrossCoverage,
  buildLocalGuildData,
  sanitizeCrossAccount,
} from './src/localData/normalizers.ts'
import { sortByCrossRegionId } from './src/localData/sort.ts'
import type {
  LocalCrossTopOutput,
  LocalCrossSnapshot,
  LocalMemberAttrsOutput,
  LocalUnionMembersOutput,
  RegionRow,
  StoredCrossAccount,
} from './src/localData/types.ts'

const UPSTREAM = 'https://xddq.lwwusgnn.cn'
const WEB_ROOT = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = process.env.XDDQ_PROJECT_ROOT || path.resolve(WEB_ROOT, '..')
const LOCAL_OUTPUTS_ROOT = process.env.XDDQ_OUTPUTS_ROOT || path.join(PROJECT_ROOT, 'outputs')
const LOCAL_SECRETS_ROOT = process.env.XDDQ_SECRETS_ROOT || path.join(PROJECT_ROOT, 'secrets')
const LOCAL_REGIONS_FILE = process.env.XDDQ_REGIONS_FILE || path.join(PROJECT_ROOT, 'config', 'regions.json')
const LOCAL_ACCOUNTS_FILE = path.join(LOCAL_SECRETS_ROOT, 'cross_accounts.local.json')
const LOCAL_CROSS_REGIONS_ROOT = path.join(LOCAL_OUTPUTS_ROOT, 'cross_regions')
const LOCAL_COLLECTION_JOBS_ROOT = path.join(LOCAL_OUTPUTS_ROOT, 'collection_jobs')
const LOCAL_SCRIPTS_ROOT = process.env.XDDQ_SCRIPTS_ROOT || path.join(PROJECT_ROOT, 'scripts')
const LOCAL_PRIVATE_ACCOUNTS_FILE = path.join(LOCAL_SECRETS_ROOT, 'cross_accounts.private.csv')
const LOCAL_PRIVATE_WORKBOOK_SCRIPT = path.join(LOCAL_SCRIPTS_ROOT, 'private_accounts_workbook.py')
const LOCAL_HISTORY_DB = process.env.XDDQ_HISTORY_DB || path.join(PROJECT_ROOT, 'data', 'xddq_history.sqlite3')
const LOCAL_HISTORY_DB_SCRIPT = path.join(LOCAL_SCRIPTS_ROOT, 'history_db.py')
const PYTHON_COMMAND = process.env.XDDQ_PYTHON || 'python'
const LOCAL_GUILD_NAME = '蜀山'
const LOCAL_GUILD_REGION_NAME = '番条13-东始-金星4'
const activeCollectionAccounts = new Map<string, string>()
let activeDailyUpdateJobId: string | null = null
let activeDailyUpdateMode: 'all-existing' | 'only-pending-today' | null = null
let privateWorkbookSyncQueue = Promise.resolve()

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    const text = await fs.readFile(file, 'utf8')
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

async function writeJson(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(value, null, 2), 'utf8')
}

function sendJson(res: ServerResponse, status: number, value: unknown) {
  const body = Buffer.from(JSON.stringify(value, null, 2))
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', String(body.length))
  res.setHeader('Cache-Control', 'no-store')
  res.end(body)
}

async function readRequestJson(req: IncomingMessage) {
  const chunks: Buffer[] = []
  await new Promise<void>((resolve, reject) => {
    req.on('data', (c) => chunks.push(Buffer.from(c)))
    req.on('end', () => resolve())
    req.on('error', reject)
  })
  if (!chunks.length) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
}

async function loadLocalGuildData() {
  const unionOutput = await readJson<LocalUnionMembersOutput>(
    path.join(LOCAL_OUTPUTS_ROOT, 'shushan_union_members_direct_latest.json'),
    {},
  )
  const attrsOutput = await readJson<LocalMemberAttrsOutput>(
    path.join(LOCAL_OUTPUTS_ROOT, 'shushan_member_attrs_selected_latest.json'),
    {},
  )
  return buildLocalGuildData(unionOutput, attrsOutput, {
    guildName: LOCAL_GUILD_NAME,
    regionName: LOCAL_GUILD_REGION_NAME,
  })
}

async function loadCrossTop() {
  const snapshots = await loadCrossSnapshots()
  return [...snapshots]
    .sort((a, b) => String(b.output.createdAt || '').localeCompare(String(a.output.createdAt || '')))[0]
    ?.output || {}
}

async function loadCrossSnapshots(): Promise<LocalCrossSnapshot[]> {
  const snapshots: LocalCrossSnapshot[] = []
  try {
    const regions = await loadRegions()
    const regionById = new Map(regions.map((region) => [region.id, region]))
    const entries = await fs.readdir(LOCAL_CROSS_REGIONS_ROOT, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue
      const regionId = Number(entry.name)
      const output = await readJson<LocalCrossTopOutput>(
        path.join(LOCAL_CROSS_REGIONS_ROOT, entry.name, 'cross_top3_union_member_attrs_latest.json'),
        {},
      )
      if (Object.keys(output).length) {
        snapshots.push({ regionId, region: regionById.get(regionId), output })
      }
    }
  } catch {
    // 尚未采集任何自有跨区快照时返回空数据。
  }
  return snapshots
}

async function loadRegions() {
  return readJson<RegionRow[]>(LOCAL_REGIONS_FILE, [])
}

async function loadStoredAccounts() {
  return readJson<StoredCrossAccount[]>(LOCAL_ACCOUNTS_FILE, [])
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function cleanNumber(value: unknown): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function makeStoredAccount(input: Record<string, unknown>): StoredCrossAccount {
  const now = new Date().toISOString()
  const label = cleanText(input.label)
  const crossServerName = cleanText(input.crossServerName)
  if (!label && !crossServerName) {
    throw new Error('账号备注或跨服名至少填一个')
  }
  return {
    id: randomUUID(),
    label: label || crossServerName,
    crossServerName: crossServerName || undefined,
    regionId: cleanNumber(input.regionId),
    serverId: cleanNumber(input.serverId),
    playerId: cleanNumber(input.playerId),
    serverRange: cleanText(input.serverRange) || undefined,
    serverStart: cleanNumber(input.serverStart),
    serverEnd: cleanNumber(input.serverEnd),
    topN: cleanTopN(input.topN),
    loginMaterialPath: cleanText(input.loginMaterialPath) || undefined,
    token: cleanText(input.token) || undefined,
    tokenStatus: cleanText(input.token) ? 'pending' : 'pending',
    lastVerifiedAt: null,
    lastCollectedAt: null,
    lastError: null,
    note: cleanText(input.note) || undefined,
    createdAt: now,
    updatedAt: now,
  }
}

const PRIVATE_ACCOUNT_HEADER = [
  'account_id',
  'region_id',
  'cross_server_name',
  'server_range',
  'account',
  'password',
  'device_profile_id',
  'top_n',
  'login_material_path',
  'player_id',
  'token_status',
  'last_verified_at',
  'note',
]

function csvEscape(value: unknown): string {
  const text = value == null ? '' : String(value)
  if (!/[",\r\n]/.test(text)) return text
  return `"${text.replace(/"/g, '""')}"`
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        cell += '"'
        i += 1
      } else {
        quoted = !quoted
      }
    } else if (char === ',' && !quoted) {
      cells.push(cell)
      cell = ''
    } else {
      cell += char
    }
  }
  cells.push(cell)
  return cells
}

export function decodeLocalCsvBuffer(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/, '')
  } catch {
    return new TextDecoder('gb18030').decode(buffer).replace(/^\uFEFF/, '')
  }
}

function runPrivateWorkbookSync(direction: 'to-csv' | 'to-xlsx'): Promise<void> {
  const syncFlag = direction === 'to-csv' ? '--sync-to-csv' : '--sync-to-xlsx'
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_COMMAND, [LOCAL_PRIVATE_WORKBOOK_SCRIPT, '--csv', LOCAL_PRIVATE_ACCOUNTS_FILE, syncFlag], {
      cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
      detached: false,
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
      },
    })
    let stderr = ''
    child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
    child.once('error', (error) => reject(new Error(`无法启动私密 XLSX 同步：${error.message}`)))
    child.once('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`私密 XLSX 同步失败${stderr ? `：${stderr.trim()}` : ''}`))
    })
  })
}

function syncPrivateWorkbook(direction: 'to-csv' | 'to-xlsx'): Promise<void> {
  const next = privateWorkbookSyncQueue.then(() => runPrivateWorkbookSync(direction))
  privateWorkbookSyncQueue = next.catch(() => undefined)
  return next
}

async function readPrivateAccountRows(): Promise<Record<string, string>[]> {
  await syncPrivateWorkbook('to-csv')
  try {
    const text = decodeLocalCsvBuffer(await fs.readFile(LOCAL_PRIVATE_ACCOUNTS_FILE))
    const lines = text.split(/\r?\n/).filter((line) => line.trim())
    if (!lines.length) return []
    const header = parseCsvLine(lines[0])
    return lines.slice(1).map((line) => {
      const cells = parseCsvLine(line)
      const row: Record<string, string> = {}
      header.forEach((key, index) => {
        row[key] = cells[index] || ''
      })
      return row
    })
  } catch {
    return []
  }
}

async function sortPrivateAccountRows(rows: Record<string, string>[]): Promise<Record<string, string>[]> {
  const regions = await loadRegions()
  const orderByRegion = new Map(regions.map((region) => [
    Number(region.id),
    Number(region.sort_order ?? region.id),
  ]))
  return sortByCrossRegionId(
    rows,
    (row) => row.region_id,
    (row) => orderByRegion.get(Number(row.region_id)),
  )
}

async function writePrivateAccountRows(rows: Record<string, string>[]) {
  await fs.mkdir(path.dirname(LOCAL_PRIVATE_ACCOUNTS_FILE), { recursive: true })
  const sortedRows = await sortPrivateAccountRows(rows)
  const lines = [
    PRIVATE_ACCOUNT_HEADER.join(','),
    ...sortedRows.map((row) => PRIVATE_ACCOUNT_HEADER.map((key) => csvEscape(row[key] || '')).join(',')),
  ]
  await fs.writeFile(LOCAL_PRIVATE_ACCOUNTS_FILE, `\uFEFF${lines.join('\n')}\n`, 'utf8')
  await syncPrivateWorkbook('to-xlsx')
}

function privateAccountPayloadRow(row: Record<string, string>, runtimeAccount?: StoredCrossAccount) {
  return {
    accountId: cleanText(row.account_id) || cleanText(runtimeAccount?.id),
    regionId: cleanNumber(row.region_id) || 0,
    crossServerName: cleanText(row.cross_server_name),
    serverRange: cleanText(row.server_range),
    account: cleanText(row.account),
    password: row.password || '',
    deviceProfileId: cleanText(row.device_profile_id),
    topN: cleanTopN(row.top_n || runtimeAccount?.topN),
    loginMaterialPath: cleanText(row.login_material_path) || cleanText(runtimeAccount?.loginMaterialPath),
    playerId: cleanText(row.player_id) || (runtimeAccount?.playerId ? String(runtimeAccount.playerId) : ''),
    tokenStatus: cleanText(runtimeAccount?.tokenStatus) || cleanText(row.token_status),
    lastVerifiedAt: cleanText(runtimeAccount?.lastVerifiedAt) || cleanText(row.last_verified_at),
    note: cleanText(row.note) || cleanText(runtimeAccount?.note),
  }
}

async function upsertPrivateCrossAccount(input: {
  accountId: string
  regionId: number
  crossServerName: string
  serverRange: string
  account: string
  password: string
  topN: number
}) {
  const rows = await readPrivateAccountRows()
  const old = rows.find((row) => (
    (cleanText(row.account_id) && cleanText(row.account_id) === input.accountId)
    || (
      Number(row.region_id) === input.regionId
      && cleanText(row.account) === input.account
    )
  ))
  const next = rows.filter((row) => row !== old)
  next.push({
    account_id: input.accountId,
    region_id: String(input.regionId),
    cross_server_name: input.crossServerName,
    server_range: input.serverRange,
    account: input.account,
    password: input.password,
    device_profile_id: old?.device_profile_id || '',
    top_n: String(input.topN),
    login_material_path: old?.login_material_path || '',
    player_id: old?.player_id || '',
    token_status: old?.token_status || 'pending',
    last_verified_at: old?.last_verified_at || '',
    note: old?.note || '管理员页录入；等待登录采集',
  })
  next.sort((a, b) => (
    Number(a.region_id) - Number(b.region_id)
    || cleanText(a.account).localeCompare(cleanText(b.account))
  ))
  await writePrivateAccountRows(next)
}

async function upsertRuntimeCrossAccount(input: {
  accountId?: string
  accountText?: string
  regionId: number
  crossServerName: string
  serverRange: string
  serverStart: number | null
  serverEnd: number | null
  topN?: number | null
}): Promise<{ account: StoredCrossAccount; rows: StoredCrossAccount[] }> {
  const now = new Date().toISOString()
  const accounts = await loadStoredAccounts()
  const existing = input.accountId
    ? accounts.find((account) => account.id === input.accountId)
    : undefined
  const safeAccount = cleanText(input.accountText).replace(/[^0-9A-Za-z_-]+/g, '').slice(0, 18)
  const id = existing?.id || input.accountId || `cross-${input.regionId}-${safeAccount || randomUUID().slice(0, 8)}-${randomUUID().slice(0, 8)}`
  const account: StoredCrossAccount = {
    ...(existing || {}),
    id,
    label: existing?.label || `${input.regionId} ${input.crossServerName}${input.accountText ? ` ${input.accountText}` : ''}`,
    crossServerName: input.crossServerName,
    regionId: input.regionId,
    serverId: existing?.serverId ?? null,
    playerId: existing?.playerId ?? null,
    serverRange: input.serverRange,
    serverStart: input.serverStart,
    serverEnd: input.serverEnd,
    topN: cleanTopN(input.topN ?? existing?.topN),
    loginMaterialPath: existing?.loginMaterialPath,
    tokenStatus: existing?.tokenStatus || 'pending',
    lastVerifiedAt: existing?.lastVerifiedAt ?? null,
    lastCollectedAt: existing?.lastCollectedAt ?? null,
    lastError: existing?.lastError ?? null,
    note: existing?.note || '管理员页录入；等待登录采集',
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  }
  if (existing?.token) account.token = existing.token
  const rows = [account, ...accounts.filter((row) => row.id !== account.id)]
    .sort((a, b) => Number(a.regionId || 0) - Number(b.regionId || 0))
  await writeJson(LOCAL_ACCOUNTS_FILE, rows)
  return { account, rows }
}

function cleanInteger(value: unknown): number | null {
  const n = cleanNumber(value)
  return n == null ? null : Math.trunc(n)
}

function cleanTopN(value: unknown): number {
  const n = cleanInteger(value)
  if (n == null) return 3
  return Math.max(1, Math.min(20, n))
}

function cleanDays(value: unknown): number {
  const n = cleanInteger(value)
  if (n == null) return 30
  return Math.max(0, Math.min(3650, n))
}

function runPythonJson(args: string[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_COMMAND, args, {
      cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
      },
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    child.stdout?.on('data', (chunk) => stdout.push(Buffer.from(chunk)))
    child.stderr?.on('data', (chunk) => stderr.push(Buffer.from(chunk)))
    child.once('error', reject)
    child.once('close', (code) => {
      const out = Buffer.concat(stdout).toString('utf8').trim()
      const err = Buffer.concat(stderr).toString('utf8').trim()
      if (code !== 0) {
        reject(new Error(err || out || `python exited ${code}`))
        return
      }
      try {
        resolve(out ? JSON.parse(out) : {})
      } catch (error) {
        reject(error)
      }
    })
  })
}

async function findExistingPrivateAccountId(regionId: number, accountText: string) {
  const rows = await readPrivateAccountRows()
  const existingPrivate = rows.find((row) => (
    Number(row.region_id) === regionId
    && cleanText(row.account) === accountText
  ))
  const accountId = cleanText(existingPrivate?.account_id)
  if (accountId) return accountId
  if (existingPrivate) {
    const runtimeAccounts = (await loadStoredAccounts()).filter((account) => account.regionId === regionId)
    if (runtimeAccounts.length === 1) return runtimeAccounts[0].id
  }
  return ''
}

async function saveCrossRegionCredential(input: {
  accountId?: string
  regionId: number
  crossServerName: string
  serverRange: string
  serverStart: number | null
  serverEnd: number | null
  account: string
  password: string
  topN?: number | null
}) {
  const accountId = cleanText(input.accountId) || await findExistingPrivateAccountId(input.regionId, input.account)
  const runtime = await upsertRuntimeCrossAccount({
    accountId,
    accountText: input.account,
    regionId: input.regionId,
    crossServerName: input.crossServerName,
    serverRange: input.serverRange,
    serverStart: input.serverStart,
    serverEnd: input.serverEnd,
    topN: input.topN,
  })
  await upsertPrivateCrossAccount({
    accountId: runtime.account.id,
    regionId: input.regionId,
    crossServerName: input.crossServerName,
    serverRange: input.serverRange,
    account: input.account,
    password: input.password,
    topN: cleanTopN(input.topN ?? runtime.account.topN),
  })
  return runtime
}

function requestIsLocalAdmin(req: IncomingMessage) {
  return isLocalAdminToken(extractBearerToken(req.headers.authorization))
}

async function readCollectionJob(jobId: string) {
  return readJson(path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`), null as Record<string, unknown> | null)
}

function startCollectionJob(accountId: string, options: { useExistingLogin?: boolean } = {}) {
  if (activeCollectionAccounts.has(accountId)) {
    throw new Error('该账号已有采集任务正在执行')
  }
  const jobId = randomUUID()
  const collector = path.join(LOCAL_SCRIPTS_ROOT, 'collect_cross_region.py')
  const args = [collector, '--account-id', accountId, '--job-id', jobId]
  if (options.useExistingLogin) args.push('--use-existing-login')
  const child = spawn(PYTHON_COMMAND, args, {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: false,
    stdio: 'ignore',
    windowsHide: true,
  })
  activeCollectionAccounts.set(accountId, jobId)
  child.once('exit', () => activeCollectionAccounts.delete(accountId))
  child.once('error', async () => {
    activeCollectionAccounts.delete(accountId)
    await writeJson(path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`), {
      id: jobId,
      accountId,
      status: 'failed',
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      message: '无法启动本地采集器',
    })
  })
  return jobId
}

function startLoginCollectJob(accountId: string) {
  if (activeCollectionAccounts.has(accountId)) {
    throw new Error('该账号已有采集任务正在执行')
  }
  const jobId = randomUUID()
  const collector = path.join(LOCAL_SCRIPTS_ROOT, 'login_and_collect_cross_region.py')
  const child = spawn(PYTHON_COMMAND, [collector, '--account-id', accountId, '--job-id', jobId], {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: false,
    stdio: 'ignore',
    windowsHide: true,
  })
  activeCollectionAccounts.set(accountId, jobId)
  child.once('exit', () => activeCollectionAccounts.delete(accountId))
  child.once('error', async () => {
    activeCollectionAccounts.delete(accountId)
    await writeJson(path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`), {
      id: jobId,
      accountId,
      status: 'failed',
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      message: '无法启动本地登录采集器',
    })
  })
  return jobId
}

function startRefreshLoginMaterialJob(accountId: string) {
  if (activeCollectionAccounts.has(accountId)) {
    throw new Error('该账号已有任务正在执行')
  }
  const jobId = randomUUID()
  const refresher = path.join(LOCAL_SCRIPTS_ROOT, 'refresh_login_material_from_credentials.py')
  const child = spawn(PYTHON_COMMAND, [refresher, '--account-id', accountId, '--job-id', jobId], {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: false,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
    },
  })
  activeCollectionAccounts.set(accountId, jobId)
  child.once('exit', () => activeCollectionAccounts.delete(accountId))
  child.once('error', async () => {
    activeCollectionAccounts.delete(accountId)
    await writeJson(path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`), {
      id: jobId,
      accountId,
      status: 'failed',
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      message: '无法启动登录 JSON 刷新器',
    })
  })
  return jobId
}

function startDailyUpdateJob(options: { onlyPendingToday?: boolean } = {}) {
  if (activeDailyUpdateJobId) {
    throw new Error('已有每日更新任务正在执行')
  }
  const jobId = randomUUID()
  const mode = options.onlyPendingToday ? 'only-pending-today' : 'all-existing'
  const collector = path.join(LOCAL_SCRIPTS_ROOT, 'daily_update_cross_regions.py')
  const args = [collector, '--job-id', jobId]
  if (options.onlyPendingToday) args.push('--only-pending-today')
  const child = spawn(PYTHON_COMMAND, args, {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: false,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
    },
  })
  activeDailyUpdateJobId = jobId
  activeDailyUpdateMode = mode
  child.once('exit', () => {
    if (activeDailyUpdateJobId === jobId) {
      activeDailyUpdateJobId = null
      activeDailyUpdateMode = null
    }
  })
  child.once('error', async () => {
    if (activeDailyUpdateJobId === jobId) {
      activeDailyUpdateJobId = null
      activeDailyUpdateMode = null
    }
    await writeJson(path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`), {
      id: jobId,
      type: 'daily-update',
      mode,
      status: 'failed',
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      message: '无法启动每日更新脚本',
      total: 0,
      success: 0,
      failed: 1,
      skipped: 0,
      results: [],
    })
  })
  return jobId
}

function localDataPlugin(): Plugin {
  return {
    name: 'xddq-local-data',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const pathname = decodeURIComponent(url.pathname)
        if (!pathname.startsWith('/local-data') && !pathname.startsWith('/local-admin')) {
          return next()
        }

        try {
          if (req.method === 'GET' && pathname === '/local-data/status') {
            const [guildData, crossTop, snapshots, regions, accounts] = await Promise.all([
              loadLocalGuildData(),
              loadCrossTop(),
              loadCrossSnapshots(),
              loadRegions(),
              loadStoredAccounts(),
            ])
            const coverage = buildCrossCoverage(regions, snapshots, accounts)
            return sendJson(res, 200, {
              ok: true,
              guild: {
                id: guildData.guild.id,
                name: guildData.guild.name,
                memberCount: guildData.members.length,
                totalPower: guildData.guild.total_power,
                lastUpdated: guildData.guild.last_update_at,
              },
              crossTop: {
                createdAt: crossTop.createdAt || null,
                crossServerCount: crossTop.crossServerCount || crossTop.crossServers?.length || 0,
                unionCount: crossTop.unionCount || 0,
                topN: crossTop.topN || crossTop.topUnions?.length || 0,
                memberCount: crossTop.memberCount || 0,
              },
              coverage: coverage.summary,
              accountCount: accounts.length,
            })
          }

          if (req.method === 'GET' && pathname === '/local-data/guild/current') {
            const data = await loadLocalGuildData()
            return sendJson(res, 200, { guild: data.guild, meta: data.meta })
          }

          if (req.method === 'GET' && pathname === '/local-data/guild/members') {
            const data = await loadLocalGuildData()
            return sendJson(res, 200, { rows: data.members, meta: data.meta })
          }

          if (req.method === 'GET' && pathname === '/local-data/guild/departed-members') {
            const data = await loadLocalGuildData()
            return sendJson(res, 200, { rows: data.departed, meta: data.meta })
          }

          if (req.method === 'GET' && pathname === '/local-data/guild/member-changes') {
            const data = await loadLocalGuildData()
            return sendJson(res, 200, data.changes)
          }

          if (req.method === 'GET' && pathname === '/local-data/guild/power-history') {
            const data = await loadLocalGuildData()
            return sendJson(res, 200, { rows: data.history, meta: data.meta })
          }

          if (req.method === 'GET' && pathname === '/local-data/guild/supreme-prediction') {
            const data = await loadLocalGuildData()
            return sendJson(res, 200, data.supreme)
          }

          if (req.method === 'GET' && pathname.startsWith('/local-data/guild/member/')) {
            return sendJson(res, 200, { rows: [] })
          }

          if (req.method === 'GET' && pathname === '/local-data/cross/top') {
            const crossTop = await loadCrossTop()
            return sendJson(res, 200, crossTop)
          }

          if (req.method === 'GET' && pathname === '/local-data/cross/snapshots') {
            const snapshots = await loadCrossSnapshots()
            return sendJson(res, 200, { rows: snapshots })
          }

          const crossPowerHistoryMatch = pathname.match(/^\/local-data\/cross\/(\d+)\/([^/]+)\/power-history$/)
          if (crossPowerHistoryMatch && req.method === 'GET') {
            const regionId = Number(crossPowerHistoryMatch[1])
            const unionId = decodeURIComponent(crossPowerHistoryMatch[2])
            const days = cleanDays(url.searchParams.get('days'))
            const result = await runPythonJson([
              LOCAL_HISTORY_DB_SCRIPT,
              '--db-path',
              LOCAL_HISTORY_DB,
              'query-union-history',
              '--region-id',
              String(regionId),
              '--union-id',
              unionId,
              '--days',
              String(days),
            ])
            return sendJson(res, 200, result)
          }

          const crossMemberHistoryMatch = pathname.match(/^\/local-data\/cross\/(\d+)\/([^/]+)\/member\/([^/]+)\/history$/)
          if (crossMemberHistoryMatch && req.method === 'GET') {
            const regionId = Number(crossMemberHistoryMatch[1])
            const unionId = decodeURIComponent(crossMemberHistoryMatch[2])
            const playerId = decodeURIComponent(crossMemberHistoryMatch[3])
            const days = cleanDays(url.searchParams.get('days'))
            const result = await runPythonJson([
              LOCAL_HISTORY_DB_SCRIPT,
              '--db-path',
              LOCAL_HISTORY_DB,
              'query-member-history',
              '--region-id',
              String(regionId),
              '--union-id',
              unionId,
              '--player-id',
              playerId,
              '--days',
              String(days),
            ])
            return sendJson(res, 200, result)
          }

          if (req.method === 'GET' && pathname === '/local-data/cross/coverage') {
            const [regions, snapshots, accounts] = await Promise.all([
              loadRegions(),
              loadCrossSnapshots(),
              loadStoredAccounts(),
            ])
            return sendJson(res, 200, buildCrossCoverage(regions, snapshots, accounts))
          }

          if (pathname.startsWith('/local-admin') && !requestIsLocalAdmin(req)) {
            return sendJson(res, 401, { ok: false, error: 'local_admin_required', message: '需要本地管理员登录' })
          }

          const saveCredentialMatch = pathname.match(/^\/local-admin\/cross-regions\/(\d+)\/accounts$/)
          if (saveCredentialMatch && req.method === 'POST') {
            const input = await readRequestJson(req)
            const regionId = Number(saveCredentialMatch[1])
            const accountText = cleanText(input.account)
            const passwordText = cleanText(input.password)
            const crossServerName = cleanText(input.crossServerName)
            const serverRangeText = cleanText(input.serverRange)
            if (!Number.isFinite(regionId)) {
              return sendJson(res, 400, { ok: false, error: 'invalid_region_id', message: 'regionId 无效' })
            }
            if (!accountText || !passwordText) {
              return sendJson(res, 400, { ok: false, error: 'missing_credentials', message: '账号和密码不能为空' })
            }
            if (!crossServerName || !serverRangeText) {
              return sendJson(res, 400, { ok: false, error: 'missing_region_meta', message: '跨服名和服段不能为空' })
            }
            const { account, rows } = await saveCrossRegionCredential({
              accountId: cleanText(input.accountId) || undefined,
              regionId,
              crossServerName,
              serverRange: serverRangeText,
              serverStart: cleanInteger(input.serverStart),
              serverEnd: cleanInteger(input.serverEnd),
              account: accountText,
              password: passwordText,
              topN: cleanTopN(input.topN),
            })
            return sendJson(res, 201, {
              accountId: account.id,
              status: 'saved',
              account: sanitizeCrossAccount(account),
              rows: rows.map(sanitizeCrossAccount),
            })
          }

          const manualCollectMatch = pathname.match(/^\/local-admin\/cross-regions\/(\d+)\/manual-collect$/)
          if (manualCollectMatch && req.method === 'POST') {
            const input = await readRequestJson(req)
            const regionId = Number(manualCollectMatch[1])
            const accountText = cleanText(input.account)
            const passwordText = cleanText(input.password)
            const crossServerName = cleanText(input.crossServerName)
            const serverRangeText = cleanText(input.serverRange)
            if (!Number.isFinite(regionId)) {
              return sendJson(res, 400, { ok: false, error: 'invalid_region_id', message: 'regionId 无效' })
            }
            if (!accountText || !passwordText) {
              return sendJson(res, 400, { ok: false, error: 'missing_credentials', message: '账号和密码不能为空' })
            }
            if (!crossServerName || !serverRangeText) {
              return sendJson(res, 400, { ok: false, error: 'missing_region_meta', message: '跨服名和服段不能为空' })
            }
            const { account, rows } = await saveCrossRegionCredential({
              accountId: cleanText(input.accountId) || undefined,
              regionId,
              crossServerName,
              serverRange: serverRangeText,
              serverStart: cleanInteger(input.serverStart),
              serverEnd: cleanInteger(input.serverEnd),
              account: accountText,
              password: passwordText,
              topN: cleanTopN(input.topN),
            })
            const jobId = startCollectionJob(account.id)
            return sendJson(res, 202, {
              jobId,
              accountId: account.id,
              status: 'running',
              account: sanitizeCrossAccount(account),
              rows: rows.map(sanitizeCrossAccount),
            })
          }

          const loginCollectMatch = pathname.match(/^\/local-admin\/cross-regions\/(\d+)\/login-collect$/)
          if (loginCollectMatch && req.method === 'POST') {
            const input = await readRequestJson(req)
            const regionId = Number(loginCollectMatch[1])
            const accountText = cleanText(input.account)
            const passwordText = cleanText(input.password)
            const crossServerName = cleanText(input.crossServerName)
            const serverRangeText = cleanText(input.serverRange)
            if (!Number.isFinite(regionId)) {
              return sendJson(res, 400, { ok: false, error: 'invalid_region_id', message: 'regionId 无效' })
            }
            if (!accountText || !passwordText) {
              return sendJson(res, 400, { ok: false, error: 'missing_credentials', message: '账号和密码不能为空' })
            }
            if (!crossServerName || !serverRangeText) {
              return sendJson(res, 400, { ok: false, error: 'missing_region_meta', message: '跨服名和服段不能为空' })
            }
            const { account, rows } = await saveCrossRegionCredential({
              accountId: cleanText(input.accountId) || undefined,
              regionId,
              crossServerName,
              serverRange: serverRangeText,
              serverStart: cleanInteger(input.serverStart),
              serverEnd: cleanInteger(input.serverEnd),
              account: accountText,
              password: passwordText,
              topN: cleanTopN(input.topN),
            })
            const jobId = startLoginCollectJob(account.id)
            return sendJson(res, 202, {
              jobId,
              accountId: account.id,
              status: 'running',
              account: sanitizeCrossAccount(account),
              rows: rows.map(sanitizeCrossAccount),
            })
          }

          if (pathname === '/local-admin/cross-accounts/private' && req.method === 'GET') {
            const [privateRows, runtimeAccounts] = await Promise.all([
              readPrivateAccountRows(),
              loadStoredAccounts(),
            ])
            const rows = await sortPrivateAccountRows(privateRows)
            const runtimeByAccount = new Map(runtimeAccounts.map((account) => [account.id, account]))
            const runtimeByRegion = new Map(
              runtimeAccounts
                .filter((account) => account.regionId)
                .map((account) => [Number(account.regionId), account]),
            )
            return sendJson(res, 200, {
              rows: rows
                .map((row) => privateAccountPayloadRow(
                  row,
                  runtimeByAccount.get(cleanText(row.account_id))
                    || runtimeByRegion.get(cleanNumber(row.region_id) || 0),
                ))
                .filter((row) => row.regionId && row.account),
            })
          }

          const regionSettingsMatch = pathname.match(/^\/local-admin\/cross-regions\/(\d+)\/settings$/)
          if (regionSettingsMatch && req.method === 'POST') {
            const input = await readRequestJson(req)
            const regionId = Number(regionSettingsMatch[1])
            const topN = cleanTopN(input.topN)
            const accounts = await loadStoredAccounts()
            const nextAccounts = accounts.map((account) => (
              account.regionId === regionId
                ? { ...account, topN, updatedAt: new Date().toISOString() }
                : account
            ))
            await writeJson(LOCAL_ACCOUNTS_FILE, nextAccounts)
            const privateRows = await readPrivateAccountRows()
            await writePrivateAccountRows(privateRows.map((row) => (
              Number(row.region_id) === regionId ? { ...row, top_n: String(topN) } : row
            )))
            return sendJson(res, 200, { ok: true, rows: nextAccounts.map(sanitizeCrossAccount) })
          }

          if (pathname === '/local-admin/cross-accounts/daily-update' && req.method === 'POST') {
            const input = await readRequestJson(req)
            const jobId = startDailyUpdateJob({ onlyPendingToday: input.onlyPendingToday === true })
            return sendJson(res, 202, { jobId, status: 'running' })
          }

          const dailyJobMatch = pathname.match(/^\/local-admin\/daily-update\/jobs\/([^/]+)$/)
          if (dailyJobMatch && req.method === 'GET') {
            const jobId = decodeURIComponent(dailyJobMatch[1])
            const job = await readCollectionJob(jobId)
            if (job) return sendJson(res, 200, job)
            if (activeDailyUpdateJobId === jobId) {
              return sendJson(res, 200, {
                id: jobId,
                type: 'daily-update',
                mode: activeDailyUpdateMode || 'all-existing',
                status: 'running',
                createdAt: new Date().toISOString(),
                finishedAt: null,
                message: '正在启动每日更新脚本',
                total: 0,
                success: 0,
                failed: 0,
                skipped: 0,
                results: [],
              })
            }
            return sendJson(res, 404, { ok: false, error: 'daily_update_job_not_found', message: '未找到每日更新任务' })
          }

          const collectMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/collect$/)
          if (collectMatch && req.method === 'POST') {
            const accountId = decodeURIComponent(collectMatch[1])
            const accounts = await loadStoredAccounts()
            if (!accounts.some((account) => account.id === accountId)) {
              return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
            }
            const jobId = startCollectionJob(accountId)
            return sendJson(res, 202, { jobId, status: 'running' })
          }

          const collectExistingMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/collect-existing$/)
          if (collectExistingMatch && req.method === 'POST') {
            const accountId = decodeURIComponent(collectExistingMatch[1])
            const accounts = await loadStoredAccounts()
            const account = accounts.find((row) => row.id === accountId)
            if (!account) {
              return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
            }
            if (!cleanText(account.loginMaterialPath)) {
              return sendJson(res, 400, {
                ok: false,
                error: 'login_material_missing',
                message: '该账号没有登录 JSON，请先采集当前 MuMu 登录',
              })
            }
            const jobId = startCollectionJob(accountId, { useExistingLogin: true })
            return sendJson(res, 202, { jobId, status: 'running' })
          }

          const refreshLoginMaterialMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/refresh-login-material$/)
          if (refreshLoginMaterialMatch && req.method === 'POST') {
            const accountId = decodeURIComponent(refreshLoginMaterialMatch[1])
            const accounts = await loadStoredAccounts()
            if (!accounts.some((account) => account.id === accountId)) {
              return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
            }
            const jobId = startRefreshLoginMaterialJob(accountId)
            return sendJson(res, 202, { jobId, status: 'running' })
          }

          const accountSettingsMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/settings$/)
          if (accountSettingsMatch && req.method === 'POST') {
            const input = await readRequestJson(req)
            const accountId = decodeURIComponent(accountSettingsMatch[1])
            const topN = cleanTopN(input.topN)
            const accounts = await loadStoredAccounts()
            const account = accounts.find((row) => row.id === accountId)
            if (!account) {
              return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
            }
            const updated = { ...account, topN, updatedAt: new Date().toISOString() }
            const nextAccounts = accounts.map((row) => row.id === accountId ? updated : row)
            await writeJson(LOCAL_ACCOUNTS_FILE, nextAccounts)
            const privateRows = await readPrivateAccountRows()
            await writePrivateAccountRows(privateRows.map((row) => (
              cleanText(row.account_id) === accountId ? { ...row, top_n: String(topN) } : row
            )))
            return sendJson(res, 200, {
              ok: true,
              account: sanitizeCrossAccount(updated),
              rows: nextAccounts.map(sanitizeCrossAccount),
            })
          }

          const jobMatch = pathname.match(/^\/local-admin\/collect\/jobs\/([^/]+)$/)
          if (jobMatch && req.method === 'GET') {
            const jobId = decodeURIComponent(jobMatch[1])
            const job = await readCollectionJob(jobId)
            if (job) return sendJson(res, 200, job)
            const runningAccountId = [...activeCollectionAccounts.entries()].find(([, id]) => id === jobId)?.[0]
            if (runningAccountId) {
              return sendJson(res, 200, {
                id: jobId,
                accountId: runningAccountId,
                status: 'running',
                createdAt: new Date().toISOString(),
                finishedAt: null,
                message: '正在启动本地采集器',
              })
            }
            return sendJson(res, 404, { ok: false, error: 'collection_job_not_found', message: '未找到采集任务' })
          }

          if (pathname === '/local-admin/cross-accounts') {
            const accounts = await loadStoredAccounts()
            if (req.method === 'GET') {
              return sendJson(res, 200, { rows: accounts.map(sanitizeCrossAccount) })
            }
            if (req.method === 'POST') {
              const input = await readRequestJson(req)
              const account = makeStoredAccount(input)
              const nextAccounts = [account, ...accounts]
              await writeJson(LOCAL_ACCOUNTS_FILE, nextAccounts)
              return sendJson(res, 201, {
                account: sanitizeCrossAccount(account),
                rows: nextAccounts.map(sanitizeCrossAccount),
              })
            }
          }

          return sendJson(res, 404, { ok: false, error: 'local_endpoint_not_found' })
        } catch (e) {
          return sendJson(res, 400, {
            ok: false,
            error: 'local_endpoint_failed',
            message: e instanceof Error ? e.message : String(e),
          })
        }
      })
    },
  }
}

/**
 * 自定义 /api 中间件转发原站。
 * （本机 vite 内置 proxy 曾对 GET 返回 SPA HTML，故不用默认 proxy。）
 */
function apiProxyPlugin(): Plugin {
  return {
    name: 'xddq-api-proxy',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api')) return next()

        try {
          const url = UPSTREAM + req.url
          const chunks: Buffer[] = []
          await new Promise<void>((resolve, reject) => {
            req.on('data', (c) => chunks.push(Buffer.from(c)))
            req.on('end', () => resolve())
            req.on('error', reject)
          })
          const body = chunks.length ? Buffer.concat(chunks) : undefined
          const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
          const bearerToken = extractBearerToken(req.headers.authorization)

          if (pathname === '/api/user/login' && req.method === 'POST') {
            const input = body ? JSON.parse(body.toString('utf8')) as Record<string, unknown> : {}
            const localLogin = createLocalAdminLoginResponse(input)
            if (localLogin) return sendJson(res, 200, localLogin)
          }

          if (pathname === '/api/user/me' && req.method === 'GET') {
            const localMe = localAdminMeResponse(bearerToken)
            if (localMe) return sendJson(res, 200, localMe)
          }

          if (pathname === '/api/user/logout' && req.method === 'POST' && isLocalAdminToken(bearerToken)) {
            return sendJson(res, 200, { ok: true })
          }

          const headers: Record<string, string> = {
            Accept: req.headers.accept || 'application/json, text/plain, */*',
            'User-Agent': req.headers['user-agent'] || 'xddq-clone-proxy',
          }
          if (req.headers['content-type']) {
            headers['Content-Type'] = String(req.headers['content-type'])
          }
          if (req.headers.authorization && !isLocalAdminToken(bearerToken)) {
            headers.Authorization = String(req.headers.authorization)
          }
          if (req.headers.cookie) {
            headers.Cookie = String(req.headers.cookie)
          }

          const upstream = await fetch(url, {
            method: req.method || 'GET',
            headers,
            body: body && req.method !== 'GET' && req.method !== 'HEAD' ? body : undefined,
          })

          res.statusCode = upstream.status
          const ct = upstream.headers.get('content-type')
          if (ct) res.setHeader('Content-Type', ct)
          const setCookie = upstream.headers.getSetCookie?.() || []
          for (const c of setCookie) res.appendHeader('Set-Cookie', c)
          res.setHeader('Cache-Control', 'no-store')

          const buf = Buffer.from(await upstream.arrayBuffer())
          res.end(buf)
        } catch (e) {
          console.error('[api-proxy]', req.url, e)
          res.statusCode = 502
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: 'proxy_failed', message: String(e) }))
        }
      })
    },
  }
}

// 固定 IPv4 + 5199，避免只监听 [::1] 导致 127.0.0.1 连不上。
export default defineConfig({
  plugins: [react(), localDataPlugin(), apiProxyPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5199,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 4199,
  },
})


