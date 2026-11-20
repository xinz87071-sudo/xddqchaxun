import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import path from 'node:path'
import { LATEST_POWER_ERRORS, latestPowerConcurrency, latestPowerCsv, type LatestPowerActivity, type LatestPowerJob, type LatestPowerResult, type LatestPowerTarget } from '../shared/latestPower.ts'

interface Range { minSid: number; maxSid: number }
interface Region { minSid: number | null; maxSid: number | null; alliances: Array<{ unionId: string; name: string; serverId?: number }> }
interface Input extends Range { targets: LatestPowerTarget[]; concurrency?: number }
interface Options {
  runtimeRoot: string
  outputsRoot: string
  pythonCommand?: string
  scriptPath?: string
  runner?: (command: string, args: string[], options: SpawnOptions) => ChildProcess
  timeoutMs?: number
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_TARGETS = 30_000
const MAX_BYTES = 32 * 1024 * 1024
const MAX_ACTIVITY_BYTES = 4096
const MAX_LEGACY_SUMMARY_BYTES = 256 * 1024
const integerIn = (value: unknown, maximum: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum
function cleanActivity(value: unknown, total: number): LatestPowerActivity | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const { stage, updatedAt, round, roundTotal, retryPending, failures } = value as Record<string, unknown>
  if (stage !== 'loading_accounts' && stage !== 'connecting' && stage !== 'querying' && stage !== 'finishing') return
  if (typeof updatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(updatedAt)
    || !Number.isFinite(Date.parse(updatedAt)) || !integerIn(roundTotal, 16) || roundTotal === 0
    || !integerIn(round, roundTotal) || !integerIn(retryPending, total)
    || !failures || typeof failures !== 'object' || Array.isArray(failures)) return
  const { connect, loginTimeout, loginRejected, other } = failures as Record<string, unknown>
  if (!integerIn(connect, 1_000_000) || !integerIn(loginTimeout, 1_000_000)
    || !integerIn(loginRejected, 1_000_000) || !integerIn(other, 1_000_000)) return
  return { stage, updatedAt: new Date(updatedAt).toISOString(), round, roundTotal, retryPending,
    failures: { connect, loginTimeout, loginRejected, other } }
}
const inside = (root: string, candidate: string) => {
  const relative = path.relative(root, candidate)
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)
}
function validRange(input: unknown, catalog: Range): Range {
  const value = input as Range
  if (!value || !Number.isSafeInteger(value.minSid) || !Number.isSafeInteger(value.maxSid)
    || value.minSid < catalog.minSid || value.maxSid > catalog.maxSid || value.minSid > value.maxSid) {
    throw new Error('请选择有效的山头起止范围')
  }
  return { minSid: value.minSid, maxSid: value.maxSid }
}
export function selectLatestPowerTargets(rows: Region[], catalog: Range, input: unknown): LatestPowerTarget[] {
  const range = validRange(input, catalog)
  const targets = new Map<string, LatestPowerTarget>()
  for (const region of rows) {
    if (region.minSid == null || region.maxSid == null || region.maxSid < range.minSid || region.minSid > range.maxSid) continue
    for (const alliance of region.alliances) {
      const id = alliance.unionId
      if (typeof id !== 'string' || !/^[1-9]\d{9,10}$/.test(id)) continue
      const serverId = Number.isSafeInteger(alliance.serverId) && alliance.serverId! >= 100000 && alliance.serverId! <= 9999999
        ? alliance.serverId! : Number(id.slice(0, id.length >= 11 ? 7 : 6))
      if (!targets.has(id)) targets.set(id, { unionId: id, unionName: alliance.name.slice(0, 200), serverId })
    }
  }
  return [...targets.values()].sort((a, b) => a.unionId.length - b.unionId.length || a.unionId.localeCompare(b.unionId))
}
export function createLatestPowerService(options: Options) {
  const root = path.resolve(options.outputsRoot, 'latest_power_jobs')
  const runner = options.runner ?? spawn
  const known = new Map<string, LatestPowerJob>()
  const snapshots = new Map<string, Input>()
  const legacyLoginCounts = new Map<string, Promise<number | undefined>>()
  let initialized: Promise<void> | undefined
  let starting = false
  let closed = false
  let active: { id: string; child: ChildProcess; timer: ReturnType<typeof setTimeout>; hard?: ReturnType<typeof setTimeout>; done: Promise<void>; finish: (reason: string) => Promise<void> } | null = null

  async function directory(id: string) {
    if (!UUID.test(id)) throw new Error('任务不存在')
    const candidate = path.join(root, id)
    const stat = await fs.lstat(candidate)
    if (!stat.isDirectory() || stat.isSymbolicLink() || !inside(await fs.realpath(root), await fs.realpath(candidate))) throw new Error('任务路径无效')
    return candidate
  }
  async function read(id: string, filename: string, maximum = MAX_BYTES): Promise<unknown> {
    const file = path.join(await directory(id), filename)
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maximum) throw new Error('任务文件无效')
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const size = (await handle.stat()).size
      if (size > maximum) throw new Error('任务文件过大')
      // Metadata and historical summaries have a strict I/O budget even if
      // an unexpected writer appends to an open artifact rather than replacing it.
      if (maximum <= MAX_LEGACY_SUMMARY_BYTES) {
        const buffer = Buffer.alloc(size + 1)
        let offset = 0
        while (offset < buffer.length) {
          const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
          if (!bytesRead) break
          offset += bytesRead
        }
        if (offset !== size) throw new Error('任务文件在读取时发生变化')
        return JSON.parse(buffer.toString('utf8', 0, offset))
      }
      return JSON.parse(await handle.readFile('utf8'))
    } finally { await handle.close() }
  }
  async function write(id: string, filename: string, value: string) {
    const dir = await directory(id)
    const temporary = path.join(dir, `.${filename}-${randomUUID()}.tmp`)
    await fs.writeFile(temporary, value, { flag: 'wx', mode: 0o600 })
    try {
      for (let attempt = 0; ; attempt++) {
        try { await fs.rename(temporary, path.join(dir, filename)); break }
        catch (error) {
          if (process.platform !== 'win32' || attempt >= 3 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
          await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)))
        }
      }
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
  }
  function cleanInput(value: unknown): Input {
    const input = value as Input
    const range = validRange(input, { minSid: 1, maxSid: 100_000 })
    if (!Array.isArray(input.targets) || !input.targets.length || input.targets.length > MAX_TARGETS) throw new Error('当前范围没有可查询的妖盟，或目标数量过多')
    const ids = new Set<string>()
    const targets = input.targets.map(row => {
      if (!row || typeof row.unionId !== 'string' || !/^[1-9]\d{9,10}$/.test(row.unionId)
        || typeof row.unionName !== 'string' || row.unionName.length > 200 || !Number.isSafeInteger(row.serverId)
        || row.serverId < 100000 || row.serverId > 9999999 || ids.has(row.unionId)) throw new Error('妖盟目标无效')
      ids.add(row.unionId)
      return { unionId: row.unionId, unionName: row.unionName, serverId: row.serverId }
    })
    return { ...range, targets, concurrency: latestPowerConcurrency(input.concurrency) }
  }
  async function readResultMap(id: string, maximum = MAX_BYTES) {
    const raw = await read(id, 'results.json', maximum).catch(() => [])
    const resultMap = new Map<string, Record<string, unknown> | null>()
    if (Array.isArray(raw)) for (const row of raw.slice(0, MAX_TARGETS)) {
      if (row && typeof row === 'object' && typeof row.unionId === 'string') {
        // Duplicate identities are not a trustworthy successful result.
        resultMap.set(row.unionId, resultMap.has(row.unionId) ? null : row)
      }
    }
    return resultMap
  }
  function isSuccessfulResult(row: Record<string, unknown> | null | undefined) {
    return row?.ok === true && typeof row.power === 'string' && /^\d{1,128}$/.test(row.power)
      && (row.method === 'official_rank' || row.method === 'member_detail_sum')
  }
  function countsFrom(input: Input, resultMap: Awaited<ReturnType<typeof readResultMap>>) {
    let succeeded = 0, failed = 0, loginFailedTargets = 0
    for (const target of input.targets) {
      const row = resultMap.get(target.unionId)
      if (isSuccessfulResult(row)) succeeded++
      else if (row?.ok === false && row.retryPending !== true) {
        failed++
        if (row.error === 'login_failed') loginFailedTargets++
      }
    }
    const completed = succeeded + failed
    return { completed, succeeded, failed, unfinished: input.targets.length - completed, loginFailedTargets }
  }
  async function readActivity(id: string, total: number) {
    return cleanActivity(await read(id, 'activity.json', MAX_ACTIVITY_BYTES).catch(() => null), total)
  }
  function legacyLoginCount(job: LatestPowerJob, input: Input) {
    let summary = legacyLoginCounts.get(job.id)
    if (!summary) {
      summary = readResultMap(job.id, MAX_LEGACY_SUMMARY_BYTES).then(resultMap => {
        const counts = countsFrom(input, resultMap)
        return counts.succeeded === job.succeeded && counts.failed === job.failed ? counts.loginFailedTargets : undefined
      })
      legacyLoginCounts.set(job.id, summary)
    }
    return summary
  }
  async function finalize(id: string, reason: string) {
    const job = known.get(id)!
    const input = snapshots.get(id)!
    const resultMap = await readResultMap(id)
    const counts = countsFrom(input, resultMap)
    const activity = await readActivity(id, input.targets.length)
    const now = new Date().toISOString()
    const results: LatestPowerResult[] = input.targets.map(target => {
      const row = resultMap.get(target.unionId)
      const ok = isSuccessfulResult(row)
      return { ...target, ok, power: ok ? row!.power as string : null,
        method: ok ? row!.method as LatestPowerResult['method'] : '',
        error: ok ? '' : LATEST_POWER_ERRORS.has(row?.error as string) ? row!.error as string : reason || 'worker_failed',
        collectedAt: typeof row?.collectedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(row.collectedAt)
          && row.collectedAt.length <= 40 && Number.isFinite(Date.parse(row.collectedAt)) ? row.collectedAt : now }
    })
    const { succeeded } = counts
    const next: LatestPowerJob = { ...job, updatedAt: now, ...counts,
      status: succeeded === input.targets.length ? 'success' : succeeded ? 'partial' : 'error', csvReady: false,
      ...(activity ? { activity: { ...activity, retryPending: 0 } } : {}),
      ...(reason ? { error: reason } : {}) }
    await write(id, 'verified-results.json', JSON.stringify(results))
    await write(id, 'result.csv', latestPowerCsv(results))
    next.csvReady = true
    await write(id, 'job.json', JSON.stringify(next))
    known.set(id, next)
  }
  async function initialize() {
    initialized ??= (async () => {
      await fs.mkdir(root, { recursive: true, mode: 0o700 })
      for (const entry of await fs.readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !UUID.test(entry.name)) continue
        try {
          const input = cleanInput(await read(entry.name, 'input.json'))
          const job = await read(entry.name, 'job.json', 16 * 1024) as LatestPowerJob
          if (job.id !== entry.name || !['running', 'success', 'partial', 'error'].includes(job.status)) continue
          const total = input.targets.length
          const count = (value: number) => Number.isSafeInteger(value) ? Math.max(0, Math.min(total, value)) : 0
          const activity = job.status === 'running' ? undefined : cleanActivity(job.activity, total)
          known.set(job.id, { id: job.id, status: job.status, createdAt: Number.isFinite(Date.parse(job.createdAt)) ? new Date(job.createdAt).toISOString() : new Date().toISOString(),
            updatedAt: Number.isFinite(Date.parse(job.updatedAt)) ? new Date(job.updatedAt).toISOString() : new Date().toISOString(),
            minSid: input.minSid, maxSid: input.maxSid, concurrency: input.concurrency!, total, completed: count(job.completed), succeeded: count(job.succeeded), failed: count(job.failed),
            csvReady: job.csvReady === true && job.status !== 'running',
            ...(Number.isSafeInteger(job.unfinished) && job.unfinished! >= 0
              && job.completed + job.unfinished! === total && job.succeeded + job.failed === job.completed
              ? { unfinished: job.unfinished } : {}),
            ...(activity ? { activity: { ...activity, retryPending: 0 } } : {}),
            ...(integerIn(job.loginFailedTargets, count(job.failed)) ? { loginFailedTargets: job.loginFailedTargets } : {}),
            ...(LATEST_POWER_ERRORS.has(job.error ?? '') ? { error: job.error } : {}) })
          snapshots.set(job.id, input)
          if (job.status === 'running') await finalize(job.id, 'interrupted')
        } catch { /* Ignore malformed/untrusted artifacts, never expose their text. */ }
      }
    })()
    await initialized
  }
  async function getJob(id: string): Promise<LatestPowerJob | null> {
    await initialize()
    let job = known.get(id)
    if (!job) return null
    try { await directory(id) } catch { return null }
    if (job.status !== 'running') {
      if (job.unfinished === undefined && (job.error === 'interrupted' || job.error === 'timeout' || job.error === 'worker_failed')) {
        // Older metadata counted filled CSV rows as completed. Derive real
        // progress from the worker artifact without rewriting historical files.
        const { completed, succeeded, failed, unfinished } = countsFrom(snapshots.get(id)!, await readResultMap(id))
        job = { ...job, completed, succeeded, failed, unfinished }
        known.set(id, job)
      }
      if (job.loginFailedTargets === undefined && job.failed > 0) {
        const loginFailedTargets = await legacyLoginCount(job, snapshots.get(id)!)
        if (loginFailedTargets !== undefined) {
          job = { ...job, loginFailedTargets }
          known.set(id, job)
        }
      }
      const stat = await fs.lstat(path.join(root, id, 'verified-results.json')).catch(() => null)
      return { ...job, csvReady: job.csvReady && !!stat?.isFile() && !stat.isSymbolicLink() && stat.size <= MAX_BYTES }
    }
    const [progress, activity] = await Promise.all([
      read(id, 'progress.json', 16 * 1024).catch(() => null) as Promise<{ completed?: number; succeeded?: number; failed?: number } | null>,
      readActivity(id, job.total),
    ])
    if (progress && integerIn(progress.completed, job.total) && integerIn(progress.succeeded, job.total)
      && integerIn(progress.failed, job.total) && progress.succeeded + progress.failed === progress.completed) {
      job = { ...job, completed: progress.completed, succeeded: progress.succeeded, failed: progress.failed }
    }
    // The two small snapshots can come from adjacent checkpoints.
    return { ...job, ...(activity ? { activity: { ...activity, retryPending: Math.min(activity.retryPending, job.total - job.completed) } } : {}) }
  }
  return {
    getJob,
    async listJobs() {
      await initialize()
      const jobs = [...known.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20)
      const visible: LatestPowerJob[] = []
      // Avoid loading multiple historical result artifacts into memory at once.
      for (const job of jobs) {
        const current = await getJob(job.id)
        if (current) visible.push(current)
      }
      return visible
    },
    async start(value: Input): Promise<LatestPowerJob> {
      if (closed) throw new Error('采集器已关闭')
      if (starting || active) throw new Error('已有最新战力任务正在执行')
      starting = true
      try {
        await initialize()
        if (closed) throw new Error('采集器已关闭')
        const input = cleanInput(value)
        const id = randomUUID(), now = new Date().toISOString()
        await fs.mkdir(path.join(root, id), { mode: 0o700 })
        const job: LatestPowerJob = { id, status: 'running', createdAt: now, updatedAt: now, minSid: input.minSid, maxSid: input.maxSid,
          concurrency: input.concurrency!, total: input.targets.length, completed: 0, succeeded: 0, failed: 0, csvReady: false }
        snapshots.set(id, input); known.set(id, job)
        try {
          await write(id, 'input.json', JSON.stringify(input))
          await write(id, 'job.json', JSON.stringify(job))
        } catch {
          // Nothing has been spawned: do not strand a phantom running job or
          // block the UI after an initial disk/permission failure.
          known.delete(id); snapshots.delete(id)
          throw new Error('无法保存战力任务，请检查运行数据目录')
        }
        if (closed) { await finalize(id, 'interrupted'); return { ...known.get(id)! } }
        let child: ChildProcess
        try {
          child = runner(options.pythonCommand ?? (process.platform === 'win32' ? 'python' : 'python3'),
            [options.scriptPath ?? path.join(options.runtimeRoot, 'scripts', 'collect_latest_power_admin.py'), '--job-dir', path.join(root, id), '--runtime-root', path.resolve(options.runtimeRoot)],
            { cwd: path.resolve(options.runtimeRoot), env: { ...process.env, XDDQ_RUNTIME_ROOT: path.resolve(options.runtimeRoot), XDDQ_LOCAL_RUNTIME_ROOT: path.resolve(options.runtimeRoot),
              XDDQ_ACCOUNT_TASK_LEASES: '{}' }, windowsHide: true, stdio: 'ignore', shell: false })
        } catch {
          await finalize(id, 'worker_failed')
          return { ...known.get(id)! }
        }
        let resolveDone!: () => void
        const done = new Promise<void>(resolve => { resolveDone = resolve })
        let finishing = false, failureReason = ''
        const finish = async (reason: string) => {
          if (finishing) return done
          finishing = true
          const run = active
          if (run?.id === id) { clearTimeout(run.timer); if (run.hard) clearTimeout(run.hard) }
          try { await finalize(id, failureReason || reason) }
          catch { known.set(id, { ...job, status: 'error', error: 'worker_failed', updatedAt: new Date().toISOString() }) }
          finally { if (active?.id === id) active = null; resolveDone() }
        }
        const timer = setTimeout(() => {
          failureReason = 'timeout'; child.kill('SIGTERM')
          if (active?.id === id) active.hard = setTimeout(() => { child.kill('SIGKILL') }, 3000)
        }, options.timeoutMs ?? 25 * 60_000)
        timer.unref?.()
        active = { id, child, timer, done, finish }
        child.once('error', () => { void finish('worker_failed') })
        child.once('close', code => { void finish(code === 0 ? '' : 'worker_failed') })
        return { ...job }
      } finally { starting = false }
    },
    async readCsv(id: string) {
      const job = await getJob(id)
      if (!job?.csvReady || job.status === 'running') throw new Error('结果尚未准备好')
      // Re-render the verified, complete rows, rather than trusting a mutable worker CSV.
      const input = snapshots.get(id)!
      const results = await read(id, 'verified-results.json') as LatestPowerResult[]
      if (!Array.isArray(results) || results.length !== input.targets.length || results.some((row, i) => {
        const target = input.targets[i]
        if (!row || row.unionId !== target.unionId || row.unionName !== target.unionName || row.serverId !== target.serverId
          || typeof row.collectedAt !== 'string' || row.collectedAt.length > 40 || !/^\d{4}-\d{2}-\d{2}T/.test(row.collectedAt) || !Number.isFinite(Date.parse(row.collectedAt))) return true
        return row.ok === true ? typeof row.power !== 'string' || !/^\d{1,128}$/.test(row.power) || row.error !== '' || !['official_rank', 'member_detail_sum'].includes(row.method)
          : row.ok !== false || row.power !== null || row.method !== '' || !LATEST_POWER_ERRORS.has(row.error)
      })) throw new Error('结果不完整或校验失败')
      return { buffer: Buffer.from(latestPowerCsv(results), 'utf8'), filename: `最新战力_${job.minSid}-${job.maxSid}_${id}.csv` }
    },
    async close() {
      closed = true
      const run = active
      if (run) {
        run.child.kill('SIGTERM')
        const hard = setTimeout(() => run.child.kill('SIGKILL'), 3000)
        try { await run.done } finally { clearTimeout(hard) }
      }
    },
  }
}
