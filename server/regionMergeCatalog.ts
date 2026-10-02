import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  REGION_MERGE_STATE_VERSION,
  type CurrentRegionCatalog,
  type MergeTier,
  type ReferenceUnionIndex,
  type RegionMergeEvidence,
  type RegionMergeInvalidation,
  type RegionMergeObservedEvidence,
  type RegionMergeObservedRegion,
  type RegionMergeState,
  type RegionRow,
} from '../src/localData/types.ts'
import {
  inferCurrentRegionCatalog,
  type RegionMemberEvidenceRow,
} from './regionMergeInference.ts'

const EMPTY_STATE: RegionMergeState = {
  version: REGION_MERGE_STATE_VERSION,
  updatedAt: '',
  regions: {},
}

const LEGACY_REGION_MERGE_STATE_VERSION = 1

interface StateReadResult {
  state: RegionMergeState
  valid: boolean
  rewriteLegacy: boolean
}

interface RefreshCurrentRegionCatalogInput {
  sourceRegions: RegionRow[]
  dbPath: string
  statePath: string
  observedAt: string
  members?: RegionMemberEvidenceRow[]
  mountainReference?: Pick<ReferenceUnionIndex, 'mountains'>
}

const refreshes = new Map<string, Promise<CurrentRegionCatalog>>()

function fileVersion(file: string) {
  try {
    const stat = fsSync.statSync(file)
    return String(stat.size) + ':' + String(stat.mtimeMs)
  } catch {
    return 'missing'
  }
}

export function regionMemberEvidenceVersion(dbPath: string): string {
  return fileVersion(dbPath) + '|' + fileVersion(dbPath + '-wal')
}

function integer(value: unknown): number | null {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function text(value: unknown): string {
  return value == null ? '' : String(value).trim()
}

function tableExists(db: DatabaseSync, table: string): boolean {
  return Boolean(db.prepare(
    "select 1 from sqlite_master where type='table' and name=? limit 1",
  ).get(table))
}

export function queryCurrentRegionMemberEvidence(dbPath: string, snapshotDb?: DatabaseSync): RegionMemberEvidenceRow[] {
  if (!fsSync.existsSync(dbPath)) return []
  let db: DatabaseSync | null = null
  try {
    db = snapshotDb ?? new DatabaseSync(dbPath, { readOnly: true })
    if (!tableExists(db, 'member_union_status')) return []
    const rows = db.prepare(
      [
        'select region_id, union_id, server_id, last_seen_at',
        'from member_union_status',
        'where departed_at is null',
        'and server_id is not null',
      ].join(' '),
    ).all() as Array<Record<string, unknown>>
    return rows.flatMap((row) => {
      const regionId = integer(row.region_id)
      const unionId = text(row.union_id)
      const serverId = integer(row.server_id)
      if (regionId == null || !unionId || serverId == null) return []
      return [{
        regionId,
        unionId,
        serverId,
        lastSeenAt: text(row.last_seen_at),
      }]
    })
  } catch (error) {
    if (snapshotDb) throw error
    return []
  } finally {
    if (!snapshotDb) db?.close()
  }
}

function isMergeTier(value: unknown): value is MergeTier {
  return value === 1 || value === 4 || value === 8 || value === 16 || value === 32
}

function mergeTierForObservedCount(count: number): MergeTier {
  if (count > 16) return 32
  if (count > 8) return 16
  if (count > 4) return 8
  if (count > 1) return 4
  return 1
}

function normalizeEvidence(value: unknown): RegionMergeEvidence | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const minimumSize = Number(row.minimumSize)
  const unionId = text(row.unionId)
  const homeServerId = integer(row.homeServerId)
  const observedServerCount = integer(row.observedServerCount)
  const observedAt = text(row.observedAt)
  const correctionRequired = row.correctionRequired === true
  if (
    !isMergeTier(minimumSize)
    || !unionId
    || homeServerId == null
    || observedServerCount == null
    || observedServerCount < 0
    || !observedAt
    || (row.correctionRequired != null && typeof row.correctionRequired !== 'boolean')
  ) return null
  return {
    minimumSize,
    unionId,
    homeServerId,
    observedServerCount,
    observedAt,
    ...(correctionRequired ? { correctionRequired: true } : {}),
  }
}

