/** Keep the reservation outside the storage queue: callers must see a conflicting
 * edit even while it waits for the shared, atomic roster transaction. */
export function createManualRatingScopeWrites(
  storage: { run<T>(operation: () => Promise<T>): Promise<T> },
  collecting: ReadonlyMap<string, string>,
) {
  const pending = new Map<string, Promise<void>>()
  return {
    has: (id: string) => pending.has(id),
    // Combined plans read one roster snapshot, not a succession of single-account reads.
    async settled() { await Promise.all([...pending.values()]) },
    async run<T>(id: string, busy: () => T, operation: () => Promise<T>): Promise<T> {
      if (pending.has(id) || collecting.has(id)) return busy()
      let release!: () => void
      pending.set(id, new Promise<void>(resolve => { release = resolve }))
      try {
        return await storage.run(async () => collecting.has(id) ? busy() : operation())
      } finally {
        pending.delete(id)
        release()
      }
    },
  }
}
