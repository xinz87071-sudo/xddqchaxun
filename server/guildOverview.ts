import { manualCaptchaWaitBudgetMs, spawnWithManualCaptcha as spawn } from './manualCaptchaRuntime.ts'
import { sanitizeLoginDiagnostics } from '../src/localData/loginDiagnostics.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type {
  GuildOverviewAccountInput,
  GuildOverviewAccountReference,
  GuildOverviewAccountStore,
  GuildOverviewSharedAccount,
} from './guildOverviewAccounts.ts'
import {
  beijingCalendarDate,
  isGuildOverviewRecordWithinFutureLimit,
  isOverviewRecordCurrent,
  type OverviewRecord,
  type OverviewRecordInput,
  type OverviewRecordSummary,
} from '../shared/guildOverviewRecords.ts'
import {
  createGuildOverviewRecordsStore,
  GuildOverviewRecordStorageError,
  type StoredOverviewRecord,
} from './guildOverviewRecords.ts'

export type GuildOverviewActivityId = 'wanmeng' | 'weiyang'
export type GuildOverviewJobStatus = 'running' | 'success' | 'unavailable' | 'error'
export type GuildOverviewCell = string | number | null

export interface GuildOverviewTable {
  id: string
  title: string
  columns: string[]
  rows: GuildOverviewCell[][]
}

export interface GuildOverviewSnapshot {
  activity: GuildOverviewActivityId
  regionId: number
  unionId: string
  queriedAt: string
  roundId: string | null
  roundLabel: string
  tables: GuildOverviewTable[]
  warnings: string[]
}

export type ActivitySnapshot = GuildOverviewSnapshot

export interface GuildOverviewJob {
  loginDiagnostics?: import('../src/localData/loginDiagnostics.js').LoginDiagnostics
  id: string
  activity: GuildOverviewActivityId
  status: GuildOverviewJobStatus
  message: string
  createdAt: string
  updatedAt: string
  recordId?: string
}

export type OverviewJob = GuildOverviewJob

export interface GuildOverviewState {
  enabled: boolean
  account: { configured: boolean; label?: string; serverId?: number }
  activities: Array<{ id: GuildOverviewActivityId; name: string; description: string }>
  snapshots: Record<GuildOverviewActivityId, GuildOverviewSnapshot | null>
  job: GuildOverviewJob | null
}

export interface GuildOverviewListItem {
  regionId: number
  unionId: string
  guildName: string
  enabled: boolean
  accountConfigured: boolean
  updatedAt: string
}

export interface GuildOverviewRunnerRequest {
  activity: GuildOverviewActivityId
  regionId: number
  unionId: string
  unionServerId: number
  account: { username: string; password: string; serverId: number }
}

export interface GuildOverviewRunnerContext {
  signal: AbortSignal
  pythonCommand: string
  scriptsRoot: string
  runtimeRoot: string
  outputsRoot: string
  secretsRoot: string
  collectionLockFile: string
  timeoutMs: number
}

/** A runner returns the child's raw, single-line JSON so integer tokens are not rounded by JSON.parse. */
export type GuildOverviewRunner = (
  request: GuildOverviewRunnerRequest,
  context: GuildOverviewRunnerContext,
) => Promise<string>

export interface GuildOverviewServiceOptions {
  accountStore: GuildOverviewAccountStore
  secretsRoot: string
  outputsRoot: string
  scriptsRoot: string
  runtimeRoot: string
  pythonCommand: string
  collectionLockFile?: string
  runner?: GuildOverviewRunner
  clock?: () => number
  /** Test seam; only explicitly interactive runs add the manual CAPTCHA budget. */
  timeoutMs?: number
  /** Optional guard for existing collectors that share the game account session. */
  isExternalBusy?: () => boolean
}

interface StoredGuild {
  regionId: number
  unionId: string
  guildName: string
  enabled: boolean
  updatedAt: string
  account: GuildOverviewAccountReference | null
  accountDetached: boolean
}

interface PrivateStore {
  version: 2
  guilds: StoredGuild[]
}

interface JobRecord {
  guildKey: string
  job: GuildOverviewJob
}

interface ActiveRun {
  accountKey: string
  id: string
  guildKey: string
  regionId: number
  unionId: string
  activity: GuildOverviewActivityId
  accountGeneration: string
  recordId: string | null
  epoch: number
  controller: AbortController
  done: Promise<void>
  resolveDone: () => void
}

interface LaunchPlan {
  guildKey: string
  regionId: number
  unionId: string
  unionServerId: number
  activity: GuildOverviewActivityId
  recordId: string | null
  account: ResolvedAccount
  epoch: number
  job: GuildOverviewJob
  active: ActiveRun
}

interface ResolvedAccount extends GuildOverviewAccountInput {
  accountId: string
  generation: string
}

const MAX_STORE_BYTES = 2 * 1024 * 1024
const MAX_STDOUT_BYTES = 3 * 1024 * 1024
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024
const MAX_SNAPSHOT_TABLES = 32
const MAX_SNAPSHOT_COLUMNS = 80
const MAX_ROWS_PER_TABLE = 2_000
const MAX_TOTAL_ROWS = 10_000
const MAX_CELL_CHARS = 8_192
const QUERY_TIMEOUT_MS = 150_000
const GUILD_QUERY_INTERVAL_MS = 30_000
const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)
const UNSAFE_INTEGER_SENTINEL = '\u0000guild_overview_unsafe_integer:'
const DEFAULT_ACTIVITIES: Array<{ id: GuildOverviewActivityId; name: string; description: string }> = [
  { id: 'weiyang', name: '未央仙境', description: '玉树神坛发放记录、领取记录与发放领取对照' },
  { id: 'wanmeng', name: '万盟争锋', description: '本盟与对手积分排名、战况汇总、盟级累计任务' },
]

const SAFE_MESSAGES = {
  serviceClosed: '妖盟查询服务暂不可用',
  storageFailure: '妖盟查询服务暂不可用',
  invalidTarget: '妖盟标识无效',
  invalidGuildName: '妖盟名称无效',
  invalidAccount: '账号配置无效',
  invalidActivity: '活动类型无效',
  invalidUnionServerId: '妖盟服务器标识无效',
  guildDisabled: '请先启用该妖盟概览',
  accountRequired: '请先配置该妖盟查询账号',
  queryBusy: '查询服务正在处理其他妖盟任务',
  guildBusy: '该妖盟正在查询，暂不能修改账号',
  rateLimited: '查询过于频繁，请稍后再试',
  recordInvalid: '活动档案信息无效',
  recordNotFound: '活动档案不存在',
  recordDuplicate: '该活动期次档案已存在',
  recordNotCurrent: '当前日期或查询数据不在档案范围内',
  recordUnsupported: '该活动暂不支持游戏查询',
  recordStorageFailure: '活动档案存储暂不可用',
  recordDateTooFar: '活动日期不能超过北京时间今天之后7天',
} as const

export class GuildOverviewError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'GuildOverviewError'
    this.status = status
    this.code = code
  }
}

function overviewRecordError(error: unknown): GuildOverviewError {
  if (!(error instanceof GuildOverviewRecordStorageError)) {
    return new GuildOverviewError(500, 'overview_record_storage_failure', SAFE_MESSAGES.recordStorageFailure)
  }
  if (error.code === 'invalid') return new GuildOverviewError(400, 'overview_record_invalid', SAFE_MESSAGES.recordInvalid)
  if (error.code === 'not_found') return new GuildOverviewError(404, 'overview_record_not_found', SAFE_MESSAGES.recordNotFound)
  if (error.code === 'duplicate') return new GuildOverviewError(409, 'overview_record_duplicate', SAFE_MESSAGES.recordDuplicate)
  return new GuildOverviewError(500, 'overview_record_storage_failure', SAFE_MESSAGES.recordStorageFailure)
}

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  if (year < 1 || month < 1 || month > 12 || day < 1) return false
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day <= days[month - 1]
}

