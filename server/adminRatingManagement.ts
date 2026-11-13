import { spawn } from 'node:child_process'
import { RATING_COVERAGE_MISSING_TOLERANCE } from '../src/localData/ratingManagement.ts'
import type {
  AdminRatingManagement,
  RatingCoverageState,
  RatingManagementRegion,
  RatingManagementUnion,
} from '../src/localData/ratingManagement.ts'

const MAX_TARGETS = 20_000
const MAX_SOURCE_IDS_PER_TARGET = 128
const MAX_STDIN_BYTES = 2 * 1024 * 1024
const MAX_STDOUT_BYTES = 4 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 20_000
const MIN_TIMEOUT_MS = 15_000
const MAX_TIMEOUT_MS = 30_000

export interface AdminRatingManagementRegionInput {
  key: string
  regionId: number | null
  name: string
  minSid: number | null
  maxSid: number | null
  startMountainName: string | null
  endMountainName: string | null
  serverStart: number | null
  serverEnd: number | null
  size: number | null
  sortOrder: number
}

export interface AdminRatingManagementTargetInput {
  unionId: string
  name: string
  regionKey?: string | null
  sourceRegionIds: number[]
  homeSid?: number | null
  homeServerId?: number | null
}

export interface RatingManagementUnionCoverage {
  unionId: string
  rosterKnown: boolean
  totalMembers: number
  ratedMembers: number
  missingMembers: number
  lastRatedAt: string | null
  quotaStatus?: RatingManagementUnion['quotaStatus']
  quotaLimits?: number[] | null
  quotaObservedAt?: string | null
}

export interface AdminRatingManagementAccountInput {
  id: string
  label?: string
  regionId?: number | null
  ratingAccount?: boolean
  tokenStatus?: string
  hasLoginMaterial?: boolean
  serverStart?: number | null
  serverEnd?: number | null
  serverRange?: string | null
  manualRatingScope?: { minSid: number; maxSid: number; updatedAt?: string } | null
  updatedAt?: string | null
}

export interface BuildAdminRatingManagementInput {
  ratingMonth: string
  generatedAt: string
  dataAvailable: boolean
  message: string | null
  regions: readonly AdminRatingManagementRegionInput[]
  targets: readonly AdminRatingManagementTargetInput[]
  coverage: ReadonlyMap<string, RatingManagementUnionCoverage>
  accounts: readonly AdminRatingManagementAccountInput[]
}

export interface QueryAdminRatingManagementCoverageOptions {
  pythonCommand: string
  scriptPath: string
  dbPath: string
  ratingMonth: string
  targets: AdminRatingManagementTargetInput[]
  timeoutMs?: number
  evidenceRoot?: string
}

export interface QueryAdminRatingManagementCoverageResult {
  dataAvailable: boolean
  message: string | null
  coverage: Map<string, RatingManagementUnionCoverage>
}

const PYTHON_MESSAGES = new Set([
  'invalid_rating_month',
  'invalid_targets',
  'input_too_large',
  'history_database_unavailable',
  'rating_roster_tables_unavailable',
  'rating_month_sources_unavailable',
  'rating_query_failed',
])
const SAFE_MESSAGES = new Set([
  ...PYTHON_MESSAGES,
  'rating_coverage_invalid_request',
  'rating_coverage_input_too_large',
  'rating_coverage_timeout',
  'rating_coverage_spawn_failed',
  'rating_coverage_output_too_large',
  'rating_coverage_invalid_response',
  'rating_coverage_unavailable',
])

function safeMessage(value: unknown, fallback: string) {
  return typeof value === 'string' && SAFE_MESSAGES.has(value) ? value : fallback
}

function integer(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return null
  return value
}

function positiveInteger(value: unknown): number | null {
  const parsed = integer(value)
  return parsed != null && parsed > 0 ? parsed : null
}

