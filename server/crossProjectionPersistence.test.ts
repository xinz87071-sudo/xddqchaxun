import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CrossProjectionCache } from './crossProjectionCache.ts'
import type { CrossProjectionBuild } from './crossProjectionEngine.ts'
import { crossProjectionDisplay, publishStoredCrossProjection, readStoredCrossProjection,
  readStoredCrossProjectionSnapshot } from './crossProjectionStore.ts'
import { runCrossProjectionStore } from './crossProjectionStoreRunner.ts'
import { crossProjectionVersion, readCrossProjectionVersion, type CrossProjectionPaths } from './crossProjectionVersion.ts'
import type { CurrentRegionDefinition } from '../src/localData/types.ts'

const roots: string[] = [], caches: CrossProjectionCache[] = []
afterEach(async () => {
  caches.splice(0).forEach((cache) => cache.close())
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cross-projection-store-'))
  roots.push(root)
  const paths = Object.fromEntries(['db', 'state', 'regions', 'mountains', 'reference', 'full', 'discoveries']
    .map((key) => [key, path.join(root, key)])) as unknown as CrossProjectionPaths
  paths.projectionDb = path.join(root, 'cache', 'projection.sqlite3')
  await fs.writeFile(paths.state, JSON.stringify({ version: 2, updatedAt: '', regions: {} }))
  const version = await readCrossProjectionVersion(paths)
  const region: CurrentRegionDefinition = {
    id: 42, sourceRegionIds: [900], unionIds: ['31201379940'], name: '测试四合', displayName: '测试四合',
    bid: 3120137, eid: 3120140, minSid: 1008, maxSid: 1008, size: 4, bandLabel: '4合区', sortOrder: 1,
  }
  const result: CrossProjectionBuild = {
    version, stateUpdate: null,
    snapshot: {
      builtAt: '2026-10-02T00:00:00Z', snapshots: [],
      members: [{ regionId: 900, unionId: '31201379940', serverId: 3120137, lastSeenAt: '2026-10-02T00:00:00Z' }],
      rows: [{ id: 42, sourceRegionIds: [900], label: '测试四合', minSid: 1008, maxSid: 1008,
        size: 4, bandLabel: '4合区', collectedAt: '2026-10-02T00:00:00Z', alliances: [{
          id: '900:31201379940', unionId: '31201379940', name: '测试妖盟', sourceRegionId: 900,
          totalPower: '12345678901234567890', rank: 1, memberCount: 1, allianceTag: null,
        }] }],
      mountains: { minSid: 1008, maxSid: 1008, names: [] },
      mergeRegions: [
        { size: 4, minSid: 1008, maxSid: 1008 },
        { size: 32, minSid: 1009, maxSid: 1010 },
      ],
      catalog: {
        regions: [region], currentBySourceId: new Map([[900, region]]), currentByUnionId: new Map([['31201379940', region]]),
        state: { version: 2, updatedAt: '', regions: {} },
        diagnostics: { sourceRegionCount: 1, currentRegionCount: 1, tierCounts: { 1: 0, 4: 1, 8: 0, 16: 0, 32: 0 },
          guildEvidenceAccepted: 1, guildsRejectedBySourceRange: 0, serverIdsRejectedByWidth: 0,
          remoteServerIdsExcluded: 0, directlyRaisedRegions: 0, propagatedRaisedRegions: 0, mergeBoundariesRejected: 0 },
      },
    },
  }
  return { root, paths, result, file: paths.projectionDb }
}

function createCache(paths: CrossProjectionPaths, options: ConstructorParameters<typeof CrossProjectionCache>[1] = {}) {
  const cache = new CrossProjectionCache(paths, { settleMs: 0, ...options })
  caches.push(cache)
  return cache
}

describe('durable derived cross projection generations', () => {
  it('atomically stores cards and full identity Maps with preserved graph references and source versions', async () => {
    const f = await fixture()
    const id = await publishStoredCrossProjection(f.file, f.result)
    expect(id).toBeTruthy()
    expect(readStoredCrossProjection(f.file)).toEqual({ generationId: id, version: f.result.version,
      display: crossProjectionDisplay(f.result.snapshot) })
    expect(readStoredCrossProjection(f.file)?.display.mergeRegions).toEqual(f.result.snapshot.mergeRegions)
    expect(readStoredCrossProjection(f.file)?.display.mergeRegions?.every((row) => (
      Object.keys(row).sort().join(',') === 'maxSid,minSid,size'
    ))).toBe(true)
    const full = readStoredCrossProjectionSnapshot(f.file, id!)!
    expect(full).toEqual(f.result.snapshot)
    expect(full.catalog.currentBySourceId.get(900)).toBe(full.catalog.regions[0])
    expect(full.catalog.currentByUnionId!.get('31201379940')).toBe(full.catalog.regions[0])
    expect(await readCrossProjectionVersion(f.paths)).toEqual(f.result.version)
  })

  it('rolls back the new payload and pointer together when topology changes before commit', async () => {
    const f = await fixture()
    const first = await publishStoredCrossProjection(f.file, f.result)
    const newer = { ...f.result, snapshot: { ...f.result.snapshot, builtAt: 'second' } }
    expect(await publishStoredCrossProjection(f.file, newer, async () => false)).toBeNull()
    expect(readStoredCrossProjection(f.file)?.generationId).toBe(first)
    const db = new DatabaseSync(f.file, { readOnly: true })
    try { expect(db.prepare('select count(*) as n from projection_generations').get()?.n).toBe(1) }
    finally { db.close() }
  })

  it('retains only two completed generations and no login/policy tables', async () => {
    const f = await fixture()
    for (const label of ['first', 'second', 'third']) {
      await publishStoredCrossProjection(f.file, { ...f.result, snapshot: { ...f.result.snapshot, builtAt: label } })
    }
    const db = new DatabaseSync(f.file, { readOnly: true })
    try {
      expect(db.prepare('select built_at from projection_generations order by rowid').all()).toEqual([
        { built_at: 'second' }, { built_at: 'third' },
      ])
      expect(db.prepare("select name from sqlite_master where type='table' order by name").all()).toEqual([
        { name: 'projection_current' }, { name: 'projection_generations' },
      ])
    } finally { db.close() }
  })

  it('rolls back payload insertion if the active-pointer update fails', async () => {
    const f = await fixture()
    const first = await publishStoredCrossProjection(f.file, f.result)
    const db = new DatabaseSync(f.file)
    db.exec("create trigger fixture_block_publish before update on projection_current begin select raise(abort,'fixture_blocked'); end")
    db.close()
    await expect(publishStoredCrossProjection(f.file, { ...f.result,
      snapshot: { ...f.result.snapshot, builtAt: 'must-not-publish' } })).rejects.toThrow('fixture_blocked')
    expect(readStoredCrossProjection(f.file)?.generationId).toBe(first)
    const check = new DatabaseSync(f.file, { readOnly: true })
    try { expect(check.prepare('select count(*) as n from projection_generations').get()?.n).toBe(1) }
    finally { check.close() }
  })

  it('rejects corrupt compact and full payloads instead of interpreting them as empty data', async () => {
    const f = await fixture()
    const id = await publishStoredCrossProjection(f.file, f.result)
    const db = new DatabaseSync(f.file)
    db.prepare('update projection_generations set snapshot_blob=? where id=?').run(Buffer.from('bad'), id)
    db.close()
    expect(() => readStoredCrossProjectionSnapshot(f.file, id!)).toThrow('cross_projection_store_invalid')
    expect(readStoredCrossProjection(f.file)?.display).toEqual(crossProjectionDisplay(f.result.snapshot))
    const changed = new DatabaseSync(f.file)
    changed.exec("update projection_generations set display_json='{}'")
    changed.close()
    expect(() => readStoredCrossProjection(f.file)).toThrow('cross_projection_store_invalid')
  })

  it('rejects unsupported formats and validates version metadata', async () => {
    const f = await fixture()
    await publishStoredCrossProjection(f.file, f.result)
    const db = new DatabaseSync(f.file)
    db.exec('update projection_generations set format_version=999')
    expect(readStoredCrossProjection(f.file)).toBeNull()
    db.exec("update projection_generations set format_version=1, version_json='{}'")
    db.close()
    expect(() => readStoredCrossProjection(f.file)).toThrow()
  })

  it('runs publication and lazy reads in bounded real workers, and aborts closed operations', async () => {
    const f = await fixture()
    const id = await runCrossProjectionStore({ operation: 'publish', file: f.file, paths: f.paths, publication: f.result })
    expect((await runCrossProjectionStore({ operation: 'display', file: f.file }))?.generationId).toBe(id)
    expect(await runCrossProjectionStore({ operation: 'snapshot', file: f.file, generationId: id! })).toEqual(f.result.snapshot)
    const abort = new AbortController()
    abort.abort()
    await expect(runCrossProjectionStore({ operation: 'display', file: f.file }, abort.signal)).rejects.toThrow('cross_projection_closed')
    expect(await runCrossProjectionStore({ operation: 'display', file: f.file + '.missing' })).toBeNull()
  })

  it('rejects a worker publication that carries a superseded algorithm or topology', async () => {
    const f = await fixture()
    const first = await publishStoredCrossProjection(f.file, f.result)
    const changed = crossProjectionVersion({ ...f.result.version.parts, algorithm: 'obsolete-algorithm' })
    expect(await runCrossProjectionStore({ operation: 'publish', file: f.file, paths: f.paths,
      publication: { ...f.result, version: changed } })).toBeNull()
    expect(readStoredCrossProjection(f.file)?.generationId).toBe(first)
  })
})

describe('restart reuse and unchanged-input lifecycle', () => {
  it('restores compact cards without computing or loading members, then hydrates the same generation only on demand', async () => {
    const f = await fixture()
    const build = vi.fn(async () => f.result)
    const first = createCache(f.paths, { build })
    expect(await first.readDisplay()).toMatchObject({ persisted: true, refreshing: false })
    expect(build).toHaveBeenCalledTimes(1)
    first.close()
    const forbiddenBuild = vi.fn(async () => { throw new Error('must not recompute') })
    const restarted = createCache(f.paths, { build: forbiddenBuild })
    const display = await restarted.readDisplay()
    expect(display).toMatchObject({ snapshot: crossProjectionDisplay(f.result.snapshot), persisted: true, refreshing: false })
    expect(display.snapshot).not.toHaveProperty('members')
    expect(display.snapshot).not.toHaveProperty('catalog')
    expect(display.snapshot.mergeRegions).toEqual(f.result.snapshot.mergeRegions)
    const full = await Promise.all(Array.from({ length: 8 }, () => restarted.read()))
    expect(full[0].snapshot).toEqual(f.result.snapshot)
    expect(full.every((entry) => entry.snapshot === full[0].snapshot)).toBe(true)
    expect(forbiddenBuild).not.toHaveBeenCalled()
  })

  it('does not rebuild merely because an hour or a day passed', async () => {
    const f = await fixture()
    let now = 0
    const build = vi.fn(async () => f.result)
    const cache = createCache(f.paths, { build, now: () => now })
    await cache.readDisplay()
    now = 24 * 60 * 60 * 1000
    expect(await cache.readDisplay()).toMatchObject({ refreshing: false, persisted: true })
    expect(build).toHaveBeenCalledTimes(1)
  })

  it('records the persisted state version without relabeling captured collection data', async () => {
    const f = await fixture()
    const state = { ...f.result.snapshot.catalog.state, updatedAt: '2026-10-02T01:00:00Z' }
    const cache = createCache(f.paths, { build: async () => ({ ...f.result, stateUpdate: state }) })
    expect(await cache.readDisplay()).toMatchObject({ persisted: true, refreshing: false })
    const stored = readStoredCrossProjection(f.file)!
    const current = await readCrossProjectionVersion(f.paths)
    expect(stored.version).toEqual(current)
    expect(current.parts.state).not.toBe(f.result.version.parts.state)
    expect(current.parts.db).toBe(f.result.version.parts.db)
  })

  it('rebuilds a corrupt lazy payload as a complete new generation without mixing it with restored cards', async () => {
    const f = await fixture()
    const id = await publishStoredCrossProjection(f.file, f.result)
    const db = new DatabaseSync(f.file)
    db.prepare('update projection_generations set snapshot_blob=? where id=?').run(Buffer.from('bad'), id)
    db.close()
    const next = { ...f.result, snapshot: { ...f.result.snapshot, builtAt: 'rebuilt' } }
    const build = vi.fn(async () => next)
    const cache = createCache(f.paths, { build })
    expect((await cache.readDisplay()).snapshot.builtAt).toBe(f.result.snapshot.builtAt)
    expect(build).not.toHaveBeenCalled()
    expect((await cache.read()).snapshot).toEqual(next.snapshot)
    expect((await cache.readDisplay()).snapshot.builtAt).toBe('rebuilt')
    expect(readStoredCrossProjection(f.file)?.display.builtAt).toBe('rebuilt')
    expect(build).toHaveBeenCalledTimes(1)
  })

  it('keeps explicitly read-only benchmarks from restoring or creating derived storage', async () => {
    const f = await fixture()
    const cache = createCache(f.paths, { persistState: false, build: async () => f.result })
    expect(await cache.readDisplay()).toMatchObject({ persisted: false, refreshFailed: false })
    await expect(fs.stat(f.file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['algorithm', 'regions', 'mountains', 'reference', 'discoveries', 'state'])(
    'does not restore obsolete physical grouping after %s changes', async (part) => {
      const f = await fixture()
      await publishStoredCrossProjection(f.file, f.result)
      const current = crossProjectionVersion({ ...f.result.version.parts, [part]: 'changed' })
      const build = vi.fn(async () => { throw new Error('fixture build unavailable') })
      const cache = createCache(f.paths, { build, version: async () => current })
      await expect(cache.readDisplay()).rejects.toThrow('cross_projection_unavailable')
      expect(build).toHaveBeenCalledTimes(1)
      expect(readStoredCrossProjection(f.file)?.display.builtAt).toBe(f.result.snapshot.builtAt)
    },
  )

  it('returns the last stored success while collection is running and publishes once after completion', async () => {
    const f = await fixture()
    await publishStoredCrossProjection(f.file, f.result)
    let collecting = true, now = 0
    const current = crossProjectionVersion({ ...f.result.version.parts, wal: 'new-collected-data' })
    const next = { ...f.result, version: current, snapshot: { ...f.result.snapshot, builtAt: 'second' } }
    // Mock only the logical version guard; all DB reads/writes are real.
    const build = vi.fn(async () => next)
    const cache = createCache(f.paths, { build, version: async () => current, now: () => now,
      isCollecting: async () => collecting })
    expect(await cache.readDisplay()).toMatchObject({ snapshot: { builtAt: f.result.snapshot.builtAt }, refreshing: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(build).not.toHaveBeenCalled()
    collecting = false
    now = 5001
    await cache.readDisplay()
    await vi.waitFor(async () => expect(await cache.readDisplay()).toMatchObject({ snapshot: { builtAt: 'second' } }))
    expect(build).toHaveBeenCalledTimes(1)
  })

  it('debounces continuous version changes without recomputing per write', async () => {
    const f = await fixture()
    let now = 0, current = f.result.version
    const build = vi.fn(async () => ({ ...f.result, version: current }))
    const cache = createCache(f.paths, { build, version: async () => current, now: () => now,
      settleMs: 5000, persistResults: false })
    await cache.readDisplay()
    for (let index = 1; index <= 5; index++) {
      now = index * 1000
      current = crossProjectionVersion({ ...current.parts, wal: String(index) })
      expect(await cache.readDisplay()).toMatchObject({ refreshing: true })
      expect(build).toHaveBeenCalledTimes(1)
    }
    now = 10001
    await cache.readDisplay()
    await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(2))
  })

  it('keeps the persisted success on failed rebuilds and reuses it after another restart', async () => {
    const f = await fixture()
    const id = await publishStoredCrossProjection(f.file, f.result)
    const current = crossProjectionVersion({ ...f.result.version.parts, db: 'new' })
    const cache = createCache(f.paths, { version: async () => current,
      build: async () => { throw new Error('failed collection projection') } })
    await cache.readDisplay()
    await vi.waitFor(async () => expect(await cache.readDisplay()).toMatchObject({ refreshFailed: true,
      snapshot: { builtAt: f.result.snapshot.builtAt }, persisted: true }))
    expect(readStoredCrossProjection(f.file)?.generationId).toBe(id)
    cache.close()
    expect((await createCache(f.paths, { build: async () => { throw new Error('must not build') } }).readDisplay()).persisted).toBe(true)
  })

  it('rebuilds corrupt storage in memory without overwriting or deleting the bad derived file', async () => {
    const f = await fixture()
    await fs.mkdir(path.dirname(f.file), { recursive: true })
    await fs.writeFile(f.file, 'invalid derived sqlite')
    const cache = createCache(f.paths, { build: async () => f.result })
    expect(await cache.readDisplay()).toMatchObject({ snapshot: crossProjectionDisplay(f.result.snapshot),
      persisted: false, refreshFailed: true })
    expect(await fs.readFile(f.file, 'utf8')).toBe('invalid derived sqlite')
  })
})
