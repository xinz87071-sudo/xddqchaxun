import { existsSync } from 'node:fs'
import { crossProjectionDisplay } from './crossProjectionStore.ts'
import { runCrossProjectionStore } from './crossProjectionStoreRunner.ts'
import {
  crossProjectionVersion, readCrossProjectionVersion,
  type CrossProjectionPaths, type CrossProjectionVersion,
} from './crossProjectionVersion.ts'
import type { CrossProjectionBuild, CrossProjectionSnapshot, CrossProjectionDisplaySnapshot } from './crossProjectionEngine.ts'
import { runCrossProjectionWorker } from './crossProjectionRunner.ts'
import { saveRegionMergeStateAtomic } from './regionMergeCatalog.ts'

export interface CrossProjectionRead {
  snapshot: CrossProjectionSnapshot
  refreshing: boolean
  refreshFailed: boolean
  persisted: boolean
}

export interface CrossProjectionDisplayRead extends Omit<CrossProjectionRead, 'snapshot'> {
  snapshot: CrossProjectionDisplaySnapshot
}

interface Generation {
  snapshot: CrossProjectionSnapshot | null
  display: CrossProjectionDisplaySnapshot
  version: CrossProjectionVersion
  at: number
  generationId: string | null
}

interface CacheOptions {
  build?: typeof runCrossProjectionWorker
  version?: typeof readCrossProjectionVersion
  saveState?: typeof saveRegionMergeStateAtomic
  now?: () => number
  pollMs?: number
  maxAgeMs?: number
  retryMs?: number
  persistState?: boolean
  persistResults?: boolean
  settleMs?: number
  isCollecting?: () => Promise<boolean>
  store?: typeof runCrossProjectionStore
}

/** Single-flight rebuilds, bounded worker I/O, immutable generations, no auth/policy cache. */
export class CrossProjectionCache {
  private readonly paths: CrossProjectionPaths
  private readonly build: typeof runCrossProjectionWorker
  private readonly version: typeof readCrossProjectionVersion
  private readonly saveState: typeof saveRegionMergeStateAtomic
  private readonly now: () => number
  private readonly pollMs: number
  private readonly maxAgeMs: number
  private readonly retryMs: number
  private readonly persistState: boolean
  private readonly abort = new AbortController()
  private readonly store: typeof runCrossProjectionStore
  private readonly persistResults: boolean
  private readonly settleMs: number
  private readonly isCollecting: () => Promise<boolean>
  private value: Generation | null = null
  private restored = false
  private restoring: Promise<void> | null = null
  private hydrating: { value: Generation; promise: Promise<CrossProjectionSnapshot | null> } | null = null
  private observed: { key: string; at: number } | null = null
  private storageFailed = false
  private pending: Promise<void> | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private retryAt = 0
  private failed = false
  private closed = false

  constructor(paths: CrossProjectionPaths, options: CacheOptions = {}) {
    this.paths = paths
    this.build = options.build ?? runCrossProjectionWorker
    this.version = options.version ?? readCrossProjectionVersion
    this.saveState = options.saveState ?? saveRegionMergeStateAtomic
    this.now = options.now ?? Date.now
    this.pollMs = options.pollMs ?? 5_000
    this.maxAgeMs = options.maxAgeMs ?? Number.POSITIVE_INFINITY
    this.retryMs = options.retryMs ?? 5_000
    this.persistState = options.persistState !== false
    this.persistResults = Boolean(paths.projectionDb) && options.persistResults !== false && this.persistState
    this.store = options.store ?? runCrossProjectionStore
    this.settleMs = options.settleMs ?? 5_000
    this.isCollecting = options.isCollecting ?? (async () => false)
  }

  start() {
    if (this.closed || this.timer) return
    void this.prewarm()
    this.timer = setInterval(() => { void this.prewarm() }, this.pollMs)
    this.timer.unref()
  }

  private async prewarm() {
    if (this.closed) return
    try {
      await this.restore()
      if (!this.closed) this.refresh(await this.version(this.paths))
    } catch { this.failed = true }
  }

  private async restore() {
    if (this.restored || this.closed) return
    if (this.restoring) return this.restoring
    this.restoring = (async () => {
      try {
        if (!this.persistResults || !existsSync(this.paths.projectionDb!)) return
        const stored = await this.store({ operation: 'display', file: this.paths.projectionDb! }, this.abort.signal)
        if (!this.closed && stored) this.value = {
          snapshot: null, display: stored.display, version: stored.version,
          at: this.now(), generationId: stored.generationId,
        }
      } catch { if (!this.closed) this.storageFailed = true }
      finally { this.restored = true }
    })().finally(() => { this.restoring = null })
    return this.restoring
  }

