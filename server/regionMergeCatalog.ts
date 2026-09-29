import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  REGION_MERGE_STATE_VERSION,
  type CurrentRegionCatalog,
  type MergeTier,
  type RegionMergeEvidence,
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

export function queryCurrentRegionMemberEvidence(dbPath: string): RegionMemberEvidenceRow[] {
  if (!fsSync.existsSync(dbPath)) return []
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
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
  } catch {
    return []
  } finally {
    db?.close()
  }
}

function isMergeTier(value: unknown): value is MergeTier {
  return value === 1 || value === 4 || value === 8 || value === 16 || value === 32
}

function normalizeEvidence(value: unknown): RegionMergeEvidence | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const minimumSize = Number(row.minimumSize)
  const unionId = text(row.unionId)
  const homeServerId = integer(row.homeServerId)
  const observedServerCount = integer(row.observedServerCount)
  const observedAt = text(row.observedAt)
  if (
    !isMergeTier(minimumSize)
    || !unionId
    || homeServerId == null
    || observedServerCount == null
    || observedServerCount < 0
    || !observedAt
  ) return null
  return {
    minimumSize,
    unionId,
    homeServerId,
    observedServerCount,
    observedAt,
  }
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
  return {
    state: {
      version: REGION_MERGE_STATE_VERSION,
      updatedAt: text(raw.updatedAt),
      regions,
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
): Promise<void> {
  const normalized = normalizeState(state)
  if (!normalized.valid) throw new Error('Invalid region merge state')
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temporary = file + '.' + process.pid + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(temporary, JSON.stringify(normalized.state, null, 2) + '\n', 'utf8')
    await fs.rename(temporary, file)
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
}

function stableRegions(state: RegionMergeState) {
  return JSON.stringify(
    Object.fromEntries(Object.entries(state.regions).sort(([left], [right]) => (
      Number(left) - Number(right)
    ))),
  )
}

async function refreshUnlocked(
  input: RefreshCurrentRegionCatalogInput,
): Promise<CurrentRegionCatalog> {
  const previous = await readRegionMergeStateResult(input.statePath)
  const inferred = inferCurrentRegionCatalog({
    sourceRegions: input.sourceRegions,
    members: queryCurrentRegionMemberEvidence(input.dbPath),
    previousState: previous.state,
    observedAt: input.observedAt,
  })
  const evidenceChanged = stableRegions(previous.state) !== stableRegions(inferred.nextState)
  let state = previous.state
  if (previous.rewriteLegacy || (previous.valid && evidenceChanged)) {
    await saveRegionMergeStateAtomic(input.statePath, inferred.nextState)
    state = inferred.nextState
  }
  return {
    regions: inferred.regions,
    currentBySourceId: inferred.currentBySourceId,
    state,
    diagnostics: inferred.diagnostics,
  }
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
