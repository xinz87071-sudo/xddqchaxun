import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { CurrentRegionCatalog, CurrentRegionDefinition, ReferenceUnionIndex, RegionRow } from '../src/localData/types.ts'
import { mergeFullUnionRegions } from '../src/localData/fullUnionPool.ts'
import { selectMountainReference } from '../src/localData/ownedCrossRegions.ts'
import { applyCurrentCatalogTierFloor } from './crossProjectionEngine.ts'
import { completeCurrentRegionBoundaries } from './completeCurrentRegionBoundaries.ts'
import { annotateExportServerSequence } from './exportServerSequence.ts'
import { annotateNumberedExportTopology } from './exportNumberedTopology.ts'
import { planCurrentRegionCatalog, readRegionMergeState } from './regionMergeCatalog.ts'
import { normaliseObservedMountainRanges } from './observedCrossCatalog.ts'

export interface SupremeInferredCatalogPaths {
  regions: string
  mountains: string
  reference: string
  state: string
}

interface InputFiles {
  regions: Buffer | null
  mountains: Buffer | null
  reference: Buffer | null
  state: Buffer | null
}

interface CatalogCacheEntry {
  version: string
  pending: Promise<CurrentRegionCatalog>
}

const catalogCache = new Map<string, CatalogCacheEntry>()
const FIXED_OBSERVED_AT = '1970-01-01T00:00:00.000Z'

async function readOptional(file: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function readInputs(paths: SupremeInferredCatalogPaths): Promise<InputFiles> {
  const [regions, mountains, reference, state] = await Promise.all([
    readOptional(paths.regions),
    readOptional(paths.mountains),
    readOptional(paths.reference),
    readOptional(paths.state),
  ])
  return { regions, mountains, reference, state }
}

function parseJson<T>(bytes: Buffer | null, fallback: T): T {
  if (bytes == null) return fallback
  try {
    return JSON.parse(bytes.toString('utf8')) as T
  } catch (error) {
    throw new Error('supreme_inferred_catalog_input_invalid', { cause: error })
  }
}

function versionFor(paths: SupremeInferredCatalogPaths, inputs: InputFiles): string {
  const hash = createHash('sha256')
  for (const name of ['regions', 'mountains', 'reference', 'state'] as const) {
    hash.update(name).update('\0').update(path.resolve(paths[name])).update('\0')
    hash.update(inputs[name] ?? Buffer.from('<missing>')).update('\0')
  }
  return hash.digest('hex')
}

function sameInput(left: Buffer | null, right: Buffer | null): boolean {
  return left == null ? right == null : right != null && left.equals(right)
}

function attachPredictionSequences(catalog: CurrentRegionCatalog, reference: ReferenceUnionIndex): CurrentRegionCatalog {
  const mountains = normaliseObservedMountainRanges(reference)
  const clones = new Map<CurrentRegionDefinition, CurrentRegionDefinition>()
  const annotate = (region: CurrentRegionDefinition): CurrentRegionDefinition => {
    const cached = clones.get(region)
    if (cached) return cached
    const { bid, eid } = region
    let result = region
    if (region.exportBoundarySource === 'reference_range' && region.exportServerSequence && bid != null && eid != null) {
      const first = mountains.filter(m => m.bid <= bid && bid <= m.eid)
      const last = mountains.filter(m => m.bid <= eid && eid <= m.eid)
      if (first.length === 1 && last.length === 1 && first[0].sequenceKey === last[0].sequenceKey) {
        const sequenceKey = first[0].sequenceKey
        result = { ...region, sequenceKey, sequenceBaseServerId: Number(sequenceKey.split(':').at(-1)) }
      }
    }
    clones.set(region, result)
    return result
  }
  return { ...catalog, regions: catalog.regions.map(annotate),
    currentBySourceId: new Map([...catalog.currentBySourceId].map(([id, row]) => [id, annotate(row)])),
    ...(catalog.currentByUnionId ? { currentByUnionId: new Map([...catalog.currentByUnionId].map(([id, row]) => [id, annotate(row)])) } : {}),
  }
}

async function buildCatalog(
  paths: SupremeInferredCatalogPaths,
  inputs: InputFiles,
): Promise<CurrentRegionCatalog> {
  const maintained = parseJson<RegionRow[]>(inputs.regions, [])
  const mountainFile = parseJson<ReferenceUnionIndex>(inputs.mountains, {})
  const reference = parseJson<ReferenceUnionIndex>(inputs.reference, {})
  const mountainReference = selectMountainReference(mountainFile, reference)
  const sourceRegions = mergeFullUnionRegions(reference, maintained)

  // An empty explicit member list is intentional: this catalogue is anchored
  // only to maintained/reference topology and saved inference, never live
  // member, rating, merge-event, or collection evidence.
  const plan = await planCurrentRegionCatalog({
    sourceRegions,
    dbPath: '',
    statePath: paths.state,
    members: [],
    mountainReference,
    observedAt: FIXED_OBSERVED_AT,
  })
  // planCurrentRegionCatalog is deliberately read-only, but it may describe a
  // proposed state update. Consumers of this loader receive the normalized
  // persisted state, not an unpersisted proposal.
  const persistedState = await readRegionMergeState(paths.state)
  if (!sameInput(inputs.state, await readOptional(paths.state))) {
    // planCurrentRegionCatalog reads this file independently. Do not associate
    // a result built across an atomic state replacement with the old version.
    throw new Error('supreme_inferred_catalog_input_changed')
  }
  const inferred: CurrentRegionCatalog = { ...plan.catalog, state: persistedState }
  const completed = completeCurrentRegionBoundaries(inferred, {
    reference,
    mountainReference,
    sourceRegions,
    members: [],
  })
  const tiered = applyCurrentCatalogTierFloor(completed, mountainReference)
  const indexed = annotateExportServerSequence(
    annotateNumberedExportTopology(tiered, reference, sourceRegions),
    mountainReference,
  )
  return attachPredictionSequences(indexed, mountainReference)
}

/**
 * Load a stable Supreme scope catalogue from maintained topology, reference
 * topology and persisted local inference only. The result is cached by the
 * content versions of those four files; it has no daily or TTL invalidation.
 */
export async function loadSupremeInferredCatalog(
  paths: SupremeInferredCatalogPaths,
): Promise<CurrentRegionCatalog> {
  const key = JSON.stringify([
    path.resolve(paths.regions),
    path.resolve(paths.mountains),
    path.resolve(paths.reference),
    path.resolve(paths.state),
  ])
  const inputs = await readInputs(paths)
  const version = versionFor(paths, inputs)
  const cached = catalogCache.get(key)
  if (cached?.version === version) return cached.pending

  let pending: Promise<CurrentRegionCatalog>
  pending = buildCatalog(paths, inputs).catch(error => {
    if (catalogCache.get(key)?.pending === pending) catalogCache.delete(key)
    throw error
  })
  catalogCache.set(key, { version, pending })
  return pending
}
