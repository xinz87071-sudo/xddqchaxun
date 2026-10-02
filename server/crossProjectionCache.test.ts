import { afterEach, describe, expect, it, vi } from 'vitest'
import { CrossProjectionCache } from './crossProjectionCache.ts'
import { crossProjectionVersion, type CrossProjectionPaths } from './crossProjectionVersion.ts'
import type { CrossProjectionBuild } from './crossProjectionEngine.ts'
import type { saveRegionMergeStateAtomic } from './regionMergeCatalog.ts'

const paths: CrossProjectionPaths = {
  db: 'fixture.db', regions: 'regions', mountains: 'mountains', reference: 'reference',
  full: 'full', discoveries: 'discoveries', state: 'state',
}
const caches: CrossProjectionCache[] = []
afterEach(() => { caches.splice(0).forEach((cache) => cache.close()); vi.useRealTimers() })

function version(changes: Record<string, string> = {}) {
  return crossProjectionVersion(Object.fromEntries(
    [...Object.keys(paths), 'wal'].map((key) => [key, changes[key] ?? '1']),
  ))
}

function result(revision = version(), label = 'first'): CrossProjectionBuild {
  return {
    version: revision, stateUpdate: null,
    snapshot: {
      builtAt: label, snapshots: [], members: [], rows: [],
      mountains: { minSid: 1, maxSid: 2, names: [] },
      catalog: {
        regions: [], currentBySourceId: new Map(), state: { version: 2, updatedAt: '', regions: {} },
        diagnostics: {
          sourceRegionCount: 0, currentRegionCount: 0, tierCounts: { 1: 0, 4: 0, 8: 0, 16: 0, 32: 0 },
          guildEvidenceAccepted: 0, guildsRejectedBySourceRange: 0, serverIdsRejectedByWidth: 0,
          remoteServerIdsExcluded: 0, directlyRaisedRegions: 0, propagatedRaisedRegions: 0,
          mergeBoundariesRejected: 0,
        },
      },
    },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function fixture() {
  let current = version()
  let now = 1000
  const jobs: ReturnType<typeof deferred<CrossProjectionBuild>>[] = []
  const build = vi.fn((_paths: CrossProjectionPaths, _signal?: AbortSignal) => {
    const job = deferred<CrossProjectionBuild>()
    jobs.push(job)
    return job.promise
  })
  const saveState = vi.fn<typeof saveRegionMergeStateAtomic>(async () => true)
  const cache = new CrossProjectionCache(paths, {
    build, version: async () => current, now: () => now, saveState,
    pollMs: 5000, maxAgeMs: 10000, retryMs: 5000, settleMs: 0,
  })
  caches.push(cache)
  return {
    cache, build, jobs, saveState,
    setVersion: (next: typeof current) => { current = next },
    setTime: (next: number) => { now = next },
    async warm() {
      const read = cache.read()
      await vi.waitFor(() => expect(jobs).toHaveLength(1))
      jobs[0].resolve(result(current))
      return read
    },
  }
}

describe('versioned cross projection cache', () => {
  it('single-flights simultaneous cold requests and does no projection work on hot reads', async () => {
    const f = fixture()
    const reads = Array.from({ length: 12 }, () => f.cache.read())
    await vi.waitFor(() => expect(f.jobs).toHaveLength(1))
    f.jobs[0].resolve(result())
    const values = await Promise.all(reads)
    expect(values.every((value) => value.snapshot === values[0].snapshot)).toBe(true)
    expect(await f.cache.read()).toMatchObject({ refreshing: false, refreshFailed: false })
    expect(f.build).toHaveBeenCalledTimes(1)
  })

  it('returns the completed generation during data refresh, then switches to the new one', async () => {
    const f = fixture()
    await f.warm()
    const next = version({ wal: '2' })
    f.setVersion(next)
    expect(await f.cache.read()).toMatchObject({ snapshot: { builtAt: 'first' }, refreshing: true })
    await Promise.all(Array.from({ length: 5 }, () => f.cache.read()))
    expect(f.build).toHaveBeenCalledTimes(2)
    f.jobs[1].resolve(result(next, 'second'))
    await vi.waitFor(async () => expect(await f.cache.read()).toMatchObject({
      snapshot: { builtAt: 'second' }, refreshing: false,
    }))
  })

  it('does a bounded time-based background refresh even when file versions have not changed', async () => {
    const f = fixture()
    await f.warm()
    f.setTime(11000)
    expect(await f.cache.read()).toMatchObject({ snapshot: { builtAt: 'first' }, refreshing: true })
    expect(f.build).toHaveBeenCalledTimes(2)
  })

  it.each(['regions', 'mountains', 'reference', 'discoveries', 'state'])(
    'never returns the old physical grouping after %s changes', async (part) => {
      const f = fixture()
      await f.warm()
      const next = version({ [part]: 'corrected' })
      f.setVersion(next)
      let delivered = false
      const read = f.cache.read().then((value) => { delivered = true; return value })
      await vi.waitFor(() => expect(f.jobs).toHaveLength(2))
      expect(delivered).toBe(false)
      f.jobs[1].resolve(result(next, 'corrected'))
      expect(await read).toMatchObject({ snapshot: { builtAt: 'corrected' }, refreshing: false })
    },
  )

  it('discards a stale worker and its state proposal before publishing a corrected topology', async () => {
    const f = fixture()
    const read = f.cache.read()
    await vi.waitFor(() => expect(f.jobs).toHaveLength(1))
    const next = version({ reference: 'corrected' })
    f.setVersion(next)
    f.jobs[0].resolve({ ...result(), stateUpdate: result().snapshot.catalog.state })
    await vi.waitFor(() => expect(f.jobs).toHaveLength(2))
    expect(f.saveState).not.toHaveBeenCalled()
    f.jobs[1].resolve(result(next, 'corrected'))
    expect((await read).snapshot.builtAt).toBe('corrected')
  })

  it('honors the pre-rename guard when a correction races with state persistence', async () => {
    const f = fixture()
    f.saveState.mockImplementation(async (_file, _state, guard) => {
      f.setVersion(version({ state: 'external-correction' }))
      return guard ? guard() : true
    })
    const read = f.cache.read()
    await vi.waitFor(() => expect(f.jobs).toHaveLength(1))
    f.jobs[0].resolve({ ...result(), stateUpdate: result().snapshot.catalog.state })
    await vi.waitFor(() => expect(f.jobs).toHaveLength(2))
    f.jobs[1].resolve(result(version({ state: 'external-correction' }), 'corrected'))
    expect((await read).snapshot.builtAt).toBe('corrected')
  })

  it('does not label captured data as a newer WAL version after writing its inferred state', async () => {
    const f = fixture()
    const next = version({ state: 'saved', wal: '2' })
    f.saveState.mockImplementation(async () => { f.setVersion(next); return true })
    const read = f.cache.read()
    await vi.waitFor(() => expect(f.jobs).toHaveLength(1))
    f.jobs[0].resolve({ ...result(), stateUpdate: result().snapshot.catalog.state })
    expect(await read).toMatchObject({ snapshot: { builtAt: 'first' }, refreshing: true })
    expect(f.build).toHaveBeenCalledTimes(1)
    f.setTime(6000)
    expect(await f.cache.read()).toMatchObject({ refreshing: true })
    expect(f.build).toHaveBeenCalledTimes(2)
    f.jobs[1].resolve(result(next, 'second'))
    await vi.waitFor(async () => expect(await f.cache.read()).toMatchObject({
      snapshot: { builtAt: 'second' }, refreshing: false,
    }))
  })

  it('retains last good data on failure and backs off instead of retrying on each request', async () => {
    const f = fixture()
    await f.warm()
    f.setVersion(version({ db: '2' }))
    await f.cache.read()
    f.jobs[1].reject(new Error('fixture failure'))
    await vi.waitFor(async () => expect(await f.cache.read()).toMatchObject({
      snapshot: { builtAt: 'first' }, refreshing: true, refreshFailed: true,
    }))
    await Promise.all(Array.from({ length: 10 }, () => f.cache.read()))
    expect(f.build).toHaveBeenCalledTimes(2)
    f.setTime(6000)
    await f.cache.read()
    expect(f.build).toHaveBeenCalledTimes(3)
  })

  it('fails closed on a cold build failure without an unhandled rejection', async () => {
    const f = fixture()
    const read = expect(f.cache.read()).rejects.toThrow('cross_projection_unavailable')
    await vi.waitFor(() => expect(f.jobs).toHaveLength(1))
    f.jobs[0].reject(new Error('fixture failure'))
    await read
    await expect(f.cache.read()).rejects.toThrow('cross_projection_unavailable')
    expect(f.build).toHaveBeenCalledTimes(1)
  })

  it('aborts a running build on close and never persists or publishes its late result', async () => {
    const f = fixture()
    const read = expect(f.cache.read()).rejects.toThrow('cross_projection_closed')
    await vi.waitFor(() => expect(f.jobs).toHaveLength(1))
    f.cache.close()
    expect(f.build.mock.calls[0][1]?.aborted).toBe(true)
    f.jobs[0].resolve({ ...result(), stateUpdate: result().snapshot.catalog.state })
    await read
    expect(f.saveState).not.toHaveBeenCalled()
    await expect(f.cache.read()).rejects.toThrow('cross_projection_closed')
  })

  it('coalesces startup/poll/request work and stops its polling timer on close', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.cache.start()
    f.cache.start()
    await vi.advanceTimersByTimeAsync(10000)
    const read = f.cache.read()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.build).toHaveBeenCalledTimes(1)
    f.jobs[0].resolve(result())
    await read
    f.cache.close()
    await vi.advanceTimersByTimeAsync(10000)
    expect(f.build).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('can run a read-only benchmark without writing inferred state', async () => {
    const buildResult = { ...result(), stateUpdate: result().snapshot.catalog.state }
    const saveState = vi.fn(async () => true)
    const cache = new CrossProjectionCache(paths, {
      build: async () => buildResult, version: async () => version(), saveState, persistState: false,
    })
    caches.push(cache)
    expect(await cache.read()).toMatchObject({ refreshing: false })
    expect(saveState).not.toHaveBeenCalled()
  })
})
