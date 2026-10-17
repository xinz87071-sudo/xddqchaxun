import { createHash } from 'node:crypto'
import { buildMountainBounds } from '../src/localData/ownedCrossRegions.js'
import type { RegionRow } from '../src/localData/types.js'
import { SiteAuthError, type SiteAllianceIdentity } from './siteAuth.js'

const MAX_EXPLICIT_SELECTION = 400
const MAX_FILTER_EXCLUSIONS = 400

export interface RegistrationAllianceLike extends SiteAllianceIdentity {
  totalPower: string
  memberCount: number
}

export interface AllianceTagAdminCatalogRow extends RegistrationAllianceLike {
  minSid: number | null
  maxSid: number | null
  tag: { name: string; color: string } | null
}

export interface AllianceTagAdminFilter {
  query: string
  tagName: string
  minSid: number
  maxSid: number
}

export const UNTAGGED_ALLIANCE_TAG = '__untagged__'

interface AllianceSelectionKey {
  regionId: number
  unionId: string
}

function finiteInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && Number.isFinite(value)
    ? value
    : null
}

function positiveInteger(value: unknown): number | null {
  const parsed = finiteInteger(value)
  return parsed != null && parsed > 0 ? parsed : null
}

function allianceKey(value: AllianceSelectionKey): string {
  return `${value.regionId}:${value.unionId}`
}

function invalidSelection(message = '批量选择参数无效'): never {
  throw new SiteAuthError('invalid_selection', 400, message)
}

function parseSelectionKey(value: unknown): AllianceSelectionKey {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return invalidSelection('妖盟标识无效')
  }
  const record = value as Record<string, unknown>
  const regionId = positiveInteger(record.regionId)
  const unionId = typeof record.unionId === 'string' ? record.unionId.trim() : ''
  if (regionId == null || !/^\d{8,20}$/.test(unionId)) {
    return invalidSelection('妖盟标识无效')
  }
  return { regionId, unionId }
}

function parseSelectionKeys(
  value: unknown,
  limit: number,
  limitMessage: string,
): AllianceSelectionKey[] {
  if (!Array.isArray(value)) return invalidSelection()
  const unique = new Map<string, AllianceSelectionKey>()
  for (const entry of value) {
    const key = parseSelectionKey(entry)
    unique.set(allianceKey(key), key)
    if (unique.size > limit) return invalidSelection(limitMessage)
  }
  return [...unique.values()]
}

function parseFilter(value: unknown): AllianceTagAdminFilter {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalidSelection()
  const record = value as Record<string, unknown>
  const query = typeof record.query === 'string' ? record.query.trim() : null
  const tagName = record.tagName == null ? '' : typeof record.tagName === 'string' ? record.tagName.trim() : null
  const minSid = positiveInteger(record.minSid)
  const maxSid = positiveInteger(record.maxSid)
  if (query == null || tagName == null || minSid == null || maxSid == null || minSid > maxSid) {
    return invalidSelection('筛选条件无效')
  }
  return { query, tagName, minSid, maxSid }
}

function normalizedRegionBound(value: unknown): number | null {
  const parsed = finiteInteger(value)
  return parsed != null && parsed > 0 ? parsed : null
}

export function normalizeAllianceTagFilter(
  input: { query?: unknown; tagName?: unknown; sidMin?: unknown; sidMax?: unknown },
  catalog: { minSid: number; maxSid: number },
): AllianceTagAdminFilter {
  const catalogMin = positiveInteger(catalog.minSid)
  const catalogMax = positiveInteger(catalog.maxSid)
  if (catalogMin == null || catalogMax == null || catalogMin > catalogMax) {
    return invalidSelection('山头目录不可用')
  }
  if (input.query != null && typeof input.query !== 'string') {
    return invalidSelection('筛选条件无效')
  }
  if (input.tagName != null && typeof input.tagName !== 'string') {
    return invalidSelection('筛选条件无效')
  }
  const parseBound = (value: unknown, fallback: number) => {
    if (value == null || value === '') return fallback
    const parsed = typeof value === 'number' ? value : Number(value)
    if (!Number.isInteger(parsed) || !Number.isFinite(parsed)) {
      return invalidSelection('筛选条件无效')
    }
    return Math.min(catalogMax, Math.max(catalogMin, parsed))
  }
  const minSid = parseBound(input.sidMin, catalogMin)
  const maxSid = parseBound(input.sidMax, catalogMax)
  if (minSid > maxSid) return invalidSelection('筛选条件无效')
  return {
    query: typeof input.query === 'string' ? input.query.trim() : '',
    tagName: typeof input.tagName === 'string' ? input.tagName.trim() : '',
    minSid,
    maxSid,
  }
}