function validRecordId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function containsControlCharacter(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function replaceControlCharacters(value: string) {
  let result = ''
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]
    const code = value.charCodeAt(index)
    result += code < 0x20 || code === 0x7f ? ' ' : character
  }
  return result
}

function asNonEmptyString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const result = value.trim()
  if (!result || result.length > maxLength || containsControlCharacter(result)) return null
  return result
}

function normalizeServerId(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null
  }
  if (typeof value !== 'string' || !/^\d{1,16}$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? String(parsed) : null
}

function normalizeTarget(regionId: unknown, unionId: unknown) {
  const region = typeof regionId === 'number' ? regionId : Number.NaN
  const union = asNonEmptyString(unionId, 128)
  if (!Number.isSafeInteger(region) || region <= 0 || !union) {
    throw new GuildOverviewError(400, 'invalid_guild_target', SAFE_MESSAGES.invalidTarget)
  }
  return { regionId: region, unionId: union }
}

function guildKey(regionId: number, unionId: string) {
  return `${regionId}:${Buffer.from(unionId, 'utf8').toString('base64url')}`
}

function guildDigest(regionId: number, unionId: string) {
  return createHash('sha256').update(`${regionId}\0${unionId}`).digest('hex')
}

function isActivity(value: unknown): value is GuildOverviewActivityId {
  return value === 'wanmeng' || value === 'weiyang'
}

function fixedJobMessage(status: GuildOverviewJobStatus): string {
  if (status === 'running') return '正在查询该妖盟活动数据'
  if (status === 'success') return '查询完成'
  if (status === 'unavailable') return '当前暂不可查询该活动数据'
  return '查询失败，请稍后重试'
}

function safeIsoTime(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 64 || !Number.isFinite(Date.parse(value))) return null
  return value
}

function safeNow(clock: () => number): { millis: number; iso: string } {
  const millis = clock()
  if (!Number.isFinite(millis)) throw new GuildOverviewError(500, 'clock_failure', SAFE_MESSAGES.storageFailure)
  return { millis, iso: new Date(millis).toISOString() }
}

function safeReplaceAll(text: string, secret: string | undefined) {
  if (!secret) return text
  return text.split(secret).join('[已隐藏]')
}

