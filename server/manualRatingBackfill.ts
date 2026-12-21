import { createHash } from 'node:crypto'
import { sanitizeLoginDiagnostics } from '../src/localData/loginDiagnostics.js'
import type { PhysicalServer } from '../src/localData/physicalServerIndex.ts'
import type { ManualRatingBackfillJob as ManualRatingBackfillJobDto, StoredCrossAccount } from '../src/localData/types.ts'

/** A persisted, inclusive responsibility range for one cross-server account. */
export interface ManualRatingScope {
  minSid: number
  maxSid: number
  updatedAt: string
}

/** A source region row used to derive the server-to-mountain projection. */
export interface SourceRegion {
  id?: number
  name?: string
  displayName?: string
  display_name?: string
  bid?: number | string | null
  eid?: number | string | null
  serverStart?: number | string | null
  serverEnd?: number | string | null
  serverRange?: string | null
  minSid?: number | null
  maxSid?: number | null
  min_sid?: number | null
  max_sid?: number | null
  mountains?: MountainCatalogRow[]
  [key: string]: unknown
}

/** A public mountain row. Optional server bounds are accepted when a catalog provides them. */
export interface MountainCatalogRow {
  sid: number
  name: string
  bid?: number | string | null
  eid?: number | string | null
  serverStart?: number | string | null
  serverEnd?: number | string | null
  serverRange?: string | null
  serverId?: number | string | null
  [key: string]: unknown
}

export interface ManualRatingTarget {
  targetSid: number
  targetRegionId: number
  targetUnionId: string
  targetServerId: number
  unionName: string
}

/** Canonical server integration row. Aliases are deliberately not accepted. */
export interface ManualRatingCatalogTargetRow {
  unionId: string
  regionId: number
  serverId: number
  unionName: string
}

export interface BuildManualRatingTargetsInput {
  catalog: readonly unknown[]
  regions: readonly SourceRegion[]
  mountains: readonly MountainCatalogRow[]
  physicalServers?: ReadonlyMap<number, PhysicalServer>
}

export interface SnapshotInput {
  schemaVersion?: number
  jobId: string
  generatedAt: string
  requestedMinSid?: number
  requestedMaxSid?: number
  minSid?: number
  maxSid?: number
  catalogDigest?: string
  exclusionDigest?: string
  targets?: readonly ManualRatingTarget[]
  catalog?: unknown
  exclusions?: unknown
  [key: string]: unknown
}

export interface ManualRatingTargetSnapshot {
  schemaVersion: number
  jobId: string
  generatedAt: string
  catalogDigest: string
  exclusionDigest: string
  requestedMinSid: number
  requestedMaxSid: number
  targets: ManualRatingTarget[]
  sha256: string
}

/** Safe account projection consumed by the pure coverage function. */
export interface SafeManualAccount {
  id: string
  label?: string
  ratingAccount: boolean
  tokenStatus: string
  hasLoginMaterial: boolean
  manualRatingScope?: ManualRatingScope | null
  homeMountainSid?: number | null
  homeMountainName?: string | null
  [key: string]: unknown
}

export interface ManualRatingRange {
  minSid: number
  maxSid: number
}

export interface CoverageInput {
  minSid?: number
  maxSid?: number
  requestedMinSid?: number
  requestedMaxSid?: number
  targets?: readonly ManualRatingTarget[]
  accounts?: readonly SafeManualAccount[]
  [key: string]: unknown
}

export interface ManualRatingCoverage {
  minSid: number
  maxSid: number
  requestedMinSid: number
  requestedMaxSid: number
  targets: ManualRatingTarget[]
  accounts: SafeManualAccount[]
  coveredRanges: ManualRatingRange[]
  unassignedRanges: ManualRatingRange[]
  noTargetRanges: ManualRatingRange[]
  targetMountainTotal: number
  targetUnionTotal: number
  participatingAccountCount: number
}

export interface ManualRatingCoverageProjection {
  schemaVersion: 1
  requestedMinSid: number
  requestedMaxSid: number
  catalogMaxSid: number
  targetMountainTotal: number
  targetUnionTotal: number
  participatingAccountCount: number
  unconfiguredAccountCount: number
  accounts: Array<{
    id: string
    label: string
    homeMountainSid: number | null
    homeMountainName: string | null
    manualRatingScope: ManualRatingScope
  }>
  coveredRanges: ManualRatingRange[]
  unassignedRanges: ManualRatingRange[]
  noTargetRanges: ManualRatingRange[]
  currentCompleteMissingRanges: ManualRatingRange[]
  pendingBackfillRanges?: ManualRatingRange[]
  backfillDataAvailable?: boolean
  currentNoTargetRanges: ManualRatingRange[]
  uncheckedRanges: ManualRatingRange[]
  lastCheckedAt: string | null
  ratingMonth: string
}

export interface ManualRatingCurrentStateSummary {
  currentCompleteMissingRanges: ManualRatingRange[]
  currentNoTargetRanges: ManualRatingRange[]
  uncheckedRanges: ManualRatingRange[]
  lastCheckedAt: string | null
  ratingMonth: string
}

/** Derive the current month's mountain state from actual stored rating observations. */
export function buildManualRatingObservedStateSummary(
  targets: readonly ManualRatingTarget[],
  successfulKeys: ReadonlySet<string>,
  minSid: number,
  maxSid: number,
  ratingMonth = currentManualRatingMonth(),
): ManualRatingCurrentStateSummary {
  assertRange(minSid, maxSid, '目标山头范围')
  const bySid = new Map<number, Set<string>>()
  for (const target of targets) {
    if (target.targetSid < minSid || target.targetSid > maxSid) continue
    const keys = bySid.get(target.targetSid) || new Set<string>()
    keys.add(`${target.targetRegionId}:${target.targetUnionId}`)
    bySid.set(target.targetSid, keys)
  }
  const completeMissing: number[] = []
  const noTarget: number[] = []
  for (let sid = minSid; sid <= maxSid; sid += 1) {
    const keys = bySid.get(sid)
    if (!keys || keys.size === 0) noTarget.push(sid)
    else if (![...keys].some((key) => successfulKeys.has(key))) completeMissing.push(sid)
  }
  return {
    currentCompleteMissingRanges: rangesFromSids(completeMissing),
    currentNoTargetRanges: rangesFromSids(noTarget),
    uncheckedRanges: [],
    lastCheckedAt: null,
    ratingMonth,
  }
}

/** Beijing calendar month used by the monthly rating cycle. */
export function currentManualRatingMonth(now = new Date()): string {
  if (Number.isNaN(now.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
  }).formatToParts(now)
  const year = parts.find((part) => part.type === 'year')?.value || '1970'
  const month = parts.find((part) => part.type === 'month')?.value || '01'
  return `${year}-${month}`
}

export interface ManualRatingMemberRating {
  playerId: string | number
  rate: number
  [key: string]: unknown
}

export interface ManualRatingAttempt {
  accountId?: string
  accountLabel?: string
  target?: Partial<ManualRatingTarget>
  targetSid?: number
  targetRegionId?: number
  targetUnionId?: string
  targetServerId?: number
  unionName?: string
  status: string
  /** True only after the rating transaction for this attempt committed. */
  persisted?: boolean
  finishedAt: string
  attemptSequence: number
  memberRatings?: readonly ManualRatingMemberRating[]
  members?: readonly ManualRatingMemberRating[]
  ratings?: readonly ManualRatingMemberRating[]
  [key: string]: unknown
}

export interface ManualRatingUnionResult {
  key: string
  targetSid: number
  targetRegionId: number
  targetUnionId: string
  targetServerId: number
  unionName: string
  status: 'success' | 'failed'
  attempts: ManualRatingAttempt[]
  memberRatings: ManualRatingMemberRating[]
}

