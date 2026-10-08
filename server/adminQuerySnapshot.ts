/** One versioned snapshot, one in-flight query, and a short failure cooldown. */
export class AdminQuerySnapshot<T> {
  private value?: { key: string; data: T; expiresAt: number }
  private failure?: { key: string; error: unknown; expiresAt: number }
  private pending?: { key: string; promise: Promise<T> }
  private readonly ttlMs: number
  private readonly failureTtlMs: number
  private readonly now: () => number

  constructor(
    ttlMs = Number.POSITIVE_INFINITY,
    failureTtlMs = 5_000,
    now = () => Date.now(),
  ) {
    this.ttlMs = ttlMs
    this.failureTtlMs = failureTtlMs
    this.now = now
  }

  get(key: string, load: () => Promise<T>): Promise<T> {
    if (this.value?.key === key && this.value.expiresAt > this.now()) {
      return Promise.resolve(this.value.data)
    }
    if (this.failure?.key === key && this.failure.expiresAt > this.now()) {
      return Promise.reject(this.failure.error)
    }
    const current = this.pending
    if (current) {
      if (current.key === key) return current.promise
      // Even a changed day/month waits for the old process instead of spawning
      // an unbounded set of queries against the same database.
      return current.promise.catch(() => undefined).then(() => this.get(key, load))
    }
    const promise = Promise.resolve().then(load).then((data) => {
      this.value = { key, data, expiresAt: this.now() + this.ttlMs }
      this.failure = undefined
      return data
    }, (error: unknown) => {
      this.failure = { key, error, expiresAt: this.now() + this.failureTtlMs }
      throw error
    }).finally(() => {
      if (this.pending?.promise === promise) this.pending = undefined
    })
    this.pending = { key, promise }
    return promise
  }
}