function normalizeObservedEvidence(value: unknown): RegionMergeObservedEvidence | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const sourceRegionId = integer(row.sourceRegionId)
  const unionId = text(row.unionId)
  const homeServerId = integer(row.homeServerId)
  const observedServerCount = integer(row.observedServerCount)
  const observedAt = text(row.observedAt)
  if (
    sourceRegionId == null
    || sourceRegionId < 0
    || !unionId
    || homeServerId == null
    || observedServerCount == null
    || observedServerCount < 1
    || !observedAt
  ) return null
  return { sourceRegionId, unionId, homeServerId, observedServerCount, observedAt }
}

function normalizeObservedRegion(value: unknown): RegionMergeObservedRegion | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const sequenceKey = text(row.sequenceKey)
  const bid = integer(row.bid)
  const eid = integer(row.eid)
  const size = integer(row.size)
  const name = text(row.name)
  const displayName = text(row.displayName) || name
  const sortOrder = integer(row.sortOrder)
  const minSid = row.minSid == null ? null : integer(row.minSid)
  const maxSid = row.maxSid == null ? null : integer(row.maxSid)
  if (
    !sequenceKey
    || bid == null
    || eid == null
    || !isMergeTier(size)
    || eid < bid
    || String(bid).length !== String(eid).length
    || eid - bid + 1 !== size
    || !name
    || sortOrder == null
    || (row.minSid != null && minSid == null)
    || (row.maxSid != null && maxSid == null)
    || !Array.isArray(row.sourceRegionIds)
    || !Array.isArray(row.unionIds)
    || !Array.isArray(row.observations)
  ) return null
  const sourceRegionIds = row.sourceRegionIds.map(integer)
  if (sourceRegionIds.some((value) => value == null || value < 0)) return null
  const uniqueSourceRegionIds = [...new Set(sourceRegionIds as number[])].sort((left, right) => left - right)
  const unionIds = row.unionIds.map(text)
  if (unionIds.some((value) => !value)) return null
  const uniqueUnionIds = [...new Set(unionIds)].sort()
  const observations = row.observations.map(normalizeObservedEvidence)
  if (observations.some((value) => value == null) || !observations.length) return null
  const normalizedObservations = observations as RegionMergeObservedEvidence[]
  if (normalizedObservations.some((observation) => (
    !uniqueSourceRegionIds.includes(observation.sourceRegionId)
    || !uniqueUnionIds.includes(observation.unionId)
    || observation.homeServerId < bid
    || observation.homeServerId > eid
    || observation.observedServerCount > size
  ))) return null
  // A canonical range may have several direct guild observations.  One guild
  // can have sparse membership while another proves the full tier; requiring
  // every observation to support the tier would reject that valid union.
  if (!normalizedObservations.some((observation) => mergeTierForObservedCount(observation.observedServerCount) >= size)) return null
  return {
    sequenceKey,
    bid,
    eid,
    size,
    ...(row.boundaryEvidence === 'member_span' ? { boundaryEvidence: 'member_span' as const } : {}),
    name,
    displayName,
    sortOrder,
    minSid,
    maxSid,
    sourceRegionIds: uniqueSourceRegionIds,
    unionIds: uniqueUnionIds,
    observations: normalizedObservations,
  }
}