export interface MissingSummary {
  completeMissingRanges: ManualRatingRange[]
  noTargetRanges: ManualRatingRange[]
}

export type ManualBackfillMountainStatus = 'complete_missing' | 'has_success' | 'no_target'

export interface ManualBackfillMountainState {
  sid: number
  status: ManualBackfillMountainStatus
  jobId: string
  checkedAt: string
  targetUnionCount: number
  successUnionCount: number
  targetSnapshotSha256: string
}

export interface ManualBackfillState {
  schemaVersion: 1
  updatedAt: string
  mountains: Record<string, ManualBackfillMountainState>
}

export interface ManualRatingBackfillJob {
  jobId?: string
  id?: string
  status: string
  phase?: string
  checkedAt?: string
  finishedAt?: string
  completedAt?: string
  updatedAt?: string
  generatedAt?: string
  requestedMinSid?: number
  requestedMaxSid?: number
  minSid?: number
  maxSid?: number
  targetSnapshotSha256?: string
  targetSnapshot?: { sha256?: string; targets?: readonly ManualRatingTarget[] }
  targets?: readonly ManualRatingTarget[]
  successfulKeys?: ReadonlySet<string> | readonly string[]
  results?: readonly ManualRatingUnionResult[]
  [key: string]: unknown
}

export type ManualRatingBackfillStatus = 'pending' | 'running' | 'completed' | 'completed_with_failures' | 'failed'

const MANUAL_RATING_BACKFILL_STATUSES = new Set<ManualRatingBackfillStatus>([
  'pending',
  'running',
  'completed',
  'completed_with_failures',
  'failed',
])

const MANUAL_RATING_BACKFILL_TERMINAL_STATUSES = new Set<ManualRatingBackfillStatus>([
  'completed',
  'completed_with_failures',
  'failed',
])

interface NormalizedTarget extends ManualRatingTarget {
  key: string
}

interface ServerBounds {
  start: number
  end: number
}

interface MountainCandidate {
  sid: number
  name: string
}

interface MountainCandidateRange extends ServerBounds {
  candidates: MountainCandidate[]
}

interface ExplicitMountainLayout {
  bounds: ServerBounds
  segments: Array<MountainSegment & { candidate: MountainCandidate }>
  offsetMin: number
  offsetMax: number
}

export type AccountHomeMountainResolver = (
  account: Pick<StoredCrossAccount, 'serverId'>,
) => { sid: number; name: string } | null

function text(value: unknown): string {
  return value == null ? '' : String(value).trim()
}

function integer(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return null
  const parsed = Number(value.trim())
  return Number.isSafeInteger(parsed) ? parsed : null
}

function positiveInteger(value: unknown): number | null {
  const parsed = integer(value)
  return parsed != null && parsed > 0 ? parsed : null
}

function assertRange(minSid: number, maxSid: number, label = '山头范围'): void {
  if (!Number.isSafeInteger(minSid) || !Number.isSafeInteger(maxSid) || minSid < 1 || minSid > maxSid) {
    throw new RangeError(`${label}端点必须是正整数且起点不大于终点`)
  }
}

function cloneScope(scope: ManualRatingScope): ManualRatingScope {
  return { minSid: scope.minSid, maxSid: scope.maxSid, updatedAt: scope.updatedAt }
}

function cloneAccount(account: SafeManualAccount): SafeManualAccount {
  return {
    ...account,
    ...(account.manualRatingScope ? { manualRatingScope: cloneScope(account.manualRatingScope) } : {}),
  }
}

/** Validate a user-supplied inclusive range without coercing decimal or text endpoints. */
export function normalizeManualRatingScope(input: unknown, catalogMaxSid: number): { minSid: number; maxSid: number } {
  if (!Number.isSafeInteger(catalogMaxSid) || catalogMaxSid < 1) throw new RangeError('当前最大山头号无效')
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RangeError('手动补评级范围无效')
  const row = input as Record<string, unknown>
  if (typeof row.minSid !== 'number' || typeof row.maxSid !== 'number') {
    throw new RangeError('手动补评级范围端点必须是整数')
  }
  const minSid = row.minSid
  const maxSid = row.maxSid
  if (!Number.isSafeInteger(minSid) || !Number.isSafeInteger(maxSid)) {
    throw new RangeError('手动补评级范围端点必须是整数')
  }
  if (minSid < 1 || maxSid < minSid || maxSid > catalogMaxSid) {
    throw new RangeError('手动补评级范围超出当前山头目录')
  }
  return { minSid, maxSid }
}

/** Strict query parser; decimals, signs, whitespace and leading zeroes are rejected. */
export function parseManualRatingQueryRange(
  minSidRaw: string | null,
  maxSidRaw: string | null,
  catalogMaxSid: number,
): { minSid: number; maxSid: number } {
  if (!minSidRaw || !maxSidRaw || !/^[1-9]\d*$/.test(minSidRaw) || !/^[1-9]\d*$/.test(maxSidRaw)) {
    throw new RangeError('目标山头范围端点必须是正整数')
  }
  return normalizeManualRatingScope({ minSid: Number(minSidRaw), maxSid: Number(maxSidRaw) }, catalogMaxSid)
}

function serverBounds(value: Record<string, unknown>): ServerBounds | null {
  const directPairs: Array<[unknown, unknown]> = [
    [value.bid, value.eid],
    [value.serverStart, value.serverEnd],
    [value.server_start, value.server_end],
    [value.start, value.end],
    [value.minServerId, value.maxServerId],
    [value.min_server_id, value.max_server_id],
  ]
  for (const [startRaw, endRaw] of directPairs) {
    const start = positiveInteger(startRaw)
    const end = positiveInteger(endRaw)
    if (start != null && end != null && end >= start) return { start, end }
  }
  const range = text(value.serverRange ?? value.server_range ?? value.range)
  const match = range.match(/^(\d+)\s*[-~至]\s*(\d+)$/)
  if (match) {
    const start = positiveInteger(match[1])
    const end = positiveInteger(match[2])
    if (start != null && end != null && end >= start) return { start, end }
  }
  const single = positiveInteger(value.serverId ?? value.server_id)
  return single == null ? null : { start: single, end: single }
}

function mountainName(value: unknown): string {
  return text(value).replace(/\s+/g, '')
}

function mountainNameKey(value: unknown): string {
  return mountainName(value).replace(/山$/u, '').toLocaleLowerCase()
}

interface MountainSegment {
  /** null is the explicit X/unknown placeholder; its span is still positional. */
  name: string | null
  first: number
  last: number
}

function parseMountainSegments(value: unknown): MountainSegment[] {
  const raw = text(value)
  if (!raw) return []
  const parsed = raw.split('-').map((part) => {
    const match = part.trim().match(/^([^\d]+?)(\d+)?(?:服)?$/u)
    if (!match) return null
    const name = mountainName(match[1])
    if (!name) return null
    const suffix = match[2] ? Number(match[2]) : null
    return { name: /^x$/iu.test(name) ? null : name, suffix }
  }).filter((segment): segment is { name: string | null; suffix: number | null } => segment != null)
  if (!parsed.length) return []
  if (
    parsed.length === 2
    && parsed[0].name === parsed[1].name
    && parsed[0].name != null
  ) {
    const first = parsed[0].suffix ?? 1
    const last = parsed[1].suffix ?? 20
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first) return []
    return [{ name: parsed[0].name, first, last }]
  }
  return parsed.map((segment, index) => {
    const first = index === 0 ? segment.suffix ?? 1 : 1
    const last = index === parsed.length - 1 ? segment.suffix ?? 20 : 20
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first) return null
    return { name: segment.name, first, last }
  }).filter((segment): segment is MountainSegment => segment != null)
}

