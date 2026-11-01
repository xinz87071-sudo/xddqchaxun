import { type ChildProcess, type SpawnOptions } from 'node:child_process'
import { spawnWithManualCaptcha as spawn } from './manualCaptchaRuntime.ts'
import { randomUUID } from 'node:crypto'
import { constants as fsConstants, promises as fs } from 'node:fs'
import path from 'node:path'
import { sanitizeLoginDiagnostics, type LoginDiagnostics } from '../src/localData/loginDiagnostics.js'

export type GuixuSource = 'pool' | 'mumu'
export type GuixuJobStatus = 'running' | 'success' | 'partial' | 'error'
export type GuixuJobStage = 'queued' | 'login' | 'discover' | 'members' | 'revive' | 'export' | 'done' | 'error'

export interface GuixuAllianceSummary {
  rank: number
  unionId: string
  name: string
  memberCount: number
  totalPower: string
}

/** Public job shape. Private account ids and all filesystem/process details are intentionally omitted. */
export interface GuixuJob {
  id: string
  type: 'guixu-collection'
  source: GuixuSource
  status: GuixuJobStatus
  createdAt: string
  updatedAt: string
  message: string
  stage: GuixuJobStage
  progress: { current: number; total: number; percent: number }
  groupId: string | null
  allianceCount: number
  collectedAllianceCount: number
  memberCount: number
  optionalFailedCount: number
  workbookReady: boolean
  allianceSummaries: GuixuAllianceSummary[]
  loginDiagnostics?: LoginDiagnostics
}

export type GuixuCollectionInput =
  | { source: 'pool'; accountId: string }
  | { source: 'mumu' }

export interface GuixuWorkbook {
  buffer: Buffer
  filename: string
}

export interface GuixuSpawnOptions extends SpawnOptions {
  cwd: string
  env: NodeJS.ProcessEnv
  windowsHide: boolean
  stdio: 'ignore'
}

export type GuixuRunner = (command: string, args: string[], options: GuixuSpawnOptions) => ChildProcess

export interface GuixuServiceOptions {
  runtimeRoot: string
  outputsRoot: string
  pythonCommand?: string
  scriptPath?: string
  runner?: GuixuRunner
  clock?: () => Date
  timeoutMs?: number
}

interface InternalJob extends GuixuJob {
  /** Present only for account-pool jobs. Never returned by this service. */
  accountId?: string
}

interface ActiveRun {
  id: string
  child: ChildProcess
  timeout: ReturnType<typeof setTimeout>
  killTimeout?: ReturnType<typeof setTimeout>
  hardTimeout?: ReturnType<typeof setTimeout>
  timedOut: boolean
}

const JOB_TYPE = 'guixu-collection' as const
const JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_MANIFEST_BYTES = 256 * 1024
const MAX_WORKBOOK_BYTES = 100 * 1024 * 1024
const MAX_JOB_RUNTIME_MS = 30 * 60 * 1000
const WINDOWS_MANIFEST_RENAME_RETRY_DELAYS_MS = [20, 50] as const
const ALLOWED_STATUSES = new Set<GuixuJobStatus>(['running', 'success', 'partial', 'error'])
const QUEUED_DISK_STATUS = 'queued'
const ALLOWED_STAGES = new Set<GuixuJobStage>(['queued', 'login', 'discover', 'members', 'revive', 'export', 'done', 'error'])

const SAFE_MESSAGES: Record<GuixuJobStatus, string> = {
  running: '归墟采集正在执行',
  success: '归墟采集完成',
  partial: '归墟采集未完整完成，结果不可下载',
  error: '归墟采集未完成，请稍后重试',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function renameManifestWithRetry(source: string, destination: string) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(source, destination)
      return
    } catch (error) {
      const code = isRecord(error) && typeof error.code === 'string' ? error.code : ''
      const transientWindowsLock = process.platform === 'win32' && ['EACCES', 'EPERM', 'EBUSY'].includes(code)
      if (!transientWindowsLock || attempt >= WINDOWS_MANIFEST_RENAME_RETRY_DELAYS_MS.length) throw error
      await new Promise(resolve => setTimeout(resolve, WINDOWS_MANIFEST_RENAME_RETRY_DELAYS_MS[attempt]))
    }
  }
}