function normalizeInvalidation(value: unknown): RegionMergeInvalidation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const sourceRegionId = integer(row.sourceRegionId)
  const unionId = row.unionId == null ? undefined : text(row.unionId)
  const reason = text(row.reason)
  const invalidatedAt = text(row.invalidatedAt)
  const replacementKey = row.replacementKey == null ? undefined : text(row.replacementKey)
  if (
    sourceRegionId == null
    || sourceRegionId < 0
    || (row.unionId != null && !unionId)
    || !reason
    || !invalidatedAt
    || (row.replacementKey != null && !replacementKey)
  ) return null
  return { sourceRegionId, ...(unionId ? { unionId } : {}), reason, invalidatedAt, ...(replacementKey ? { replacementKey } : {}) }
}

function normalizeState(value: unknown): StateReadResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { state: { ...EMPTY_STATE, regions: {} }, valid: false, rewriteLegacy: false }
  }
  const raw = value as Record<string, unknown>
  if (
    (raw.version !== REGION_MERGE_STATE_VERSION && raw.version !== LEGACY_REGION_MERGE_STATE_VERSION)
    || !raw.regions
    || typeof raw.regions !== 'object'
    || Array.isArray(raw.regions)
  ) {
    return { state: { ...EMPTY_STATE, regions: {} }, valid: false, rewriteLegacy: false }
  }
  const regions: RegionMergeState['regions'] = {}
  let valid = true
  for (const [regionId, evidenceValue] of Object.entries(raw.regions as Record<string, unknown>)) {
    if (!/^\d+$/.test(regionId)) {
      valid = false
      continue
    }
    const evidence = normalizeEvidence(evidenceValue)
    if (!evidence) {
      valid = false
      continue
    }
    regions[regionId] = evidence
  }
  if (!valid) {
    return { state: { ...EMPTY_STATE, regions: {} }, valid: false, rewriteLegacy: false }
  }
  if (raw.version === LEGACY_REGION_MERGE_STATE_VERSION) {
    return { state: { ...EMPTY_STATE, regions: {} }, valid: false, rewriteLegacy: true }
  }
  let observedRegions: RegionMergeState['observedRegions'] | undefined
  if (raw.observedRegions != null) {
    if (
      typeof raw.observedRegions !== 'object'
      || Array.isArray(raw.observedRegions)
    ) return { state: { ...EMPTY_STATE, regions: {} }, valid: false, rewriteLegacy: false }
    observedRegions = {}
    for (const [key, observedValue] of Object.entries(raw.observedRegions as Record<string, unknown>)) {
      if (!key) return { state: { ...EMPTY_STATE, regions: {} }, valid: false, rewriteLegacy: false }
      const observed = normalizeObservedRegion(observedValue)
      if (!observed) return { state: { ...EMPTY_STATE, regions: {} }, valid: false, rewriteLegacy: false }
      observedRegions[key] = observed
    }
  }
  let invalidatedEvidence: RegionMergeState['invalidatedEvidence'] | undefined
  if (raw.invalidatedEvidence != null) {
    if (
      typeof raw.invalidatedEvidence !== 'object'
      || Array.isArray(raw.invalidatedEvidence)
    ) return { state: { ...EMPTY_STATE, regions: {} }, valid: false, rewriteLegacy: false }
    invalidatedEvidence = {}
    for (const [key, invalidationValue] of Object.entries(raw.invalidatedEvidence as Record<string, unknown>)) {
      if (!key) return { state: { ...EMPTY_STATE, regions: {} }, valid: false, rewriteLegacy: false }
      const invalidation = normalizeInvalidation(invalidationValue)
      if (!invalidation) return { state: { ...EMPTY_STATE, regions: {} }, valid: false, rewriteLegacy: false }
      invalidatedEvidence[key] = invalidation
    }
  }
  return {
    state: {
      version: REGION_MERGE_STATE_VERSION,
      updatedAt: text(raw.updatedAt),
      regions,
      ...(observedRegions ? { observedRegions } : {}),
      ...(invalidatedEvidence ? { invalidatedEvidence } : {}),
    },
    valid,
    rewriteLegacy: false,
  }
}