function sanitizePublicText(
  value: string,
  account?: Pick<ResolvedAccount, 'username' | 'password'> | null,
  roots?: Pick<GuildOverviewServiceOptions, 'secretsRoot' | 'outputsRoot' | 'scriptsRoot' | 'runtimeRoot' | 'collectionLockFile'>,
) {
  let result = replaceControlCharacters(value).slice(0, MAX_CELL_CHARS)
  if (account) {
    result = safeReplaceAll(result, account.username)
    result = safeReplaceAll(result, account.password)
  }
  if (roots) {
    for (const root of [roots.secretsRoot, roots.outputsRoot, roots.scriptsRoot, roots.runtimeRoot, roots.collectionLockFile]) {
      result = safeReplaceAll(result, root)
    }
  }
  result = result
    .replace(/\b(?:username|password|passwd|token|authorization|cookie)\s*[:=]\s*(?:bearer\s+)?[^\s,;]+/gi, '[已隐藏]')
    .replace(/(?:[A-Za-z]:\\|\\\\)[^\s"'<>|]+/g, '[路径已隐藏]')
    .replace(/\/(?:home|tmp|var|opt|srv|workspace|app)\/[^\s"'<>|]+/g, '[路径已隐藏]')
    .replace(/Traceback \(most recent call last\):[\s\S]*/i, '[查询异常已隐藏]')
  return result.trim().slice(0, MAX_CELL_CHARS)
}

function storedAccountReferenceFrom(value: unknown): GuildOverviewAccountReference | null {
  if (value === null) return null
  if (!isRecord(value)) return null
  const accountId = asNonEmptyString(value.accountId, 256)
  const serverId = normalizeServerId(value.serverId)
  const selectionGeneration = asNonEmptyString(value.selectionGeneration, 36)
  const label = value.label === undefined ? undefined : asNonEmptyString(value.label, 80)
  if (!accountId || !serverId || !selectionGeneration || !/^[0-9a-f-]{36}$/i.test(selectionGeneration)) return null
  if (value.label !== undefined && !label) return null
  return { accountId, serverId, ...(label ? { label } : {}), selectionGeneration }
}

function parsePrivateStore(value: unknown): PrivateStore | null {
  if (!isRecord(value) || (value.version !== 1 && value.version !== 2) || !Array.isArray(value.guilds)) return null
  const legacy = value.version === 1
  const guilds: StoredGuild[] = []
  const seen = new Set<string>()
  for (const item of value.guilds) {
    if (!isRecord(item)) return null
    const target = normalizeStoreTarget(item.regionId, item.unionId)
    const guildName = asNonEmptyString(item.guildName, 160)
    const updatedAt = safeIsoTime(item.updatedAt)
    const account = legacy ? null : storedAccountReferenceFrom(item.account)
    if (!target || !guildName || typeof item.enabled !== 'boolean' || !updatedAt
      || (!legacy && typeof item.accountDetached !== 'boolean')
      || (!legacy && item.account !== null && !account)
      || (!legacy && item.accountDetached === true && account !== null)) return null
    const accountDetached = legacy || item.accountDetached === true
    const key = guildKey(target.regionId, target.unionId)
    if (seen.has(key)) return null
    seen.add(key)
    guilds.push({ ...target, guildName, enabled: item.enabled, updatedAt, account, accountDetached })
  }
  return { version: 2, guilds }
}

function normalizeStoreTarget(regionId: unknown, unionId: unknown): { regionId: number; unionId: string } | null {
  const region = typeof regionId === 'number' ? regionId : Number.NaN
  const union = asNonEmptyString(unionId, 128)
  return Number.isSafeInteger(region) && region > 0 && union ? { regionId: region, unionId: union } : null
}

function quoteUnsafeIntegerTokens(text: string): string {
  let output = ''
  let index = 0
  let inString = false
  while (index < text.length) {
    const char = text[index]
    if (inString) {
      output += char
      index += 1
      if (char === '\\' && index < text.length) {
        output += text[index]
        index += 1
      } else if (char === '"') {
        inString = false
      }
      continue
    }
    if (char === '"') {
      inString = true
      output += char
      index += 1
      continue
    }
    if (char === '-' || (char >= '0' && char <= '9')) {
      const start = index
      if (text[index] === '-') index += 1
      while (index < text.length && text[index] >= '0' && text[index] <= '9') index += 1
      const integerToken = text.slice(start, index)
      if (/^-?(?:0|[1-9]\d*)$/.test(integerToken)) {
        try {
          const integer = BigInt(integerToken)
          if (integer > MAX_SAFE_INTEGER_BIGINT || integer < -MAX_SAFE_INTEGER_BIGINT) {
            output += JSON.stringify(`${UNSAFE_INTEGER_SENTINEL}${integerToken}`)
            continue
          }
        } catch {
          // Let JSON.parse report malformed numeric tokens without exposing input.
        }
      }
      output += integerToken
      continue
    }
    output += char
    index += 1
  }
  return output
}

function parseJsonPreservingUnsafeIntegers(text: string): unknown {
  return JSON.parse(quoteUnsafeIntegerTokens(text)) as unknown
}

function normalizeRegionId(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
  if (typeof value === 'string' && /^\d{1,16}$/.test(value)) {
    const parsed = Number(value)
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed
  }
  return null
}

function normalizeId(value: unknown, maxLength = 160): string | null {
  if (typeof value === 'string') return value.startsWith(UNSAFE_INTEGER_SENTINEL) ? null : asNonEmptyString(value, maxLength)
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
  return null
}

function normalizeCell(value: unknown, account: ResolvedAccount | null, roots: GuildOverviewServiceOptions): GuildOverviewCell | null | undefined {
  if (value === null) return null
  if (typeof value === 'string') {
    if (value.length > MAX_CELL_CHARS || value.startsWith(UNSAFE_INTEGER_SENTINEL)) return undefined
    return sanitizePublicText(value, account, roots)
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) return undefined
    return value
  }
  return undefined
}

function normalizeSnapshot(
  value: unknown,
  expected: { regionId: number; unionId: string; activity: GuildOverviewActivityId },
  account: ResolvedAccount | null,
  roots: GuildOverviewServiceOptions,
): GuildOverviewSnapshot | null {
  if (!isRecord(value)) return null
  if (value.activity !== expected.activity || normalizeRegionId(value.regionId) !== expected.regionId || value.unionId !== expected.unionId) return null
  const queriedAt = safeIsoTime(value.queriedAt)
  const roundLabel = typeof value.roundLabel === 'string' && value.roundLabel.length <= 300
    && !value.roundLabel.startsWith(UNSAFE_INTEGER_SENTINEL)
    ? sanitizePublicText(value.roundLabel, account, roots) : null
  const roundId = value.roundId === null ? null : normalizeId(value.roundId, 160)
  if (!queriedAt || roundLabel === null || (value.roundId !== null && !roundId)) return null
  if (!Array.isArray(value.tables) || value.tables.length > MAX_SNAPSHOT_TABLES || !Array.isArray(value.warnings) || value.warnings.length > 64) return null

  let totalRows = 0
  const tables: GuildOverviewTable[] = []
  for (const rawTable of value.tables) {
    if (!isRecord(rawTable)) return null
    const id = normalizeId(rawTable.id, 160)
    const title = typeof rawTable.title === 'string' && rawTable.title.length <= 300
      && !rawTable.title.startsWith(UNSAFE_INTEGER_SENTINEL)
      ? sanitizePublicText(rawTable.title, account, roots) : null
    if (!id || title === null || !Array.isArray(rawTable.columns) || rawTable.columns.length > MAX_SNAPSHOT_COLUMNS
      || !Array.isArray(rawTable.rows) || rawTable.rows.length > MAX_ROWS_PER_TABLE) return null
    const columns: string[] = []
    for (const column of rawTable.columns) {
      if (typeof column !== 'string' || column.length > 300 || column.startsWith(UNSAFE_INTEGER_SENTINEL)) return null
      columns.push(sanitizePublicText(column, account, roots))
    }
    totalRows += rawTable.rows.length
    if (totalRows > MAX_TOTAL_ROWS) return null
    const rows: GuildOverviewCell[][] = []
    for (const rawRow of rawTable.rows) {
      if (!Array.isArray(rawRow) || rawRow.length !== columns.length) return null
      const row: GuildOverviewCell[] = []
      for (const cell of rawRow) {
        const normalizedCell = normalizeCell(cell, account, roots)
        if (normalizedCell === undefined) return null
        row.push(normalizedCell)
      }
      rows.push(row)
    }
    tables.push({ id, title, columns, rows })
  }

  const warnings: string[] = []
  for (const warning of value.warnings) {
    if (typeof warning !== 'string' || warning.length > 2_000 || warning.startsWith(UNSAFE_INTEGER_SENTINEL)) return null
    const safeWarning = sanitizePublicText(warning, account, roots)
    if (safeWarning) warnings.push(safeWarning)
  }
  const snapshot: GuildOverviewSnapshot = {
    activity: expected.activity,
    regionId: expected.regionId,
    unionId: expected.unionId,
    queriedAt,
    roundId,
    roundLabel,
    tables,
    warnings: warnings.slice(0, 32),
  }
  if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > MAX_SNAPSHOT_BYTES) return null
  return snapshot
}

function isSafeJobStatus(value: unknown): value is Exclude<GuildOverviewJobStatus, 'running'> {
  return value === 'success' || value === 'unavailable' || value === 'error'
}

function publicJob(job: GuildOverviewJob | null | undefined): GuildOverviewJob | null {
  return job ? { ...job } : null
}

function accountPublic(account: ResolvedAccount | null, enabled: boolean, roots: GuildOverviewServiceOptions) {
  if (!enabled || !account) return { configured: false }
  const label = account.label ? sanitizePublicText(account.label, account, roots) : undefined
  return {
    configured: true,
    ...(label ? { label } : {}),
    serverId: Number(account.serverId),
  }
}

async function runPythonJson(
  request: GuildOverviewRunnerRequest,
  context: GuildOverviewRunnerContext,
): Promise<string> {
  if (context.signal.aborted) throw new Error('aborted')
  const script = path.join(context.scriptsRoot, 'collect_guild_overview.py')
  const environment: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    Path: process.env.Path,
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    PYTHONIOENCODING: 'utf-8',
    XDDQ_RUNTIME_ROOT: context.runtimeRoot,
    XDDQ_OUTPUTS_ROOT: context.outputsRoot,
    XDDQ_SECRETS_ROOT: context.secretsRoot,
    XDDQ_SCRIPTS_ROOT: context.scriptsRoot,
    XDDQ_COLLECTION_LOCK_FILE: context.collectionLockFile,
  }
  const child = spawn(context.pythonCommand, [script], {
    cwd: context.scriptsRoot,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: environment,
  })
  const input = JSON.stringify(request)
  return await new Promise<string>((resolve, reject) => {
    let failure: string | null = null
    let stdoutBytes = 0
    const chunks: Buffer[] = []
    let forceKill: ReturnType<typeof setTimeout> | undefined
    const kill = (reason: string) => {
      failure ??= reason
      if (!child.killed) child.kill()
      forceKill ??= setTimeout(() => child.kill('SIGKILL'), 1_000)
      forceKill.unref()
    }
    const onAbort = () => kill('aborted')
    context.signal.addEventListener('abort', onAbort, { once: true })
    if (context.signal.aborted) onAbort()
    const timeout = setTimeout(() => kill('timeout'), context.timeoutMs)
    timeout.unref()
    child.stdout.on('data', (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      stdoutBytes += bytes.byteLength
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        kill('output_limit')
        return
      }
      chunks.push(bytes)
    })
    child.stdin.on('error', () => { /* close/error handling below maps this to a fixed failure */ })
    child.once('error', () => {
      failure ??= 'process_failed'
    })
    child.once('close', (code) => {
      clearTimeout(timeout)
      if (forceKill) clearTimeout(forceKill)
      context.signal.removeEventListener('abort', onAbort)
      if (failure) {
        reject(new Error(failure))
        return
      }
      if (code !== 0) {
        reject(new Error('process_failed'))
        return
      }
      resolve(Buffer.concat(chunks, stdoutBytes).toString('utf8'))
    })
    child.stdin.end(input)
  })
}

