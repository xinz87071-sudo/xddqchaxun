import { execFile, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export type FullPoolKind = 'union' | 'member'
type Job = Record<string, unknown>
export function initialFullPoolJob(kind: FullPoolKind, id: string, mode: string, configuredConcurrency?: number): Job {
  return { id, type: `full-${kind}-update`, mode, status: 'running',
    configuredConcurrency, createdAt: new Date().toISOString(), finishedAt: null, message: '正在启动采集任务',
    ...(kind === 'member' ? { phase: 'sessions', unionTotal: 0, unionCompleted: 0, unionSuccess: 0,
      unionFailed: 0, memberTotal: 0, memberCompleted: 0, attributeSuccess: 0, attributeFailed: 0 }
      : { total: 0, completed: 0, success: 0, unavailable: 0, failed: 0, stale: 0 }) }
}
interface Run {
  id: string
  kind: FullPoolKind
  child: ChildProcess
  initial: Job
  onClosed: () => void
  stopping: boolean
  closed: boolean
  forced: boolean
  code: number | null
  timer?: ReturnType<typeof setTimeout>
  termination?: Promise<void>
  finalizing?: Promise<void>
  controlError?: string
}

/** Kill only the process tree created for this job, never processes by name. */
export async function terminateCollectionTree(child: ChildProcess) {
  if (!child.pid) throw new Error('collection_process_unavailable')
  if (process.platform === 'win32') {
    await new Promise<void>((resolve, reject) => execFile('taskkill.exe',
      ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, error => error ? reject(new Error('collection_termination_failed')) : resolve()))
  } else {
    // Full collectors are launched detached, with flock --no-fork. Their PID is
    // also the private process-group ID; nested TDC processes stay in the group.
    try { process.kill(-child.pid, 'SIGKILL') } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw new Error('collection_termination_failed')
    }
  }
}

/** In-memory ownership of current child handles, not a durable job queue. */
export class CollectionJobControl {
  private readonly runs = new Map<string, Run>()
  private readonly directory: string
  private readonly options: {
    graceMs?: number
    terminate?: (child: ChildProcess) => Promise<void>
  }
  constructor(directory: string, options: CollectionJobControl['options'] = {}) {
    this.directory = directory
    this.options = options
  }