function normalizedMountainCandidate(sidValue: unknown, nameValue: unknown): MountainCandidate | null {
  const sid = positiveInteger(sidValue)
  const name = mountainName(nameValue)
  return sid != null && name ? { sid, name } : null
}

function pushCandidateRange(
  ranges: MountainCandidateRange[],
  bounds: ServerBounds | null,
  candidates: readonly MountainCandidate[],
): void {
  if (!bounds || !candidates.length) return
  ranges.push({
    start: bounds.start,
    end: bounds.end,
    candidates: candidates.map((candidate) => ({ ...candidate })),
  })
}

function explicitMountainSidBounds(region: SourceRegion): { minSid: number; maxSid: number } | null {
  const minSid = positiveInteger(region.minSid ?? region.min_sid)
  const maxSid = positiveInteger(region.maxSid ?? region.max_sid)
  return minSid != null && maxSid != null && maxSid >= minSid ? { minSid, maxSid } : null
}

function buildExplicitMountainLayout(
  region: SourceRegion,
  candidatesByName: ReadonlyMap<string, MountainCandidate[]>,
): ExplicitMountainLayout | null {
  const sidBounds = explicitMountainSidBounds(region)
  const bounds = serverBounds(region as unknown as Record<string, unknown>)
  if (!sidBounds || !bounds || String(bounds.start).length !== String(bounds.end).length) return null

  const parsed = parseMountainSegments(region.name ?? region.displayName ?? region.display_name)
  if (parsed.length !== sidBounds.maxSid - sidBounds.minSid + 1) return null
  const segments: ExplicitMountainLayout['segments'] = []
  for (let index = 0; index < parsed.length; index += 1) {
    const segment = parsed[index]
    if (!segment.name) return null
    const expectedSid = sidBounds.minSid + index
    const matches = (candidatesByName.get(mountainNameKey(segment.name)) || [])
      .filter((candidate) => candidate.sid === expectedSid)
    if (matches.length !== 1) return null
    segments.push({ ...segment, candidate: matches[0] })
  }

  const first = segments[0]
  const last = segments.at(-1)
  if (!first || !last) return null
  const absoluteStart = (first.candidate.sid - 1) * 20 + first.first
  const absoluteEnd = (last.candidate.sid - 1) * 20 + last.last
  const offsetMin = bounds.end - absoluteEnd
  const offsetMax = bounds.start - absoluteStart
  if (offsetMin > offsetMax || offsetMax - offsetMin > 128) return null
  return { bounds, segments, offsetMin, offsetMax }
}

function inferredLayoutOffset(
  layout: ExplicitMountainLayout,
  support: ReadonlyMap<number, number>,
): number | null {
  let bestOffset: number | null = null
  let bestSupport = 0
  let tied = false
  for (let offset = layout.offsetMin; offset <= layout.offsetMax; offset += 1) {
    const count = support.get(offset) || 0
    if (count > bestSupport) {
      bestOffset = offset
      bestSupport = count
      tied = false
    } else if (count === bestSupport && count > 0) {
      tied = true
    }
  }
  if (layout.offsetMin === layout.offsetMax) return layout.offsetMin
  return bestSupport >= 2 && !tied ? bestOffset : null
}

/**
 * Resolve the account's complete game server id against the current trusted catalog.
 * The id is compared as a whole number; no six-digit prefix is ever extracted from it.
 */
export function resolveAccountHomeMountain(
  account: Pick<StoredCrossAccount, 'serverId'>,
  regions: SourceRegion[],
  mountains: MountainCatalogRow[],
  physicalServers?: ReadonlyMap<number, PhysicalServer>,
): { sid: number; name: string } | null {
  return createAccountHomeMountainResolver(regions, mountains, physicalServers)(account)
}

/**
 * Compile catalog rows once and memoize complete server-id lookups.  Account
 * lists and registration catalogs may contain thousands of repeated server
 * ids; rebuilding and rescanning both catalogs for every row blocks the Node
 * event loop.
 */
export function createAccountHomeMountainResolver(
  regions: readonly SourceRegion[],
  mountains: readonly MountainCatalogRow[],
  physicalServers?: ReadonlyMap<number, PhysicalServer>,
): AccountHomeMountainResolver {
  if (physicalServers !== undefined) {
    const mountainCountsBySid = new Map<number, number>()
    const candidatesBySid = new Map<number, MountainCandidate>()
    for (const mountain of mountains) {
      const sid = positiveInteger(mountain.sid)
      if (sid == null) continue
      mountainCountsBySid.set(sid, (mountainCountsBySid.get(sid) || 0) + 1)
      const candidate = normalizedMountainCandidate(sid, mountain.name)
      if (candidate) candidatesBySid.set(sid, candidate)
    }

    const resolvedByServerId = new Map<number, { sid: number; name: string }>()
    for (const [serverId, physical] of physicalServers) {
      const mountainSid = physical?.mountainSid
      if (
        !Number.isSafeInteger(serverId)
        || !/^\d{6,7}$/u.test(String(serverId))
        || physical?.id !== serverId
        || physical.kind !== 'mountain'
        || mountainSid == null
        || !Number.isSafeInteger(mountainSid)
        || mountainSid < 1
        || typeof physical.label !== 'string'
      ) continue

      const sid = mountainSid
      const mountain = candidatesBySid.get(sid)
      const labelSegments = parseMountainSegments(physical.label)
      const labelMountain = physical.indexedMountainName ?? (labelSegments.length === 1 ? labelSegments[0]?.name : null)
      if (
        mountainCountsBySid.get(sid) !== 1
        || !mountain
        || !labelMountain
        || mountainNameKey(labelMountain) !== mountainNameKey(mountain.name)
      ) continue
      resolvedByServerId.set(serverId, { sid: mountain.sid, name: mountain.name })
    }

    return (account) => {
      const serverId = positiveInteger(account.serverId)
      if (serverId == null || !/^\d{6,7}$/u.test(String(serverId))) return null
      return resolvedByServerId.get(serverId) || null
    }
  }

  const candidatesByName = new Map<string, MountainCandidate[]>()
  for (const mountain of mountains) {
    const candidate = normalizedMountainCandidate(mountain.sid, mountain.name)
    if (!candidate) continue
    const key = mountainNameKey(candidate.name)
    const values = candidatesByName.get(key) || []
    values.push(candidate)
    candidatesByName.set(key, values)
  }

  const ranges: MountainCandidateRange[] = []
  const explicitLayouts: ExplicitMountainLayout[] = []
  // The legacy resolver considered global explicit mountain bounds while
  // walking regions.  Keep that behavior when a region catalog is present,
  // but index each bound only once instead of once per region.
  if (regions.length) {
    for (const mountain of mountains) {
      const candidate = normalizedMountainCandidate(mountain.sid, mountain.name)
      if (!candidate) continue
      pushCandidateRange(
        ranges,
        serverBounds(mountain as unknown as Record<string, unknown>),
        [candidate],
      )
    }
  }

  for (const region of regions) {
    const explicitLayout = buildExplicitMountainLayout(region, candidatesByName)
    if (explicitLayout) explicitLayouts.push(explicitLayout)
    const regionMountains = Array.isArray(region.mountains) ? region.mountains : []
    for (const row of regionMountains) {
      const candidate = normalizedMountainCandidate(row.sid, row.name)
      if (!candidate) continue
      pushCandidateRange(
        ranges,
        serverBounds(row as unknown as Record<string, unknown>),
        [candidate],
      )
    }

    const regionRecord = region as unknown as Record<string, unknown>
    const explicitCandidate = normalizedMountainCandidate(
      regionRecord.sid ?? regionRecord.mountainSid ?? regionRecord.mountain_sid,
      regionRecord.mountainName ?? regionRecord.mountain_name,
    )
    if (explicitCandidate) {
      pushCandidateRange(ranges, serverBounds(regionRecord), [explicitCandidate])
    }

    const bounds = serverBounds(regionRecord)
    if (!bounds) continue
    const segments = parseMountainSegments(region.name ?? region.displayName ?? region.display_name)
    const segmentLength = segments.reduce((sum, segment) => sum + segment.last - segment.first + 1, 0)
    if (!segments.length || segmentLength !== bounds.end - bounds.start + 1) continue
    let offset = 0
    for (const segment of segments) {
      const length = segment.last - segment.first + 1
      const candidates = segment.name
        ? candidatesByName.get(mountainNameKey(segment.name)) || []
        : []
      pushCandidateRange(ranges, {
        start: bounds.start + offset,
        end: bounds.start + offset + length - 1,
      }, candidates)
      offset += length
    }
  }

  // Reference catalogs often know the exact mountain span but only contain a
  // sparse set of alliance server ids.  Infer the stable server-id offset from
  // all compatible rows, then rebuild the complete per-mountain bands.  This
  // keeps cross-mountain rows precise instead of assigning them wholesale to
  // min_sid, while refusing an offset that is not uniquely supported.
  const offsetSupport = new Map<number, number>()
  for (const layout of explicitLayouts) {
    for (let offset = layout.offsetMin; offset <= layout.offsetMax; offset += 1) {
      offsetSupport.set(offset, (offsetSupport.get(offset) || 0) + 1)
    }
    if (layout.segments.length === 1) {
      pushCandidateRange(ranges, layout.bounds, [layout.segments[0].candidate])
    }
  }
  for (const layout of explicitLayouts) {
    const offset = inferredLayoutOffset(layout, offsetSupport)
    if (offset == null) continue
    for (const segment of layout.segments) {
      pushCandidateRange(ranges, {
        start: offset + (segment.candidate.sid - 1) * 20 + segment.first,
        end: offset + (segment.candidate.sid - 1) * 20 + segment.last,
      }, [segment.candidate])
    }
  }

  const cache = new Map<number, { sid: number; name: string } | null>()
  return (account) => {
    const serverId = positiveInteger(account.serverId)
    if (serverId == null || !/^\d{6,7}$/.test(String(serverId))) return null
    if (cache.has(serverId)) return cache.get(serverId) || null

    const unique = new Map<string, MountainCandidate>()
    for (const range of ranges) {
      if (serverId < range.start || serverId > range.end) continue
      for (const candidate of range.candidates) {
        unique.set(`${candidate.sid}:${mountainNameKey(candidate.name)}`, candidate)
      }
    }
    const only = unique.size === 1 ? [...unique.values()][0] : null
    const resolved = only ? { sid: only.sid, name: only.name } : null
    cache.set(serverId, resolved)
    return resolved
  }
}

