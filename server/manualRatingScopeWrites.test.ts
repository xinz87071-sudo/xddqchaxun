import { describe, expect, it, vi } from 'vitest'
import { createManualRatingScopeWrites } from './manualRatingScopeWrites.ts'

const immediate = { run: async <T>(fn: () => Promise<T>) => fn() }
const busy = () => 'busy'

describe('manual rating scope transactions', () => {
  it('reserves one account before storage, lets another proceed and waits for a stable combined read', async () => {
    const writes = createManualRatingScopeWrites(immediate, new Map())
    let finish!: () => void
    const saved = new Promise<void>(resolve => { finish = resolve })
    const first = writes.run('one', busy, async () => { await saved; return 'saved' })
    const read = vi.fn()
    const plan = writes.settled().then(read)
    expect(writes.has('one')).toBe(true)
    expect(writes.has('two')).toBe(false)
    const conflict = vi.fn(async () => 'unexpected')
    expect(await writes.run('one', busy, conflict)).toBe('busy')
    expect(conflict).not.toHaveBeenCalled()
    expect(await writes.run('two', busy, async () => 'ok')).toBe('ok')
    expect(read).not.toHaveBeenCalled()
    finish()
    await plan
    expect(await first).toBe('saved')
    expect(read).toHaveBeenCalledOnce()
    expect(writes.has('one')).toBe(false)
  })

  it('rechecks after acquiring storage and drops the reservation on errors', async () => {
    const active = new Map<string, string>()
    const writes = createManualRatingScopeWrites({ run: async fn => {
      await Promise.resolve()
      return fn()
    } }, active)
    const edit = vi.fn(async () => 'saved')
    const first = writes.run('one', busy, edit)
    active.set('one', 'job')
    expect(await first).toBe('busy')
    expect(await writes.run('one', busy, edit)).toBe('busy')
    expect(edit).not.toHaveBeenCalled()
    active.clear()
    const failed = writes.run('one', busy, async () => { throw new Error('disk full') })
    const plan = writes.settled()
    await expect(failed).rejects.toThrow('disk full')
    await plan
    expect(await writes.run('one', busy, edit)).toBe('saved')
  })
})
