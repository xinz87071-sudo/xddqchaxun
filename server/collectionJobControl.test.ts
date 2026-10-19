import { EventEmitter } from 'node:events'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CollectionJobControl, initialFullPoolJob } from './collectionJobControl.ts'

const roots: string[] = []
async function temp() { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'full-pool-stop-')); roots.push(root); return root }
async function until(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 5000
  while (!await check()) { if (Date.now() > deadline) throw new Error('fixture timeout'); await new Promise(resolve => setTimeout(resolve, 10)) }
}
function fake() { return new EventEmitter() as ChildProcess }
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { force: true, recursive: true }) })

describe('owned full-pool job stop control', () => {
  it('does not claim stopped before child close and preserves saved progress', async () => {
    const root = await temp(), child = fake(), closed = vi.fn(), terminate = vi.fn()
    const control = new CollectionJobControl(root, { graceMs: 500, terminate })
    control.track('member', child, initialFullPoolJob('member', 'fixture', 'all-existing'), closed)
    await fs.writeFile(path.join(root, 'fixture.json'), JSON.stringify({ id: 'fixture', type: 'full-member-update', status: 'running', persistedMemberCount: 7720, unionCompleted: 400 }))
    expect(await control.stop('member', 'fixture')).toBe('stopping')
    expect(await control.stop('member', 'fixture')).toBe('stopping')
    expect(control.active()[0].status).toBe('stopping')
    expect(control.project('member', 'fixture', null)?.status).toBe('stopping')
    expect(closed).not.toHaveBeenCalled()
    child.emit('close', 130)
    await until(() => control.active().length === 0)
    const result = JSON.parse(await fs.readFile(path.join(root, 'fixture.json'), 'utf8'))
    expect(result).toMatchObject({ status: 'stopped', phase: 'stopped', persistedMemberCount: 7720, unionCompleted: 400, forced: false })
    expect(closed).toHaveBeenCalledOnce()
    expect(terminate).not.toHaveBeenCalled()
    await expect(fs.stat(control.stopFile('fixture'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects wrong kind, unowned IDs and traversal without touching any process', async () => {
    const control = new CollectionJobControl(await temp(), { terminate: vi.fn() })
    control.track('union', fake(), initialFullPoolJob('union', 'fixture', 'all-existing'), vi.fn())
    expect(await control.stop('member', 'fixture')).toBe('not_owned')
    expect(await control.stop('union', 'other')).toBe('not_owned')
    await expect(control.stop('union', '../fixture')).rejects.toThrow('invalid_collection_job_id')
    expect(control.project('union', 'other', { id: 'fixture', type: 'full-union-update' })).toBeNull()
  })

  it('turns an unexpected process exit into a terminal failure rather than endless running', async () => {
    const root = await temp(), child = fake(), control = new CollectionJobControl(root)
    control.track('union', child, initialFullPoolJob('union', 'fixture', 'all-existing'), vi.fn())
    child.emit('close', 1)
    await until(() => control.active().length === 0)
    expect(JSON.parse(await fs.readFile(path.join(root, 'fixture.json'), 'utf8')).status).toBe('failed')
  })

  it('drains owned jobs during a graceful application shutdown', async () => {
    const root = await temp(), child = fake()
    const control = new CollectionJobControl(root, { graceMs: 1, terminate: async () => { child.emit('close', 1) } })
    control.track('member', child, initialFullPoolJob('member', 'fixture', 'all-existing'), vi.fn())
    await control.close()
    expect(control.active()).toEqual([])
    expect(JSON.parse(await fs.readFile(path.join(root, 'fixture.json'), 'utf8')).status).toBe('stopped')
  })

  it('keeps ownership when termination fails and allows an explicit retry', async () => {
    const root = await temp(), child = fake()
    const terminate = vi.fn().mockRejectedValueOnce(new Error('PRIVATE')).mockImplementationOnce(async () => { child.emit('close', 1) })
    const control = new CollectionJobControl(root, { graceMs: 1, terminate })
    control.track('union', child, initialFullPoolJob('union', 'fixture', 'all-existing'), vi.fn())
    await control.stop('union', 'fixture')
    await until(() => terminate.mock.calls.length === 1)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(control.active()).toHaveLength(1)
    expect(JSON.stringify(control.project('union', 'fixture', null))).not.toContain('PRIVATE')
    await control.stop('union', 'fixture')
    await until(() => control.active().length === 0)
    expect(terminate).toHaveBeenCalledTimes(2)
  })

  it('actually terminates an isolated fixture child and its descendant, without game requests', async () => {
    const root = await temp(), meta = path.join(root, 'fixture-pids.json'), heartbeat = path.join(root, 'heartbeat.txt')
    const descendant = `require('node:fs').writeFileSync(${JSON.stringify(heartbeat)}, 'started');setInterval(()=>require('node:fs').writeFileSync(${JSON.stringify(heartbeat)},String(Date.now())),10)`
    const parent = `const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:'ignore',windowsHide:true});require('node:fs').writeFileSync(${JSON.stringify(meta)},JSON.stringify({pid:c.pid}));setInterval(()=>{},1000)`
    const child = spawn(process.execPath, ['-e', parent], { detached: process.platform !== 'win32', windowsHide: true, stdio: 'ignore' })
    let descendantPid: number | undefined
    try {
      await until(async () => !!await fs.stat(heartbeat).catch(() => null))
      descendantPid = JSON.parse(await fs.readFile(meta, 'utf8')).pid
      const control = new CollectionJobControl(root, { graceMs: 30 })
      control.track('union', child, initialFullPoolJob('union', 'fixture', 'all-existing'), vi.fn())
      await control.stop('union', 'fixture')
      await until(() => control.active().length === 0)
      const stored = JSON.parse(await fs.readFile(path.join(root, 'fixture.json'), 'utf8'))
      expect(stored).toMatchObject({ status: 'stopped', forced: true })
      const before = await fs.readFile(heartbeat, 'utf8')
      await new Promise(resolve => setTimeout(resolve, 70))
      expect(await fs.readFile(heartbeat, 'utf8')).toBe(before)
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
    } finally {
      if (descendantPid) { try { process.kill(descendantPid, 'SIGKILL') } catch { /* fixture already gone */ } }
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
  })
})