/** Convert the application's explicit catalog DTO into deterministic collector targets. */
export function buildManualRatingTargets(input: BuildManualRatingTargetsInput): ManualRatingTarget[] {
  const normalized: NormalizedTarget[] = []
  const resolveHomeMountain = createAccountHomeMountainResolver(input.regions, input.mountains, input.physicalServers)
  for (const value of input.catalog) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const row = value as Partial<ManualRatingCatalogTargetRow>
    if (
      typeof row.unionId !== 'string'
      || !/^[1-9]\d*$/u.test(row.unionId.trim())
      || !Number.isSafeInteger(row.regionId)
      || Number(row.regionId) < 1
      || !Number.isSafeInteger(row.serverId)
      || Number(row.serverId) < 1
      || typeof row.unionName !== 'string'
    ) continue
    const home = resolveHomeMountain({ serverId: Number(row.serverId) })
    if (!home) continue
    const targetRegionId = Number(row.regionId)
    const targetUnionId = row.unionId.trim()
    normalized.push({
      key: `${targetRegionId}:${targetUnionId}`,
      targetSid: home.sid,
      targetRegionId,
      targetUnionId,
      targetServerId: Number(row.serverId),
      unionName: row.unionName.trim(),
    })
  }
  return dedupeNormalizedTargets(normalized)
}

function normalizeTarget(value: unknown): NormalizedTarget | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const targetSid = positiveInteger(row.targetSid ?? row.sid)
  const targetRegionId = positiveInteger(row.targetRegionId ?? row.regionId ?? row.sourceRegionId ?? row.source_region_id)
  const targetUnionId = text(row.targetUnionId ?? row.unionId ?? row.union_id)
  const targetServerId = positiveInteger(row.targetServerId ?? row.serverId ?? row.server_id)
  const unionName = text(row.unionName ?? row.allianceName ?? row.alliance_name ?? row.name)
  if (targetSid == null || targetRegionId == null || !targetUnionId || targetServerId == null) return null
  return {
    targetSid,
    targetRegionId,
    targetUnionId,
    targetServerId,
    unionName,
    key: `${targetRegionId}:${targetUnionId}`,
  }
}

function compareTargets(left: ManualRatingTarget, right: ManualRatingTarget): number {
  return left.targetSid - right.targetSid
    || left.targetRegionId - right.targetRegionId
    || left.targetUnionId.localeCompare(right.targetUnionId)
    || left.targetServerId - right.targetServerId
    || left.unionName.localeCompare(right.unionName)
}

function dedupeNormalizedTargets(values: readonly NormalizedTarget[]): ManualRatingTarget[] {
  const byKey = new Map<string, NormalizedTarget>()
  for (const target of values) {
    const previous = byKey.get(target.key)
    if (!previous || compareTargets(target, previous) < 0) byKey.set(target.key, target)
  }
  return [...byKey.values()]
    .sort(compareTargets)
    .map(({ key: _key, ...target }) => target)
}

function dedupeTargetsWithinRange(
  values: readonly unknown[],
  minSid: number,
  maxSid: number,
): ManualRatingTarget[] {
  // Normalize/filter first so an out-of-range duplicate cannot evict a valid target.
  const inRange = values.flatMap((value) => {
    const target = normalizeTarget(value)
    return target && target.targetSid >= minSid && target.targetSid <= maxSid ? [target] : []
  })
  return dedupeNormalizedTargets(inRange)
}

function stableValue(value: unknown): unknown {
  if (value === undefined) return null
  if (typeof value === 'bigint') return value.toString()
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Set) return [...value].map(stableValue).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
  if (Array.isArray(value)) return value.map(stableValue)
  const object = value as Record<string, unknown>
  return Object.fromEntries(Object.keys(object).sort().map((key) => [key, stableValue(object[key])]))
}

function stableJson(value: unknown): string {
  return JSON.stringify(stableValue(value))
}

function sha256(value: unknown): string {
  return createHash('sha256').update(stableJson(value), 'utf8').digest('hex')
}

function digestInput(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : sha256(value ?? [])
}

