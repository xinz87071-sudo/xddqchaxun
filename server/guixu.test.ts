import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGuixuService, type GuixuJob, type GuixuServiceOptions } from './guixu.ts'

const tempRoots: string[] = []
const NOW = new Date('2026-10-07T12:34:56.000Z')

class FakeChild extends EventEmitter {
  killedWith: NodeJS.Signals | undefined

  kill(signal?: NodeJS.Signals) {
    this.killedWith = signal
    return true
  }

  finish(code: number | null = 0, signal: NodeJS.Signals | null = null) {
    this.emit('close', code, signal)
  }

  spawnError(message = 'private spawn fixture') {
    this.emit('error', new Error(message))
  }
}

async function fixtureRoots() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'xddq-guixu-'))
  tempRoots.push(root)
  const runtimeRoot = path.join(root, 'runtime')
  const outputsRoot = path.join(root, 'outputs')
  await mkdir(runtimeRoot, { recursive: true })
  return { root, runtimeRoot, outputsRoot }
}

function makeService(options: Partial<GuixuServiceOptions> & Pick<GuixuServiceOptions, 'runtimeRoot' | 'outputsRoot'>) {
  return createGuixuService({ clock: () => new Date(NOW), ...options })
}

function fullManifest(id: string, source: 'pool' | 'mumu', overrides: Record<string, unknown> = {}) {
  return {
    id,
    type: 'guixu-collection',
    source,
    ...(source === 'pool' ? { accountId: 'pool-account-private' } : {}),
    status: 'success',
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    message: '16 个妖盟采集完成',
    stage: 'done',
    progress: { current: 16, total: 16, percent: 100 },
    groupId: 'group-88',
    allianceCount: 16,
    collectedAllianceCount: 16,
    memberCount: 320,
    optionalFailedCount: 0,
    workbookReady: true,
    allianceSummaries: Array.from({ length: 16 }, (_, index) => ({
      rank: index + 1,
      unionId: `union-${index + 1}`,
      name: `妖盟${index + 1}`,
      memberCount: 20,
      totalPower: String(123456 + index),
    })),
    ...overrides,
  }
}

async function jobDirectory(outputsRoot: string, id: string) {
  const directory = path.join(outputsRoot, 'guixu_jobs', id)
  await mkdir(directory, { recursive: true })
  return directory
}

async function writeJobFixture(
  outputsRoot: string,
  id: string,
  source: 'pool' | 'mumu',
  manifest = fullManifest(id, source),
  includeWorkbook = true,
) {
  const directory = await jobDirectory(outputsRoot, id)
  await writeFile(path.join(directory, 'job.json'), JSON.stringify(manifest), 'utf8')
  if (includeWorkbook) await writeFile(path.join(directory, 'result.xlsx'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02, 0x03]))
  return directory
}