export function projectAllianceTagRows(
  alliances: RegistrationAllianceLike[],
  regions: RegionRow[],
  tags: ReadonlyMap<string, { tagName: string; tagColor: string }> = new Map(),
  resolveRegion?: (alliance: RegistrationAllianceLike) => RegionRow | null,
): AllianceTagAdminCatalogRow[] {
  const derivedBounds = buildMountainBounds(regions)
  const regionMap = new Map(regions.map((region) => [region.id, region]))

  return alliances.map((alliance) => {
    const region = resolveRegion ? resolveRegion(alliance) : regionMap.get(alliance.regionId)
    const derived = resolveRegion ? undefined : derivedBounds.get(alliance.regionId)
    const minSid = normalizedRegionBound(region?.min_sid) ?? derived?.minSid ?? null
    const maxSid = normalizedRegionBound(region?.max_sid) ?? derived?.maxSid ?? null
    const storedTag = tags.get(allianceKey(alliance))
    return {
      ...alliance,
      minSid,
      maxSid,
      tag: storedTag
        ? { name: storedTag.tagName, color: storedTag.tagColor }
        : null,
    }
  })
}

export function filterAllianceTagRows(
  rows: AllianceTagAdminCatalogRow[],
  filter: AllianceTagAdminFilter,
): AllianceTagAdminCatalogRow[] {
  const query = filter.query.trim().toLocaleLowerCase()
  const tagName = filter.tagName?.trim() || ''
  return rows.filter((row) => {
    if (row.minSid == null || row.maxSid == null) return false
    if (row.maxSid < filter.minSid || row.minSid > filter.maxSid) return false
    if (tagName === UNTAGGED_ALLIANCE_TAG ? row.tag !== null : tagName && row.tag?.name !== tagName) return false
    if (!query) return true
    return `${row.allianceName} ${row.unionId} ${row.regionName} ${row.tag?.name || ''}`
      .toLocaleLowerCase()
      .includes(query)
  })
}

export function allianceTagSelectionDigest(rows: AllianceTagAdminCatalogRow[]): string {
  const identities = rows
    .map((row) => allianceKey(row))
    .sort((left, right) => left.localeCompare(right, 'en'))
  return createHash('sha256').update(identities.join('\n')).digest('base64url')
}

export function resolveAllianceTagBatchTargets(
  rows: AllianceTagAdminCatalogRow[],
  selection: unknown,
  mountains?: { minSid: number; maxSid: number },
): AllianceTagAdminCatalogRow[] {
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) {
    return invalidSelection()
  }
  const record = selection as Record<string, unknown>
  const rowsByKey = new Map(rows.map((row) => [allianceKey(row), row]))

  if (record.mode === 'explicit') {
    const keys = parseSelectionKeys(
      record.keys,
      MAX_EXPLICIT_SELECTION,
      `一次最多选择 ${MAX_EXPLICIT_SELECTION} 个妖盟`,
    )
    if (keys.length === 0) {
      throw new SiteAuthError('empty_selection', 400, '请选择至少一个妖盟')
    }
    return keys.map((key) => {
      const row = rowsByKey.get(allianceKey(key))
      if (!row) throw new SiteAuthError('alliance_not_found', 404, '未找到所选妖盟')
      return row
    })
  }

  if (record.mode === 'all-filtered') {
    if (!record.filter || typeof record.filter !== 'object' || Array.isArray(record.filter)) {
      return invalidSelection('筛选条件无效')
    }
    const filterRecord = record.filter as Record<string, unknown>
    const filter = mountains
      ? normalizeAllianceTagFilter({
          query: filterRecord.query,
          tagName: filterRecord.tagName,
          sidMin: filterRecord.minSid,
          sidMax: filterRecord.maxSid,
        }, mountains)
      : parseFilter(filterRecord)
    const expectedTotal = finiteInteger(record.expectedTotal)
    if (expectedTotal == null || expectedTotal < 0) return invalidSelection('筛选结果数量无效')
    const expectedSelectionDigest = record.expectedSelectionDigest
    if (
      expectedSelectionDigest != null
      && (typeof expectedSelectionDigest !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(expectedSelectionDigest))
    ) {
      return invalidSelection('筛选结果摘要无效')
    }
    const excludedKeys = parseSelectionKeys(
      record.excludedKeys,
      MAX_FILTER_EXCLUSIONS,
      `一次最多排除 ${MAX_FILTER_EXCLUSIONS} 个妖盟`,
    )
    const matched = filterAllianceTagRows(rows, filter)
    if (matched.length !== expectedTotal) {
      throw new SiteAuthError('selection_changed', 409, '筛选结果已变化，请重新选择')
    }
    if (
      typeof expectedSelectionDigest === 'string'
      && allianceTagSelectionDigest(matched) !== expectedSelectionDigest
    ) {
      throw new SiteAuthError('selection_changed', 409, '筛选结果已变化，请重新选择')
    }
    const matchedByKey = new Map(matched.map((row) => [allianceKey(row), row]))
    for (const key of excludedKeys) {
      if (!matchedByKey.has(allianceKey(key))) {
        throw new SiteAuthError('invalid_selection', 400, '排除项不属于当前筛选结果')
      }
    }
    const excluded = new Set(excludedKeys.map(allianceKey))
    const targets = matched.filter((row) => !excluded.has(allianceKey(row)))
    if (targets.length === 0) {
      throw new SiteAuthError('empty_selection', 400, '请选择至少一个妖盟')
    }
    return targets
  }

  return invalidSelection('批量选择模式无效')
}