/** Freeze and hash the target denominator in a deterministic order. */
export function buildManualRatingTargetSnapshot(input: SnapshotInput): ManualRatingTargetSnapshot {
  const raw = input as unknown as Record<string, unknown>
  const requestedMinSid = integer(raw.requestedMinSid ?? raw.minSid)
  const requestedMaxSid = integer(raw.requestedMaxSid ?? raw.maxSid)
  if (requestedMinSid == null || requestedMaxSid == null) throw new RangeError('目标山头范围无效')
  assertRange(requestedMinSid, requestedMaxSid, '目标山头范围')
  const rawTargets = Array.isArray(raw.targets)
    ? raw.targets
    : Array.isArray(raw.knownTargets)
      ? raw.knownTargets
      : Array.isArray((raw.targetSnapshot as Record<string, unknown> | undefined)?.targets)
        ? ((raw.targetSnapshot as Record<string, unknown>).targets as unknown[])
        : []
  const targets = dedupeTargetsWithinRange(rawTargets, requestedMinSid, requestedMaxSid)
  const schemaVersion = integer(raw.schemaVersion) ?? 1
  const jobId = text(raw.jobId)
  const generatedAt = text(raw.generatedAt)
  const catalogDigest = digestInput(raw.catalogDigest ?? raw.catalog)
  const exclusionDigest = digestInput(raw.exclusionDigest ?? raw.exclusions)
  const payload = {
    schemaVersion,
    jobId,
    generatedAt,
    catalogDigest,
    exclusionDigest,
    requestedMinSid,
    requestedMaxSid,
    targets,
  }
  return { ...payload, sha256: sha256(payload) }
}

function scopeIntersects(scope: ManualRatingScope | null | undefined, minSid: number, maxSid: number): boolean {
  return Boolean(scope
    && Number.isSafeInteger(scope.minSid)
    && Number.isSafeInteger(scope.maxSid)
    && scope.minSid <= scope.maxSid
    && scope.maxSid >= minSid
    && scope.minSid <= maxSid)
}

/** Select scoped safe accounts; overlapping responsibility is intentionally retained. */
export function selectManualRatingAccounts(
  accounts: SafeManualAccount[],
  minSid: number,
  maxSid: number,
): SafeManualAccount[] {
  assertRange(minSid, maxSid, '目标山头范围')
  return accounts
    .filter((account) => (
      account.tokenStatus === 'valid'
      && account.hasLoginMaterial === true
      && scopeIntersects(account.manualRatingScope, minSid, maxSid)
    ))
    .map(cloneAccount)
}

function rangesFromSids(sids: Iterable<number>): ManualRatingRange[] {
  const sorted = [...new Set([...sids].filter((sid) => Number.isSafeInteger(sid) && sid > 0))].sort((a, b) => a - b)
  const ranges: ManualRatingRange[] = []
  for (const sid of sorted) {
    const last = ranges.at(-1)
    if (last && sid === last.maxSid + 1) last.maxSid = sid
    else ranges.push({ minSid: sid, maxSid: sid })
  }
  return ranges
}

function rangesWithin(minSid: number, maxSid: number, covered: readonly ManualRatingRange[]): ManualRatingRange[] {
  const missing: number[] = []
  for (let sid = minSid; sid <= maxSid; sid += 1) {
    if (!covered.some((range) => sid >= range.minSid && sid <= range.maxSid)) missing.push(sid)
  }
  return rangesFromSids(missing)
}

/** Project long-lived evidence without treating absent or malformed rows as success. */
export function buildManualRatingCurrentStateSummary(
  value: unknown,
  minSid: number,
  maxSid: number,
  ratingMonth = currentManualRatingMonth(),
): ManualRatingCurrentStateSummary {
  assertRange(minSid, maxSid, '目标山头范围')
  const root = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
  const monthStore = root.schemaVersion === 2 && root.months && typeof root.months === 'object' && !Array.isArray(root.months)
    ? (root.months as Record<string, unknown>)[ratingMonth]
    : null
  const mountains = root.schemaVersion === 2 && monthStore && typeof monthStore === 'object' && !Array.isArray(monthStore)
    && (monthStore as Record<string, unknown>).mountains && typeof (monthStore as Record<string, unknown>).mountains === 'object'
    ? (monthStore as Record<string, unknown>).mountains as Record<string, unknown>
    : root.schemaVersion === 1 && (() => {
      const updatedAt = text(root.updatedAt)
      if (!updatedAt) return false
      return currentManualRatingMonth(new Date(updatedAt)) === ratingMonth
    })()
    && root.mountains
    && typeof root.mountains === 'object'
    && !Array.isArray(root.mountains)
    ? root.mountains as Record<string, unknown>
    : {}
  const completeMissing: number[] = []
  const noTarget: number[] = []
  const unchecked: number[] = []
  let lastCheckedAt = ''
  let lastCheckedAtMillis = Number.NEGATIVE_INFINITY
  for (let sid = minSid; sid <= maxSid; sid += 1) {
    const valueForSid = mountains[String(sid)]
    const row = valueForSid && typeof valueForSid === 'object' && !Array.isArray(valueForSid)
      ? valueForSid as Record<string, unknown>
      : null
    const checkedAt = text(row?.checkedAt)
    const status = text(row?.status)
    const checkedAtMillis = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/u.test(checkedAt)
      ? Date.parse(checkedAt)
      : Number.NaN
    if (
      integer(row?.sid) !== sid
      || !Number.isFinite(checkedAtMillis)
      || !['complete_missing', 'has_success', 'no_target'].includes(status)
    ) {
      unchecked.push(sid)
      continue
    }
    if (checkedAtMillis > lastCheckedAtMillis) {
      lastCheckedAtMillis = checkedAtMillis
      lastCheckedAt = checkedAt
    }
    if (status === 'complete_missing') completeMissing.push(sid)
    else if (status === 'no_target') noTarget.push(sid)
  }
  return {
    currentCompleteMissingRanges: rangesFromSids(completeMissing),
    currentNoTargetRanges: rangesFromSids(noTarget),
    uncheckedRanges: rangesFromSids(unchecked),
    lastCheckedAt: lastCheckedAt || null,
    ratingMonth,
  }
}

function targetSummary(targets: readonly ManualRatingTarget[], successfulKeys: ReadonlySet<string>, minSid: number, maxSid: number): MissingSummary {
  const targetsBySid = new Map<number, Set<string>>()
  for (const target of targets) {
    if (target.targetSid < minSid || target.targetSid > maxSid) continue
    const key = `${target.targetRegionId}:${target.targetUnionId}`
    const keys = targetsBySid.get(target.targetSid) || new Set<string>()
    keys.add(key)
    targetsBySid.set(target.targetSid, keys)
  }
  const completeMissing: number[] = []
  const noTarget: number[] = []
  for (let sid = minSid; sid <= maxSid; sid += 1) {
    const keys = targetsBySid.get(sid)
    if (!keys || keys.size === 0) noTarget.push(sid)
    else if (![...keys].some((key) => successfulKeys.has(key))) completeMissing.push(sid)
  }
  return {
    completeMissingRanges: rangesFromSids(completeMissing),
    noTargetRanges: rangesFromSids(noTarget),
  }
}

/** Build the preflight coverage view without reading or mutating account state. */
export function buildManualRatingCoverage(input: CoverageInput): ManualRatingCoverage {
  const minSid = integer(input.minSid ?? input.requestedMinSid)
  const maxSid = integer(input.maxSid ?? input.requestedMaxSid)
  if (minSid == null || maxSid == null) throw new RangeError('目标山头范围无效')
  assertRange(minSid, maxSid, '目标山头范围')
  const targets = dedupeTargetsWithinRange(input.targets || [], minSid, maxSid)
  const accounts = selectManualRatingAccounts([...(input.accounts || [])], minSid, maxSid)
  const coveredSids: number[] = []
  for (const account of accounts) {
    const scope = account.manualRatingScope
    if (!scope) continue
    const start = Math.max(minSid, scope.minSid)
    const end = Math.min(maxSid, scope.maxSid)
    for (let sid = start; sid <= end; sid += 1) coveredSids.push(sid)
  }
  const coveredRanges = rangesFromSids(coveredSids)
  const noTargetRanges = targetSummary(targets, new Set<string>(), minSid, maxSid).noTargetRanges
  return {
    minSid,
    maxSid,
    requestedMinSid: minSid,
    requestedMaxSid: maxSid,
    targets,
    accounts,
    coveredRanges,
    unassignedRanges: rangesWithin(minSid, maxSid, coveredRanges),
    noTargetRanges,
    targetMountainTotal: new Set(targets.map((target) => target.targetSid)).size,
    targetUnionTotal: targets.length,
    participatingAccountCount: accounts.length,
  }
}