function safeInteger(value: unknown, fallback = 0, maximum = 1_000_000_000): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(0, Math.min(maximum, Math.floor(number)))
}

function safeUnsignedDecimal(value: unknown): string | null {
  let digits: string
  if (typeof value === 'string') {
    if (value.length > 64 || !/^\d+$/.test(value)) return null
    digits = value
  } else if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    digits = String(value)
  } else {
    return null
  }
  return digits.replace(/^0+(?=\d)/, '')
}

/**
 * The worker-owned manifest is not trusted. Keep useful display text, but remove
 * control bytes, credentials, and absolute paths before it reaches an API.
 */
function safeText(value: unknown, maximumLength = 300): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/\p{Cc}/gu, '')
    .replace(/\b(?:password|passwd|token|secret|cookie|authorization|credential|session|login[_ -]?material|access[_ -]?key|api[_ -]?key)\b\s*[:=]\s*[^\s,;]+/gi, '[敏感字段已隐藏]')
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;]+/gi, '[凭据已隐藏]')
    .replace(/(?:[A-Za-z]:[\\/]|\\\\|\/(?:home|root|tmp|var|Users|mnt|workspace|srv|opt|etc)\/)[^\s"'<>]*/gi, '[路径已隐藏]')
    .slice(0, maximumLength)
}

function safeTimestamp(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const cleaned = safeText(value, 64)
  return cleaned && Number.isFinite(Date.parse(cleaned)) ? cleaned : fallback
}

function isInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate)
  return relative !== ''
    && relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative)
}

function validateAccountId(value: unknown): string {
  if (typeof value !== 'string') throw new Error('归墟账号参数无效')
  const accountId = value.trim()
  if (!accountId || accountId.length > 256 || /(?:\p{Cc}|[\\/])/u.test(accountId)) {
    throw new Error('归墟账号参数无效')
  }
  return accountId
}

function sourceFrom(value: unknown): GuixuSource | null {
  return value === 'pool' || value === 'mumu' ? value : null
}

function normalizeManifest(value: unknown, expectedId: string, now: string): InternalJob | null {
  if (!isRecord(value)
    || value.id !== expectedId
    || value.type !== JOB_TYPE
    || !JOB_ID_PATTERN.test(expectedId)) return null

  const source = sourceFrom(value.source)
  if (!source || typeof value.status !== 'string'
    || (!ALLOWED_STATUSES.has(value.status as GuixuJobStatus) && value.status !== QUEUED_DISK_STATUS)) return null
  // `queued` was an early disk-only shape. Public jobs never use it: keep the
  // task active while exposing its queued stage to old clients consistently.
  const status: GuixuJobStatus = value.status === QUEUED_DISK_STATUS ? 'running' : value.status as GuixuJobStatus
  const stage = typeof value.stage === 'string' && ALLOWED_STAGES.has(value.stage as GuixuJobStage)
    ? value.stage as GuixuJobStage
    : status === 'success' ? 'done' : status === 'error' ? 'error' : 'members'
  const progressValue = isRecord(value.progress) ? value.progress : {}
  const total = safeInteger(progressValue.total)
  const current = safeInteger(progressValue.current)
  const summaries = Array.isArray(value.allianceSummaries)
    ? value.allianceSummaries.slice(0, 32).flatMap((item): GuixuAllianceSummary[] => {
      if (!isRecord(item)) return []
      const unionId = safeText(item.unionId, 96)
      const name = safeText(item.name, 128)
      const totalPower = safeUnsignedDecimal(item.totalPower)
      if ((!unionId && !name) || totalPower === null) return []
      return [{
        rank: safeInteger(item.rank),
        unionId,
        name,
        memberCount: safeInteger(item.memberCount),
        totalPower,
      }]
    })
    : []
  const internalAccountId = typeof value.accountId === 'string'
    && value.accountId.length <= 256
    && !/\p{Cc}/u.test(value.accountId)
    ? value.accountId
    : undefined
  const groupId = typeof value.groupId === 'string' || typeof value.groupId === 'number'
    ? safeText(String(value.groupId), 128) || null
    : null

  return {
    id: expectedId,
    type: JOB_TYPE,
    source,
    status,
    createdAt: safeTimestamp(value.createdAt, now),
    updatedAt: safeTimestamp(value.updatedAt, now),
    message: safeText(value.message, 300) || SAFE_MESSAGES[status],
    stage,
    progress: {
      current,
      total,
      percent: Math.min(100, safeInteger(progressValue.percent, total > 0 ? Math.floor(current * 100 / total) : 0, 100)),
    },
    groupId,
    allianceCount: safeInteger(value.allianceCount),
    collectedAllianceCount: safeInteger(value.collectedAllianceCount),
    memberCount: safeInteger(value.memberCount),
    optionalFailedCount: safeInteger(value.optionalFailedCount),
    workbookReady: value.workbookReady === true,
    allianceSummaries: summaries,
    ...(value.loginDiagnostics ? { loginDiagnostics: sanitizeLoginDiagnostics(value.loginDiagnostics) } : {}),
    ...(internalAccountId ? { accountId: internalAccountId } : {}),
  }
}

