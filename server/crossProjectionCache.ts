import {
  crossProjectionVersion, readCrossProjectionVersion,
  type CrossProjectionPaths, type CrossProjectionVersion,
} from './crossProjectionVersion.ts'
import type { CrossProjectionBuild, CrossProjectionSnapshot } from './crossProjectionEngine.ts'
import { runCrossProjectionWorker } from './crossProjectionRunner.ts'
import { saveRegionMergeStateAtomic } from './regionMergeCatalog.ts'

export interface CrossProjectionRead {
  snapshot: CrossProjectionSnapshot
  refreshing: boolean
  refreshFailed: boolean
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
}

/** One bounded worker, immutable completed generations, no auth/policy cache. */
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
  private value: { snapshot: CrossProjectionSnapshot; version: CrossProjectionVersion; at: number } | null = null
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
    this.maxAgeMs = options.maxAgeMs ?? 15 * 60_000
    this.retryMs = options.retryMs ?? 5_000
    this.persistState = options.persistState !== false
  }

  start() {
    if (this.closed || this.timer) return
    void this.prewarm()
    this.timer = setInterval(() => { void this.prewarm() }, this.pollMs)
    this.timer.unref()
  }

  private async prewarm() {
    if (this.closed) return
    try { this.refresh(await this.version(this.paths)) } catch { this.failed = true }
  }

  private refresh(current: CrossProjectionVersion) {
    if (this.closed || this.pending || this.now() < this.retryAt) return
    if (this.value?.version.key === current.key && this.now() - this.value.at < this.maxAgeMs) return
    this.pending = (async () => {
      try {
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
        this.value = { snapshot: result.snapshot, version: capturedVersion, at: this.now() }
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

  async read(): Promise<CrossProjectionRead> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (this.closed) throw new Error('cross_projection_closed')
      const current = await this.version(this.paths)
      this.refresh(current)
      if (this.value?.version.topologyKey === current.topologyKey) {
        return {
          snapshot: this.value.snapshot,
          refreshing: Boolean(this.pending) || this.value.version.key !== current.key,
          refreshFailed: this.failed,
        }
      }
      // On a cold start or a topology correction, wait for a verified new
      // generation. Never silently serve a known obsolete mountain layout.
      if (!this.pending) break
      await this.pending
    }
    throw new Error('cross_projection_unavailable')
  }

  close() {
    this.closed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.abort.abort()
    this.value = null
  }
}