/** Public preflight DTO. Targets and credential-derived fields stay server-side. */
export function projectManualRatingCoverage(
  coverage: ManualRatingCoverage,
  catalogMaxSid: number,
  extras: {
    unconfiguredAccountCount?: number
    currentState?: ManualRatingCurrentStateSummary
    pendingBackfillSids?: readonly number[]
    backfillDataAvailable?: boolean
  } = {},
): ManualRatingCoverageProjection {
  if (!Number.isSafeInteger(catalogMaxSid) || catalogMaxSid < coverage.maxSid) {
    throw new RangeError('当前最大山头号无效')
  }
  const pendingBackfillSids = extras.backfillDataAvailable === false
    ? coverage.targets.map(target => target.targetSid)
    : extras.pendingBackfillSids
  return {
    schemaVersion: 1,
    requestedMinSid: coverage.requestedMinSid,
    requestedMaxSid: coverage.requestedMaxSid,
    catalogMaxSid,
    targetMountainTotal: coverage.targetMountainTotal,
    targetUnionTotal: coverage.targetUnionTotal,
    participatingAccountCount: coverage.participatingAccountCount,
    unconfiguredAccountCount: nonNegativeInteger(extras.unconfiguredAccountCount),
    accounts: coverage.accounts.flatMap((account) => {
      const scope = account.manualRatingScope
      if (!scope) return []
      return [{
        id: text(account.id),
        label: text(account.label) || text(account.id),
        homeMountainSid: positiveInteger(account.homeMountainSid) ?? null,
        homeMountainName: text(account.homeMountainName) || null,
        manualRatingScope: cloneScope(scope),
      }]
    }),
    coveredRanges: coverage.coveredRanges.map((range) => ({ ...range })),
    unassignedRanges: coverage.unassignedRanges.map((range) => ({ ...range })),
    noTargetRanges: coverage.noTargetRanges.map((range) => ({ ...range })),
    currentCompleteMissingRanges: (extras.currentState?.currentCompleteMissingRanges || []).map((range) => ({ ...range })),
    ...(pendingBackfillSids ? { pendingBackfillRanges: rangesFromSids(pendingBackfillSids) } : {}),
    ...(typeof extras.backfillDataAvailable === 'boolean' ? { backfillDataAvailable: extras.backfillDataAvailable } : {}),
    currentNoTargetRanges: (extras.currentState?.currentNoTargetRanges || []).map((range) => ({ ...range })),
    uncheckedRanges: (extras.currentState?.uncheckedRanges || [{
      minSid: coverage.requestedMinSid,
      maxSid: coverage.requestedMaxSid,
    }]).map((range) => ({ ...range })),
    lastCheckedAt: extras.currentState?.lastCheckedAt || null,
    ratingMonth: extras.currentState?.ratingMonth || currentManualRatingMonth(),
  }
}

function publicDiagnosticText(value: unknown): string {
  return text(value)
    .slice(0, 300)
    .replace(/\b(token|cookie|authorization)\s*[:=]\s*\S+/giu, '$1=[redacted]')
    .replace(/\b(?:wss?|https?):\/\/\S+/giu, '[endpoint]')
    .replace(/\b[A-Za-z]:[\\/][^\s]+/gu, '[path]')
    .replace(/\/(?:srv|home|root|tmp|Users)\/[^\s]+/gu, '[path]')
}

function publicTimestamp(value: unknown): string | null {
  const raw = text(value)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/u.test(raw)) return null
  return Number.isFinite(Date.parse(raw)) ? raw : null
}

function nonNegativeInteger(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function publicBackfillCounts(
  value: unknown,
  targetUnionTotal: number,
): ManualRatingBackfillJobDto['backfillCounts'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const row = value as Record<string, unknown>
  const counts = [row.complete, row.rating_missing, row.quota_missing, row.both_missing, row.unknown]
  if (!counts.every((count): count is number => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0)) {
    return undefined
  }
  const total = counts.reduce((sum, count) => sum + count, 0)
  if (total === 0 || total > targetUnionTotal) return undefined
  const [complete, rating_missing, quota_missing, both_missing, unknown] = counts
  return { complete, rating_missing, quota_missing, both_missing, unknown }
}

function publicRangeList(value: unknown): ManualRatingRange[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
    const row = entry as Record<string, unknown>
    const minSid = positiveInteger(row.minSid)
    const maxSid = positiveInteger(row.maxSid)
    return minSid != null && maxSid != null && minSid <= maxSid ? [{ minSid, maxSid }] : []
  })
}

function publicParticipatingAccounts(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
    const row = entry as Record<string, unknown>
    const accountId = text(row.accountId)
    if (!accountId) return []
    return [{
      accountId,
      accountLabel: text(row.accountLabel) || accountId,
      homeMountainSid: positiveInteger(row.homeMountainSid) ?? null,
      responsibilityMinSid: positiveInteger(row.responsibilityMinSid),
      responsibilityMaxSid: positiveInteger(row.responsibilityMaxSid),
      targetUnionCount: nonNegativeInteger(row.targetUnionCount),
      attemptCount: nonNegativeInteger(row.attemptCount),
    }]
  })
}

/** Only the safe append-only attempt fields are exposed to the administrator. */
export function projectManualRatingAttempt(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const attemptSequence = positiveInteger(row.attemptSequence)
  const accountId = text(row.accountId)
  if (attemptSequence == null || !accountId) return null
  return {
    attemptSequence,
    accountId,
    accountLabel: text(row.accountLabel) || accountId,
    homeMountainSid: positiveInteger(row.homeMountainSid) ?? null,
    responsibilityMinSid: positiveInteger(row.responsibilityMinSid),
    responsibilityMaxSid: positiveInteger(row.responsibilityMaxSid),
    targetSid: positiveInteger(row.targetSid),
    targetRegionId: positiveInteger(row.targetRegionId),
    targetUnionId: text(row.targetUnionId),
    requestId: positiveInteger(row.requestId),
    responseId: positiveInteger(row.responseId),
    queryMethod: text(row.queryMethod) || null,
    requestSent: row.requestSent === true,
    requestCount: nonNegativeInteger(row.requestCount),
    status: text(row.status) || 'unknown_error',
    errorCategory: text(row.errorCategory) || null,
    message: publicDiagnosticText(row.message),
    memberCount: nonNegativeInteger(row.memberCount),
    validRateCount: nonNegativeInteger(row.validRateCount),
    startedAt: publicTimestamp(row.startedAt),
    finishedAt: publicTimestamp(row.finishedAt),
  }
}

export function isManualRatingBackfillTerminalStatus(value: unknown): boolean {
  return MANUAL_RATING_BACKFILL_TERMINAL_STATUSES.has(value as ManualRatingBackfillStatus)
}

