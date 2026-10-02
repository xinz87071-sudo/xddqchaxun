import fs from 'node:fs/promises'

export interface CrossProjectionPaths {
  db: string
  regions: string
  mountains: string
  reference: string
  full: string
  discoveries: string
  state: string
}

export interface CrossProjectionVersion {
  key: string
  topologyKey: string
  parts: Record<string, string>
}

export function crossProjectionVersion(parts: Record<string, string>): CrossProjectionVersion {
  return {
    key: JSON.stringify(parts),
    topologyKey: JSON.stringify(['regions', 'mountains', 'reference', 'discoveries', 'state']
      .map((name) => [name, parts[name]])),
    parts,
  }
}

export async function readCrossProjectionVersion(paths: CrossProjectionPaths): Promise<CrossProjectionVersion> {
  const files = { ...paths, wal: paths.db + '-wal' }
  const pairs = await Promise.all(Object.entries(files).map(async ([key, file]) => {
    try {
      const stat = await fs.stat(file, { bigint: true })
      // A read-only connection can materialize an empty WAL sidecar. It
      // contains no committed frames and must not trigger a refresh loop.
      if (key === 'wal' && stat.size === 0n) return [key, 'missing'] as const
      return [key, `${stat.size}:${stat.mtimeNs}:${stat.ino}`] as const
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return [key, 'missing'] as const
    }
  }))
  return crossProjectionVersion(Object.fromEntries(pairs))
}