async function waitForJob(service: ReturnType<typeof createGuixuService>, id: string, status: string): Promise<GuixuJob> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const job = await service.getJob(id)
    if (job?.status === status) return job
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`job did not reach ${status}`)
}

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('归墟 collection job service', () => {
  it('retries a bounded transient Windows job-manifest rename denial', async () => {
    if (process.platform !== 'win32') return
    const roots = await fixtureRoots()
    const child = new FakeChild()
    const originalRename = fs.rename.bind(fs)
    let deniedRenames = 0
    const renameSpy = vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (String(destination).endsWith(`${path.sep}job.json`) && deniedRenames < 2) {
        deniedRenames += 1
        throw Object.assign(new Error('fixture-only transient file sharing denial'), { code: 'EACCES' })
      }
      return originalRename(source, destination)
    })
    const service = makeService({ ...roots, runner: () => child as unknown as ChildProcess })
    try {
      const queued = await service.startCollection({ source: 'mumu' })
      expect(deniedRenames).toBe(2)
      child.finish(0)
      await waitForJob(service, queued.id, 'error')
    } finally {
      renameSpy.mockRestore()
      await service.close()
    }
  })

  it('reserves busy before asynchronous setup and launches with bounded, explicit arguments', async () => {
    const roots = await fixtureRoots()
    const child = new FakeChild()
    let runnerArgs: string[] = []
    let runnerOptions: { cwd?: string; env?: NodeJS.ProcessEnv; stdio?: unknown } | undefined
    const service = makeService({
      ...roots,
      pythonCommand: 'python-test',
      scriptPath: path.join(roots.runtimeRoot, 'scripts', 'collect_guixu_admin.py'),
      runner: (_command, args, options) => {
        runnerArgs = args
        runnerOptions = options
        return child as unknown as ChildProcess
      },
    })

    const first = service.startCollection({ source: 'pool', accountId: 'account-17' })
    await expect(service.startCollection({ source: 'pool', accountId: 'account-17' })).rejects.toThrow('该账号已有归墟采集任务')
    const queued = await first

    expect(service.isBusy()).toBe(true)
    expect(queued).toMatchObject({
      type: 'guixu-collection', source: 'pool', status: 'running', stage: 'queued', workbookReady: false,
    })
    expect(JSON.stringify(queued)).not.toContain('account-17')
    expect(runnerArgs).toEqual([
      path.join(roots.runtimeRoot, 'scripts', 'collect_guixu_admin.py'),
      '--job-id', queued.id,
      '--source', 'pool',
      '--account-id', 'account-17',
    ])
    expect(runnerOptions?.cwd).toBe(roots.runtimeRoot)
    expect(runnerOptions?.env?.XDDQ_RUNTIME_ROOT).toBe(roots.runtimeRoot)
    expect(runnerOptions?.env?.XDDQ_OUTPUTS_ROOT).toBe(roots.outputsRoot)
    expect(runnerOptions?.stdio).toBe('ignore')

    await writeFile(path.join(roots.outputsRoot, 'guixu_jobs', queued.id, 'job.json'), JSON.stringify(fullManifest(queued.id, 'pool', {
      status: 'queued',
      stage: 'queued',
      progress: { current: 0, total: 16, percent: 0 },
      allianceCount: 0,
      collectedAllianceCount: 0,
      memberCount: 0,
    })))
    expect((await service.getJob(queued.id))?.status).toBe('running')

    await service.close()
    expect(service.isBusy()).toBe(false)
    expect((await service.getJob(queued.id))?.status).toBe('error')
  })

  it('runs different accounts concurrently and releases only the finished reservation', async () => {
    const roots = await fixtureRoots()
    const children = new Map<string, FakeChild>()
    const service = makeService({ ...roots, runner: (_command, args) => {
      const child = new FakeChild()
      children.set(args[args.indexOf('--job-id') + 1], child)
      return child as unknown as ChildProcess
    } })
    try {
      const [first, second] = await Promise.all([
        service.startCollection({ source: 'pool', accountId: 'account-a' }),
        service.startCollection({ source: 'pool', accountId: 'account-b' }),
      ])
      expect(first.id).not.toBe(second.id)
      expect(children.size).toBe(2)
      children.get(first.id)!.finish(1)
      await waitForJob(service, first.id, 'error')
      expect(service.isBusy()).toBe(true)
      await expect(service.startCollection({ source: 'pool', accountId: 'account-b' })).rejects.toThrow('该账号')
      await service.startCollection({ source: 'pool', accountId: 'account-a' })
    } finally { await service.close() }
    expect(service.isBusy()).toBe(false)
  })

  it('accepts a successful 16-alliance manifest and returns only the controlled workbook', async () => {
    const roots = await fixtureRoots()
    const child = new FakeChild()
    const service = makeService({ ...roots, runner: () => child as unknown as ChildProcess })
    const queued = await service.startCollection({ source: 'mumu' })
    const fixture = fullManifest(queued.id, 'mumu', {
      message: '全部完成\u0001 password=private-value D:\\runtime\\outputs\\secret.xlsx',
      allianceSummaries: [
        { rank: 1, unionId: 'union-large', name: '大数妖盟', memberCount: 20, totalPower: '9007199254740993123456789012345' },
        ...Array.from({ length: 15 }, (_, index) => ({
          rank: index + 2, unionId: `union-${index + 2}`, name: `妖盟${index + 2}`, memberCount: 20, totalPower: '123456',
        })),
      ],
      accountId: 'must-not-be-public',
      accessToken: 'hidden-token',
      outputPath: 'D:\\runtime\\outputs\\unguarded.xlsx',
      loginMaterialPath: 'D:\\runtime\\secrets\\login_materials\\account.json',
    })
    await writeJobFixture(roots.outputsRoot, queued.id, 'mumu', fixture)
    child.finish(0)

    const done = await waitForJob(service, queued.id, 'success')
    expect(done.workbookReady).toBe(true)
    expect(done.allianceCount).toBe(16)
    expect(done.collectedAllianceCount).toBe(16)
    expect(done.allianceSummaries[0]?.totalPower).toBe('9007199254740993123456789012345')
    const serialized = JSON.stringify(done)
    expect(serialized).not.toContain('must-not-be-public')
    expect(serialized).not.toContain('hidden-token')
    expect(serialized).not.toContain('unguarded.xlsx')
    expect(serialized).not.toContain('login_materials')
    expect(serialized).not.toContain('private-value')
    expect(done.message).toContain('[敏感字段已隐藏]')

    const workbook = await service.readWorkbook(queued.id)
    expect(workbook.filename).toMatch(/^归墟16妖盟-group-88-20261007T123456Z\.xlsx$/)
    expect(workbook.buffer.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    const workbookPath = path.join(roots.outputsRoot, 'guixu_jobs', queued.id, 'result.xlsx')
    expect(workbook.buffer).toEqual(await readFile(workbookPath))
    await writeFile(workbookPath, Buffer.from('not-an-xlsx'))
    await expect(service.readWorkbook(queued.id)).rejects.toThrow('不可下载')
    await unlink(path.join(roots.outputsRoot, 'guixu_jobs', queued.id, 'job.json'))
    await expect(service.readWorkbook(queued.id)).rejects.toThrow('不可下载')
    await service.close()
  })

  it('never downloads partial output or a nominal success lacking 16 collected alliances and a workbook', async () => {
    const roots = await fixtureRoots()
    const child = new FakeChild()
    const service = makeService({ ...roots, runner: () => child as unknown as ChildProcess })
    const queued = await service.startCollection({ source: 'pool', accountId: 'private-account' })
    const partial = fullManifest(queued.id, 'pool', {
      status: 'partial',
      stage: 'members',
      progress: { current: 8, total: 16, percent: 50 },
      allianceCount: 16,
      collectedAllianceCount: 8,
      message: '部分完成',
    })
    await writeJobFixture(roots.outputsRoot, queued.id, 'pool', partial)
    child.finish(0)
    const result = await waitForJob(service, queued.id, 'partial')
    expect(result.workbookReady).toBe(false)
    await expect(service.readWorkbook(queued.id)).rejects.toThrow('不可下载')
    await service.close()

    const secondRoots = await fixtureRoots()
    const secondChild = new FakeChild()
    const secondService = makeService({ ...secondRoots, runner: () => secondChild as unknown as ChildProcess })
    const second = await secondService.startCollection({ source: 'mumu' })
    const incompleteSuccess = fullManifest(second.id, 'mumu', { collectedAllianceCount: 15 })
    await writeJobFixture(secondRoots.outputsRoot, second.id, 'mumu', incompleteSuccess)
    secondChild.finish(0)
    expect((await waitForJob(secondService, second.id, 'error')).workbookReady).toBe(false)
    await expect(secondService.readWorkbook(second.id)).rejects.toThrow('不可下载')
    await secondService.close()

    const thirdRoots = await fixtureRoots()
    const thirdChild = new FakeChild()
    const thirdService = makeService({ ...thirdRoots, runner: () => thirdChild as unknown as ChildProcess })
    const third = await thirdService.startCollection({ source: 'mumu' })
    const falseReady = fullManifest(third.id, 'mumu', { workbookReady: false })
    await writeJobFixture(thirdRoots.outputsRoot, third.id, 'mumu', falseReady)
    thirdChild.finish(0)
    expect((await waitForJob(thirdService, third.id, 'error')).workbookReady).toBe(false)
    await expect(thirdService.readWorkbook(third.id)).rejects.toThrow('不可下载')
    await thirdService.close()
  })

  it('treats process failures and a child that exits without a worker manifest as errors', async () => {
    const roots = await fixtureRoots()
    const child = new FakeChild()
    const service = makeService({ ...roots, runner: () => child as unknown as ChildProcess })
    const queued = await service.startCollection({ source: 'mumu' })
    child.finish(0)
    expect((await waitForJob(service, queued.id, 'error')).message).toContain('没有完成采集')
    await expect(service.readWorkbook(queued.id)).rejects.toThrow('不可下载')

    const secondRoots = await fixtureRoots()
    const secondChild = new FakeChild()
    const secondService = makeService({ ...secondRoots, runner: () => secondChild as unknown as ChildProcess })
    const second = await secondService.startCollection({ source: 'mumu' })
    await writeJobFixture(secondRoots.outputsRoot, second.id, 'mumu', fullManifest(second.id, 'mumu'))
    secondChild.finish(9)
    expect((await waitForJob(secondService, second.id, 'error')).workbookReady).toBe(false)
    await expect(secondService.readWorkbook(second.id)).rejects.toThrow('不可下载')
    await service.close()
    await secondService.close()
  })

  it('redacts sensitive message content and ignores private or unknown manifest fields', async () => {
    const roots = await fixtureRoots()
    const child = new FakeChild()
    const service = makeService({ ...roots, runner: () => child as unknown as ChildProcess })
    const queued = await service.startCollection({ source: 'pool', accountId: 'known-account' })
    const message = 'password=very-secret token:secret-token D:\\runtime\\secrets\\login_materials\\login.json \u0002'
    await writeJobFixture(roots.outputsRoot, queued.id, 'pool', fullManifest(queued.id, 'pool', {
      status: 'running',
      stage: 'members',
      message,
      password: 'very-secret',
      loginMaterialPath: 'D:\\runtime\\secrets\\login.json',
      accountId: 'another-private-account',
    }))

    const publicJob = await service.getJob(queued.id)
    const serialized = JSON.stringify(publicJob)
    expect(serialized).not.toContain('very-secret')
    expect(serialized).not.toContain('secret-token')
    expect(serialized).not.toContain('login_materials')
    expect(serialized).not.toContain('another-private-account')
    expect(serialized).not.toContain('loginMaterialPath')
    expect(publicJob?.message).toContain('[敏感字段已隐藏]')
    expect(publicJob?.message).not.toMatch(/\p{Cc}/u)

    child.finish(1)
    await waitForJob(service, queued.id, 'error')
    await service.close()
  })

  it('keeps exact decimal total power strings and drops negative, fractional, exponent, and unsafe-number forms', async () => {
    const roots = await fixtureRoots()
    const child = new FakeChild()
    const service = makeService({ ...roots, runner: () => child as unknown as ChildProcess })
    const queued = await service.startCollection({ source: 'mumu' })
    await writeJobFixture(roots.outputsRoot, queued.id, 'mumu', fullManifest(queued.id, 'mumu', {
      status: 'running',
      stage: 'members',
      allianceSummaries: [
        { rank: 1, unionId: 'exact', name: '精确大数', memberCount: 1, totalPower: '90071992547409931234567890' },
        { rank: 2, unionId: 'negative', name: '负数', memberCount: 1, totalPower: '-2' },
        { rank: 3, unionId: 'fraction', name: '小数', memberCount: 1, totalPower: '12.5' },
        { rank: 4, unionId: 'exponent', name: '指数', memberCount: 1, totalPower: '1e12' },
        { rank: 5, unionId: 'unsafe', name: '不安全数', memberCount: 1, totalPower: Number.MAX_SAFE_INTEGER + 1 },
        { rank: 6, unionId: 'safe-number', name: '安全数值', memberCount: 1, totalPower: 123456 },
      ],
    }), false)

    const job = await service.getJob(queued.id)
    expect(job?.status).toBe('running')
    expect(job?.allianceSummaries).toEqual([
      { rank: 1, unionId: 'exact', name: '精确大数', memberCount: 1, totalPower: '90071992547409931234567890' },
      { rank: 6, unionId: 'safe-number', name: '安全数值', memberCount: 1, totalPower: '123456' },
    ])
    child.finish(1)
    await waitForJob(service, queued.id, 'error')
    await service.close()
  })

  it('marks queued/running manifests from a previous service instance stale instead of treating them as success', async () => {
    const roots = await fixtureRoots()
    const id = '3fc4e8ce-82e5-4269-a598-3b46a5a921ad'
    await writeJobFixture(roots.outputsRoot, id, 'pool', fullManifest(id, 'pool', {
      status: 'running',
      stage: 'export',
      accountId: 'private-account',
    }))
    const service = makeService(roots)

    const job = await service.getJob(id)
    expect(job?.status).toBe('error')
    expect(job?.message).toContain('服务重启后')
    expect(job?.workbookReady).toBe(false)
    await expect(service.readWorkbook(id)).rejects.toThrow('不可下载')
    await service.close()
  })

  it('rejects invalid/unknown ids and blocks a job-directory symlink escape', async () => {
    const roots = await fixtureRoots()
    const service = makeService(roots)
    const unknownId = '3fc4e8ce-82e5-4269-a598-3b46a5a921ae'
    expect(await service.getJob('../../outside')).toBeNull()
    expect(await service.getJob(unknownId)).toBeNull()
    await expect(service.readWorkbook('../../outside')).rejects.toThrow('不可下载')
    await expect(service.readWorkbook(unknownId)).rejects.toThrow('不可下载')

    const id = 'a171ff58-0f6c-4516-a85e-03495459a807'
    const outside = path.join(roots.root, 'outside')
    await mkdir(outside, { recursive: true })
    await writeFile(path.join(outside, 'job.json'), JSON.stringify(fullManifest(id, 'mumu')))
    await writeFile(path.join(outside, 'result.xlsx'), Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    const jobRoot = path.join(roots.outputsRoot, 'guixu_jobs')
    await mkdir(jobRoot, { recursive: true })
    await symlink(outside, path.join(jobRoot, id), 'junction')

    expect(await service.getJob(id)).toBeNull()
    await expect(service.readWorkbook(id)).rejects.toThrow('不可下载')
    expect((await service.listJobs()).some(job => job.id === id)).toBe(false)
    await service.close()
  })

  it('rejects a symlinked result workbook and enforces the execution timeout', async () => {
    const roots = await fixtureRoots()
    const child = new FakeChild()
    const service = makeService({ ...roots, runner: () => child as unknown as ChildProcess })
    const queued = await service.startCollection({ source: 'mumu' })
    const directory = await jobDirectory(roots.outputsRoot, queued.id)
    await writeFile(path.join(directory, 'job.json'), JSON.stringify(fullManifest(queued.id, 'mumu')))
    const externalWorkbook = path.join(roots.root, 'external.xlsx')
    await writeFile(externalWorkbook, Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    let workbookSymlinkCreated = false
    try {
      await symlink(externalWorkbook, path.join(directory, 'result.xlsx'), 'file')
      workbookSymlinkCreated = true
    } catch (error) {
      // Windows may permit directory junctions but restrict file symlinks when
      // Developer Mode/admin privileges are disabled. The directory-escape
      // test above still verifies the unprivileged junction boundary.
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EPERM')) throw error
      await writeFile(path.join(directory, 'result.xlsx'), Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    }
    child.finish(0)
    if (workbookSymlinkCreated) {
      expect((await waitForJob(service, queued.id, 'error')).workbookReady).toBe(false)
      await expect(service.readWorkbook(queued.id)).rejects.toThrow('不可下载')
    } else {
      expect((await waitForJob(service, queued.id, 'success')).workbookReady).toBe(true)
    }
    await service.close()

    const timeoutRoots = await fixtureRoots()
    class TerminatingChild extends FakeChild {
      kill(signal?: NodeJS.Signals) {
        super.kill(signal)
        setTimeout(() => this.finish(null, signal || 'SIGTERM'), 0)
        return true
      }
    }
    const timeoutChild = new TerminatingChild()
    const timeoutService = makeService({
      ...timeoutRoots,
      timeoutMs: 5,
      runner: () => timeoutChild as unknown as ChildProcess,
    })
    const timeoutJob = await timeoutService.startCollection({ source: 'mumu' })
    const failed = await waitForJob(timeoutService, timeoutJob.id, 'error')
    expect(failed.message).toContain('超时')
    expect(timeoutService.isBusy()).toBe(false)
    expect(timeoutChild.killedWith).toBe('SIGTERM')
    await timeoutService.close()
  })

  it('clears busy on spawn errors and does not persist the raw exception', async () => {
    const roots = await fixtureRoots()
    const child = new FakeChild()
    const service = makeService({ ...roots, runner: () => child as unknown as ChildProcess })
    const job = await service.startCollection({ source: 'mumu' })
    child.spawnError('password=raw-secret D:\\runtime\\secrets\\private.json')
    const failed = await waitForJob(service, job.id, 'error')
    expect(service.isBusy()).toBe(false)
    expect(failed.message).toBe('归墟采集进程未正常完成')
    const manifest = await readFile(path.join(roots.outputsRoot, 'guixu_jobs', job.id, 'job.json'), 'utf8')
    expect(manifest).not.toContain('raw-secret')
    expect(manifest).not.toContain('private.json')
    await service.close()
  })
})