export function buildPendingManualRatingBackfillJob(snapshot: ManualRatingTargetSnapshot) {
  const createdAt = text(snapshot.generatedAt)
  const jobId = text(snapshot.jobId)
  if (!jobId || !createdAt || !/^[a-f0-9]{64}$/u.test(snapshot.sha256)) {
    throw new Error('手动补评级目标快照无效')
  }
  if (!snapshot.targets.length) {
    throw new RangeError(
      `山头 ${snapshot.requestedMinSid}–${snapshot.requestedMaxSid}：当前网站目录未找到可采集的妖盟目标，任务未启动。`,
    )
  }
  return {
    schemaVersion: 1 as const,
    type: 'manual-rating-backfill' as const,
    jobId,
    status: 'pending' as const,
    phase: 'planning',
    createdAt,
    updatedAt: createdAt,
    finishedAt: null,
    requestedMinSid: snapshot.requestedMinSid,
    requestedMaxSid: snapshot.requestedMaxSid,
    targetSnapshot: 'target_snapshot.json',
    targetSnapshotSha256: snapshot.sha256,
    targetMountainTotal: new Set(snapshot.targets.map((target) => target.targetSid)).size,
    targetUnionTotal: snapshot.targets.length,
    targetUnionCompleted: 0,
    targetUnionSuccess: 0,
    targetUnionFailed: 0,
    attemptTotal: 0,
    attemptCompleted: 0,
    requestSentCount: 0,
    successWithoutRateCount: 0,
    serverRejectedCount: 0,
    suspectedRateLimitCount: 0,
    notExecutedAfterStopCount: 0,
    loginUnavailableCount: 0,
    validMemberRatingCount: 0,
    persistedMemberRatingCount: 0,
    completeMissingMountainRanges: [] as ManualRatingRange[],
    noTargetMountainRanges: [] as ManualRatingRange[],
    unassignedMountainRanges: [] as ManualRatingRange[],
    participatingAccountCount: 0,
    participatingAccounts: [],
  }
}

/** Whitelist projection for a task artifact plus already-sanitized attempt records. */
export function projectManualRatingBackfillJob(value: unknown, attempts: readonly unknown[] = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const jobId = text(row.jobId)
  const status = text(row.status) as ManualRatingBackfillStatus
  if (row.type !== 'manual-rating-backfill' || !jobId || !MANUAL_RATING_BACKFILL_STATUSES.has(status)) return null
  const requestedMinSid = positiveInteger(row.requestedMinSid)
  const requestedMaxSid = positiveInteger(row.requestedMaxSid)
  if (requestedMinSid == null || requestedMaxSid == null || requestedMinSid > requestedMaxSid) return null
  const projectedAttempts = attempts
    .map(projectManualRatingAttempt)
    .filter((attempt): attempt is NonNullable<typeof attempt> => attempt != null)
    .sort((left, right) => left.attemptSequence - right.attemptSequence)
  const loginDiagnosticsByAccount = Array.isArray(row.loginDiagnosticsByAccount)
    ? row.loginDiagnosticsByAccount.slice(0, 512).flatMap((value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return []
      const item = value as Record<string, unknown>
      const accountId = text(item.accountId)
      const loginDiagnostics = sanitizeLoginDiagnostics(item.loginDiagnostics)
      return accountId && loginDiagnostics ? [{ accountId, loginDiagnostics }] : []
    }) : []
  const phaseText = text(row.phase)
  const phase = ['planning', 'collecting', 'persisting', 'summarizing'].includes(phaseText)
    ? phaseText
    : 'planning'
  const targetUnionTotal = nonNegativeInteger(row.targetUnionTotal)
  const backfillCounts = publicBackfillCounts(row.backfillCounts, targetUnionTotal)
  const emptyCompleted = targetUnionTotal === 0
    && (status === 'completed' || status === 'completed_with_failures')
  return {
    schemaVersion: 1 as const,
    type: 'manual-rating-backfill' as const,
    jobId,
    status: emptyCompleted ? 'failed' as const : status,
    phase,
    createdAt: publicTimestamp(row.createdAt),
    updatedAt: publicTimestamp(row.updatedAt),
    finishedAt: publicTimestamp(row.finishedAt),
    message: emptyCompleted
      ? '无有效目标，任务未执行'
      : publicDiagnosticText(row.message) || null,
    requestedMinSid,
    requestedMaxSid,
    targetSnapshotSha256: /^[a-f0-9]{64}$/u.test(text(row.targetSnapshotSha256))
      ? text(row.targetSnapshotSha256)
      : '',
    targetMountainTotal: nonNegativeInteger(row.targetMountainTotal),
    targetUnionTotal,
    targetUnionCompleted: nonNegativeInteger(row.targetUnionCompleted),
    targetUnionSuccess: nonNegativeInteger(row.targetUnionSuccess),
    targetUnionFailed: nonNegativeInteger(row.targetUnionFailed),
    ...(backfillCounts ? { backfillCounts } : {}),
    attemptTotal: nonNegativeInteger(row.attemptTotal),
    attemptCompleted: nonNegativeInteger(row.attemptCompleted),
    requestSentCount: nonNegativeInteger(row.requestSentCount),
    successWithoutRateCount: nonNegativeInteger(row.successWithoutRateCount),
    serverRejectedCount: nonNegativeInteger(row.serverRejectedCount),
    suspectedRateLimitCount: nonNegativeInteger(row.suspectedRateLimitCount),
    notExecutedAfterStopCount: nonNegativeInteger(row.notExecutedAfterStopCount),
    loginUnavailableCount: nonNegativeInteger(row.loginUnavailableCount),
    validMemberRatingCount: nonNegativeInteger(row.validMemberRatingCount),
    persistedMemberRatingCount: nonNegativeInteger(row.persistedMemberRatingCount),
    completeMissingMountainRanges: publicRangeList(row.completeMissingMountainRanges),
    noTargetMountainRanges: publicRangeList(row.noTargetMountainRanges),
    unassignedMountainRanges: publicRangeList(row.unassignedMountainRanges),
    participatingAccountCount: nonNegativeInteger(row.participatingAccountCount),
    participatingAccounts: publicParticipatingAccounts(row.participatingAccounts),
    ...(loginDiagnosticsByAccount.length ? { loginDiagnosticsByAccount } : {}),
    stateUpdated: row.stateUpdated === true,
    stateUpdateError: publicDiagnosticText(row.stateUpdateError) || null,
    attempts: projectedAttempts,
  }
}

/** Server-side terminal fallback that cannot persist arbitrary child-process details. */
export function buildFailedManualRatingBackfillJob(
  current: unknown,
  jobId: string,
  finishedAt: string,
  message: string,
) {
  const projected = projectManualRatingBackfillJob(current)
  const base = projected && projected.jobId === jobId
    ? projected
    : {
        schemaVersion: 1 as const,
        type: 'manual-rating-backfill' as const,
        jobId,
        phase: 'planning',
        createdAt: finishedAt,
        requestedMinSid: 1,
        requestedMaxSid: 1,
      }
  const { attempts: _attempts, ...safeBase } = base as typeof base & { attempts?: unknown }
  return {
    ...safeBase,
    status: 'failed' as const,
    targetSnapshot: 'target_snapshot.json',
    updatedAt: finishedAt,
    finishedAt,
    message: publicDiagnosticText(message) || '手动补评级采集器异常退出',
  }
}

function attemptTarget(attempt: ManualRatingAttempt): NormalizedTarget | null {
  const nested = attempt.target || {}
  return normalizeTarget({
    ...nested,
    targetSid: attempt.targetSid ?? nested.targetSid,
    targetRegionId: attempt.targetRegionId ?? nested.targetRegionId,
    targetUnionId: attempt.targetUnionId ?? nested.targetUnionId,
    targetServerId: attempt.targetServerId ?? nested.targetServerId,
    unionName: attempt.unionName ?? nested.unionName,
  })
}

function memberRatingsForAttempt(attempt: ManualRatingAttempt): ManualRatingMemberRating[] {
  const values = attempt.memberRatings || attempt.members || attempt.ratings || []
  return values.flatMap((value) => {
    if (!value || typeof value !== 'object') return []
    const row = value as Record<string, unknown>
    const playerId = row.playerId ?? row.player_id ?? row.id
    const rate = row.rate
    if (playerId == null || text(playerId) === '' || typeof rate !== 'number' || !Number.isInteger(rate) || rate < 0 || rate > 4) return []
    return [{ ...value, playerId: typeof playerId === 'number' ? playerId : String(playerId), rate }]
  })
}