export function createGuildOverviewService(options: GuildOverviewServiceOptions) {
  const secretsRoot = path.resolve(options.secretsRoot)
  const outputsRoot = path.resolve(options.outputsRoot)
  const scriptsRoot = path.resolve(options.scriptsRoot)
  const runtimeRoot = path.resolve(options.runtimeRoot)
  const collectionLockFile = path.resolve(options.collectionLockFile ?? path.join(runtimeRoot, 'locks', 'daily-collection.lock'))
  const rootOptions = { ...options, secretsRoot, outputsRoot, scriptsRoot, runtimeRoot, collectionLockFile }
  const secretsFile = path.join(secretsRoot, 'guild_overviews.local.json')
  const snapshotsRoot = path.join(outputsRoot, 'guild_overviews')
  const recordStore = createGuildOverviewRecordsStore(outputsRoot)
  const clock = options.clock ?? Date.now
  const runner = options.runner ?? runPythonJson
  const jobs = new Map<string, JobRecord>()
  const lastStartByGuild = new Map<string, number>()
  const epochs = new Map<string, number>()
  const active = new Map<string, ActiveRun>()
  let closed = false
  let closingPromise: Promise<void> | null = null
  let lockTail: Promise<void> = Promise.resolve()

  const ensureOpen = () => {
    if (closed || closingPromise) throw new GuildOverviewError(503, 'service_closed', SAFE_MESSAGES.serviceClosed)
  }

  const nextEpoch = (key: string) => {
    const next = (epochs.get(key) ?? 0) + 1
    epochs.set(key, next)
    return next
  }

  const currentEpoch = (key: string) => epochs.get(key) ?? 0

  async function withLock<T>(operation: () => Promise<T> | T): Promise<T> {
    let release!: () => void
    const previous = lockTail
    lockTail = new Promise<void>((resolve) => { release = resolve })
    await previous
    try {
      return await operation()
    } finally {
      release()
    }
  }

  async function readStore(): Promise<PrivateStore> {
    let content: string
    try {
      const stat = await fs.stat(secretsFile)
      if (stat.size > MAX_STORE_BYTES) throw new Error('oversized')
      content = await fs.readFile(secretsFile, 'utf8')
    } catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') return { version: 2, guilds: [] }
      throw new GuildOverviewError(500, 'storage_failure', SAFE_MESSAGES.storageFailure)
    }
    try {
      const parsed = parsePrivateStore(JSON.parse(content) as unknown)
      if (!parsed) throw new Error('invalid')
      return parsed
    } catch {
      throw new GuildOverviewError(500, 'storage_failure', SAFE_MESSAGES.storageFailure)
    }
  }

  async function writeStore(store: PrivateStore): Promise<void> {
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined
    const temporary = `${secretsFile}.${process.pid}.${randomUUID()}.tmp`
    try {
      await fs.mkdir(secretsRoot, { recursive: true, mode: 0o700 })
      await fs.chmod(secretsRoot, 0o700).catch(() => undefined)
      const text = JSON.stringify({ version: 2, guilds: store.guilds })
      if (Buffer.byteLength(text, 'utf8') > MAX_STORE_BYTES) throw new Error('oversized')
      handle = await fs.open(temporary, 'wx', 0o600)
      await handle.writeFile(text, 'utf8')
      await handle.sync()
      await handle.chmod(0o600)
      await handle.close()
      handle = undefined
      await fs.rename(temporary, secretsFile)
      await fs.chmod(secretsFile, 0o600)
    } catch {
      if (handle) await handle.close().catch(() => undefined)
      await fs.rm(temporary, { force: true }).catch(() => undefined)
      throw new GuildOverviewError(500, 'storage_failure', SAFE_MESSAGES.storageFailure)
    }
  }

  const findGuild = (store: PrivateStore, target: { regionId: number; unionId: string }) =>
    store.guilds.find((item) => item.regionId === target.regionId && item.unionId === target.unionId)

  function snapshotFile(target: { regionId: number; unionId: string }, account: ResolvedAccount, activity: GuildOverviewActivityId) {
    return path.join(snapshotsRoot, String(target.regionId), guildDigest(target.regionId, target.unionId), account.generation, `${activity}.json`)
  }

  async function readSnapshot(
    target: { regionId: number; unionId: string },
    account: ResolvedAccount | null,
    activity: GuildOverviewActivityId,
  ): Promise<GuildOverviewSnapshot | null> {
    if (!account) return null
    const file = snapshotFile(target, account, activity)
    try {
      const stat = await fs.stat(file)
      if (stat.size > MAX_SNAPSHOT_BYTES) return null
      const text = await fs.readFile(file, 'utf8')
      const raw = parseJsonPreservingUnsafeIntegers(text)
      return normalizeSnapshot(raw, { ...target, activity }, account, rootOptions)
    } catch {
      return null
    }
  }

  async function writeSnapshot(file: string, snapshot: GuildOverviewSnapshot): Promise<void> {
    const directory = path.dirname(file)
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined
    try {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 })
      await fs.chmod(directory, 0o700).catch(() => undefined)
      const text = JSON.stringify(snapshot)
      if (Buffer.byteLength(text, 'utf8') > MAX_SNAPSHOT_BYTES) throw new Error('oversized')
      handle = await fs.open(temporary, 'wx', 0o600)
      await handle.writeFile(text, 'utf8')
      await handle.sync()
      await handle.chmod(0o600)
      await handle.close()
      handle = undefined
      await fs.rename(temporary, file)
      await fs.chmod(file, 0o600)
    } catch {
      if (handle) await handle.close().catch(() => undefined)
      await fs.rm(temporary, { force: true }).catch(() => undefined)
      throw new Error('snapshot_store_failed')
    }
  }

  async function removeSnapshotGeneration(target: { regionId: number; unionId: string }, generation: string | null) {
    if (!generation) return
    const directory = path.join(snapshotsRoot, String(target.regionId), guildDigest(target.regionId, target.unionId), generation)
    await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined)
  }

  function makeJob(
    activity: GuildOverviewActivityId,
    status: GuildOverviewJobStatus,
    id?: string,
    createdAt?: string,
    recordId?: string | null,
  ): GuildOverviewJob {
    const now = safeNow(clock).iso
    return {
      id: id ?? randomUUID(),
      activity,
      status,
      message: fixedJobMessage(status),
      createdAt: createdAt ?? now,
      updatedAt: now,
      ...(recordId ? { recordId } : {}),
    }
  }

  function sanitizeAccountInput(value: unknown): GuildOverviewAccountInput {
    if (!isRecord(value)) throw new GuildOverviewError(400, 'invalid_account', SAFE_MESSAGES.invalidAccount)
    const { username, password } = sanitizeAccountCredentials(value)
    const serverId = normalizeServerId(value.serverId)
    const rawLabel = value.label === undefined ? undefined : asNonEmptyString(value.label, 80)
    if (!serverId || (value.label !== undefined && !rawLabel)) {
      throw new GuildOverviewError(400, 'invalid_account', SAFE_MESSAGES.invalidAccount)
    }
    const accountBase = { username, password, serverId }
    const label = rawLabel ? sanitizePublicText(rawLabel, accountBase, rootOptions) : undefined
    return { username, password, serverId, ...(label ? { label } : {}) }
  }

  function sanitizeAccountCredentials(value: unknown): Pick<GuildOverviewAccountInput, 'username' | 'password'> {
    if (!isRecord(value)) throw new GuildOverviewError(400, 'invalid_account', SAFE_MESSAGES.invalidAccount)
    const username = asNonEmptyString(value.username, 256)
    const password = typeof value.password === 'string' && value.password.length > 0 && value.password.length <= 1_024
      && !containsControlCharacter(value.password) ? value.password : null
    if (!username || !password) throw new GuildOverviewError(400, 'invalid_account', SAFE_MESSAGES.invalidAccount)
    return { username, password }
  }

  async function resolveAccount(guild: StoredGuild): Promise<ResolvedAccount | null> {
    if (guild.accountDetached) return null
    let shared: GuildOverviewSharedAccount | null
    try {
      shared = await options.accountStore.resolve(
        { regionId: guild.regionId, unionId: guild.unionId },
        guild.account,
      )
    } catch {
      throw new GuildOverviewError(500, 'storage_failure', SAFE_MESSAGES.storageFailure)
    }
    if (!shared || !isRecord(shared)) return null
    const accountId = asNonEmptyString(shared.accountId, 256)
    const generation = asNonEmptyString(shared.generation, 64)
    if (!accountId || !generation || !/^[0-9a-f]{64}$/i.test(generation)) return null
    let account: GuildOverviewAccountInput
    try {
      account = sanitizeAccountInput(shared)
    } catch {
      return null
    }
    if (guild.account && accountId !== guild.account.accountId) return null
    const label = account.label ?? guild.account?.label
    return { ...account, ...(label ? { label } : {}), accountId, generation }
  }

  function normalizeRecordInput(value: unknown): OverviewRecordInput {
    if (!isRecord(value)) throw new GuildOverviewError(400, 'overview_record_invalid', SAFE_MESSAGES.recordInvalid)
    const activity = value.activity
    const supportedActivities = ['weiyang', 'wanmeng', 'beiming', 'tianmo'] as const
    if (typeof activity !== 'string' || !supportedActivities.includes(activity as typeof supportedActivities[number])) {
      throw new GuildOverviewError(400, 'overview_record_invalid', SAFE_MESSAGES.recordInvalid)
    }
    const normalizedActivity = activity as OverviewRecordInput['activity']
    const rawLabel = asNonEmptyString(value.label, 80)
    const rawStartDate = value.startDate
    const rawEndDate = value.endDate
    if (!rawLabel || !isCalendarDate(rawStartDate) || !isCalendarDate(rawEndDate) || rawEndDate < rawStartDate) {
      throw new GuildOverviewError(400, 'overview_record_invalid', SAFE_MESSAGES.recordInvalid)
    }
    const label = sanitizePublicText(rawLabel, null, rootOptions)
    if (!label) throw new GuildOverviewError(400, 'overview_record_invalid', SAFE_MESSAGES.recordInvalid)

    if (normalizedActivity === 'wanmeng') {
      const rawSeasonName = asNonEmptyString(value.seasonName, 80)
      const rawSeasonStartDate = value.seasonStartDate
      const rawSeasonEndDate = value.seasonEndDate
      if (!rawSeasonName || !isCalendarDate(rawSeasonStartDate) || !isCalendarDate(rawSeasonEndDate)
        || rawSeasonEndDate < rawSeasonStartDate
        || rawStartDate < rawSeasonStartDate || rawEndDate > rawSeasonEndDate) {
        throw new GuildOverviewError(400, 'overview_record_invalid', SAFE_MESSAGES.recordInvalid)
      }
      const seasonName = sanitizePublicText(rawSeasonName, null, rootOptions)
      if (!seasonName) throw new GuildOverviewError(400, 'overview_record_invalid', SAFE_MESSAGES.recordInvalid)
      return {
        activity: normalizedActivity,
        label,
        startDate: rawStartDate,
        endDate: rawEndDate,
        seasonName,
        seasonStartDate: rawSeasonStartDate,
        seasonEndDate: rawSeasonEndDate,
      }
    }

    if (value.seasonName !== null || value.seasonStartDate !== null || value.seasonEndDate !== null) {
      throw new GuildOverviewError(400, 'overview_record_invalid', SAFE_MESSAGES.recordInvalid)
    }
    return {
      activity: normalizedActivity,
      label,
      startDate: rawStartDate,
      endDate: rawEndDate,
      seasonName: null,
      seasonStartDate: null,
      seasonEndDate: null,
    }
  }

  function validateRecordSummary(record: OverviewRecordSummary) {
    if (!validRecordId(record.id)
      || !safeIsoTime(record.createdAt) || !safeIsoTime(record.updatedAt)
      || (record.queriedAt !== null && !safeIsoTime(record.queriedAt))) {
      throw new GuildOverviewError(500, 'overview_record_storage_failure', SAFE_MESSAGES.recordStorageFailure)
    }
    if (record.legacy) {
      if (!isActivity(record.activity) || !record.label || record.label.length > 80 || !record.queriedAt
        || record.startDate !== null || record.endDate !== null
        || record.seasonName !== null || record.seasonStartDate !== null || record.seasonEndDate !== null) {
        throw new GuildOverviewError(500, 'overview_record_storage_failure', SAFE_MESSAGES.recordStorageFailure)
      }
      if (sanitizePublicText(record.label, null, rootOptions) !== record.label) {
        throw new GuildOverviewError(500, 'overview_record_storage_failure', SAFE_MESSAGES.recordStorageFailure)
      }
      return
    }
    let normalized: OverviewRecordInput
    try {
      normalized = normalizeRecordInput(record)
    } catch {
      throw new GuildOverviewError(500, 'overview_record_storage_failure', SAFE_MESSAGES.recordStorageFailure)
    }
    if (normalized.activity !== record.activity || normalized.label !== record.label
      || normalized.startDate !== record.startDate || normalized.endDate !== record.endDate
      || normalized.seasonName !== record.seasonName || normalized.seasonStartDate !== record.seasonStartDate
      || normalized.seasonEndDate !== record.seasonEndDate) {
      throw new GuildOverviewError(500, 'overview_record_storage_failure', SAFE_MESSAGES.recordStorageFailure)
    }
  }

  function normalizeStoredRecord(record: StoredOverviewRecord, target: { regionId: number; unionId: string }): OverviewRecord<GuildOverviewSnapshot> {
    const { snapshot: rawSnapshot, ...summary } = record
    validateRecordSummary(summary)
    let normalizedSnapshot: GuildOverviewSnapshot | null = null
    if (rawSnapshot !== null) {
      if (!isActivity(summary.activity)) {
        throw new GuildOverviewError(500, 'overview_record_storage_failure', SAFE_MESSAGES.recordStorageFailure)
      }
      normalizedSnapshot = normalizeSnapshot(rawSnapshot, {
        regionId: target.regionId,
        unionId: target.unionId,
        activity: summary.activity,
      }, null, rootOptions)
      if (!normalizedSnapshot || normalizedSnapshot.queriedAt !== summary.queriedAt) {
        throw new GuildOverviewError(500, 'overview_record_storage_failure', SAFE_MESSAGES.recordStorageFailure)
      }
    } else if (summary.queriedAt !== null) {
      throw new GuildOverviewError(500, 'overview_record_storage_failure', SAFE_MESSAGES.recordStorageFailure)
    }
    return { ...summary, snapshot: normalizedSnapshot }
  }

  function withRecordStorage<T>(operation: () => T): T {
    try {
      return operation()
    } catch (error) {
      if (error instanceof GuildOverviewError) throw error
      throw overviewRecordError(error)
    }
  }

  function saveLegacySnapshot(target: { regionId: number; unionId: string }, snapshot: GuildOverviewSnapshot) {
    return withRecordStorage(() => recordStore.saveLegacySnapshot(target, snapshot, safeNow(clock).iso))
  }

  async function archiveCurrentLatest(target: { regionId: number; unionId: string }, account: ResolvedAccount | null) {
    if (!account) return
    for (const activity of ['wanmeng', 'weiyang'] as const) {
      const snapshot = await readSnapshot(target, account, activity)
      if (snapshot) saveLegacySnapshot(target, snapshot)
    }
  }

  function noExternalBusy() {
    try {
      return !(options.isExternalBusy?.() ?? false)
    } catch {
      return false
    }
  }

  async function finishRun(
    plan: LaunchPlan,
    output: string | null,
    processFailed: boolean,
  ) {
    await withLock(async () => {
      const stillActive = active.get(plan.guildKey) === plan.active
      try {
        const store = await readStore()
        const row = findGuild(store, { regionId: plan.regionId, unionId: plan.unionId })
        const current = jobs.get(plan.guildKey)
        const mayFinish = stillActive && !closed && !closingPromise && !plan.active.controller.signal.aborted
          && currentEpoch(plan.guildKey) === plan.epoch
          && current?.job.id === plan.job.id
        if (!mayFinish) return

        const resolvedAccount = row?.enabled ? await resolveAccount(row) : null
        if (!row?.enabled || !resolvedAccount || resolvedAccount.generation !== plan.account.generation) {
          jobs.set(plan.guildKey, {
            guildKey: plan.guildKey,
            job: makeJob(plan.activity, 'error', plan.job.id, plan.job.createdAt, plan.recordId),
          })
          return
        }

        let status: Exclude<GuildOverviewJobStatus, 'running'> = processFailed ? 'error' : 'error'
        let normalized: GuildOverviewSnapshot | null = null
        let loginDiagnostics: GuildOverviewJob['loginDiagnostics']
        if (!processFailed && output !== null && Buffer.byteLength(output, 'utf8') <= MAX_STDOUT_BYTES) {
          try {
            const raw = parseJsonPreservingUnsafeIntegers(output)
            if (isRecord(raw) && isSafeJobStatus(raw.status)) {
              loginDiagnostics = sanitizeLoginDiagnostics(raw.loginDiagnostics)
              if (raw.status === 'unavailable') status = 'unavailable'
              else if (raw.status === 'error') status = 'error'
              else {
                normalized = normalizeSnapshot(raw.snapshot, {
                  regionId: plan.regionId,
                  unionId: plan.unionId,
                  activity: plan.activity,
                }, plan.account, rootOptions)
                status = normalized ? 'success' : 'error'
              }
            }
          } catch {
            status = 'error'
          }
        }

        if (status === 'success' && normalized) {
          try {
            await archiveCurrentLatest({ regionId: plan.regionId, unionId: plan.unionId }, plan.account)
            if (plan.recordId) {
              const record = withRecordStorage(() => recordStore.get({ regionId: plan.regionId, unionId: plan.unionId }, plan.recordId!))
              if (!record || record.activity !== plan.activity || !isOverviewRecordCurrent(record, beijingCalendarDate(Date.parse(normalized!.queriedAt)))) {
                throw new GuildOverviewRecordStorageError('not_found')
              }
              withRecordStorage(() => recordStore.saveSnapshot(
                { regionId: plan.regionId, unionId: plan.unionId },
                plan.recordId!,
                normalized!,
                normalized!.queriedAt,
                safeNow(clock).iso,
              ))
            } else {
              saveLegacySnapshot({ regionId: plan.regionId, unionId: plan.unionId }, normalized)
            }
            await writeSnapshot(snapshotFile({ regionId: plan.regionId, unionId: plan.unionId }, plan.account, plan.activity), normalized)
          } catch {
            status = 'error'
          }
        }
        jobs.set(plan.guildKey, {
          guildKey: plan.guildKey,
          job: { ...makeJob(plan.activity, status, plan.job.id, plan.job.createdAt, plan.recordId),
            ...(loginDiagnostics ? { loginDiagnostics } : {}) },
        })
      } catch {
        const current = jobs.get(plan.guildKey)
        if (current?.job.id === plan.job.id) {
          jobs.set(plan.guildKey, {
            guildKey: plan.guildKey,
            job: makeJob(plan.activity, 'error', plan.job.id, plan.job.createdAt, plan.recordId),
          })
        }
      } finally {
        if (active.get(plan.guildKey) === plan.active) {
          active.delete(plan.guildKey)
          plan.active.resolveDone()
        }
      }
    })
  }

  function launch(plan: LaunchPlan) {
    // This synchronous second check runs after every awaited store/lock operation and immediately before the runner.
    if (active.get(plan.guildKey) !== plan.active || closed || closingPromise || !noExternalBusy()) {
      if (active.get(plan.guildKey) === plan.active) {
        active.delete(plan.guildKey)
        plan.active.resolveDone()
      }
      jobs.delete(plan.guildKey)
      throw new GuildOverviewError(409, 'query_busy', SAFE_MESSAGES.queryBusy)
    }
    lastStartByGuild.set(plan.guildKey, safeNow(clock).millis)
    const request: GuildOverviewRunnerRequest = {
      activity: plan.activity,
      regionId: plan.regionId,
      unionId: plan.unionId,
      unionServerId: plan.unionServerId,
      account: {
        username: plan.account.username,
        password: plan.account.password,
        serverId: Number(plan.account.serverId),
      },
    }
    const timeoutLimit = QUERY_TIMEOUT_MS + manualCaptchaWaitBudgetMs()
    const context: GuildOverviewRunnerContext = {
      signal: plan.active.controller.signal,
      pythonCommand: options.pythonCommand,
      scriptsRoot,
      runtimeRoot,
      outputsRoot,
      secretsRoot,
      collectionLockFile,
      timeoutMs: Math.min(timeoutLimit, Math.max(1, options.timeoutMs ?? timeoutLimit)),
    }
    let run: Promise<string>
    try {
      run = runner(request, context)
    } catch {
      run = Promise.reject(new Error('runner_failed'))
    }
    void run.then(
      (stdout) => finishRun(plan, typeof stdout === 'string' ? stdout : null, false),
      () => finishRun(plan, null, true),
    ).catch(() => {
      // finishRun contains public-safe failure handling; this final catch prevents an unhandled rejection.
      if (active.get(plan.guildKey) === plan.active) {
        active.delete(plan.guildKey)
        plan.active.resolveDone()
      }
    })
  }

  async function getState(regionId: number, unionId: string): Promise<GuildOverviewState> {
    ensureOpen()
    const target = normalizeTarget(regionId, unionId)
    return await withLock(async () => {
      ensureOpen()
      const store = await readStore()
      const guild = findGuild(store, target)
      const enabled = guild?.enabled === true
      const account = enabled && guild ? await resolveAccount(guild) : null
      if (!enabled) {
        return {
          enabled: false,
          account: { configured: false },
          activities: DEFAULT_ACTIVITIES.map((item) => ({ ...item })),
          snapshots: { wanmeng: null, weiyang: null },
          job: null,
        }
      }
      const [wanmeng, weiyang] = await Promise.all([
        readSnapshot(target, account, 'wanmeng'),
        readSnapshot(target, account, 'weiyang'),
      ])
      if (wanmeng) saveLegacySnapshot(target, wanmeng)
      if (weiyang) saveLegacySnapshot(target, weiyang)
      return {
        enabled: true,
        account: accountPublic(account, true, rootOptions),
        activities: DEFAULT_ACTIVITIES.map((item) => ({ ...item })),
        snapshots: { wanmeng, weiyang },
        job: publicJob(jobs.get(guildKey(target.regionId, target.unionId))?.job),
      }
    })
  }

  async function isEnabled(regionId: number, unionId: string): Promise<boolean> {
    ensureOpen()
    const target = normalizeTarget(regionId, unionId)
    const store = await readStore()
    return findGuild(store, target)?.enabled === true
  }

  async function listGuilds(): Promise<GuildOverviewListItem[]> {
    ensureOpen()
    const store = await readStore()
    const guilds = store.guilds
      .slice()
      .sort((left, right) => left.regionId - right.regionId || left.unionId.localeCompare(right.unionId))
    return await Promise.all(guilds.map(async (guild) => {
      let account: ResolvedAccount | null = null
      try {
        account = await resolveAccount(guild)
      } catch {
        // Keep the revocation target visible even if the shared account pool is unavailable.
      }
      return {
        regionId: guild.regionId,
        unionId: guild.unionId,
        guildName: sanitizePublicText(guild.guildName, account, rootOptions),
        enabled: guild.enabled,
        accountConfigured: Boolean(account),
        updatedAt: guild.updatedAt,
      }
    }))
  }

  async function setEnabled(regionId: number, unionId: string, enabled: boolean, guildName: string): Promise<GuildOverviewState> {
    ensureOpen()
    const target = normalizeTarget(regionId, unionId)
    if (typeof enabled !== 'boolean') throw new GuildOverviewError(400, 'invalid_enabled', SAFE_MESSAGES.invalidTarget)
    const safeName = asNonEmptyString(guildName, 160)
    if (!safeName) throw new GuildOverviewError(400, 'invalid_guild_name', SAFE_MESSAGES.invalidGuildName)
    await withLock(async () => {
      ensureOpen()
      const store = await readStore()
      let guild = findGuild(store, target)
      const now = safeNow(clock).iso
      if (!guild) {
        guild = { ...target, guildName: safeName, enabled, updatedAt: now, account: null, accountDetached: false }
        store.guilds.push(guild)
      } else {
        guild.guildName = safeName
        guild.enabled = enabled
        guild.updatedAt = now
      }
      if (!enabled) {
        nextEpoch(guildKey(target.regionId, target.unionId))
        jobs.delete(guildKey(target.regionId, target.unionId))
        if (active.has(guildKey(target.regionId, target.unionId))) active.get(guildKey(target.regionId, target.unionId))?.controller.abort()
      }
      await writeStore(store)
    })
    return await getState(target.regionId, target.unionId)
  }

  async function configureAccount(regionId: number, unionId: string, input: unknown): Promise<GuildOverviewState> {
    ensureOpen()
    const target = normalizeTarget(regionId, unionId)
    const credentialsOnly = isRecord(input) && input.serverId === undefined
    const credentials = credentialsOnly ? sanitizeAccountCredentials(input) : null
    const legacyAccount = credentialsOnly ? null : sanitizeAccountInput(input)
    const key = guildKey(target.regionId, target.unionId)
    await withLock(async () => {
      ensureOpen()
      if (active.has(key)) throw new GuildOverviewError(409, 'guild_query_busy', SAFE_MESSAGES.guildBusy)
      const store = await readStore()
      const previous = findGuild(store, target)
      if (!previous?.enabled) throw new GuildOverviewError(409, 'guild_disabled', SAFE_MESSAGES.guildDisabled)
      const oldAccount = await resolveAccount(previous)
      await archiveCurrentLatest(target, oldAccount)
      let parsedAccount: GuildOverviewAccountInput
      if (credentials) {
        let crossServerDefault = oldAccount
        if (!crossServerDefault) {
          try {
            const shared = await options.accountStore.resolve(target, null)
            if (shared) crossServerDefault = { ...sanitizeAccountInput(shared),
              accountId: shared.accountId, generation: shared.generation }
          } catch {
            throw new GuildOverviewError(500, 'storage_failure', SAFE_MESSAGES.storageFailure)
          }
        }
        if (!crossServerDefault) {
          throw new GuildOverviewError(409, 'account_server_unknown', '该跨服没有可用的默认登录服端，请先配置跨服账号')
        }
        const sameAccount = oldAccount?.username === credentials!.username
        parsedAccount = sanitizeAccountInput({
          ...credentials!,
          serverId: sameAccount ? oldAccount.serverId : crossServerDefault.serverId,
          label: sameAccount ? oldAccount.label ?? '共用评级账号' : '共用评级账号',
        })
      } else {
        // Retain the legacy internal API contract for callers that still provide
        // an explicit login server and optional account label.
        parsedAccount = legacyAccount!
      }
      let savedAccount: { accountId: string; serverId?: string }
      try {
        savedAccount = await options.accountStore.save(target, parsedAccount)
      } catch (error) {
        if (error instanceof GuildOverviewError) throw error
        throw new GuildOverviewError(500, 'storage_failure', SAFE_MESSAGES.storageFailure)
      }
      const accountId = isRecord(savedAccount) ? asNonEmptyString(savedAccount.accountId, 256) : null
      if (!accountId) throw new GuildOverviewError(500, 'storage_failure', SAFE_MESSAGES.storageFailure)
      const savedServerId = isRecord(savedAccount) ? normalizeServerId(savedAccount.serverId) : null
      const now = safeNow(clock).iso
      previous.account = {
        accountId,
        serverId: String(savedServerId ?? parsedAccount.serverId),
        ...(parsedAccount.label ? { label: parsedAccount.label } : {}),
        selectionGeneration: randomUUID(),
      }
      previous.accountDetached = false
      previous.updatedAt = now
      await writeStore(store)
      jobs.delete(key)
      nextEpoch(key)
      await removeSnapshotGeneration(target, oldAccount?.generation ?? null)
    })
    return await getState(target.regionId, target.unionId)
  }

  async function deleteAccount(regionId: number, unionId: string): Promise<GuildOverviewState> {
    ensureOpen()
    const target = normalizeTarget(regionId, unionId)
    const key = guildKey(target.regionId, target.unionId)
    await withLock(async () => {
      ensureOpen()
      if (active.has(key)) throw new GuildOverviewError(409, 'guild_query_busy', SAFE_MESSAGES.guildBusy)
      const store = await readStore()
      const guild = findGuild(store, target)
      if (!guild?.enabled) throw new GuildOverviewError(409, 'guild_disabled', SAFE_MESSAGES.guildDisabled)
      let oldAccount: ResolvedAccount | null = null
      try {
        oldAccount = await resolveAccount(guild)
      } catch {
        // Detaching the local reference is still safe; the shared pool is never modified here.
      }
      await archiveCurrentLatest(target, oldAccount)
      guild.account = null
      guild.accountDetached = true
      guild.updatedAt = safeNow(clock).iso
      await writeStore(store)
      jobs.delete(key)
      nextEpoch(key)
      await removeSnapshotGeneration(target, oldAccount?.generation ?? null)
    })
    return await getState(target.regionId, target.unionId)
  }

  async function listRecords(regionId: number, unionId: string): Promise<OverviewRecordSummary[]> {
    ensureOpen()
    const target = normalizeTarget(regionId, unionId)
    return await withLock(async () => {
      ensureOpen()
      const guild = findGuild(await readStore(), target)
      if (!guild?.enabled) throw new GuildOverviewError(404, 'overview_record_not_found', SAFE_MESSAGES.recordNotFound)
      const records = withRecordStorage(() => recordStore.list(target.regionId, target.unionId))
      for (const record of records) validateRecordSummary(record)
      return records
    })
  }

  async function getRecord(regionId: number, unionId: string, id: string): Promise<OverviewRecord<GuildOverviewSnapshot> | null> {
    ensureOpen()
    const target = normalizeTarget(regionId, unionId)
    if (!validRecordId(id)) throw new GuildOverviewError(400, 'overview_record_invalid', SAFE_MESSAGES.recordInvalid)
    return await withLock(async () => {
      ensureOpen()
      const guild = findGuild(await readStore(), target)
      if (!guild?.enabled) throw new GuildOverviewError(404, 'overview_record_not_found', SAFE_MESSAGES.recordNotFound)
      const record = withRecordStorage(() => recordStore.get(target, id))
      return record ? normalizeStoredRecord(record, target) : null
    })
  }

  async function saveRecord(
    regionId: number,
    unionId: string,
    input: unknown,
    id?: string,
  ): Promise<OverviewRecordSummary> {
    ensureOpen()
    const target = normalizeTarget(regionId, unionId)
    if (id !== undefined && !validRecordId(id)) throw new GuildOverviewError(400, 'overview_record_invalid', SAFE_MESSAGES.recordInvalid)
    const normalized = normalizeRecordInput(input)
    return await withLock(async () => {
      ensureOpen()
      const guild = findGuild(await readStore(), target)
      if (!guild?.enabled) throw new GuildOverviewError(409, 'guild_disabled', SAFE_MESSAGES.guildDisabled)
      if (active.has(guildKey(target.regionId, target.unionId))) {
        throw new GuildOverviewError(409, 'guild_query_busy', SAFE_MESSAGES.guildBusy)
      }
      // Re-check under the store lock at the write boundary so a queued save cannot
      // become valid or invalid based on when its request was originally parsed.
      const now = safeNow(clock)
      if (!isGuildOverviewRecordWithinFutureLimit(normalized, now.millis)) {
        throw new GuildOverviewError(400, 'overview_record_date_too_far', SAFE_MESSAGES.recordDateTooFar)
      }
      const record = withRecordStorage(() => recordStore.saveMetadata(target, normalized, id ?? null, now.iso))
      validateRecordSummary(record)
      return record
    })
  }

  async function attachLatestToRecord(regionId: number, unionId: string, id: string): Promise<OverviewRecord<GuildOverviewSnapshot>> {
    ensureOpen()
    const target = normalizeTarget(regionId, unionId)
    if (!validRecordId(id)) throw new GuildOverviewError(400, 'overview_record_invalid', SAFE_MESSAGES.recordInvalid)
    return await withLock(async () => {
      ensureOpen()
      const guild = findGuild(await readStore(), target)
      if (!guild?.enabled) throw new GuildOverviewError(404, 'overview_record_not_found', SAFE_MESSAGES.recordNotFound)
      if (active.has(guildKey(target.regionId, target.unionId))) {
        throw new GuildOverviewError(409, 'guild_query_busy', SAFE_MESSAGES.guildBusy)
      }
      const stored = withRecordStorage(() => recordStore.get(target, id))
      if (!stored) throw new GuildOverviewError(404, 'overview_record_not_found', SAFE_MESSAGES.recordNotFound)
      const record = normalizeStoredRecord(stored, target)
      if (!isActivity(record.activity)) {
        throw new GuildOverviewError(409, 'overview_record_unsupported', SAFE_MESSAGES.recordUnsupported)
      }
      const account = await resolveAccount(guild)
      const latest = await readSnapshot(target, account, record.activity)
      if (!latest || latest.activity !== record.activity || !isOverviewRecordCurrent(record, beijingCalendarDate(Date.parse(latest.queriedAt)))) {
        throw new GuildOverviewError(409, 'overview_record_not_current', SAFE_MESSAGES.recordNotCurrent)
      }
      const summary = withRecordStorage(() => recordStore.saveSnapshot(target, id, latest, latest.queriedAt, safeNow(clock).iso))
      validateRecordSummary(summary)
      return { ...summary, snapshot: latest }
    })
  }

  async function startQuery(
    regionId: number,
    unionId: string,
    activity: GuildOverviewActivityId,
    unionServerId: number,
    recordId?: string,
  ): Promise<GuildOverviewJob> {
    ensureOpen()
    const target = normalizeTarget(regionId, unionId)
    if ((activity as string) === 'beiming' || (activity as string) === 'tianmo') {
      throw new GuildOverviewError(409, 'overview_record_unsupported', SAFE_MESSAGES.recordUnsupported)
    }
    if (!isActivity(activity)) throw new GuildOverviewError(400, 'invalid_activity', SAFE_MESSAGES.invalidActivity)
    if (recordId !== undefined && !validRecordId(recordId)) {
      throw new GuildOverviewError(400, 'overview_record_invalid', SAFE_MESSAGES.recordInvalid)
    }
    if (!Number.isSafeInteger(unionServerId) || unionServerId <= 0) {
      throw new GuildOverviewError(400, 'invalid_union_server_id', SAFE_MESSAGES.invalidUnionServerId)
    }
    const key = guildKey(target.regionId, target.unionId)
    const plan = await withLock(async () => {
      ensureOpen()
      const store = await readStore()
      const guild = findGuild(store, target)
      if (!guild?.enabled) throw new GuildOverviewError(409, 'guild_disabled', SAFE_MESSAGES.guildDisabled)
      const account = await resolveAccount(guild)
      if (!account) throw new GuildOverviewError(409, 'account_required', SAFE_MESSAGES.accountRequired)
      let selectedRecord: OverviewRecordSummary | null = null
      if (recordId !== undefined) {
        const storedRecord = withRecordStorage(() => recordStore.get(target, recordId))
        if (!storedRecord) throw new GuildOverviewError(404, 'overview_record_not_found', SAFE_MESSAGES.recordNotFound)
        const { snapshot: _snapshot, ...summary } = storedRecord
        validateRecordSummary(summary)
        selectedRecord = summary
        if (selectedRecord.activity !== activity) {
          throw new GuildOverviewError(400, 'overview_record_invalid', SAFE_MESSAGES.recordInvalid)
        }
        const today = beijingCalendarDate(safeNow(clock).millis)
        if (!isOverviewRecordCurrent(selectedRecord, today)) {
          throw new GuildOverviewError(409, 'overview_record_not_current', SAFE_MESSAGES.recordNotCurrent)
        }
      }
      const accountKey = account.username.trim().toLocaleLowerCase('en-US')
      if (active.has(key) || [...active.values()].some(run => run.accountKey === accountKey)) {
        throw new GuildOverviewError(409, 'query_busy', SAFE_MESSAGES.queryBusy)
      }
      if (!noExternalBusy()) throw new GuildOverviewError(409, 'query_busy', SAFE_MESSAGES.queryBusy)
      const now = safeNow(clock)
      const previousStart = lastStartByGuild.get(key)
      if (previousStart !== undefined && now.millis - previousStart < GUILD_QUERY_INTERVAL_MS) {
        throw new GuildOverviewError(429, 'rate_limited', SAFE_MESSAGES.rateLimited)
      }
      const epoch = currentEpoch(key)
      const boundRecordId = selectedRecord?.id ?? null
      const job = makeJob(activity, 'running', undefined, undefined, boundRecordId)
      let resolveDone!: () => void
      const done = new Promise<void>((resolve) => { resolveDone = resolve })
      const run: ActiveRun = {
        accountKey,
        id: job.id,
        guildKey: key,
        regionId: target.regionId,
        unionId: target.unionId,
        activity,
        accountGeneration: account.generation,
        recordId: boundRecordId,
        epoch,
        controller: new AbortController(),
        done,
        resolveDone,
      }
      active.set(key, run)
      jobs.set(key, { guildKey: key, job })
      return {
        guildKey: key,
        regionId: target.regionId,
        unionId: target.unionId,
        unionServerId,
        activity,
        recordId: boundRecordId,
        account,
        epoch,
        job,
        active: run,
      } satisfies LaunchPlan
    })
    launch(plan)
    return publicJob(plan.job)!
  }

  async function getJob(regionId: number, unionId: string, id: string): Promise<{ job: GuildOverviewJob; snapshot?: GuildOverviewSnapshot } | null> {
    ensureOpen()
    const target = normalizeTarget(regionId, unionId)
    const jobId = asNonEmptyString(id, 64)
    if (!jobId) return null
    return await withLock(async () => {
      ensureOpen()
      const store = await readStore()
      const guild = findGuild(store, target)
      if (!guild?.enabled) throw new GuildOverviewError(409, 'guild_disabled', SAFE_MESSAGES.guildDisabled)
      const account = await resolveAccount(guild)
      const record = jobs.get(guildKey(target.regionId, target.unionId))
      if (!record || record.job.id !== jobId) return null
      if (record.job.status !== 'success') return { job: publicJob(record.job)! }
      if (record.job.recordId) {
        const saved = withRecordStorage(() => recordStore.get(target, record.job.recordId!))
        if (!saved) return { job: publicJob(record.job)! }
        const detail = normalizeStoredRecord(saved, target)
        return { job: publicJob(record.job)!, ...(detail.snapshot ? { snapshot: detail.snapshot } : {}) }
      }
      const snapshot = await readSnapshot(target, account, record.job.activity)
      return { job: publicJob(record.job)!, ...(snapshot ? { snapshot } : {}) }
    })
  }

  async function close(): Promise<void> {
    if (closed) return
    if (closingPromise) return await closingPromise
    closingPromise = (async () => {
      const running = [...active.values()]
      for (const run of running) run.controller.abort()
      await Promise.all(running.map(run => run.done))
      closed = true
    })()
    await closingPromise
  }

  return {
    getState,
    isEnabled,
    listGuilds,
    setEnabled,
    configureAccount,
    deleteAccount,
    listRecords,
    getRecord,
    saveRecord,
    attachLatestToRecord,
    startQuery,
    getJob,
    isBusy: () => active.size > 0,
    close,
  }
}