function diskProjection(job: InternalJob): Record<string, unknown> {
  return {
    id: job.id,
    type: JOB_TYPE,
    source: job.source,
    ...(job.accountId ? { accountId: job.accountId } : {}),
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    message: safeText(job.message, 300) || SAFE_MESSAGES[job.status],
    stage: job.stage,
    progress: { ...job.progress },
    groupId: job.groupId,
    allianceCount: job.allianceCount,
    collectedAllianceCount: job.collectedAllianceCount,
    memberCount: job.memberCount,
    optionalFailedCount: job.optionalFailedCount,
    workbookReady: job.workbookReady,
    allianceSummaries: job.allianceSummaries.map(summary => ({ ...summary })),
    ...(job.loginDiagnostics ? { loginDiagnostics: sanitizeLoginDiagnostics(job.loginDiagnostics) } : {}),
  }
}

function publicProjection(job: InternalJob, workbookReady: boolean): GuixuJob {
  return {
    id: job.id,
    type: JOB_TYPE,
    source: job.source,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    message: safeText(job.message, 300) || SAFE_MESSAGES[job.status],
    stage: job.stage,
    progress: { ...job.progress },
    groupId: job.groupId,
    allianceCount: job.allianceCount,
    collectedAllianceCount: job.collectedAllianceCount,
    memberCount: job.memberCount,
    optionalFailedCount: job.optionalFailedCount,
    workbookReady,
    allianceSummaries: job.allianceSummaries.map(summary => ({ ...summary })),
    ...(job.loginDiagnostics ? { loginDiagnostics: sanitizeLoginDiagnostics(job.loginDiagnostics) } : {}),
  }
}

function workbookFilename(groupId: string | null, date: Date): string {
  const group = (groupId || '未命名分组').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 40) || '未命名分组'
  const stamp = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  return `归墟16妖盟-${group}-${stamp}.xlsx`
}