function compareAttempts(left: ManualRatingAttempt, right: ManualRatingAttempt): number {
  return left.attemptSequence - right.attemptSequence
    || left.finishedAt.localeCompare(right.finishedAt)
    || text(left.accountId).localeCompare(text(right.accountId))
}

function observationWins(candidate: ManualRatingAttempt, current: ManualRatingAttempt): boolean {
  return candidate.finishedAt > current.finishedAt
    || (candidate.finishedAt === current.finishedAt && candidate.attemptSequence > current.attemptSequence)
    || (candidate.finishedAt === current.finishedAt
      && candidate.attemptSequence === current.attemptSequence
      && text(candidate.accountId) > text(current.accountId))
}

function legalRatingsForSuccessfulAttempt(attempt: ManualRatingAttempt): ManualRatingMemberRating[] {
  if (attempt.status !== 'success' || attempt.persisted !== true) return []
  return memberRatingsForAttempt(attempt)
}

/** Merge attempts by target key; success is monotonic and member observations are last-write-wins. */
export function mergeManualRatingAttempts(attempts: ManualRatingAttempt[]): ManualRatingUnionResult[] {
  const grouped = new Map<string, { target: NormalizedTarget; attempts: ManualRatingAttempt[] }>()
  for (const rawAttempt of attempts) {
    const target = attemptTarget(rawAttempt)
    if (!target) continue
    const group = grouped.get(target.key)
    if (group) group.attempts.push({ ...rawAttempt })
    else grouped.set(target.key, { target, attempts: [{ ...rawAttempt }] })
  }
  return [...grouped.values()]
    .map(({ target, attempts: groupedAttempts }) => {
      const ordered = [...groupedAttempts].sort(compareAttempts)
      const latestByMember = new Map<string, { attempt: ManualRatingAttempt; member: ManualRatingMemberRating }>()
      for (const attempt of ordered) {
        const legalRatings = legalRatingsForSuccessfulAttempt(attempt)
        for (const member of legalRatings) {
          const key = String(member.playerId)
          const previous = latestByMember.get(key)
          if (!previous || observationWins(attempt, previous.attempt)) latestByMember.set(key, { attempt, member })
        }
      }
      const success = ordered.some((attempt) => legalRatingsForSuccessfulAttempt(attempt).length > 0)
      return {
        key: target.key,
        targetSid: target.targetSid,
        targetRegionId: target.targetRegionId,
        targetUnionId: target.targetUnionId,
        targetServerId: target.targetServerId,
        unionName: target.unionName,
        status: (success ? 'success' : 'failed') as 'success' | 'failed',
        attempts: ordered,
        memberRatings: [...latestByMember.values()]
          .sort((left, right) => String(left.member.playerId).localeCompare(String(right.member.playerId)))
          .map(({ member }) => member),
      }
    })
    .sort((left, right) => (
      left.targetSid - right.targetSid
      || left.targetRegionId - right.targetRegionId
      || left.targetUnionId.localeCompare(right.targetUnionId)
    ))
}

/** Classify each mountain as fully missing, no-target, or neither. */
export function calculateCompleteMissingRanges(
  targets: ManualRatingTarget[],
  successfulKeys: Set<string>,
  minSid: number,
  maxSid: number,
): MissingSummary {
  assertRange(minSid, maxSid, '目标山头范围')
  return targetSummary(dedupeTargetsWithinRange(targets, minSid, maxSid), successfulKeys, minSid, maxSid)
}

function cloneMountainState(value: ManualBackfillMountainState): ManualBackfillMountainState {
  return { ...value }
}

function cloneState(value: ManualBackfillState): ManualBackfillState {
  return {
    schemaVersion: 1,
    updatedAt: value.updatedAt,
    mountains: Object.fromEntries(Object.entries(value.mountains || {}).map(([sid, mountain]) => [sid, cloneMountainState(mountain)])),
  }
}

function successfulKeysForJob(job: ManualRatingBackfillJob): Set<string> {
  if (job.successfulKeys instanceof Set) return new Set(job.successfulKeys)
  if (Array.isArray(job.successfulKeys)) return new Set(job.successfulKeys.map(String))
  if (Array.isArray(job.results)) {
    return new Set(job.results.filter((result) => result.status === 'success').map((result) => result.key || `${result.targetRegionId}:${result.targetUnionId}`))
  }
  return new Set<string>()
}

function jobTargets(job: ManualRatingBackfillJob): readonly unknown[] {
  if (Array.isArray(job.targets)) return job.targets
  if (Array.isArray(job.targetSnapshot?.targets)) return job.targetSnapshot.targets
  return []
}

function jobTime(job: ManualRatingBackfillJob): string {
  return text(job.checkedAt || job.finishedAt || job.completedAt || job.updatedAt || job.generatedAt)
}

function jobIdentifier(job: ManualRatingBackfillJob): string {
  return text(job.jobId || job.id)
}

/**
 * Apply only a completed summary to long-lived mountain state. Failed or non-summary
 * jobs return a fresh equivalent state, leaving every previous mountain untouched.
 */
export function updateManualBackfillState(
  previous: ManualBackfillState,
  job: ManualRatingBackfillJob,
): ManualBackfillState {
  const current = cloneState(previous)
  if (!['completed', 'completed_with_failures'].includes(job.status)) return current
  if (job.phase !== 'summarizing') return current
  const jobId = jobIdentifier(job)
  const checkedAt = jobTime(job)
  if (!jobId || !checkedAt) return current
  const minSid = integer(job.requestedMinSid ?? job.minSid)
  const maxSid = integer(job.requestedMaxSid ?? job.maxSid)
  if (minSid == null || maxSid == null) return current
  try {
    assertRange(minSid, maxSid, '任务目标山头范围')
  } catch {
    return current
  }

  const sha = text(job.targetSnapshotSha256 || job.targetSnapshot?.sha256)
  if (!/^[a-f0-9]{64}$/iu.test(sha)) return current
  const targets = dedupeTargetsWithinRange(
    jobTargets(job),
    minSid,
    maxSid,
  )
  const successfulKeys = successfulKeysForJob(job)
  const targetBySid = new Map<number, Set<string>>()
  for (const target of targets) {
    if (target.targetSid < minSid || target.targetSid > maxSid) continue
    const keys = targetBySid.get(target.targetSid) || new Set<string>()
    keys.add(`${target.targetRegionId}:${target.targetUnionId}`)
    targetBySid.set(target.targetSid, keys)
  }
  for (let sid = minSid; sid <= maxSid; sid += 1) {
    const targetKeys = targetBySid.get(sid) || new Set<string>()
    const successUnionCount = [...targetKeys].filter((key) => successfulKeys.has(key)).length
    const status: ManualBackfillMountainStatus = targetKeys.size === 0
      ? 'no_target'
      : successUnionCount > 0
        ? 'has_success'
        : 'complete_missing'
    const nextMountain: ManualBackfillMountainState = {
      sid,
      status,
      jobId,
      checkedAt,
      targetUnionCount: targetKeys.size,
      successUnionCount,
      targetSnapshotSha256: sha,
    }
    const previousMountain = current.mountains[String(sid)]
    if (previousMountain && (
      previousMountain.checkedAt > checkedAt
      || (previousMountain.checkedAt === checkedAt && previousMountain.jobId.localeCompare(jobId) > 0)
    )) continue
    current.mountains[String(sid)] = nextMountain
  }
  current.updatedAt = current.updatedAt > checkedAt ? current.updatedAt : checkedAt
  return current
}
