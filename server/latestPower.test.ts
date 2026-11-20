import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { mkdtemp, mkdir, writeFile, rm, readFile, symlink } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { createLatestPowerService, selectLatestPowerTargets } from './latestPower.ts'

const mountains = { minSid: 1, maxSid: 100, names: [] as string[] }
const rows = [
  { minSid: 1, maxSid: 16, alliances: [{ unionId: '3110010001', name: '甲' }, { unionId: '3110010001', name: '甲' }] },
  { minSid: 17, maxSid: 32, alliances: [{ unionId: '11040300001', name: '乙' }] },
]
const roots: string[] = []
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'latest-power-')); roots.push(root)
  const child = new EventEmitter() as ChildProcess
  child.kill = () => { queueMicrotask(() => child.emit('close', null, 'SIGTERM')); return true }
  let directory = ''
  const service = createLatestPowerService({ runtimeRoot: root, outputsRoot: path.join(root, 'outputs'),
    runner: (_command, args) => { directory = args[args.indexOf('--job-dir') + 1]; return child },
  })
  return { root, service, child, directory: () => directory }
}

describe('latest power range and job isolation', () => {
  it('uses region intersection, string identity and deduplication, including seven-digit server ids', () => {
    expect(selectLatestPowerTargets(rows, mountains, { minSid: 16, maxSid: 17 })).toEqual([
      { unionId: '3110010001', unionName: '甲', serverId: 311001 },
      { unionId: '11040300001', unionName: '乙', serverId: 1104030 },
    ])
    for (const input of [{ minSid: 0, maxSid: 17 }, { minSid: 30, maxSid: 1 }, { minSid: '1', maxSid: 17 }, { minSid: 1.1, maxSid: 17 }]) {
      expect(() => selectLatestPowerTargets(rows, mountains, input)).toThrow()
    }
  })
  it('writes a host-owned target snapshot before spawning and prevents duplicate starts', async () => {
    const f = await fixture()
    const input = { minSid: 16, maxSid: 17, targets: selectLatestPowerTargets(rows, mountains, { minSid: 16, maxSid: 17 }) }
    const [a, b] = await Promise.allSettled([f.service.start(input), f.service.start(input)])
    expect([a.status, b.status].sort()).toEqual(['fulfilled', 'rejected'])
    expect(JSON.parse(await readFile(path.join(f.directory(), 'input.json'), 'utf8'))).toEqual({ ...input, concurrency: 8 })
    await f.service.close()
  })
  it('reports bounded worker activity without counting pending retries as completed', async () => {
    const f = await fixture()
    const targets = selectLatestPowerTargets(rows, mountains, { minSid: 16, maxSid: 17 })
    const job = await f.service.start({ minSid: 16, maxSid: 17, targets })
    try {
      const updatedAt = new Date().toISOString()
      const activity = { stage: 'connecting', updatedAt, round: 2, roundTotal: 4, retryPending: 2,
        failures: { connect: 1, loginTimeout: 8, loginRejected: 0, other: 0 } }
      await writeFile(path.join(f.directory(), 'progress.json'), JSON.stringify({ completed: 0, succeeded: 0, failed: 0 }))
      const activityPath = path.join(f.directory(), 'activity.json')
      await writeFile(activityPath, JSON.stringify({ ...activity, account: 'private-path', failures: { ...activity.failures, raw: 'private-token' } }))
      const running = await f.service.getJob(job.id)
      expect(running).toMatchObject({ status: 'running', completed: 0, failed: 0 })
      expect(running?.activity).toEqual(activity)
      await writeFile(activityPath, JSON.stringify({ ...activity, retryPending: 3, stage: 'private-path' }))
      expect((await f.service.getJob(job.id))?.activity).toBeUndefined()
      await writeFile(activityPath, JSON.stringify({ ...activity, failures: { ...activity.failures, connect: -1 } }))
      expect((await f.service.getJob(job.id))?.activity).toBeUndefined()
      await writeFile(activityPath, JSON.stringify({ ...activity, padded: 'x'.repeat(4096) }))
      expect((await f.service.getJob(job.id))?.activity).toBeUndefined()
      await writeFile(activityPath, JSON.stringify(activity))
      await writeFile(path.join(f.directory(), 'results.json'), JSON.stringify(targets.map(target => ({
        ...target, power: null, ok: false, error: 'login_failed', collectedAt: updatedAt,
      }))))
      f.child.emit('close', 0)
      await expect.poll(async () => await f.service.getJob(job.id)).toMatchObject({
        status: 'error', csvReady: true, completed: 2, failed: 2, loginFailedTargets: 2,
        activity: { ...activity, retryPending: 0 },
      })
      const restored = createLatestPowerService({ runtimeRoot: f.root, outputsRoot: path.join(f.root, 'outputs') })
      expect(await restored.getJob(job.id)).toMatchObject({
        loginFailedTargets: 2, activity: { ...activity, retryPending: 0 },
      })
      await restored.close()
    } finally { await f.service.close() }
  })
  it('summarizes small legacy terminal job artifacts without rewriting their metadata', async () => {
    const f = await fixture()
    const targets = selectLatestPowerTargets(rows, mountains, { minSid: 16, maxSid: 17 })
    const job = await f.service.start({ minSid: 16, maxSid: 17, targets })
    const metadataPath = path.join(f.directory(), 'job.json')
    const resultsPath = path.join(f.directory(), 'results.json')
    const raw = JSON.stringify([{ ...targets[0], ok: false, error: 'login_failed' }, { ...targets[1], ok: false, error: 'query_failed' }])
    await writeFile(resultsPath, raw)
    f.child.emit('close', 0)
    await expect.poll(async () => (await f.service.getJob(job.id))?.status).toBe('error')
    await f.service.close()
    const saved = JSON.parse(await readFile(metadataPath, 'utf8'))
    delete saved.loginFailedTargets
    const legacy = JSON.stringify(saved)
    await writeFile(metadataPath, legacy)
    const restored = createLatestPowerService({ runtimeRoot: f.root, outputsRoot: path.join(f.root, 'outputs') })
    try {
      expect((await restored.listJobs())[0]).toMatchObject({ completed: 2, failed: 2, loginFailedTargets: 1 })
      expect(await readFile(metadataPath, 'utf8')).toBe(legacy)
      expect(await readFile(resultsPath, 'utf8')).toBe(raw)
    } finally { await restored.close() }
  })
  it('keeps legacy interrupted count recovery while omitting diagnostics from oversized old artifacts', async () => {
    const f = await fixture()
    const targets = selectLatestPowerTargets(rows, mountains, { minSid: 16, maxSid: 17 })
    const job = await f.service.start({ minSid: 16, maxSid: 17, targets })
    const metadataPath = path.join(f.directory(), 'job.json')
    await writeFile(path.join(f.directory(), 'results.json'), JSON.stringify([
      { ...targets[0], ok: false, error: 'login_failed', padded: 'x'.repeat(256 * 1024) },
    ]))
    f.child.emit('close', 1)
    await expect.poll(async () => (await f.service.getJob(job.id))?.status).toBe('error')
    await f.service.close()
    const saved = JSON.parse(await readFile(metadataPath, 'utf8'))
    delete saved.unfinished
    delete saved.loginFailedTargets
    await writeFile(metadataPath, JSON.stringify(saved))
    const restored = createLatestPowerService({ runtimeRoot: f.root, outputsRoot: path.join(f.root, 'outputs') })
    try {
      const recovered = await restored.getJob(job.id)
      expect(recovered).toMatchObject({ completed: 1, failed: 1, unfinished: 1 })
      expect(recovered?.loginFailedTargets).toBeUndefined()
    } finally { await restored.close() }
  })
  it('validates worker result identity and produces a CSV with every row, without leaking worker errors', async () => {
    const f = await fixture()
    const targets = selectLatestPowerTargets(rows, mountains, { minSid: 16, maxSid: 17 })
    const job = await f.service.start({ minSid: 16, maxSid: 17, targets })
    await writeFile(path.join(f.directory(), 'results.json'), JSON.stringify([
      { ...targets[0], power: '900719925474099312345', method: 'official_rank', ok: true, error: '', collectedAt: '2026-11-06T00:00:00Z' },
      { ...targets[1], power: null, method: '', ok: false, error: 'token=secret /srv/private.json', collectedAt: '2026-11-06T00:00:00Z' },
    ]))
    f.child.emit('close', 0)
    await expect.poll(async () => (await f.service.getJob(job.id))?.status).toBe('partial')
    const result = await f.service.readCsv(job.id)
    expect(result.buffer.toString('utf8')).toContain('900719925474099312345')
    expect(result.buffer.toString('utf8')).toContain('11040300001')
    expect(result.buffer.toString('utf8')).not.toContain('secret')
    expect((await f.service.getJob(job.id))?.failed).toBe(1)
    await f.service.close()
  })
  it('fills missing rows after process failure, restores completed jobs, and rejects path traversal', async () => {
    const f = await fixture()
    const job = await f.service.start({ minSid: 1, maxSid: 1, targets: selectLatestPowerTargets(rows, mountains, { minSid: 1, maxSid: 1 }) })
    f.child.emit('close', 1)
    await expect.poll(async () => (await f.service.getJob(job.id))?.status).toBe('error')
    expect((await f.service.readCsv(job.id)).buffer.toString()).not.toContain('worker_failed')
    expect((await f.service.getJob(job.id))?.error).toBe('worker_failed')
    await f.service.close()
    const restored = createLatestPowerService({ runtimeRoot: f.root, outputsRoot: path.join(f.root, 'outputs') })
    expect((await restored.listJobs())[0].id).toBe(job.id)
    expect(await restored.getJob('../secrets')).toBeNull()
    await restored.close()
  })
  it('rejects replaced job directories and never follows a result symlink', async () => {
    const f = await fixture()
    const job = await f.service.start({ minSid: 1, maxSid: 1, targets: selectLatestPowerTargets(rows, mountains, { minSid: 1, maxSid: 1 }) })
    const outside = path.join(f.root, 'outside'); await mkdir(outside)
    await writeFile(path.join(outside, 'private.json'), '[]')
    await symlink(process.platform === 'win32' ? outside : path.join(outside, 'private.json'), path.join(f.directory(), 'results.json'), process.platform === 'win32' ? 'junction' : 'file')
    f.child.emit('close', 0)
    await expect.poll(async () => (await f.service.getJob(job.id))?.status).toBe('error')
    await f.service.close()
  })
  it('prefers explicit server identity and deduplicates conflicting worker identities as failure', async () => {
    expect(selectLatestPowerTargets([{ minSid: 1, maxSid: 2, alliances: [{ unionId: '11040300001', name: 'explicit', serverId: 3120097 }] }], mountains, { minSid: 1, maxSid: 1 })[0].serverId).toBe(3120097)
    const f = await fixture()
    const targets = selectLatestPowerTargets(rows, mountains, { minSid: 1, maxSid: 1 })
    const job = await f.service.start({ minSid: 1, maxSid: 1, targets })
    const result = { ...targets[0], power: '99', ok: true, method: 'official_rank', error: '', collectedAt: '2026-11-06T00:00:00Z' }
    await writeFile(path.join(f.directory(), 'results.json'), JSON.stringify([result, result]))
    f.child.emit('close', 0)
    await expect.poll(async () => (await f.service.getJob(job.id))?.status).toBe('error')
    expect((await f.service.readCsv(job.id)).buffer.toString()).not.toContain('"99"')
    await f.service.close()
  })
  it('kills an overdue process, releases its slot, and preserves failure rows', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'latest-power-timeout-')); roots.push(root)
    let kills = 0
    const child = new EventEmitter() as ChildProcess
    child.kill = () => { kills++; queueMicrotask(() => child.emit('close', null, 'SIGTERM')); return true }
    const service = createLatestPowerService({ runtimeRoot: root, outputsRoot: path.join(root, 'outputs'), timeoutMs: 10, runner: () => child })
    const job = await service.start({ minSid: 1, maxSid: 1, targets: selectLatestPowerTargets(rows, mountains, { minSid: 1, maxSid: 1 }) })
    await expect.poll(async () => (await service.getJob(job.id))?.status).toBe('error')
    expect(kills).toBe(1)
    expect((await service.readCsv(job.id)).buffer.toString()).not.toContain('timeout')
    expect((await service.getJob(job.id))?.error).toBe('timeout')
    await service.close()
  })
  it('marks a previously running job interrupted on restart, without spawning or losing rows', async () => {
    const f = await fixture()
    const targets = selectLatestPowerTargets(rows, mountains, { minSid: 16, maxSid: 17 })
    const job = await f.service.start({ minSid: 16, maxSid: 17, targets })
    await f.service.close()
    await writeFile(path.join(f.directory(), 'job.json'), JSON.stringify(job))
    const restored = createLatestPowerService({ runtimeRoot: f.root, outputsRoot: path.join(f.root, 'outputs'), runner: () => { throw new Error('must not spawn') } })
    expect(await restored.getJob(job.id)).toMatchObject({
      completed: 0, succeeded: 0, failed: 0, unfinished: 2, error: 'interrupted', csvReady: true,
    })
    expect((await restored.readCsv(job.id)).buffer.toString().trim().split(/\r?\n/)).toHaveLength(3)
    expect((await restored.readCsv(job.id)).buffer.toString()).not.toContain('interrupted')
    await restored.close()
  })
  it('derives actual progress for a historical interrupt without rewriting its files', async () => {
    const f = await fixture()
    const targets = selectLatestPowerTargets(rows, mountains, { minSid: 16, maxSid: 17 })
    const job = await f.service.start({ minSid: 16, maxSid: 17, targets })
    await f.service.close()
    const metadata = path.join(f.directory(), 'job.json')
    const legacy = JSON.stringify({ ...job, status: 'error', completed: 2, failed: 2, csvReady: true, error: 'interrupted' })
    await writeFile(metadata, legacy)
    const restored = createLatestPowerService({ runtimeRoot: f.root, outputsRoot: path.join(f.root, 'outputs') })
    try {
      expect(await restored.getJob(job.id)).toMatchObject({ completed: 0, succeeded: 0, failed: 0, unfinished: 2, csvReady: true })
      expect(await readFile(metadata, 'utf8')).toBe(legacy)
    } finally { await restored.close() }
  })
  it('rejects tampered verified results instead of exporting arbitrary artifact fields', async () => {
    const f = await fixture()
    const targets = selectLatestPowerTargets(rows, mountains, { minSid: 1, maxSid: 1 })
    const job = await f.service.start({ minSid: 1, maxSid: 1, targets })
    f.child.emit('close', 1)
    await expect.poll(async () => (await f.service.getJob(job.id))?.status).toBe('error')
    const file = path.join(f.directory(), 'verified-results.json')
    const result = JSON.parse(await readFile(file, 'utf8'))
    result[0].unionName = 'token=fixture-secret'
    result[0].error = 'password=fixture-secret'
    await writeFile(file, JSON.stringify(result))
    await expect(f.service.readCsv(job.id)).rejects.toThrow()
    await f.service.close()
  })
  it('keeps pending retries out of completed progress and recovers their failure after interruption', async () => {
    const f = await fixture()
    const targets = selectLatestPowerTargets(rows, mountains, { minSid: 16, maxSid: 17 })
    const job = await f.service.start({ minSid: 16, maxSid: 17, targets })
    await writeFile(path.join(f.directory(), 'results.json'), JSON.stringify([
      { ...targets[0], power: '123', ok: true, method: 'official_rank', error: '', collectedAt: '2026-11-06T00:00:00Z' },
      { ...targets[1], power: null, ok: false, method: '', error: 'query_timeout', retryPending: true, collectedAt: '2026-11-06T00:00:00Z' },
    ]))
    await writeFile(path.join(f.directory(), 'progress.json'), JSON.stringify({ completed: 1, succeeded: 1, failed: 0 }))
    expect(await f.service.getJob(job.id)).toMatchObject({ status: 'running', completed: 1, succeeded: 1, failed: 0, csvReady: false })
    await f.service.close()
    // Simulate a restart finding the original running metadata and durable rows.
    await writeFile(path.join(f.directory(), 'job.json'), JSON.stringify(job))
    const restored = createLatestPowerService({ runtimeRoot: f.root, outputsRoot: path.join(f.root, 'outputs'), runner: () => { throw new Error('must not spawn') } })
    try {
      expect(await restored.getJob(job.id)).toMatchObject({
        status: 'partial', completed: 1, succeeded: 1, failed: 0, unfinished: 1, error: 'interrupted', csvReady: true,
      })
      const verified = JSON.parse(await readFile(path.join(f.directory(), 'verified-results.json'), 'utf8'))
      expect(verified).toHaveLength(2)
      expect(verified[0]).toMatchObject({ unionId: '3110010001', ok: true, power: '123' })
      expect(verified[1]).toMatchObject({ unionId: '11040300001', ok: false, power: null, error: 'query_timeout' })
      expect(verified.some((row: { retryPending?: boolean }) => row.retryPending)).toBe(false)
      const csv = (await restored.readCsv(job.id)).buffer.toString('utf8')
      expect(csv.trim().split(/\r?\n/)).toHaveLength(3)
      expect(csv).not.toContain('retryPending')
    } finally { await restored.close() }
  })
  it('keeps completed worker failures distinct from targets it never finished', async () => {
    const f = await fixture()
    const targets = selectLatestPowerTargets(rows, mountains, { minSid: 16, maxSid: 17 })
    const job = await f.service.start({ minSid: 16, maxSid: 17, targets })
    await writeFile(path.join(f.directory(), 'results.json'), JSON.stringify([
      { ...targets[0], power: null, ok: false, method: '', error: 'login_failed', collectedAt: '2026-11-06T00:00:00Z' },
    ]))
    f.child.emit('close', 1)
    await expect.poll(async () => await f.service.getJob(job.id)).toMatchObject({
      status: 'error', completed: 1, succeeded: 0, failed: 1, unfinished: 1, csvReady: true,
    })
    await f.service.close()
  })
  it('does not leave a phantom running task if writing its input snapshot fails', async () => {
    const f = await fixture()
    vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(new Error('disk full'))
    await expect(f.service.start({ minSid: 1, maxSid: 1, targets: selectLatestPowerTargets(rows, mountains, { minSid: 1, maxSid: 1 }) })).rejects.toThrow()
    expect(await f.service.listJobs()).toEqual([])
    await f.service.close()
  })
  it('persists configured concurrency above eight and restores it from the host snapshot', async () => {
    const f = await fixture()
    const job = await f.service.start({ minSid: 1, maxSid: 1, concurrency: 12, targets: selectLatestPowerTargets(rows, mountains, { minSid: 1, maxSid: 1 }) })
    expect(job.concurrency).toBe(12)
    expect(JSON.parse(await readFile(path.join(f.directory(), 'input.json'), 'utf8')).concurrency).toBe(12)
    await f.service.close()
    const restored = createLatestPowerService({ runtimeRoot: f.root, outputsRoot: path.join(f.root, 'outputs') })
    expect((await restored.getJob(job.id))?.concurrency).toBe(12)
    await restored.close()
  })
  it('rejects invalid concurrency before leaving a task or spawning a worker', async () => {
    const f = await fixture()
    for (const concurrency of [0, -1, 1.5, '2', true, null, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(f.service.start({ minSid: 1, maxSid: 1, concurrency, targets: selectLatestPowerTargets(rows, mountains, { minSid: 1, maxSid: 1 }) } as Parameters<typeof f.service.start>[0])).rejects.toThrow()
    }
    expect(await f.service.listJobs()).toEqual([])
    expect(f.directory()).toBe('')
    await f.service.close()
  })
  it('exports exactly five columns even for historical jobs while keeping internal failure diagnostics', async () => {
    const f = await fixture()
    const targets = selectLatestPowerTargets(rows, mountains, { minSid: 16, maxSid: 17 })
    const job = await f.service.start({ minSid: 16, maxSid: 17, targets })
    await writeFile(path.join(f.directory(), 'results.json'), JSON.stringify([
      { ...targets[0], power: '900719925474099312345', method: 'official_rank', ok: true, error: '', collectedAt: '2026-11-06T00:00:00Z' },
    ]))
    f.child.emit('close', 1)
    await expect.poll(async () => (await f.service.getJob(job.id))?.status).toBe('partial')
    await f.service.close()
    const input = JSON.parse(await readFile(path.join(f.directory(), 'input.json'), 'utf8')); delete input.concurrency
    const oldJob = JSON.parse(await readFile(path.join(f.directory(), 'job.json'), 'utf8')); delete oldJob.concurrency
    await writeFile(path.join(f.directory(), 'input.json'), JSON.stringify(input))
    await writeFile(path.join(f.directory(), 'job.json'), JSON.stringify(oldJob))
    await writeFile(path.join(f.directory(), 'result.csv'), 'legacy CSV with eight columns')
    const restored = createLatestPowerService({ runtimeRoot: f.root, outputsRoot: path.join(f.root, 'outputs') })
    try {
      expect((await restored.getJob(job.id))?.concurrency).toBe(8)
      const csv = (await restored.readCsv(job.id)).buffer.toString().replace(/^\uFEFF/, '').trimEnd().split('\r\n')
      expect(csv[0]).toBe('"采集时间","妖盟编号","妖盟名称","精确战力","战力（万亿）"')
      expect(csv).toHaveLength(3)
      expect(csv.every(line => line.split(',').length === 5)).toBe(true)
      expect(csv[1]).toContain('900719925474099312345')
      expect(csv[2]).toMatch(/,"",""$/)
      const verified = JSON.parse(await readFile(path.join(f.directory(), 'verified-results.json'), 'utf8'))
      expect(verified[1].error).toBe('worker_failed')
      expect(verified[0].method).toBe('official_rank')
    } finally { await restored.close() }
  })
})