  stopFile(id: string) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('invalid_collection_job_id')
    return path.join(this.directory, `${id}.stop`)
  }

  track(kind: FullPoolKind, child: ChildProcess, initial: Job, onClosed: () => void) {
    const id = String(initial.id)
    this.stopFile(id)
    if (this.runs.has(id)) throw new Error('collection_job_already_tracked')
    const run: Run = { id, kind, child, initial, onClosed, stopping: false, closed: false, forced: false, code: null }
    this.runs.set(id, run)
    child.once('error', () => { run.controlError = '采集子进程未能正常启动或运行' })
    child.once('close', code => {
      run.closed = true
      run.code = code
      if (run.timer) clearTimeout(run.timer)
      void this.finalize(run).catch(() => { run.controlError = '采集进程已退出，但停止结果保存失败，请重试读取或停止' })
    })
  }

  active() {
    return [...this.runs.values()].map(run => ({ jobId: run.id, kind: run.kind,
      concurrency: run.initial.configuredConcurrency, mode: run.initial.mode, status: run.stopping ? 'stopping' as const : 'running' as const }))
  }

  async close() {
    await Promise.all([...this.runs.values()].map(async run => {
      try { await this.stop(run.kind, run.id) } catch { run.stopping = true; if (!run.closed) this.force(run) }
    }))
    const deadline = Date.now() + (this.options.graceMs ?? 8_000) + 4_000
    while (this.runs.size) {
      if (Date.now() > deadline) throw new Error('collection_shutdown_unconfirmed')
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }

  project(kind: FullPoolKind, id: string, stored: Job | null): Job | null {
    const run = this.runs.get(id)
    const valid = stored?.id === id && stored.type === `full-${kind}-update` ? stored : null
    if (!run || run.kind !== kind) return valid
    return { ...run.initial, ...valid, status: run.stopping ? 'stopping' : 'running',
      ...(run.stopping ? { message: run.controlError || '正在停止：不再分配新任务，等待采集进程退出；已入库数据保留', stopRequested: true } : {}),
      ...(run.closed && run.controlError ? { message: run.controlError } : {}) }
  }

  async stop(kind: FullPoolKind, id: string): Promise<'stopping' | 'stopped' | 'not_owned'> {
    this.stopFile(id)
    const run = this.runs.get(id)
    if (!run || run.kind !== kind) return 'not_owned'
    if (run.closed) {
      await this.finalize(run)
      return run.stopping ? 'stopped' : 'not_owned'
    }
    if (run.stopping) {
      if (run.controlError) this.force(run)
      return 'stopping'
    }
    run.stopping = true
    try {
      await fs.mkdir(this.directory, { recursive: true })
      await fs.writeFile(this.stopFile(id), 'stop\n', { mode: 0o600 })
    } catch {
      run.stopping = false
      throw new Error('collection_stop_storage_failed')
    }
    if (!run.closed) {
      run.timer = setTimeout(() => {
        if (run.closed) return
        this.force(run)
      }, this.options.graceMs ?? 8_000)
      run.timer.unref?.()
    }
    return 'stopping'
  }

  private force(run: Run) {
    run.forced = true
    run.controlError = undefined
    run.termination = Promise.resolve().then(() => (this.options.terminate ?? terminateCollectionTree)(run.child))
      .catch(() => { run.controlError = '自动终止尚未确认，任务仍被占用；请重试停止或检查服务状态' })
  }

  private async read(run: Run): Promise<Job> {
    try {
      const file = path.join(this.directory, `${run.id}.json`)
      if ((await fs.stat(file)).size > 4 * 1024 * 1024) return run.initial
      const value: unknown = JSON.parse(await fs.readFile(file, 'utf8'))
      if (value && typeof value === 'object' && !Array.isArray(value)
        && (value as Job).id === run.id && (value as Job).type === run.initial.type) return value as Job
    } catch { /* a pre-start or partially unavailable job uses its safe seed */ }
    return run.initial
  }

  private finalize(run: Run): Promise<void> {
    if (run.finalizing) return run.finalizing
    run.finalizing = (async () => {
      await run.termination
      const current = { ...run.initial, ...await this.read(run) }
      const terminal = ['success', 'failed', 'stopped'].includes(String(current.status))
      const value = run.stopping ? { ...current, status: 'stopped', exitCode: run.code,
        ...(run.kind === 'member' ? { phase: 'stopped' } : {}), stopRequested: true, forced: run.forced,
        finishedAt: new Date().toISOString(), message: run.forced
          ? '已停止：采集进程已终止；已成功入库的数据保留，最后进度可能略有滞后'
          : '已停止：采集进程已退出；已成功入库的数据保留' }
        : terminal ? current : { ...current, status: 'failed',
          ...(run.kind === 'member' ? { phase: 'failed' } : {}), finishedAt: new Date().toISOString(),
          message: run.code === 75 ? '每日全量采集正在执行，本次任务未启动' : '采集进程已退出但没有完成结果，请检查分阶段登录诊断和任务日志' }
      await fs.mkdir(this.directory, { recursive: true })
      const target = path.join(this.directory, `${run.id}.json`)
      const temp = `${target}.${randomUUID()}.tmp`
      try {
        await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600 })
        for (let attempt = 0; ; attempt++) {
          try { await fs.rename(temp, target); break } catch (error) {
            if (attempt >= 5 || !['EACCES', 'EPERM', 'EBUSY'].includes((error as NodeJS.ErrnoException).code || '')) throw error
            await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)))
          }
        }
      } finally { await fs.rm(temp, { force: true }).catch(() => undefined) }
      await fs.rm(this.stopFile(run.id), { force: true }).catch(() => undefined)
      this.runs.delete(run.id)
      run.onClosed()
    })().finally(() => { run.finalizing = undefined })
    return run.finalizing
  }
}