function cleanText(value: unknown, maxLength = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

function canonicalRange(startValue: unknown, endValue: unknown) {
  const start = positiveInteger(startValue)
  const end = positiveInteger(endValue)
  if (start == null || end == null || end < start) return null
  return { start, end }
}

function mountainRange(minValue: unknown, maxValue: unknown) {
  const minSid = positiveInteger(minValue)
  const maxSid = positiveInteger(maxValue)
  return minSid != null && maxSid != null && maxSid >= minSid ? { minSid, maxSid } : null
}

function normalizeSourceIds(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length > MAX_SOURCE_IDS_PER_TARGET) return null
  const result = new Set<number>()
  for (const item of value) {
    const id = positiveInteger(item)
    if (id == null) return null
    result.add(id)
  }
  return [...result].sort((left, right) => left - right)
}

function validMonth(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
}

function normalizeCoverage(value: unknown, expectedUnionId: string): RatingManagementUnionCoverage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (row.unionId !== expectedUnionId || typeof row.rosterKnown !== 'boolean') return null
  const limits = Array.isArray(row.quotaLimits) && row.quotaLimits.length === 4
    && row.quotaLimits.every(value => Number.isSafeInteger(value) && value >= 0 && value <= 200)
    ? row.quotaLimits as number[] : null
  const observedAt = cleanText(row.quotaObservedAt, 64)
  const quotaStatus = row.quotaStatus === 'complete' && limits && Number.isFinite(Date.parse(observedAt))
    ? 'complete' as const : row.quotaStatus === 'missing' ? 'missing' as const : 'unknown' as const
  const quota = row.quotaStatus === undefined ? {} : {
    quotaStatus, quotaLimits: quotaStatus === 'complete' ? limits : null,
    quotaObservedAt: quotaStatus === 'complete' ? observedAt : null,
  }
  if (!row.rosterKnown) {
    return {
      unionId: expectedUnionId,
      rosterKnown: false,
      totalMembers: 0,
      ratedMembers: 0,
      missingMembers: 0,
      lastRatedAt: null,
      ...quota,
    }
  }
  const totalMembers = integer(row.totalMembers)
  const ratedMembers = integer(row.ratedMembers)
  const missingMembers = integer(row.missingMembers)
  if (
    totalMembers == null || ratedMembers == null || missingMembers == null
    || totalMembers <= 0 || ratedMembers < 0 || missingMembers < 0
    || ratedMembers > totalMembers || missingMembers > totalMembers
    || ratedMembers + missingMembers !== totalMembers
  ) return null
  const lastRatedAt = typeof row.lastRatedAt === 'string' && row.lastRatedAt.length <= 64
    ? row.lastRatedAt
    : null
  return { unionId: expectedUnionId, rosterKnown: true, totalMembers, ratedMembers, missingMembers, lastRatedAt, ...quota }
}

interface NormalizedTarget {
  unionId: string
  name: string
  regionKey: string | null
  sourceRegionIds: number[]
  homeSid: number | null
  unmapped: boolean
}

interface NormalizedRegion {
  dto: Omit<RatingManagementRegion, 'state' | 'totalUnions' | 'missingUnions' | 'unknownUnions' | 'totalMembers' | 'ratedMembers' | 'missingMembers' | 'candidateAccountCount' | 'suggestedAccountCount' | 'unions'>
  sortOrder: number
  range: { start: number; end: number } | null
  mountains: { minSid: number; maxSid: number } | null
}

interface MutableRegion {
  region: NormalizedRegion
  unions: RatingManagementUnion[]
  unknownUnions: number
  missingUnions: number
  totalMembers: number
  ratedMembers: number
  missingMembers: number
}

