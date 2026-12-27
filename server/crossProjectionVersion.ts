import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

export interface CrossProjectionPaths {
  db: string
  regions: string
  mountains: string
  reference: string
  full: string
  discoveries: string
  state: string
  /** Derived storage is deliberately NOT one of the projection inputs. */
  projectionDb?: string
}

export interface CrossProjectionVersion {
  key: string
  topologyKey: string
  parts: Record<string, string>
}

export function crossProjectionVersion(parts: Record<string, string>): CrossProjectionVersion {
  return {
    key: JSON.stringify(parts),
    topologyKey: JSON.stringify(['algorithm', 'regions', 'mountains', 'reference', 'discoveries', 'state']
      .map((name) => [name, parts[name]])),
    parts,
  }
}

const hashes = new Map<string, { metadata: string; hash: string }>()

async function contentVersion(file: string): Promise<string> {
  try {
    const stat = await fs.stat(file, { bigint: true })
    const metadata = `${stat.size}:${stat.mtimeNs}:${stat.ino}`
    const cached = hashes.get(file)
    if (cached?.metadata === metadata) return cached.hash
    const hash = createHash('sha256').update(await fs.readFile(file)).digest('hex')
    hashes.set(file, { metadata, hash })
    return hash
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    hashes.delete(file)
    return 'missing'
  }
}

/** Code changes invalidate durable results as well as in-memory results. */
async function algorithmVersion(): Promise<string> {
  const bundled = new URL('./crossProjectionWorker.mjs', import.meta.url)
  const files = existsSync(bundled) ? [bundled] : [
    './crossProjectionWorker.ts', './crossProjectionEngine.ts', './crossProjectionVersion.ts',
    './regionMergeCatalog.ts', './regionMergeInference.ts', './regionMergeProjection.ts',
    './currentRegionTierFloor.ts',
    './futureMerge.ts', '../src/localData/exportScope.ts',
    './observedCrossCatalog.ts', './crossFallbackProjection.ts', './localRankings.ts',
    './exportNumberedTopology.ts', './exportServerSequence.ts', './completeCurrentRegionBoundaries.ts',
    '../src/localData/fullUnionPool.ts', '../src/localData/ownedCrossRegions.ts',
    '../src/localData/currentRegionOwnership.ts', '../src/localData/rankingAttributes.ts',
  ].map((name) => new URL(name, import.meta.url))
  const versions = await Promise.all(files.map((file) => contentVersion(fileURLToPath(file))))
  return createHash('sha256').update(JSON.stringify(versions)).digest('hex')
}

export async function readCrossProjectionVersion(paths: CrossProjectionPaths): Promise<CrossProjectionVersion> {
  const { db, regions, mountains, reference, full, discoveries, state } = paths
  const files = { db, regions, mountains, reference, full, discoveries, state, wal: db + '-wal' }
  const pairs = await Promise.all(Object.entries(files).map(async ([key, file]) => {
    try {
      const stat = await fs.stat(file, { bigint: true })
      // A read-only connection can materialize an empty WAL sidecar. It
      // contains no committed frames and must not trigger a refresh loop.
      if (key === 'wal' && stat.size === 0n) return [key, 'missing'] as const
      return [key, key === 'db' || key === 'wal'
        ? `${stat.size}:${stat.mtimeNs}:${stat.ino}` : await contentVersion(file)] as const
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return [key, 'missing'] as const
    }
  }))
  return crossProjectionVersion({ ...Object.fromEntries(pairs), algorithm: await algorithmVersion() })
}