export function createGuixuService(options: GuixuServiceOptions) {
  const runtimeRoot = path.resolve(options.runtimeRoot)
  const outputsRoot = path.resolve(options.outputsRoot)
  const pythonCommand = options.pythonCommand?.trim() || 'python'
  const scriptPath = path.resolve(options.scriptPath || path.join(runtimeRoot, 'scripts', 'collect_guixu_admin.py'))
  const runner = options.runner || ((command, args, spawnOptions) => spawn(command, args, spawnOptions))
  const clock = options.clock || (() => new Date())
  const timeoutMs = Math.max(1, Math.min(MAX_JOB_RUNTIME_MS, options.timeoutMs ?? MAX_JOB_RUNTIME_MS))

  const activeJobs = new Map<string, string>()
  const activeRuns = new Map<string, ActiveRun>()
  let closed = false
  const knownJobs = new Map<string, InternalJob>()
  const finalizing = new Set<string>()

  const nowDate = () => {
    const value = clock()
    return Number.isFinite(value.getTime()) ? value : new Date()
  }
  const nowIso = () => nowDate().toISOString()

  async function ensureJobsRoot() {
    await fs.mkdir(outputsRoot, { recursive: true })
    const outputRealRoot = await fs.realpath(outputsRoot)
    const jobsPath = path.join(outputRealRoot, 'guixu_jobs')
    let jobsStat
    try {
      jobsStat = await fs.lstat(jobsPath)
    } catch (error) {
      if (!isMissing(error)) throw new Error('归墟任务目录不可用')
      await fs.mkdir(jobsPath).catch(error => { if (!isAlreadyExists(error)) throw error })
      jobsStat = await fs.lstat(jobsPath)
    }
    if (!jobsStat.isDirectory() || jobsStat.isSymbolicLink()) throw new Error('归墟任务目录不可用')
    const jobsRealRoot = await fs.realpath(jobsPath)
    if (!isInside(outputRealRoot, jobsRealRoot)) throw new Error('归墟任务目录不可用')
    return { outputRealRoot, jobsRoot: jobsRealRoot }
  }

  async function ensureJobDirectory(jobId: string, create: boolean) {
    if (!JOB_ID_PATTERN.test(jobId)) throw new Error('归墟任务不存在')
    const { jobsRoot } = await ensureJobsRoot()
    const jobPath = path.join(jobsRoot, jobId)
    let jobStat
    try {
      jobStat = await fs.lstat(jobPath)
    } catch (error) {
      if (!isMissing(error)) throw new Error('归墟任务目录不可用')
      if (!create) return null
      try {
        await fs.mkdir(jobPath)
      } catch (mkdirError) {
        if (!isAlreadyExists(mkdirError)) throw new Error('归墟任务目录不可用')
      }
      try {
        jobStat = await fs.lstat(jobPath)
      } catch {
        throw new Error('归墟任务目录不可用')
      }
    }
    if (!jobStat.isDirectory() || jobStat.isSymbolicLink()) throw new Error('归墟任务目录不可用')
    const jobRealPath = await fs.realpath(jobPath)
    if (!isInside(jobsRoot, jobRealPath)) throw new Error('归墟任务目录不可用')
    return jobRealPath
  }

  async function readManifest(jobId: string, directory?: string | null): Promise<InternalJob | null> {
    const jobDirectory = directory === undefined ? await ensureJobDirectory(jobId, false) : directory
    if (!jobDirectory) return null
    const manifestPath = path.join(jobDirectory, 'job.json')
    let stats
    try {
      stats = await fs.lstat(manifestPath)
    } catch (error) {
      if (isMissing(error)) return null
      return null
    }
    if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAX_MANIFEST_BYTES) return null
    try {
      const raw = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as unknown
      return normalizeManifest(raw, jobId, nowIso())
    } catch {
      return null
    }
  }

  async function writeManifest(job: InternalJob, directory?: string | null) {
    const jobDirectory = directory === undefined ? await ensureJobDirectory(job.id, true) : directory
    if (!jobDirectory) throw new Error('归墟任务目录不可用')
    const manifestPath = path.join(jobDirectory, 'job.json')
    try {
      const existingStat = await fs.lstat(manifestPath)
      if (existingStat.isSymbolicLink() || (!existingStat.isFile() && !existingStat.isSymbolicLink())) {
        throw new Error('归墟任务清单不可用')
      }
    } catch (error) {
      if (!isMissing(error)) throw error instanceof Error && error.message === '归墟任务清单不可用'
        ? error
        : new Error('归墟任务清单不可用')
    }
    const tempPath = path.join(jobDirectory, `.job-${randomUUID()}.tmp`)
    try {
      await fs.writeFile(tempPath, JSON.stringify(diskProjection(job)), { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      await renameManifestWithRetry(tempPath, manifestPath)
    } catch {
      await fs.rm(tempPath, { force: true }).catch(() => {})
      throw new Error('归墟任务清单写入失败')
    }
    knownJobs.set(job.id, job)
  }

  async function workbookIsReady(job: InternalJob, directory?: string | null): Promise<boolean> {
    if (job.status !== 'success' || !job.workbookReady
      || job.allianceCount !== 16 || job.collectedAllianceCount !== 16 || !directory) return false
    const workbookPath = path.join(directory, 'result.xlsx')
    let stats
    try {
      stats = await fs.lstat(workbookPath)
    } catch {
      return false
    }
    if (!stats.isFile() || stats.isSymbolicLink() || stats.size < 4 || stats.size > MAX_WORKBOOK_BYTES) return false
    let handle
    try {
      handle = await fs.open(workbookPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0))
      const header = Buffer.alloc(4)
      const { bytesRead } = await handle.read(header, 0, header.length, 0)
      return bytesRead === 4 && header[0] === 0x50 && header[1] === 0x4b
    } catch {
      return false
    } finally {
      await handle?.close().catch(() => {})
    }
  }

  function errorJob(base: InternalJob, message = SAFE_MESSAGES.error): InternalJob {
    const updatedAt = nowIso()
    return {
      ...base,
      status: 'error',
      stage: 'error',
      updatedAt,
      message: safeText(message, 300) || SAFE_MESSAGES.error,
      workbookReady: false,
    }
  }

  async function markStale(job: InternalJob, directory: string | null): Promise<InternalJob> {
    if (activeJobs.has(job.id) || job.status !== 'running') return job
    const stale = errorJob(job, '服务重启后任务中断，未重新执行')
    await writeManifest(stale, directory).catch(() => {})
    return stale
  }

  async function loadJob(jobId: string): Promise<{ job: InternalJob; directory: string | null } | null> {
    if (!JOB_ID_PATTERN.test(jobId)) return null
    let directory: string | null
    try {
      directory = await ensureJobDirectory(jobId, false)
    } catch {
      return null
    }
    let job = await readManifest(jobId, directory)
    if (!job) {
      // The in-memory copy is only useful while the first mkdir/write is still
      // pending. Once a job directory exists, a missing or invalid manifest is
      // authoritative failure evidence; never let a cached success bypass the
      // required id/type/source validation or workbook gate.
      if (directory) return null
      const known = knownJobs.get(jobId)
      if (!known) return null
      job = known
    }
    job = await markStale(job, directory)
    return { job, directory }
  }

  async function toPublic(job: InternalJob, directory: string | null): Promise<GuixuJob> {
    return publicProjection(job, await workbookIsReady(job, directory))
  }

  async function finalize(jobId: string, result: { exitCode?: number | null; signal?: NodeJS.Signals | null; failure?: 'spawn' | 'timeout' | 'shutdown' }) {
    if (finalizing.has(jobId)) return
    finalizing.add(jobId)
    const run = activeRuns.get(jobId) ?? null
    if (run) {
      clearTimeout(run.timeout)
      if (run.killTimeout) clearTimeout(run.killTimeout)
      if (run.hardTimeout) clearTimeout(run.hardTimeout)
    }
    let directory: string | null = null
    try {
      directory = await ensureJobDirectory(jobId, false)
    } catch {
      directory = null
    }
    const candidate = await readManifest(jobId, directory)
    const base = candidate || knownJobs.get(jobId)
    if (base) {
      let finished: InternalJob
      if (result.failure || result.exitCode !== 0) {
        const message = result.failure === 'timeout'
          ? '归墟采集超时，任务已停止'
          : result.failure === 'shutdown'
            ? '服务关闭时任务已停止'
            : '归墟采集进程未正常完成'
        finished = errorJob(base, message)
      } else if (!candidate) {
        finished = errorJob(base, '归墟采集未生成有效任务清单')
      } else if (candidate.status === 'success') {
        const ready = await workbookIsReady(candidate, directory)
        if (candidate.allianceCount === 16 && candidate.collectedAllianceCount === 16 && ready) {
          finished = {
            ...candidate,
            status: 'success',
            stage: 'done',
            updatedAt: nowIso(),
            message: safeText(candidate.message, 300) || SAFE_MESSAGES.success,
            workbookReady: true,
          }
        } else {
          finished = errorJob(candidate, '归墟采集未完成或工作簿未有效导出')
        }
      } else if (candidate.status === 'partial') {
        finished = { ...candidate, status: 'partial', workbookReady: false, updatedAt: nowIso() }
      } else if (candidate.status === 'error') {
        finished = { ...candidate, status: 'error', stage: 'error', workbookReady: false, updatedAt: nowIso() }
      } else if (candidate.allianceCount > 0 || candidate.collectedAllianceCount > 0 || candidate.memberCount > 0) {
        finished = { ...candidate, status: 'partial', workbookReady: false, updatedAt: nowIso() }
      } else {
        finished = errorJob(candidate, '归墟采集进程结束但没有完成采集')
      }
      if (directory) await writeManifest(finished, directory).catch(() => {})
      knownJobs.set(jobId, finished)
    }
    activeJobs.delete(jobId)
    activeRuns.delete(jobId)
  }

  async function listJobs(): Promise<GuixuJob[]> {
    const { jobsRoot } = await ensureJobsRoot()
    let entries
    try {
      entries = await fs.readdir(jobsRoot, { withFileTypes: true })
    } catch {
      return []
    }
    const ids = new Set<string>()
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.isSymbolicLink() && JOB_ID_PATTERN.test(entry.name)) ids.add(entry.name)
    }
    for (const id of knownJobs.keys()) ids.add(id)
    const loaded = await Promise.all([...ids].map(async id => {
      const item = await loadJob(id)
      return item ? toPublic(item.job, item.directory) : null
    }))
    return loaded.filter((job): job is GuixuJob => job !== null)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))
  }

  async function getJob(jobId: string): Promise<GuixuJob | null> {
    if (typeof jobId !== 'string' || !JOB_ID_PATTERN.test(jobId)) return null
    const item = await loadJob(jobId)
    return item ? toPublic(item.job, item.directory) : null
  }

  async function getSummary() {
    return { activeJobId: [...activeJobs.keys()].at(-1) ?? null, activeJobIds: [...activeJobs.keys()], jobs: await listJobs() }
  }

  async function startCollection(input: GuixuCollectionInput): Promise<GuixuJob> {
    if (closed) throw new Error('归墟采集服务已关闭')
    let source: GuixuSource
    let accountId: string | undefined
    if (input && input.source === 'pool') {
      source = 'pool'
      accountId = validateAccountId(input.accountId)
    } else if (input && input.source === 'mumu') {
      source = 'mumu'
    } else {
      throw new Error('归墟采集来源无效')
    }

    // Reserve synchronously, before any mkdir/write/spawn await, so parallel
    // start requests in this process cannot both launch a collector.
    const jobId = randomUUID()
    const accountKey = source === 'mumu' ? 'device:mumu' : `account:${accountId}`
    if ([...activeJobs.values()].includes(accountKey)) throw new Error('该账号已有归墟采集任务正在执行')
    activeJobs.set(jobId, accountKey)
    const createdAt = nowIso()
    const initial: InternalJob = {
      id: jobId,
      type: JOB_TYPE,
      source,
      status: 'running',
      createdAt,
      updatedAt: createdAt,
      message: '归墟采集任务等待启动',
      stage: 'queued',
      progress: { current: 0, total: 16, percent: 0 },
      groupId: null,
      allianceCount: 0,
      collectedAllianceCount: 0,
      memberCount: 0,
      optionalFailedCount: 0,
      workbookReady: false,
      allianceSummaries: [],
      ...(accountId ? { accountId } : {}),
    }
    knownJobs.set(jobId, initial)
    let directory: string | null = null
    try {
      directory = await ensureJobDirectory(jobId, true)
      await writeManifest(initial, directory)
      const args = [scriptPath, '--job-id', jobId, '--source', source]
      if (source === 'pool') args.push('--account-id', accountId!)
      const child = runner(pythonCommand, args, {
        cwd: runtimeRoot,
        detached: false,
        windowsHide: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          XDDQ_RUNTIME_ROOT: runtimeRoot,
          XDDQ_OUTPUTS_ROOT: outputsRoot,
          PYTHONIOENCODING: 'utf-8',
        },
      })
      const run: ActiveRun = {
        id: jobId,
        child,
        timedOut: false,
        timeout: setTimeout(() => {
          const currentRun = activeRuns.get(jobId)
          if (!currentRun) return
          currentRun.timedOut = true
          child.kill('SIGTERM')
          currentRun.killTimeout = setTimeout(() => child.kill('SIGKILL'), 1_000)
          currentRun.killTimeout.unref?.()
          currentRun.hardTimeout = setTimeout(() => {
            void finalize(jobId, { failure: 'timeout' })
          }, 5_000)
          currentRun.hardTimeout.unref?.()
        }, timeoutMs),
      }
      activeRuns.set(jobId, run)
      run.timeout.unref?.()
      child.once('error', () => { void finalize(jobId, { failure: 'spawn' }) })
      child.once('close', (exitCode, signal) => {
        void finalize(jobId, run.timedOut ? { failure: 'timeout' } : { exitCode, signal })
      })
      return publicProjection(initial, false)
    } catch {
      const failed = errorJob(initial, '无法启动归墟采集器')
      if (directory) await writeManifest(failed, directory).catch(() => {})
      knownJobs.set(jobId, failed)
      activeJobs.delete(jobId)
      throw new Error('无法启动归墟采集器')
    }
  }

  async function readWorkbook(jobId: string): Promise<GuixuWorkbook> {
    if (typeof jobId !== 'string' || !JOB_ID_PATTERN.test(jobId)) throw new Error('归墟工作簿不可下载')
    const item = await loadJob(jobId)
    if (!item) throw new Error('归墟工作簿不可下载')
    const { job, directory } = item
    if (job.id !== jobId || job.type !== JOB_TYPE || sourceFrom(job.source) !== job.source
      || job.status !== 'success' || !job.workbookReady
      || job.allianceCount !== 16 || job.collectedAllianceCount !== 16 || !directory) {
      throw new Error('归墟工作簿不可下载')
    }
    const workbookPath = path.join(directory, 'result.xlsx')
    let pathStats
    try {
      pathStats = await fs.lstat(workbookPath)
    } catch {
      throw new Error('归墟工作簿不可下载')
    }
    if (!pathStats.isFile() || pathStats.isSymbolicLink()) {
      throw new Error('归墟工作簿不可下载')
    }
    let handle
    let buffer: Buffer
    try {
      handle = await fs.open(workbookPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0))
      const openedStats = await handle.stat()
      if (!openedStats.isFile() || openedStats.size < 4 || openedStats.size > MAX_WORKBOOK_BYTES
        || openedStats.dev !== pathStats.dev || openedStats.ino !== pathStats.ino) {
        throw new Error('归墟工作簿不可下载')
      }
      // Read through the already-validated descriptor. Reopening by pathname
      // after checking the ZIP header would allow a replace/symlink race.
      buffer = await handle.readFile()
      const finalStats = await handle.stat()
      if (buffer.length !== openedStats.size || finalStats.size !== openedStats.size
        || finalStats.dev !== openedStats.dev || finalStats.ino !== openedStats.ino
        || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
        throw new Error('归墟工作簿不可下载')
      }
    } catch {
      throw new Error('归墟工作簿不可下载')
    } finally {
      await handle?.close().catch(() => {})
    }
    return { buffer, filename: workbookFilename(job.groupId, nowDate()) }
  }

  async function close() {
    if (closed) return
    closed = true
    await Promise.all([...activeRuns.values()].map(async run => {
      run.child.kill('SIGTERM')
      run.killTimeout = setTimeout(() => run.child.kill('SIGKILL'), 1_000)
      run.killTimeout.unref?.()
      await finalize(run.id, { failure: 'shutdown' })
    }))
    activeJobs.clear()
  }

  return {
    listJobs,
    getJob,
    getSummary,
    startCollection,
    readWorkbook,
    isBusy: () => activeJobs.size > 0,
    close,
  }
}

function isMissing(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT'
}

function isAlreadyExists(error: unknown): boolean {
  return isRecord(error) && error.code === 'EEXIST'
}