function normalizeTargets(targets: readonly AdminRatingManagementTargetInput[]): NormalizedTarget[] {
  const grouped = new Map<string, Array<NormalizedTarget>>()
  for (const target of targets) {
    if (!target || typeof target !== 'object') continue
    const unionId = cleanText(target.unionId, 32)
    if (!unionId) continue
    const sourceRegionIds = normalizeSourceIds(target.sourceRegionIds)
    const regionKey = target.regionKey == null ? null : cleanText(target.regionKey, 160) || null
    const homeSid = positiveInteger(target.homeSid)
    const candidate: NormalizedTarget = {
      unionId,
      name: cleanText(target.name, 160) || unionId,
      regionKey,
      sourceRegionIds: sourceRegionIds || [],
      homeSid,
      unmapped: sourceRegionIds == null || regionKey === 'unmapped',
    }
    const existing = grouped.get(unionId) || []
    existing.push(candidate)
    grouped.set(unionId, existing)
  }

  return [...grouped.entries()].map(([, rows]) => {
    const first = rows[0]
    const agrees = rows.every((row) => (
      row.name === first.name
      && row.regionKey === first.regionKey
      && row.sourceRegionIds.join(',') === first.sourceRegionIds.join(',')
      && row.homeSid === first.homeSid
      && row.unmapped === first.unmapped
    ))
    if (!agrees) return { ...first, regionKey: null, sourceRegionIds: [], unmapped: true }
    return first
  }).sort((left, right) => left.unionId.localeCompare(right.unionId))
}

function normalizeRegions(regions: readonly AdminRatingManagementRegionInput[]): NormalizedRegion[] {
  const seen = new Set<string>()
  const rows: NormalizedRegion[] = []
  for (const region of regions) {
    if (!region || typeof region !== 'object') continue
    const key = cleanText(region.key, 160)
    if (!key || seen.has(key)) continue
    seen.add(key)
    const range = canonicalRange(region.serverStart, region.serverEnd)
    const mountains = mountainRange(region.minSid, region.maxSid)
    const dto: NormalizedRegion['dto'] = {
      key,
      regionId: positiveInteger(region.regionId),
      name: cleanText(region.name, 160) || key,
      minSid: mountains?.minSid ?? null,
      maxSid: mountains?.maxSid ?? null,
      startMountainName: cleanText(region.startMountainName, 100) || null,
      endMountainName: cleanText(region.endMountainName, 100) || null,
      serverStart: range?.start ?? null,
      serverEnd: range?.end ?? null,
      size: positiveInteger(region.size),
    }
    rows.push({
      dto,
      sortOrder: Number.isFinite(region.sortOrder) ? region.sortOrder : Number.MAX_SAFE_INTEGER,
      range,
      mountains,
    })
  }
  return rows.sort((left, right) => left.sortOrder - right.sortOrder || left.dto.key.localeCompare(right.dto.key))
}

function resolveTargetRegion(target: NormalizedTarget, regions: readonly NormalizedRegion[]): NormalizedRegion | null {
  if (target.unmapped) return null
  if (target.regionKey) return regions.find((region) => region.dto.key === target.regionKey) || null
  if (target.homeSid == null) return null
  const matches = regions.filter((region) => (
    region.mountains != null
    && target.homeSid! >= region.mountains.minSid
    && target.homeSid! <= region.mountains.maxSid
  ))
  return matches.length === 1 ? matches[0] : null
}

function stateFor(unions: readonly RatingManagementUnion[], unknownUnions: number): RatingCoverageState {
  if (unions.length === 0) return 'no_targets'
  if (unknownUnions > 0) return 'unknown'
  const totalMembers = unions.reduce((total, union) => total + union.totalMembers, 0)
  const ratedMembers = unions.reduce((total, union) => total + union.ratedMembers, 0)
  const missingMembers = unions.reduce((total, union) => total + union.missingMembers, 0)
  if (totalMembers <= 0 || ratedMembers + missingMembers !== totalMembers) return 'unknown'
  if (unions.some(union => union.backfillReason != null)) {
    if (unions.some(union => !union.backfillReason || union.backfillReason === 'unknown')) return 'unknown'
    if (ratedMembers === 0) return 'missing'
    return unions.every(union => union.backfillReason === 'complete') ? 'complete' : 'partial'
  }
  if (ratedMembers === 0) return 'missing'
  return missingMembers <= RATING_COVERAGE_MISSING_TOLERANCE ? 'complete' : 'partial'
}

