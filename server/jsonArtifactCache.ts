import fs from 'node:fs/promises'

interface ArtifactVersion {
  size: number
  version: string
}

interface CacheOptions {
  maxBytes?: number
  maxEntries?: number
  stat?: (file: string) => Promise<ArtifactVersion | null>
  read?: (file: string) => Promise<string>
}

const MISSING = Symbol('missing JSON artifact')

/** Bound retained source bytes and entry count, not which artifacts may be read. */
export function createJsonArtifactCache({
  maxBytes = 12 * 1024 * 1024,
  maxEntries = 96,
  stat = async file => {
    const info = await fs.stat(file, { bigint: true })
    return { size: Number(info.size), version: `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` }
  },
  read = file => fs.readFile(file, 'utf8'),
}: CacheOptions = {}) {
  interface Entry extends ArtifactVersion { value: unknown }
  const entries = new Map<string, Entry>()
  const pending = new Map<string, { version: string; promise: Promise<unknown> }>()
  let retainedBytes = 0

  function remove(file: string) {
    const entry = entries.get(file)
    if (!entry) return
    entries.delete(file)
    retainedBytes -= entry.size
  }

  return {
    async read<T>(file: string, fallback: T): Promise<T> {
      const current = await stat(file).catch(() => null)
      if (!current) {
        remove(file)
        pending.delete(file)
        return fallback
      }
      const cached = entries.get(file)
      if (cached?.version === current.version) {
        entries.delete(file)
        entries.set(file, cached)
        return cached.value as T
      }
      remove(file)

      let load = pending.get(file)
      if (load?.version !== current.version) {
        const promise: Promise<unknown> = Promise.resolve().then(() => read(file))
          .then(text => {
            const value: unknown = JSON.parse(text)
            const size = Buffer.byteLength(text)
            // Only the latest observed revision can enter the cache.
            if (pending.get(file)?.promise === promise && size <= maxBytes && maxEntries > 0) {
              while (retainedBytes + size > maxBytes || entries.size >= maxEntries) {
                const oldest = entries.keys().next()
                if (oldest.done) break
                remove(oldest.value)
              }
              entries.set(file, { version: current.version, size, value })
              retainedBytes += size
            }
            return value
          }).catch(() => MISSING).finally(() => {
            if (pending.get(file)?.promise === promise) pending.delete(file)
          })
        load = { version: current.version, promise }
        pending.set(file, load)
      }
      const result = await load.promise
      return result === MISSING ? fallback : result as T
    },
  }
}
