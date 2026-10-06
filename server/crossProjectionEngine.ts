import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type {
  CurrentRegionCatalog, FullUnionPoolArtifact, LocalCrossSnapshot,
  ReferenceUnionIndex, RegionMemberEvidenceRow, RegionMergeState, RegionRow,
} from '../src/localData/types.ts'
import {
  buildFullUnionSnapshots, mergeFullUnionMemberEvidenceResults, mergeFullUnionPoolHistory,
  mergeFullUnionRegions, mergeFullUnionResolvedNames, mergeRegistrationDiscoveryResults,
} from '../src/localData/fullUnionPool.ts'
import {
  buildMountainCatalog, buildOwnedCrossRegions, reprojectFallbackOwnedCrossRegions,
  selectMountainReference, type MountainCatalog, type OwnedCrossRegion,
} from '../src/localData/ownedCrossRegions.ts'
import type { RegistrationUnionSource } from './registrationDiscovery.ts'
import { planCurrentRegionCatalog, queryCurrentRegionMemberEvidence } from './regionMergeCatalog.ts'
import { queryLatestAlliancePowerRows } from './localRankings.ts'
import { createCurrentRegionGuildResolver, currentRegionRows } from './regionMergeProjection.ts'
import { buildCrossFallbackPlacements } from './crossFallbackProjection.ts'
import { annotateNumberedExportTopology } from './exportNumberedTopology.ts'
import { annotateExportServerSequence } from './exportServerSequence.ts'
import { completeCurrentRegionBoundaries } from './completeCurrentRegionBoundaries.ts'
import { readCrossProjectionVersion, type CrossProjectionPaths, type CrossProjectionVersion } from './crossProjectionVersion.ts'

export interface CrossProjectionDisplaySnapshot {
  rows: OwnedCrossRegion[]
  mountains: MountainCatalog
  /**
   * Compact current-region metadata for the public cross-server page.  This is
   * intentionally separate from `rows`: cards only contain regions with
   * collected, visible alliances, while this list keeps the complete current
   * catalog (including empty regions) without exposing ownership identities or
   * server ranges.
   */
  mergeRegions?: Array<{
    size: number | null
    minSid: number | null
    maxSid: number | null
  }>
  builtAt: string
}

export interface CrossProjectionSnapshot extends CrossProjectionDisplaySnapshot {
  catalog: CurrentRegionCatalog
  snapshots: LocalCrossSnapshot[]
  members: RegionMemberEvidenceRow[]
}

export interface CrossProjectionBuild {
  version: CrossProjectionVersion
  snapshot: CrossProjectionSnapshot
  stateUpdate: RegionMergeState | null
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as T }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    // Never replace the last good generation with a partially written JSON.
    throw new Error('cross_projection_input_invalid', { cause: error })
  }
}

/** Pure projection plus read-only input loading. No auth or secrets enter here. */
export async function buildCrossProjection(paths: CrossProjectionPaths): Promise<CrossProjectionBuild> {
  const version = await readCrossProjectionVersion(paths)
  const [maintained, mountainFile, reference, artifact, discovered] = await Promise.all([
    readJson<RegionRow[]>(paths.regions, []),
    readJson<ReferenceUnionIndex>(paths.mountains, {}),
    readJson<ReferenceUnionIndex>(paths.reference, {}),
    readJson<FullUnionPoolArtifact>(paths.full, {}),
    readJson<{ unions?: RegistrationUnionSource[] }>(paths.discoveries, {}),
  ])
  let members: RegionMemberEvidenceRow[] = []
  let history: ReturnType<typeof queryLatestAlliancePowerRows> = []
  if (fsSync.existsSync(paths.db)) {
    const db = new DatabaseSync(paths.db, { readOnly: true })
    try {
      // Both queries observe the same WAL snapshot even during collection.
      db.exec('BEGIN')
      members = queryCurrentRegionMemberEvidence(paths.db, db)
      history = queryLatestAlliancePowerRows(paths.db, db)
      db.exec('COMMIT')
    } finally { db.close() }
  }
  const mountainReference = selectMountainReference(mountainFile, reference)
  const sourceRegions = mergeFullUnionRegions(reference, maintained)
  const plan = await planCurrentRegionCatalog({
    sourceRegions,
    dbPath: paths.db, statePath: paths.state, members, mountainReference,
    observedAt: new Date().toISOString(),
  })
  const results = mergeFullUnionMemberEvidenceResults(mergeFullUnionResolvedNames(
    mergeRegistrationDiscoveryResults(mergeFullUnionPoolHistory(artifact, history), discovered.unions || []),
    discovered.unions || [],
  ), members)
  const snapshots = buildFullUnionSnapshots(reference, results, maintained)
  const catalog = annotateExportServerSequence(
    annotateNumberedExportTopology(completeCurrentRegionBoundaries(plan.catalog, {
      reference, mountainReference, sourceRegions, members,
    }), reference, sourceRegions), mountainReference,
  )
  const rows = buildOwnedCrossRegions(catalog.regions, snapshots.map((snapshot) => ({
    regionId: snapshot.regionId ?? 0, region: snapshot.region, output: snapshot.output,
  })), mountainReference)
  const covered = new Set(catalog.regions.flatMap((region) => region.sourceRegionIds))
  const rendered = new Set(rows.flatMap((region) => region.alliances.map((alliance) => alliance.unionId)))
  const resolveGuild = createCurrentRegionGuildResolver(catalog)
  const targets = snapshots.flatMap((snapshot) => (snapshot.output.topUnions || []).flatMap((union) => {
    const sourceRegionId = snapshot.regionId ?? 0
    const unionId = String(union.unionId ?? '').trim()
    if (sourceRegionId <= 0 || !unionId || covered.has(sourceRegionId) || rendered.has(unionId)) return []
    if (resolveGuild(sourceRegionId, unionId)) return []
    const serverId = Number(union.serverId)
    return [{ sourceRegionId, unionId, serverId: Number.isSafeInteger(serverId) ? serverId : null }]
  }))
  const projected = reprojectFallbackOwnedCrossRegions(rows, buildCrossFallbackPlacements({
    targets, members, mountainReference,
  }))
  const mergeRegions = catalog.regions.map(({ size, minSid, maxSid }) => ({
    size: size ?? null,
    minSid: minSid ?? null,
    maxSid: maxSid ?? null,
  }))
  return {
    version, stateUpdate: plan.stateUpdate,
    snapshot: {
      catalog, snapshots, members, rows: projected,
      mountains: buildMountainCatalog(currentRegionRows(catalog), mountainReference),
      mergeRegions,
      builtAt: new Date().toISOString(),
    },
  }
}
