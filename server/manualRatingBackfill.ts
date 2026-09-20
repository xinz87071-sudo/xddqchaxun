import { createHash } from 'node:crypto'
import type { StoredCrossAccount } from '../src/localData/types.ts'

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
  return raw.split('-').map((part, index, parts) => {
    const match = part.trim().match(/^([^\d]+?)(\d+)?(?:服)?$/u)
    if (!match) return null
    const name = mountainName(match[1])
    if (!name) return null
    const suffix = match[2] ? Number(match[2]) : null
    const first = index === 0 ? suffix ?? 1 : 1
    const last = index === parts.length - 1 ? suffix ?? 20 : 20
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first) return null
    return { name: /^x$/iu.test(name) ? null : name, first, last }
  }).filter((segment): segment is MountainSegment => segment != null)
}

function candidatesForMountainName(
  name: string,
  mountains: readonly MountainCatalogRow[],
): MountainCandidate[] {
  const key = mountainNameKey(name)
  return mountains
    .filter((mountain) => mountainNameKey(mountain.name) === key)
    .map((mountain) => ({ sid: mountain.sid, name: mountain.name }))
}

function explicitMountainCandidates(
  region: SourceRegion,
  serverId: number,
  mountains: readonly MountainCatalogRow[],
): MountainCandidate[] {
  const candidates: MountainCandidate[] = []
  const regionMountains = Array.isArray(region.mountains) ? region.mountains : []
  for (const row of regionMountains) {
    const sid = positiveInteger(row.sid)
    const name = mountainName(row.name)
    const bounds = serverBounds(row as unknown as Record<string, unknown>)
    if (sid != null && name && bounds && serverId >= bounds.start && serverId <= bounds.end) {
      candidates.push({ sid, name })
    }
  }

  const regionRecord = region as unknown as Record<string, unknown>
  const regionSid = positiveInteger(regionRecord.sid ?? regionRecord.mountainSid ?? regionRecord.mountain_sid)
  const bounds = serverBounds(regionRecord)
  const name = mountainName(regionRecord.mountainName ?? regionRecord.mountain_name)
  if (regionSid != null && name && bounds && serverId >= bounds.start && serverId <= bounds.end) {
    candidates.push({ sid: regionSid, name })
  }

  for (const mountain of mountains) {
    const mountainBounds = serverBounds(mountain as unknown as Record<string, unknown>)
    const sid = positiveInteger(mountain.sid)
    const mountainLabel = mountainName(mountain.name)
    if (sid != null && mountainLabel && mountainBounds && serverId >= mountainBounds.start && serverId <= mountainBounds.end) {
      candidates.push({ sid, name: mountainLabel })
    }
  }
  return candidates
}

function regionMountainCandidates(
  region: SourceRegion,
  serverId: number,
  mountains: readonly MountainCatalogRow[],
): MountainCandidate[] {
  const bounds = serverBounds(region as unknown as Record<string, unknown>)
  if (!bounds || serverId < bounds.start || serverId > bounds.end) return []

  const label = region.name ?? region.displayName ?? region.display_name
  const segments = parseMountainSegments(label)
  if (!segments.length) return []
  const totalServers = bounds.end - bounds.start + 1
  const segmentLength = segments.reduce((sum, segment) => sum + segment.last - segment.first + 1, 0)
  if (segmentLength !== totalServers) return []

  let offset = 0
  const candidates: MountainCandidate[] = []
  for (const segment of segments) {
    const length = segment.last - segment.first + 1
    if (serverId >= bounds.start + offset && serverId < bounds.start + offset + length) {
      if (segment.name) candidates.push(...candidatesForMountainName(segment.name, mountains))
      break
    }
    offset += length
  }
  return candidates
}

/**
 * Resolve the account's complete game server id against the current trusted catalog.
 * The id is compared as a whole number; no six-digit prefix is ever extracted from it.
 */
export function resolveAccountHomeMountain(
  account: Pick<StoredCrossAccount, 'serverId'>,
  regions: SourceRegion[],
  mountains: MountainCatalogRow[],
): { sid: number; name: string } | null {
  const serverId = positiveInteger(account.serverId)
  if (serverId == null || !/^\d{6,7}$/.test(String(serverId))) return null

  const candidates: MountainCandidate[] = []
  for (const region of regions) {
    candidates.push(...explicitMountainCandidates(region, serverId, mountains))
    candidates.push(...regionMountainCandidates(region, serverId, mountains))
  }
  const unique = new Map<string, MountainCandidate>()
  for (const candidate of candidates) {
    if (!Number.isSafeInteger(candidate.sid) || candidate.sid < 1 || !candidate.name) continue
    unique.set(`${candidate.sid}:${mountainNameKey(candidate.name)}`, candidate)
  }
  if (unique.size !== 1) return null
  const candidate = [...unique.values()][0]
  return candidate ? { sid: candidate.sid, name: candidate.name } : null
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
      account.ratingAccount === true
      && account.tokenStatus === 'valid'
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
