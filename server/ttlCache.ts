interface CacheEntry<T> {
  expiresAt: number
  value?: T
  version: string
  pending?: Promise<T>
}

/** Deduplicates concurrent work and retains a versioned result for a short TTL. */
export class TtlCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>()
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(ttlMs: number, now: () => number = () => Date.now()) {
    this.ttlMs = ttlMs
    this.now = now
  }

  getOrLoad(key: string, version: string, load: () => Promise<T> | T): Promise<T> {
    const current = this.entries.get(key)
    const timestamp = this.now()
    if (current?.version === version) {
      if (current.value !== undefined && current.expiresAt > timestamp) {
        return Promise.resolve(current.value)
      }
      if (current.pending) return current.pending
    }

    let pending: Promise<T>
    pending = Promise.resolve().then(load).then((value) => {
      this.entries.set(key, {
        value,
        version,
        expiresAt: this.now() + this.ttlMs,
      })
      return value
    }).catch((error: unknown) => {
      const latest = this.entries.get(key)
      if (latest?.pending === pending) this.entries.delete(key)
      throw error
    })

    this.entries.set(key, { version, expiresAt: 0, pending })
    return pending
  }

  clear() {
    this.entries.clear()
  }
}