async function readRegionMergeStateResult(file: string): Promise<StateReadResult> {
  try {
    return normalizeState(JSON.parse(await fs.readFile(file, 'utf8')))
  } catch (error) {
    const missing = Boolean(
      error
      && typeof error === 'object'
      && 'code' in error
      && (error as { code?: unknown }).code === 'ENOENT',
    )
    return {
      state: { ...EMPTY_STATE, regions: {} },
      valid: missing,
      rewriteLegacy: false,
    }
  }
}

export async function readRegionMergeState(file: string): Promise<RegionMergeState> {
  return (await readRegionMergeStateResult(file)).state
}

export async function saveRegionMergeStateAtomic(
  file: string,
  state: RegionMergeState,
  isCurrent?: () => Promise<boolean>,
): Promise<boolean> {
  const normalized = normalizeState(state)
  if (!normalized.valid) throw new Error('Invalid region merge state')
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temporary = file + '.' + process.pid + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(temporary, JSON.stringify(normalized.state, null, 2) + '\n', 'utf8')
    if (isCurrent && !await isCurrent()) return false
    await fs.rename(temporary, file)
    return true
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
}

function stableRegions(state: RegionMergeState) {
  return JSON.stringify(
    {
      regions: Object.fromEntries(Object.entries(state.regions).sort(([left], [right]) => (
        Number(left) - Number(right)
      ))),
      observedRegions: Object.fromEntries(Object.entries(state.observedRegions || {}).sort(([left], [right]) => (
        left.localeCompare(right)
      ))),
      invalidatedEvidence: Object.fromEntries(Object.entries(state.invalidatedEvidence || {}).sort(([left], [right]) => (
        left.localeCompare(right)
      ))),
    },
  )
}

/** Compute the unchanged business rules without writing persisted state. */
export async function planCurrentRegionCatalog(
  input: RefreshCurrentRegionCatalogInput,
): Promise<{ catalog: CurrentRegionCatalog; stateUpdate: RegionMergeState | null }> {
  const previous = await readRegionMergeStateResult(input.statePath)
  const inferred = inferCurrentRegionCatalog({
    sourceRegions: input.sourceRegions,
    members: input.members ?? queryCurrentRegionMemberEvidence(input.dbPath),
    previousState: previous.state,
    observedAt: input.observedAt,
    mountainReference: input.mountainReference,
  })
  // Compare the representation that the atomic writer actually persists.
  // Inference can enumerate identity sets in source order, while persistence
  // sorts/deduplicates them. Comparing raw inference to normalized storage
  // would rewrite unchanged evidence and invalidate every versioned cache.
  const normalizedNext = normalizeState(inferred.nextState)
  const evidenceChanged = !normalizedNext.valid
    || stableRegions(previous.state) !== stableRegions(normalizedNext.state)
  const stateUpdate = previous.rewriteLegacy || (previous.valid && evidenceChanged)
    ? inferred.nextState : null
  return {
    stateUpdate,
    catalog: {
      regions: inferred.regions,
      currentBySourceId: inferred.currentBySourceId,
      ...(inferred.currentByUnionId ? { currentByUnionId: inferred.currentByUnionId } : {}),
      state: stateUpdate ?? previous.state,
      diagnostics: inferred.diagnostics,
    },
  }
}

async function refreshUnlocked(input: RefreshCurrentRegionCatalogInput): Promise<CurrentRegionCatalog> {
  const plan = await planCurrentRegionCatalog(input)
  if (plan.stateUpdate) await saveRegionMergeStateAtomic(input.statePath, plan.stateUpdate)
  return plan.catalog
}

export function refreshCurrentRegionCatalog(
  input: RefreshCurrentRegionCatalogInput,
): Promise<CurrentRegionCatalog> {
  const key = path.resolve(input.statePath)
  const current = refreshes.get(key)
  if (current) return current
  let pending: Promise<CurrentRegionCatalog>
  pending = refreshUnlocked(input).finally(() => {
    if (refreshes.get(key) === pending) refreshes.delete(key)
  })
  refreshes.set(key, pending)
  return pending
}