function exactAccountServerRange(account: AdminRatingManagementAccountInput) {
  const numericStart = account.serverStart == null ? null : positiveInteger(account.serverStart)
  const numericEnd = account.serverEnd == null ? null : positiveInteger(account.serverEnd)
  const rawRange = cleanText(account.serverRange, 120)
  const match = rawRange.match(/^(\d+)\s*-\s*(\d+)$/)
  const textStart = match ? positiveInteger(Number(match[1])) : null
  const textEnd = match ? positiveInteger(Number(match[2])) : null
  if ((numericStart == null) !== (numericEnd == null)) return null
  const explicit = numericStart != null && numericEnd != null
    ? canonicalRange(numericStart, numericEnd)
    : null
  const fromText = textStart != null && textEnd != null ? canonicalRange(textStart, textEnd) : null
  if (rawRange && !fromText) return null
  if (explicit && fromText && (explicit.start !== fromText.start || explicit.end !== fromText.end)) return null
  return explicit || fromText
}

function timestampOrder(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function routeSlotWinners(accounts: readonly AdminRatingManagementAccountInput[]) {
  const slots = new Map<number, AdminRatingManagementAccountInput[]>()
  for (const account of accounts) {
    if (account?.ratingAccount !== true) continue
    const regionId = positiveInteger(account.regionId)
    if (regionId == null) continue
    const current = slots.get(regionId) || []
    current.push(account)
    slots.set(regionId, current)
  }

  const winners: AdminRatingManagementAccountInput[] = []
  for (const rows of slots.values()) {
    const times = rows.map((row) => timestampOrder(row.updatedAt))
    if (rows.length === 1) {
      winners.push(rows[0])
      continue
    }
    if (times.some((time) => time == null)) continue
    const latest = Math.max(...times as number[])
    const newest = rows.filter((_, index) => times[index] === latest)
    const ids = new Set(newest.map((row) => cleanText(row.id, 160)))
    if (ids.size !== 1 || ![...ids][0]) continue
    const configurations = new Set(newest.map((row) => JSON.stringify({
      range: exactAccountServerRange(row),
      tokenStatus: row.tokenStatus,
      hasLoginMaterial: row.hasLoginMaterial,
      manualScope: row.manualRatingScope
        ? [row.manualRatingScope.minSid, row.manualRatingScope.maxSid, row.manualRatingScope.updatedAt]
        : null,
    })))
    if (configurations.size !== 1) continue
    winners.push(newest[0])
  }
  return winners
}

function candidateIdsForRegion(
  region: NormalizedRegion,
  targets: readonly NormalizedTarget[],
  accounts: readonly AdminRatingManagementAccountInput[],
  allRegions: readonly NormalizedRegion[],
) {
  if (!region.range) return new Set<string>()
  const uniqueRangeMatches = allRegions.filter((candidate) => (
    candidate.range?.start === region.range?.start && candidate.range?.end === region.range?.end
  ))
  if (uniqueRangeMatches.length !== 1) return new Set<string>()

  const missingTargets = targets.filter((target) => (
    !target.unmapped
    && target.regionKey === region.dto.key
  ))
  const allowedSourceIds = new Set<number>(missingTargets.flatMap((target) => target.sourceRegionIds))
  if (region.dto.regionId != null) allowedSourceIds.add(region.dto.regionId)

  const ids = new Set<string>()
  for (const account of routeSlotWinners(accounts)) {
    const id = cleanText(account.id, 160)
    if (
      !id
      || account.tokenStatus !== 'valid'
      || account.hasLoginMaterial !== true
      || !allowedSourceIds.has(positiveInteger(account.regionId) || -1)
    ) continue
    const accountRange = exactAccountServerRange(account)
    if (accountRange?.start === region.range.start && accountRange.end === region.range.end) ids.add(id)
  }

  const mountains = region.mountains
  if (mountains) {
    for (const account of accounts) {
      const id = cleanText(account?.id, 160)
      const scope = account?.manualRatingScope
      if (
        !id
        || account.tokenStatus !== 'valid'
        || account.hasLoginMaterial !== true
        || !scope
        || !Number.isSafeInteger(scope.minSid)
        || !Number.isSafeInteger(scope.maxSid)
        || scope.minSid > mountains.minSid
        || scope.maxSid < mountains.maxSid
        || scope.maxSid < scope.minSid
      ) continue
      // Manual scope is a mountain-SID interval, not a server-ID range. It is
      // only a candidate when it contains the whole canonical range.
      ids.add(id)
    }
  }
  return ids
}

/** Build a conservative current-month planning view; estimates are not account minima or permission proofs. */
export function buildAdminRatingManagement(input: BuildAdminRatingManagementInput): AdminRatingManagement {
  const regions = normalizeRegions(input.regions || [])
  const targets = normalizeTargets(input.targets || [])
  const regionByKey = new Map(regions.map((region) => [region.dto.key, region]))
  const mutable = new Map<string, MutableRegion>()
  for (const region of regions) {
    mutable.set(region.dto.key, {
      region,
      unions: [],
      unknownUnions: 0,
      missingUnions: 0,
      totalMembers: 0,
      ratedMembers: 0,
      missingMembers: 0,
    })
  }
  const unmappedUnions: RatingManagementUnion[] = []

  for (const target of targets) {
    const resolved = resolveTargetRegion(target, regions)
    if (!resolved || !regionByKey.has(resolved.dto.key)) {
      const aggregate = input.dataAvailable ? normalizeCoverage(input.coverage.get(target.unionId), target.unionId) : null
      const row = unionFromCoverage(target, aggregate)
      unmappedUnions.push(row)
      continue
    }
    const aggregate = input.dataAvailable ? normalizeCoverage(input.coverage.get(target.unionId), target.unionId) : null
    const row = unionFromCoverage(target, aggregate)
    const bucket = mutable.get(resolved.dto.key)!
    bucket.unions.push(row)
    addUnion(bucket, row)
  }

  const outputRegions: RatingManagementRegion[] = []
  const candidatesForSummary = new Set<string>()
  let missingRegions = 0
  let completeRegions = 0
  let unknownRegions = 0
  let estimatedAccounts = 0
  let unassignedRegions = 0
  let totalMembers = 0
  let ratedMembers = 0
  let missingMembers = 0

  for (const bucket of mutable.values()) {
    const state = stateFor(bucket.unions, bucket.unknownUnions)
    const hasUnknown = state === 'unknown'
    const isMissing = state === 'missing' || state === 'partial'
    const rangeMatches = bucket.region.range
      ? regions.filter((candidate) => (
        candidate.range?.start === bucket.region.range?.start
        && candidate.range?.end === bucket.region.range?.end
      ))
      : []
    const uniquePhysicalRange = rangeMatches.length === 1
    const suggestedAccountCount = state === 'complete' || state === 'no_targets'
      ? 0
      : isMissing && !hasUnknown && uniquePhysicalRange
        ? 1
        : null
    const candidateIds = isMissing && suggestedAccountCount != null
      ? candidateIdsForRegion(bucket.region, targets, input.accounts || [], regions)
      : new Set<string>()
    for (const candidateId of candidateIds) candidatesForSummary.add(candidateId)
    if (state === 'complete') completeRegions += 1
    if (state === 'unknown') unknownRegions += 1
    // Combined coverage includes verified cap gaps, even with no member deficit.
    if (isMissing || (hasUnknown && bucket.missingUnions > 0)) missingRegions += 1
    if (suggestedAccountCount != null) estimatedAccounts += suggestedAccountCount
    if (isMissing && suggestedAccountCount != null && candidateIds.size === 0) unassignedRegions += 1
    totalMembers += bucket.totalMembers
    ratedMembers += bucket.ratedMembers
    missingMembers += bucket.missingMembers
    outputRegions.push({
      ...bucket.region.dto,
      state,
      totalUnions: bucket.unions.length,
      missingUnions: bucket.missingUnions,
      unknownUnions: bucket.unknownUnions,
      totalMembers: bucket.totalMembers,
      ratedMembers: bucket.ratedMembers,
      missingMembers: bucket.missingMembers,
      candidateAccountCount: candidateIds.size,
      suggestedAccountCount,
      unions: bucket.unions,
    })
  }

  if (unmappedUnions.length > 0) {
    const unmappedRegion: RatingManagementRegion = {
      key: 'unmapped',
      regionId: null,
      name: '未映射当前跨区',
      minSid: null,
      maxSid: null,
      startMountainName: null,
      endMountainName: null,
      serverStart: null,
      serverEnd: null,
      size: null,
      state: 'unknown',
      totalUnions: unmappedUnions.length,
      missingUnions: unmappedUnions.filter((row) => (row.rosterKnown && row.missingMembers > 0) || row.quotaStatus === 'missing').length,
      unknownUnions: unmappedUnions.filter((row) => !row.rosterKnown || row.quotaStatus === 'unknown').length,
      totalMembers: sumKnown(unmappedUnions, 'totalMembers'),
      ratedMembers: sumKnown(unmappedUnions, 'ratedMembers'),
      missingMembers: sumKnown(unmappedUnions, 'missingMembers'),
      candidateAccountCount: 0,
      suggestedAccountCount: null,
      unions: unmappedUnions,
    }
    outputRegions.push(unmappedRegion)
    totalMembers += unmappedRegion.totalMembers
    ratedMembers += unmappedRegion.ratedMembers
    missingMembers += unmappedRegion.missingMembers
  }

  return {
    ratingMonth: validMonth(input.ratingMonth) ? input.ratingMonth : '',
    generatedAt: cleanText(input.generatedAt, 64),
    dataAvailable: input.dataAvailable === true,
    message: input.dataAvailable === true ? null : safeMessage(input.message, 'rating_coverage_unavailable'),
    summary: {
      totalRegions: regions.length,
      missingRegions,
      completeRegions,
      unknownRegions,
      unmappedUnions: unmappedUnions.length,
      totalUnions: targets.length,
      totalMembers,
      ratedMembers,
      missingMembers,
      estimatedAccounts,
      candidateAccounts: candidatesForSummary.size,
      unassignedRegions,
    },
    regions: outputRegions,
  }
}

function unionFromCoverage(target: NormalizedTarget, coverage: RatingManagementUnionCoverage | null): RatingManagementUnion {
  return {
    unionId: target.unionId,
    name: target.name,
    totalMembers: coverage?.rosterKnown ? coverage.totalMembers : 0,
    ratedMembers: coverage?.rosterKnown ? coverage.ratedMembers : 0,
    missingMembers: coverage?.rosterKnown ? coverage.missingMembers : 0,
    rosterKnown: coverage?.rosterKnown === true,
    lastRatedAt: coverage?.rosterKnown ? coverage.lastRatedAt : null,
    ...(coverage?.quotaStatus ? {
      quotaStatus: coverage.quotaStatus,
      quotaLimits: coverage.quotaLimits,
      quotaObservedAt: coverage.quotaObservedAt,
      backfillReason: !coverage.rosterKnown || coverage.quotaStatus === 'unknown' ? 'unknown'
        : coverage.missingMembers > 0
          ? coverage.quotaStatus === 'missing' ? 'both_missing' : 'rating_missing'
          : coverage.quotaStatus === 'missing' ? 'quota_missing' : 'complete',
    } : {}),
  }
}

function addUnion(bucket: MutableRegion, row: RatingManagementUnion) {
  if (!row.rosterKnown) {
    bucket.unknownUnions += 1
    if (row.quotaStatus === 'missing') bucket.missingUnions += 1
    return
  }
  bucket.totalMembers += row.totalMembers
  bucket.ratedMembers += row.ratedMembers
  bucket.missingMembers += row.missingMembers
  if (row.quotaStatus === 'unknown') bucket.unknownUnions += 1
  if (row.missingMembers > 0 || row.quotaStatus === 'missing') bucket.missingUnions += 1
}

function sumKnown(unions: readonly RatingManagementUnion[], key: 'totalMembers' | 'ratedMembers' | 'missingMembers') {
  return unions.reduce((total, row) => total + (row.rosterKnown ? row[key] : 0), 0)
}

function safeScriptRow(value: unknown): RatingManagementUnionCoverage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const unionId = cleanText(row.unionId, 32)
  return unionId ? normalizeCoverage(row, unionId) : null
}