  private refresh(current: CrossProjectionVersion) {
    if (this.observed?.key !== current.key) this.observed = { key: current.key, at: this.now() }
    if (this.closed || this.pending || this.now() < this.retryAt) return
    if (this.value?.version.key === current.key && this.now() - this.value.at < this.maxAgeMs) return
    // Continuous collection writes are coalesced; topology corrections still
    // fail closed instead of displaying a known wrong layout.
    if (this.value?.version.topologyKey === current.topologyKey
      && this.now() - this.observed.at < this.settleMs) return
    this.pending = (async () => {
      try {
        if (await this.isCollecting()) { this.retryAt = this.now() + this.retryMs; return }
        if (this.closed) return
        const result: CrossProjectionBuild = await this.build(this.paths, this.abort.signal)
        if (this.closed) return
        let latest = await this.version(this.paths)
        // A directory/correction/discovery changed while the worker ran:
        // neither its proposed state nor its old physical grouping may win.
        if (latest.topologyKey !== result.version.topologyKey) return
        let capturedVersion = result.version
        if (result.stateUpdate && this.persistState) {
          const saved = await this.saveState(this.paths.state, result.stateUpdate, async () => (
            !this.closed && (await this.version(this.paths)).topologyKey === result.version.topologyKey
          ))
          if (!saved || this.closed) return
          latest = await this.version(this.paths)
          // Keep the captured DB/artifact versions, rather than falsely
          // labelling an as-of snapshot as a later collection revision.
          capturedVersion = crossProjectionVersion({ ...result.version.parts, state: latest.parts.state })
        }
        if (this.closed || latest.topologyKey !== capturedVersion.topologyKey) return
        let generationId: string | null = null
        if (this.persistResults) {
          try {
            generationId = await this.store({ operation: 'publish', file: this.paths.projectionDb!, paths: this.paths,
              publication: { version: capturedVersion, snapshot: result.snapshot } }, this.abort.signal)
            if (!generationId) return // topology changed before the transaction could publish
            this.storageFailed = false
          } catch {
            // Derived storage failure must not break a valid in-memory result
            // or overwrite the last stored success. Expose degraded status.
            if (this.closed) return
            this.storageFailed = true
          }
          latest = await this.version(this.paths)
          if (this.closed || latest.topologyKey !== capturedVersion.topologyKey) return
        }
        this.value = { snapshot: result.snapshot, display: crossProjectionDisplay(result.snapshot),
          version: capturedVersion, at: this.now(), generationId }
        this.failed = false
        // Continuous WAL writes can outpace a 3-second projection. Publish
        // its transaction-consistent as-of result, mark it refreshing, and
        // coalesce the next build instead of freezing yesterday's snapshot.
        this.retryAt = capturedVersion.key === latest.key ? 0 : this.now() + this.retryMs
      } catch {
        if (!this.closed) { this.failed = true; this.retryAt = this.now() + this.retryMs }
      }
    })().finally(() => { this.pending = null })
  }

  private async readGeneration(): Promise<{ value: Generation; refreshing: boolean; refreshFailed: boolean; persisted: boolean }> {
    await this.restore()
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (this.closed) throw new Error('cross_projection_closed')
      const current = await this.version(this.paths)
      this.refresh(current)
      if (this.value?.version.topologyKey === current.topologyKey) {
        return {
          value: this.value,
          refreshing: Boolean(this.pending) || this.value.version.key !== current.key,
          refreshFailed: this.failed || this.storageFailed,
          persisted: Boolean(this.value.generationId),
        }
      }
      if (!this.pending) break
      await this.pending
    }
    throw new Error('cross_projection_unavailable')
  }

  async readDisplay(): Promise<CrossProjectionDisplayRead> {
    const { value, ...status } = await this.readGeneration()
    return { snapshot: value.display, ...status }
  }

  async read(): Promise<CrossProjectionRead> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const { value, ...status } = await this.readGeneration()
      if (value.snapshot) return { snapshot: value.snapshot, ...status }
      if (this.hydrating?.value !== value) {
        this.hydrating = { value, promise: this.store({ operation: 'snapshot', file: this.paths.projectionDb!,
          generationId: value.generationId! }, this.abort.signal).catch(() => null) }
      }
      const hydration = this.hydrating
      const snapshot = await hydration.promise
      if (this.hydrating === hydration) this.hydrating = null
      if (this.closed) throw new Error('cross_projection_closed')
      if (this.value !== value) continue // do not mix a new card generation with an old catalog
      if (snapshot) {
        value.snapshot = snapshot
        // Hydration may overlap a topology correction; verify again before delivery.
        continue
      }
      this.storageFailed = true
      this.value = null
      this.retryAt = 0
    }
    throw new Error('cross_projection_unavailable')
  }

  close() {
    this.closed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.abort.abort()
    this.value = null
    this.hydrating = null
  }
}