function unavailable(message: string): QueryAdminRatingManagementCoverageResult {
  return { dataAvailable: false, message, coverage: new Map() }
}

/** Run the read-only Python SQLite aggregate without blocking Node's event loop. */
export async function queryAdminRatingManagementCoverage(
  options: QueryAdminRatingManagementCoverageOptions,
): Promise<QueryAdminRatingManagementCoverageResult> {
  const { pythonCommand, scriptPath, dbPath, ratingMonth, targets, evidenceRoot } = options
  if (
    !cleanText(pythonCommand, 1024)
    || !cleanText(scriptPath, 4096)
    || !cleanText(dbPath, 4096)
    || !validMonth(ratingMonth)
    || !Array.isArray(targets)
    || targets.length > MAX_TARGETS
  ) return unavailable('rating_coverage_invalid_request')

  const requestTargets: Array<{ unionId: string; sourceRegionIds: number[]; homeServerId?: number | null }> = []
  for (const target of targets) {
    const unionId = cleanText(target?.unionId, 32)
    const sourceRegionIds = normalizeSourceIds(target?.sourceRegionIds)
    if (!unionId || sourceRegionIds == null) return unavailable('rating_coverage_invalid_request')
    requestTargets.push({ unionId, sourceRegionIds, ...(evidenceRoot ? { homeServerId: positiveInteger(target.homeServerId) } : {}) })
  }
  const input = JSON.stringify({ targets: requestTargets })
  if (Buffer.byteLength(input, 'utf8') > MAX_STDIN_BYTES) return unavailable('rating_coverage_input_too_large')

  const timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Number.isFinite(options.timeoutMs) ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS))
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(pythonCommand, [scriptPath, '--db-path', dbPath, '--rating-month', ratingMonth,
        ...(evidenceRoot ? ['--evidence-root', evidenceRoot] : [])], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      })
    } catch {
      resolve(unavailable('rating_coverage_spawn_failed'))
      return
    }

    let settled = false
    let outputBytes = 0
    const output: Buffer[] = []
    const finish = (result: QueryAdminRatingManagementCoverageResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(unavailable('rating_coverage_timeout'))
    }, timeoutMs)

    child.on('error', () => finish(unavailable('rating_coverage_spawn_failed')))
    child.stdout.on('data', (chunk: Buffer | string) => {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      outputBytes += part.length
      if (outputBytes > MAX_STDOUT_BYTES) {
        child.kill()
        finish(unavailable('rating_coverage_output_too_large'))
        return
      }
      output.push(part)
    })
    child.on('close', (code) => {
      if (settled) return
      if (code !== 0) {
        finish(unavailable('rating_coverage_unavailable'))
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(Buffer.concat(output).toString('utf8'))
      } catch {
        finish(unavailable('rating_coverage_invalid_response'))
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        finish(unavailable('rating_coverage_invalid_response'))
        return
      }
      const response = parsed as Record<string, unknown>
      if (response.dataAvailable !== true) {
        finish(unavailable(safeMessage(response.message, 'rating_coverage_unavailable')))
        return
      }
      if (!Array.isArray(response.rows)) {
        finish(unavailable('rating_coverage_invalid_response'))
        return
      }
      const coverage = new Map<string, RatingManagementUnionCoverage>()
      const expected = new Set(requestTargets.map((target) => target.unionId))
      for (const raw of response.rows) {
        const row = safeScriptRow(raw)
        if (!row || !expected.has(row.unionId) || coverage.has(row.unionId)) {
          finish(unavailable('rating_coverage_invalid_response'))
          return
        }
        coverage.set(row.unionId, row)
      }
      if ([...expected].some((unionId) => !coverage.has(unionId))) {
        finish(unavailable('rating_coverage_invalid_response'))
        return
      }
      finish({ dataAvailable: true, message: null, coverage })
    })

    child.stdin.on('error', () => finish(unavailable('rating_coverage_unavailable')))
    child.stdin.end(input, 'utf8')
  })
}
