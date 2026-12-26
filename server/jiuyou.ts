import {
  JIUYOU_FINAL_RANGE_END,
  JIUYOU_FINAL_RANGE_START,
  JIUYOU_WEEKLY_RANGE_COUNT,
  JIUYOU_ZONE_COUNT,
} from '../shared/jiuyouMapping.ts'

export type JiuyouHalf = 'upper' | 'lower' | 'final'
export type JiuyouTier = 'elite' | 'divine'
export type JiuyouReviewStatus = 'pending_review' | 'confirmed'

export interface JiuyouServerRange {
  start: number
  end: number
  source: 'player' | 'configured' | 'region'
}

function isGameServerId(value: number | null | undefined): value is number {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= 100_000
    && value <= 9_999_999
}

function parseGameServerRange(value: string): { start: number; end: number } | null {
  const match = value.trim().match(/(\d{6,})\D+(\d{6,})/)
  if (!match) return null
  const start = Number(match[1])
  const end = Number(match[2])
  return isGameServerId(start) && isGameServerId(end) && end >= start ? { start, end } : null
}

/**
 * Prefer the account's verified player server.  Otherwise constrain a stored
 * range to the maintained cross-server range so stale catalog values cannot
 * make the SDK probe non-game server ids.
 */
export function resolveJiuyouServerRange(input: {
  playerServerId: number | null
  configuredRange: string
  regionStart: number | null
  regionEnd: number | null
}): JiuyouServerRange | null {
  const region = isGameServerId(input.regionStart)
    && isGameServerId(input.regionEnd)
    && input.regionEnd >= input.regionStart
    ? { start: input.regionStart, end: input.regionEnd }
    : null
  const player = isGameServerId(input.playerServerId)
    && (!region || (input.playerServerId >= region.start && input.playerServerId <= region.end))
    ? input.playerServerId
    : null
  if (player != null) {
    return { start: player, end: player, source: 'player' }
  }
  const configured = parseGameServerRange(input.configuredRange)
  if (configured && region) {
    const start = Math.max(configured.start, region.start)
    const end = Math.min(configured.end, region.end)
    if (start <= end) return { start, end, source: 'configured' }
    return { ...region, source: 'region' }
  }
  if (configured) return { ...configured, source: 'configured' }
  return region ? { ...region, source: 'region' } : null
}

export interface JiuyouClassification {
  tier: JiuyouTier
  label: string
}

export interface JiuyouGroupLocation {
  zone: number
  half: JiuyouHalf
}

export interface JiuyouAllianceRow {
  seedRank: number
  unionId: string
  name: string
  leaderName: string
  power: string | null
  score: number | null
  overallRank: number | null
  /** 组内名次（209502 rank / 209507 最新 rank，最近一次结算的组内排名）。 */
  groupRank?: number | null
  /** 组内分数（209502 cityScore / 209507 最新 point）。 */
  cityScore?: number | null
  /** 由赛后累计积分差自动还原的本周结束排名。旧采集文件没有此字段。 */
  finalRank?: number | null
  /** 由赛前、赛后累计积分差得到的本周积分。 */
  weeklyPoints?: number | null
  /** Internal observed pre-match score, not accepted from uploaded packages. */
  settlementBaselineScore?: number
  /** Internal provenance; never accepted from a local import package. */
  settlementBaselineSource?: JiuyouBaselineSource
}

export interface JiuyouBaselineSource {
  kind: 'pre_match' | 'previous_result'
  captureId: string
  resultWeekIndex: number
}

export interface JiuyouFaction {
  label: string
  unionIds: string[]
  /** 中立阵营仅展示，不作为胜负预测候选。 */
  neutral: boolean
}

export interface JiuyouGroupCapture {
  gameType: number
  groupId: number
  groupLabel: string
  tier: JiuyouTier
  alliances: JiuyouAllianceRow[]
  factions?: JiuyouFaction[]
}

export interface JiuyouCapture {
  id: string
  accountId?: string
  /** Verified, administrator-only sources for a capture imported without an account id. */
  settlementAccountIds?: string[]
  eventMonth: string
  weekIndex: number
  resultWeekIndex: number
  createdAt: string
  /** Server-side proof that a final capture was verified after the settlement cutoff. */
  finalSettlementVerifiedAt?: string
  publishedAt?: string | null
  reviewedAt: string | null
  status: JiuyouReviewStatus
  zone: number
  half: JiuyouHalf
  detectedZone: number
  detectedHalf: JiuyouHalf
  primaryGameType: number
  primaryGroupId: number
  hasSettledScores: boolean
  groups: JiuyouGroupCapture[]
}

export interface JiuyouCaptureStore {
  version: 1
  captures: JiuyouCapture[]
}

/**
 * The only JSON envelope accepted from a local Jiuyou collector.  It carries
 * display and ranking data only; account and session fields are rejected.
 */
export interface JiuyouLocalImportPackage {
  format: 'wendingtai-jiuyou-import'
  version: 1
  exportedAt: string
  capture: unknown
}

export type JiuyouImportStatus = 'created' | 'duplicate' | 'updated'

export interface JiuyouImportResult {
  store: JiuyouCaptureStore
  capture: JiuyouCapture
  status: JiuyouImportStatus
  scoreUpdateCount: number
  settledGroupCount: number
}

export interface JiuyouPublicAlliance {
  seedRank: number
  name: string
  leaderName: string
  power: string | null
  score: number | null
  overallRank: number | null
  finalRank?: number
  weeklyPoints?: number
  monthlyPoints?: number
  monthlyRank?: number
  qualificationZone?: boolean
  qualified?: boolean
  factionLabel?: string
  factionNeutral?: boolean
  guildPath?: string
}

export interface JiuyouPublicFaction {
  label: string
  allianceCount: number
  neutral: boolean
}

export interface JiuyouPublicGroup {
  label: string
  tier: JiuyouTier
  alliances: JiuyouPublicAlliance[]
  factions?: JiuyouPublicFaction[]
  /** 现有成员均有非空唯一 unionId 和有效且唯一的 1-12 名次时才会出现。 */
  settled?: boolean
  /** At least one verified result can be viewed, even if the group is incomplete. */
  resultAvailable?: boolean
}

export interface JiuyouPublicRow {
  zone: number
  half: JiuyouHalf
  groups: JiuyouPublicGroup[]
}

export interface JiuyouPublicView {
  eventMonth: string
  weekIndex: number
  rows: JiuyouPublicRow[]
}

export interface JiuyouPublicCapture {
  eventMonth: string
  weekIndex: number
  publishedAt: string
  zone: number
  half: JiuyouHalf
  groups: Array<JiuyouPublicGroup & { key: string }>
}

export interface JiuyouPublicProjectionOptions {
  /** 将内部 unionId 转换为站内妖盟详情路径；返回空值时该行不可跳转。 */
  guildPathResolver?: (unionId: string, alliance?: JiuyouAllianceRow) => string | null | undefined
}

export interface JiuyouMonthlyAlliance {
  name: string
  leaderName: string
  power: string | null
  monthlyPoints: number
  monthlyRank: number
  qualificationZone: boolean
  qualified: boolean
  latestFinalRank?: number
  latestWeekIndex: number
  guildPath?: string
}

export interface JiuyouMonthlyRow {
  zone: number
  half: JiuyouHalf
  tier: JiuyouTier
  alliances: JiuyouMonthlyAlliance[]
}

export interface JiuyouMonthlyBoard {
  eventMonth: string
  rows: JiuyouMonthlyRow[]
}

export interface JiuyouPublicNavigation {
  eventMonth: string
  weekIndex: number
  periods: Array<{
    eventMonth: string
    weeks: number[]
  }>
  rows: Array<{
    zone: number
    half: JiuyouHalf
    groups: Array<Pick<JiuyouPublicGroup, 'label' | 'tier'> & { key: string }>
  }>
}

export interface JiuyouPublicFilter {
  eventMonth?: string
  weekIndex?: number
  zone?: number
  half?: JiuyouHalf
  group?: string
}

export interface JiuyouAccountOption {
  accountId: string
  regionId: number | null
  /** Maintained mountain/server sequence position, never a region identifier. */
  minSid?: number | null
  /** First game server ID in the resolved account range; preserves six/seven digits. */
  serverStart?: number | null
  crossServerName: string
  maskedAccount: string
  label: string
  ready: boolean
  status: string
  lastVerifiedAt: string | null
  captureCount: number
  lastCaptureAt: string | null
}

export interface JiuyouAccountUsage {
  accountId?: unknown
  createdAt?: unknown
  finishedAt?: unknown
  status?: unknown
  type?: unknown
}

export interface JiuyouPrivateAccountRow {
  [key: string]: unknown
  accountId?: unknown
  account_id?: unknown
  regionId?: unknown
  region_id?: unknown
  crossServerName?: unknown
  cross_server_name?: unknown
  serverRange?: unknown
  server_range?: unknown
  account?: unknown
  password?: unknown
  playerId?: unknown
  player_id?: unknown
  tokenStatus?: unknown
  token_status?: unknown
  lastVerifiedAt?: unknown
  last_verified_at?: unknown
}

export interface JiuyouRuntimeAccountRow {
  id?: unknown
  regionId?: unknown
  region_id?: unknown
  crossServerName?: unknown
  cross_server_name?: unknown
  serverRange?: unknown
  server_range?: unknown
  serverStart?: unknown
  serverEnd?: unknown
  min_sid?: unknown
  tokenStatus?: unknown
  lastVerifiedAt?: unknown
  lastError?: unknown
}

export interface JiuyouAccountRegion {
  id: number | string
  name?: string
  display_name?: string
  displayName?: string
  bid?: number | string
  eid?: number | string
  min_sid?: number | string
  minSid?: number | string
}

export function classifyJiuyouGameType(gameType: number): JiuyouClassification | null {
  if (!Number.isInteger(gameType) || gameType < 1 || gameType > 4) return null
  return {
    tier: gameType === 2 || gameType === 4 ? 'divine' : 'elite',
    label: gameType === 1
      ? '精锐'
      : gameType === 2
        ? '神威'
        : gameType === 3
          ? '群英对决'
          : '巅峰对决',
  }
}

function classifyJiuyouRangeIndex(rangeIndex: number): JiuyouGroupLocation {
  return {
    zone: Math.floor((rangeIndex + 1) / 2),
    half: rangeIndex % 2 === 1 ? 'upper' : 'lower',
  }
}

/**
 * Resolve a concrete group ID using the bracket-specific twenty-zone map.
 *
 * The optional game type keeps old callers readable: without it the legacy
 * two-ranges-per-zone rule is used. Weekly types 1/2 use ranges 1-40, while
 * final types 3/4 try ranges 16-35 (range 16 is final zone 1) as a fallback.
 * Final groupId ranges have shifted between months, so collected finals
 * prefer the alliance-consensus zone over this range-derived fallback.
 * Final ranges below 16 remain readable for historical captures.
 */
export function classifyJiuyouGroupId(groupId: number, gameType?: number): JiuyouGroupLocation | null {
  if (!Number.isSafeInteger(groupId) || groupId < 100000) return null
  if (gameType != null && ![1, 2, 3, 4].includes(gameType)) return null
  const rangeIndex = Math.floor(groupId / 100000)
  if (gameType === 3 || gameType === 4) {
    if (rangeIndex >= JIUYOU_FINAL_RANGE_START && rangeIndex <= JIUYOU_FINAL_RANGE_END) {
      return {
        zone: rangeIndex - JIUYOU_FINAL_RANGE_START + 1,
        half: rangeIndex % 2 === 1 ? 'upper' : 'lower',
      }
    }
    if (rangeIndex < JIUYOU_FINAL_RANGE_START) return classifyJiuyouRangeIndex(rangeIndex)
    return null
  }
  if (gameType === 1 || gameType === 2) {
    if (rangeIndex < 1 || rangeIndex > JIUYOU_WEEKLY_RANGE_COUNT) return null
  }
  const location = classifyJiuyouRangeIndex(rangeIndex)
  return location.zone >= 1 && location.zone <= JIUYOU_ZONE_COUNT || gameType == null
    ? location
    : null
}

/** Legacy fallback used only to recognize records written before groupId was authoritative. */
function legacyJiuyouGameTypeLocation(gameType: number): JiuyouGroupLocation | null {
  if (!Number.isInteger(gameType) || gameType <= 0) return null
  const offset = gameType - 1
  const slot = offset % 4
  return {
    zone: Math.floor(offset / 4) + 1,
    half: slot < 2 ? 'upper' : 'lower',
  }
}

export function jiuyouGroupLetter(index: number): string {
  if (!Number.isInteger(index) || index < 0) return ''
  let value = index + 1
  let label = ''
  while (value > 0) {
    value -= 1
    label = String.fromCharCode(65 + (value % 26)) + label
    value = Math.floor(value / 26)
  }
  return label
}

export function buildJiuyouGroupLabels(
  targets: Array<{ gameType: number; groupId: number }>,
): Map<string, string> {
  const byScope = new Map<string, number[]>()
  for (const target of targets) {
    if (!classifyJiuyouGameType(target.gameType) || !classifyJiuyouGroupId(target.groupId, target.gameType)) continue
    const rangeIndex = Math.floor(target.groupId / 100000)
    const scope = `${target.gameType}:${rangeIndex}`
    const values = byScope.get(scope) || []
    if (!values.includes(target.groupId)) values.push(target.groupId)
    byScope.set(scope, values)
  }
  const labels = new Map<string, string>()
  for (const [scope, groupIds] of byScope) {
    const gameType = Number(scope.split(':', 1)[0])
    const classification = classifyJiuyouGameType(gameType)
    if (!classification) continue
    groupIds.sort((left, right) => left - right).forEach((groupId, index) => {
      labels.set(`${gameType}:${groupId}`, `${classification.label}${gameType === 4 ? '' : jiuyouGroupLetter(index)}`)
    })
  }
  return labels
}

export function normalizeJiuyouCaptureStore(value: unknown): JiuyouCaptureStore {
  if (!value || typeof value !== 'object') return { version: 1, captures: [] }
  const rawCaptures = Array.isArray((value as { captures?: unknown }).captures)
    ? (value as { captures: unknown[] }).captures
    : []
  const captures = rawCaptures
    .filter((capture): capture is Record<string, unknown> => (
      Boolean(capture) && typeof capture === 'object'
      && typeof (capture as { id?: unknown }).id === 'string'
      && textValue((capture as { id: unknown }).id).length > 0
    ))
    .map(normalizeJiuyouCapture)
  const resultSnapshots = [...captures].sort((left, right) => (
    left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)
  ))
  for (const snapshot of resultSnapshots) {
    if (snapshot.half === 'final' || !snapshot.hasSettledScores || snapshot.resultWeekIndex < 1) continue
    autoSettleImportedCapture(captures, snapshot)
  }
  return { version: 1, captures }
}

function normalizeJiuyouAlliance(value: unknown, fallbackRank: number): JiuyouAllianceRow {
  const row = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const finalRankRaw = finiteInteger(rowValue(row, 'finalRank', 'final_rank'))
  const finalRank = finalRankRaw != null && finalRankRaw >= 1 && finalRankRaw <= 12 ? finalRankRaw : null
  const weeklyPoints = finalRank != null ? 13 - finalRank : null
  const settlementBaselineScore = finiteInteger(row.settlementBaselineScore)
  const baselineSource = row.settlementBaselineSource as Partial<JiuyouBaselineSource> | null | undefined
  const sourceWeek = finiteInteger(baselineSource?.resultWeekIndex)
  const settlementBaselineSource = baselineSource
    && (baselineSource.kind === 'pre_match' || baselineSource.kind === 'previous_result')
    && typeof baselineSource.captureId === 'string' && baselineSource.captureId.length > 0
    && baselineSource.captureId.length <= 128 && sourceWeek != null && sourceWeek >= 0 && sourceWeek <= 3
    ? { kind: baselineSource.kind, captureId: baselineSource.captureId, resultWeekIndex: sourceWeek }
    : undefined
  const groupRank = normalizeRankForSettlement(rowValue(row, 'groupRank', 'group_rank'))
  const cityScoreRaw = finiteInteger(rowValue(row, 'cityScore', 'city_score'))
  const cityScore = cityScoreRaw != null && cityScoreRaw >= 0 ? cityScoreRaw : null
  return {
    seedRank: finiteInteger(rowValue(row, 'seedRank', 'seed_rank', 'rank')) ?? fallbackRank,
    unionId: textValue(rowValue(row, 'unionId', 'union_id')),
    name: textValue(rowValue(row, 'name', 'unionName', 'union_name')),
    leaderName: textValue(rowValue(row, 'leaderName', 'masterName', 'leader_name')),
    power: normalizeDecimalString(rowValue(row, 'power', 'fightPower', 'fight_value')),
    score: finiteInteger(rowValue(row, 'score', 'unionScore', 'union_score')),
    overallRank: finiteInteger(rowValue(row, 'overallRank', 'unionRank', 'union_rank')),
    ...(groupRank != null ? { groupRank } : {}),
    ...(cityScore != null ? { cityScore } : {}),
    finalRank,
    weeklyPoints,
    ...(settlementBaselineScore != null && settlementBaselineScore >= 0 ? { settlementBaselineScore } : {}),
    ...(settlementBaselineSource ? { settlementBaselineSource } : {}),
  }
}

function normalizeJiuyouGroup(value: unknown): JiuyouGroupCapture {
  const row = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const gameType = finiteInteger(rowValue(row, 'gameType', 'game_type')) ?? 0
  const groupId = finiteInteger(rowValue(row, 'groupId', 'group_id')) ?? 0
  const classification = classifyJiuyouGameType(gameType)
  const rawTier = rowValue(row, 'tier')
  const tier: JiuyouTier = rawTier === 'divine' || (rawTier !== 'elite' && classification?.tier === 'divine')
    ? 'divine'
    : 'elite'
  const rawAlliances = Array.isArray(row.alliances) ? row.alliances : []
  const alliances = rawAlliances.map((alliance, index) => normalizeJiuyouAlliance(alliance, index + 1))
  return {
    gameType,
    groupId,
    groupLabel: textValue(rowValue(row, 'groupLabel', 'group_label', 'label')),
    tier,
    alliances,
    factions: normalizeJiuyouFactions(row.factions, new Set(alliances.map((alliance) => alliance.unionId))),
  }
}

function normalizeJiuyouFactions(value: unknown, allowedUnionIds: Set<string>): JiuyouFaction[] {
  const rows = Array.isArray(value) ? value : []
  const labels = new Set<string>()
  const assignedUnionIds = new Set<string>()
  let hasNeutral = false
  const factions: JiuyouFaction[] = []
  for (const value of rows.slice(0, 12)) {
    if (!value || typeof value !== 'object') continue
    const row = value as Record<string, unknown>
    const label = textValue(row.label).slice(0, 24)
    const labelKey = label.toLocaleLowerCase()
    const neutral = row.neutral === true
    if (!label || labels.has(labelKey) || (neutral && hasNeutral)) continue
    const unionIds = (Array.isArray(row.unionIds) ? row.unionIds : [])
      .map((unionId) => textValue(unionId))
      .filter((unionId) => unionId && allowedUnionIds.has(unionId) && !assignedUnionIds.has(unionId))
    labels.add(labelKey)
    if (neutral) hasNeutral = true
    unionIds.forEach((unionId) => assignedUnionIds.add(unionId))
    factions.push({ label, unionIds, neutral })
  }
  return factions
}

function normalizeJiuyouSettlementAccountIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const seen = new Set<string>()
  const ids: string[] = []
  for (const raw of value.slice(0, 1024)) {
    if (typeof raw !== 'string') continue
    const id = raw.trim()
    const hasControl = [...id].some((character) => {
      const code = character.codePointAt(0) || 0
      return code <= 31 || (code >= 127 && code <= 159)
    })
    if (!id || id.length > 128 || hasControl || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
    if (ids.length >= 32) break
  }
  return ids.length ? ids : undefined
}

function normalizeJiuyouCapture(value: Record<string, unknown>): JiuyouCapture {
  const storedZone = finiteInteger(rowValue(value, 'zone')) ?? 0
  const storedHalf = isJiuyouHalf(rowValue(value, 'half')) ? rowValue(value, 'half') as JiuyouHalf : 'upper'
  const eventMonth = textValue(value.eventMonth)
  const createdAt = textValue(value.createdAt)
  const weekIndex = scheduledJiuyouWeekIndex(eventMonth, createdAt, finiteInteger(value.weekIndex) ?? 0)
  const rawGroups = Array.isArray(value.groups) ? value.groups : []
  let groups = rawGroups
    .filter((group) => Boolean(group) && typeof group === 'object')
    .map(normalizeJiuyouGroup)
  // gameType 3/4 are the two final brackets. Their groupId may still encode a
  // legacy half, but the final itself has no user-facing upper/lower split.
  const finalScope = storedHalf === 'final'
    || isJiuyouFinalSchedule(eventMonth, createdAt)
    || (groups.length > 0 && groups.every((group) => group.gameType === 3 || group.gameType === 4))
  const primaryGameType = finiteInteger(rowValue(value, 'primaryGameType', 'primary_game_type')) ?? 0
  const primaryGroupId = finiteInteger(rowValue(value, 'primaryGroupId', 'primary_group_id')) ?? 0
  const primaryLocation = classifyJiuyouGroupId(primaryGroupId, primaryGameType)
    || groups.map((group) => classifyJiuyouGroupId(group.groupId, group.gameType)).find(Boolean)
  const persistedDetectedZone = finiteInteger(rowValue(value, 'detectedZone', 'detected_zone'))
  const persistedDetectedHalf = isJiuyouSplitHalf(rowValue(value, 'detectedHalf', 'detected_half'))
    ? rowValue(value, 'detectedHalf', 'detected_half') as JiuyouHalf
    : null
  const legacyLocation = legacyJiuyouGameTypeLocation(primaryGameType)
  const oldAutoZone = persistedDetectedZone ?? legacyLocation?.zone ?? storedZone
  const oldAutoHalf = persistedDetectedHalf ?? legacyLocation?.half ?? storedHalf
  const followsAutomaticClassification = storedZone === oldAutoZone
    && (finalScope ? storedHalf === 'final' : storedHalf === oldAutoHalf)
  const zone = followsAutomaticClassification && primaryLocation ? primaryLocation.zone : storedZone
  const half: JiuyouHalf = finalScope
    ? 'final'
    : followsAutomaticClassification && primaryLocation ? primaryLocation.half : storedHalf
  const detectedZone = primaryLocation?.zone ?? persistedDetectedZone ?? zone
  const detectedHalf = primaryLocation?.half ?? persistedDetectedHalf ?? half
  const resultWeekIndex = finiteInteger(value.resultWeekIndex) ?? 0
  const storedFinalSettlementVerifiedAt = textValue(value.finalSettlementVerifiedAt)
  const finalSettlementVerifiedAt = storedFinalSettlementVerifiedAt
    && isJiuyouFinalSettlementReady(eventMonth, storedFinalSettlementVerifiedAt)
    ? storedFinalSettlementVerifiedAt
    : undefined
  if (half === 'final') {
    groups = groups.map((group) => inferFinalGroupSettlement(
      group,
      Boolean(finalSettlementVerifiedAt) || isJiuyouFinalSettlementReady(eventMonth, createdAt),
    ))
  } else {
    // Ordinary-week placement is derived data. Discard persisted values first
    // so a historical build that copied the tier-wide overallRank into
    // finalRank cannot keep a group falsely settled after an upgrade.
    groups = groups.map((group) => ({
      ...group,
      alliances: group.alliances.map((alliance) => ({
        ...alliance,
        finalRank: null,
        weeklyPoints: null,
      })),
    }))
    if (weekIndex === 1 && resultWeekIndex >= 1) {
      groups = groups.map(inferFirstWeekGroupSettlement)
    }
  }
  return {
    id: textValue(value.id),
    accountId: textValue(value.accountId || value.account_id) || undefined,
    settlementAccountIds: normalizeJiuyouSettlementAccountIds(value.settlementAccountIds),
    eventMonth,
    weekIndex,
    resultWeekIndex,
    createdAt,
    ...(finalSettlementVerifiedAt ? { finalSettlementVerifiedAt } : {}),
    publishedAt: textValue(value.publishedAt) || null,
    reviewedAt: textValue(value.reviewedAt) || null,
    status: value.status === 'confirmed' ? 'confirmed' : 'pending_review',
    zone,
    half,
    detectedZone,
    detectedHalf,
    primaryGameType,
    primaryGroupId,
    hasSettledScores: value.hasSettledScores === true,
    groups,
  }
}

const LOCAL_IMPORT_ROOT_FIELDS = new Set(['format', 'version', 'exportedAt', 'capture'])
const LOCAL_IMPORT_CAPTURE_FIELDS = new Set([
  'eventMonth', 'weekIndex', 'resultWeekIndex', 'createdAt',
  'zone', 'half', 'detectedZone', 'detectedHalf',
  'primaryGameType', 'primaryGroupId', 'hasSettledScores', 'groups',
])
const LOCAL_IMPORT_GROUP_FIELDS = new Set(['gameType', 'groupId', 'groupLabel', 'tier', 'alliances'])
const LOCAL_IMPORT_ALLIANCE_FIELDS = new Set([
  'seedRank', 'unionId', 'name', 'leaderName', 'power', 'score', 'overallRank',
  'groupRank', 'cityScore',
])

function importRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label}格式无效`)
  }
  return value as Record<string, unknown>
}

function assertImportFields(value: Record<string, unknown>, allowed: Set<string>, label: string) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`${label}包含不允许的字段`)
  }
}

function assertImportText(value: unknown, label: string, minimum: number, maximum: number, pattern?: RegExp): string {
  if (typeof value !== 'string') throw new Error(`${label}格式无效`)
  const text = value.trim()
  if (text.length < minimum || text.length > maximum || (pattern && !pattern.test(text))) {
    throw new Error(`${label}格式无效`)
  }
  return text
}

function assertImportInteger(value: unknown, label: string, minimum: number, maximum: number): number {
  const result = finiteInteger(value)
  if (result == null || result < minimum || result > maximum) throw new Error(`${label}格式无效`)
  return result
}

function assertImportOptionalInteger(value: unknown, label: string, minimum: number, maximum: number): number | null {
  if (value == null) return null
  return assertImportInteger(value, label, minimum, maximum)
}

function assertImportTimestamp(value: unknown, label: string): string {
  const text = assertImportText(value, label, 1, 40)
  if (!Number.isFinite(new Date(text).getTime())) throw new Error(`${label}格式无效`)
  return text
}

function assertImportMonth(value: unknown): string {
  const month = assertImportText(value, '活动月份', 7, 7, /^\d{4}-\d{2}$/)
  const parsed = new Date(`${month}-01T00:00:00Z`)
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 7) !== month) {
    throw new Error('活动月份格式无效')
  }
  return month
}

function groupIdentity(group: Pick<JiuyouGroupCapture, 'gameType' | 'groupId'>): string {
  return `${group.gameType}:${group.groupId}`
}

/**
 * A later retry can contain the same authoritative group membership but omit
 * some rank fields because the leaderboard request was partial.  The retry is
 * newer for rows it actually contains, but an absent value is not evidence
 * that the previously read value became zero.  Keep only the last known
 * non-null field for the same union; never re-add a union omitted from the
 * newer group, because membership changes remain authoritative.
 */
function mergeLatestKnownGroup(
  previous: JiuyouGroupCapture,
  incoming: JiuyouGroupCapture,
): JiuyouGroupCapture {
  if (groupIdentity(previous) !== groupIdentity(incoming)) return incoming
  const previousByUnion = new Map(previous.alliances.map((alliance) => [alliance.unionId, alliance]))
  return {
    ...incoming,
    ...(incoming.factions?.length ? {} : previous.factions?.length ? { factions: previous.factions } : {}),
    alliances: incoming.alliances.map((alliance) => {
      const prior = previousByUnion.get(alliance.unionId)
      if (!prior) return alliance
      const result: JiuyouAllianceRow = { ...alliance }
      if (finiteInteger(result.score) == null && finiteInteger(prior.score) != null) result.score = prior.score
      if (finiteInteger(result.overallRank) == null && finiteInteger(prior.overallRank) != null) {
        result.overallRank = prior.overallRank
      }
      if (normalizeDecimalString(result.power) == null && normalizeDecimalString(prior.power) != null) {
        result.power = prior.power
      }
      if (normalizeRankForSettlement(result.finalRank) == null && normalizeRankForSettlement(prior.finalRank) != null) {
        result.finalRank = prior.finalRank
      }
      if (finiteInteger(result.weeklyPoints) == null && finiteInteger(prior.weeklyPoints) != null) {
        result.weeklyPoints = prior.weeklyPoints
      }
      if (finiteInteger(result.groupRank) == null && finiteInteger(prior.groupRank) != null) {
        result.groupRank = prior.groupRank
      }
      if (finiteInteger(result.cityScore) == null && finiteInteger(prior.cityScore) != null) {
        result.cityScore = prior.cityScore
      }
      return result
    }),
  }
}

function captureImportKeys(capture: JiuyouCapture): Set<string> {
  return new Set(capture.groups.map((group) => (
    `${capture.eventMonth}:${capture.weekIndex}:${groupIdentity(group)}`
  )))
}

function sameJiuyouScope(left: JiuyouCapture, right: JiuyouCapture): boolean {
  return left.eventMonth === right.eventMonth && left.zone === right.zone && left.half === right.half
}

function sameFinalJiuyouSettlementScope(left: JiuyouCapture, right: JiuyouCapture): boolean {
  return left.eventMonth === right.eventMonth
    && left.weekIndex === right.weekIndex
    && left.half === 'final'
    && right.half === 'final'
}

function sameJiuyouImportScope(left: JiuyouCapture, right: JiuyouCapture): boolean {
  return sameJiuyouScope(left, right) || sameFinalJiuyouSettlementScope(left, right)
}

interface ImportedScoreSnapshot {
  score: number | null
  overallRank: number | null
  groupRank: number | null
  cityScore: number | null
}

function importScoreSnapshot(capture: JiuyouCapture): Map<string, ImportedScoreSnapshot> {
  const result = new Map<string, ImportedScoreSnapshot>()
  const ambiguous = new Set<string>()
  for (const group of capture.groups) {
    const rowIds = new Set<string>()
    let valid = true
    for (const row of group.alliances) {
      if (!row.unionId || rowIds.has(row.unionId)) {
        valid = false
        break
      }
      rowIds.add(row.unionId)
    }
    if (!valid) continue
    for (const row of group.alliances) {
      if (ambiguous.has(row.unionId)) continue
      if (result.has(row.unionId)) {
        result.delete(row.unionId)
        ambiguous.add(row.unionId)
        continue
      }
      result.set(row.unionId, {
        score: row.score != null && row.score >= 0 ? row.score : null,
        overallRank: row.overallRank != null && row.overallRank > 0 ? row.overallRank : null,
        groupRank: normalizeRankForSettlement(row.groupRank),
        cityScore: row.cityScore != null && row.cityScore >= 0 ? row.cityScore : null,
      })
    }
  }
  return result
}

interface ImportedGroupMergeResult {
  scoreUpdateCount: number
  /** Groups containing an identity conflict are not eligible for settlement. */
  blockedGroupKeys: Set<string>
}

/**
 * Merge a repeated import without replacing any reviewed data. The game API
 * can return a group in several pages, so a later package may contain rows
 * which were absent from the first package. When both packages contain the
 * exact same unique member set, seed positions are treated as a display order
 * that may be refreshed; scores and ranks are then matched by union id. For a
 * partial or otherwise conflicting member set, a changed seed position stays
 * ambiguous and is deliberately ignored.
 */
function mergeImportedGroups(existing: JiuyouCapture, incoming: JiuyouCapture): ImportedGroupMergeResult {
  const incomingGroups = new Map(incoming.groups.map((group) => [groupIdentity(group), group]))
  const changedIds = new Set<string>()
  const blockedGroupKeys = new Set<string>()
  for (const group of existing.groups) {
    const incomingGroup = incomingGroups.get(groupIdentity(group))
    if (!incomingGroup) continue
    const existingByUnionId = new Map(group.alliances.map((row) => [row.unionId, row]))
    const existingSeedRanks = new Set(group.alliances.map((row) => row.seedRank))
    const incomingUnionIds = incomingGroup.alliances.map((row) => row.unionId)
    const sameMembership = group.alliances.length === incomingGroup.alliances.length
      && existingByUnionId.size === group.alliances.length
      && new Set(incomingUnionIds).size === incomingUnionIds.length
      && incomingUnionIds.every((unionId) => existingByUnionId.has(unionId))
    for (const incomingRow of incomingGroup.alliances) {
      const row = existingByUnionId.get(incomingRow.unionId)
      if (!row) {
        // Never guess whether a changed id or seed rank is a replacement.
        if (existingSeedRanks.has(incomingRow.seedRank)) {
          blockedGroupKeys.add(groupIdentity(group))
          continue
        }
        group.alliances.push({ ...incomingRow })
        existingByUnionId.set(incomingRow.unionId, group.alliances[group.alliances.length - 1])
        existingSeedRanks.add(incomingRow.seedRank)
        continue
      }
      if (row.seedRank !== incomingRow.seedRank && !sameMembership) {
        blockedGroupKeys.add(groupIdentity(group))
        continue
      }
      let scoreChanged = false
      if (incomingRow.score != null && row.score !== incomingRow.score) {
        row.score = incomingRow.score
        scoreChanged = true
      }
      if (incomingRow.overallRank != null && row.overallRank !== incomingRow.overallRank) {
        row.overallRank = incomingRow.overallRank
        scoreChanged = true
      }
      if (incomingRow.groupRank != null && row.groupRank !== incomingRow.groupRank) {
        row.groupRank = incomingRow.groupRank
        scoreChanged = true
      }
      if (incomingRow.cityScore != null && row.cityScore !== incomingRow.cityScore) {
        row.cityScore = incomingRow.cityScore
        scoreChanged = true
      }
      if (row.power == null && incomingRow.power != null) row.power = incomingRow.power
      if (scoreChanged) changedIds.add(row.unionId)
    }
  }
  return { scoreUpdateCount: changedIds.size, blockedGroupKeys }
}

function baselineScores(
  captures: JiuyouCapture[],
  target: JiuyouCapture,
  targetGroup: JiuyouGroupCapture,
  overrides: Map<string, number | null>,
  sources = new Map<string, JiuyouBaselineSource>(),
): Map<string, number> {
  const result = new Map<string, number>()
  const previousWeek = target.weekIndex - 1
  // Group numbers are reassigned weekly. The immediately preceding result
  // period and stable union id are authoritative, never an older matching group.
  const candidates = captures
    .filter((capture) => capture.id !== target.id && sameJiuyouScope(capture, target)
      && capture.weekIndex <= target.weekIndex && capture.resultWeekIndex === previousWeek
      && capture.hasSettledScores
      && capture.createdAt <= target.createdAt)
    .sort((left, right) => (
      right.createdAt.localeCompare(left.createdAt)
      || right.id.localeCompare(left.id)
    ))
  for (const row of targetGroup.alliances) {
    const saved = finiteInteger(row.settlementBaselineScore)
    const provenance = row.settlementBaselineSource
    const trustedPreMatch = provenance?.kind === 'pre_match'
      && provenance.captureId === target.id && provenance.resultWeekIndex === previousWeek
    if (saved != null && saved >= 0 && trustedPreMatch) {
      result.set(row.unionId, saved)
      sources.set(row.unionId, provenance!)
      continue
    }
    // Preserve a genuine same-week pre-merge observation, including zero.
    if (target.half === 'final' || target.resultWeekIndex === previousWeek
      || (target.weekIndex === 1 && target.resultWeekIndex <= 1)) {
      const score = overrides.has(`${groupIdentity(targetGroup)}:${row.unionId}`)
        ? overrides.get(`${groupIdentity(targetGroup)}:${row.unionId}`) : (saved ?? row.score)
      if (score != null && score >= 0) {
        result.set(row.unionId, score)
        sources.set(row.unionId, { kind: 'pre_match', captureId: target.id, resultWeekIndex: previousWeek })
        continue
      }
    }
    let ambiguous = false
    for (const capture of candidates) {
      const matches = capture.groups.flatMap((group) => group.alliances).filter((item) => item.unionId === row.unionId)
      if (matches.length > 1) { ambiguous = true; break }
      const score = matches[0]?.score
      if (score != null && score >= 0) {
        result.set(row.unionId, score)
        sources.set(row.unionId, { kind: 'previous_result', captureId: capture.id, resultWeekIndex: previousWeek })
        break
      }
    }
    // Legacy observed baselines without surviving source captures remain a
    // compatibility fallback, but cannot override newer period-backed evidence.
    if (!ambiguous && !result.has(row.unionId) && saved != null && saved >= 0) result.set(row.unionId, saved)
  }
  return result
}

function settleImportedGroup(
  captures: JiuyouCapture[],
  target: JiuyouCapture,
  targetGroup: JiuyouGroupCapture,
  currentScores: Map<string, ImportedScoreSnapshot>,
  overrides: Map<string, number | null>,
  allowDirectRankSettlement: boolean,
): { settled: boolean; scoreUpdateCount: number } {
  if (!targetGroup.alliances.length || targetGroup.alliances.length > 12) {
    return { settled: false, scoreUpdateCount: 0 }
  }
  const unionIds = new Set(targetGroup.alliances.map((row) => row.unionId))
  if (unionIds.size !== targetGroup.alliances.length || [...unionIds].some((unionId) => !unionId)) {
    return { settled: false, scoreUpdateCount: 0 }
  }

  // Capture the pre-match cumulative score before refreshing this row with
  // the just-imported post-match snapshot.
  const baselineSources = new Map<string, JiuyouBaselineSource>()
  const baseline = baselineScores(captures, target, targetGroup, overrides, baselineSources)
  const changedIds = new Set<string>()
  for (const row of targetGroup.alliances) {
    const current = currentScores.get(row.unionId)
    if (!current) continue
    if (current.score != null && row.score !== current.score) {
      row.score = current.score
      changedIds.add(row.unionId)
    }
    if (current.overallRank != null && row.overallRank !== current.overallRank) {
      row.overallRank = current.overallRank
      changedIds.add(row.unionId)
    }
    if (current.groupRank != null && row.groupRank !== current.groupRank) {
      row.groupRank = current.groupRank
      changedIds.add(row.unionId)
    }
    if (current.cityScore != null && row.cityScore !== current.cityScore) {
      row.cityScore = current.cityScore
      changedIds.add(row.unionId)
    }
  }

  // Only a final bracket exposes direct group placement. During ordinary
  // weeks overallRank belongs to the tier-wide leaderboard and must never be
  // reinterpreted as a 1..12 group rank.
  const directRanks = targetGroup.alliances.map((row) => currentScores.get(row.unionId)?.overallRank)
  if (target.half === 'final' && allowDirectRankSettlement) {
    const rankCounts = new Map<number, number>()
    for (const rank of directRanks) {
      if (rank != null && rank >= 1 && rank <= 12) rankCounts.set(rank, (rankCounts.get(rank) ?? 0) + 1)
    }
    for (let index = 0; index < targetGroup.alliances.length; index += 1) {
      const row = targetGroup.alliances[index]
      const finalRank = directRanks[index]
      if (finalRank != null && rankCounts.get(finalRank) === 1 && row.finalRank !== finalRank) {
        row.finalRank = finalRank
      }
      if (row.weeklyPoints != null) {
        row.weeklyPoints = null
      }
    }
    return { settled: isJiuyouGroupSettled(targetGroup), scoreUpdateCount: changedIds.size }
  }

  // Final brackets are decided by their ending ranks. They have no weekly
  // point delta to infer from cumulative scores.
  if (target.half === 'final') return { settled: false, scoreUpdateCount: changedIds.size }

  // 209502 exposes the latest settled within-group placement for every half
  // of the block (209507 confirms it with that round's city score point). A
  // unique 1..12 placement is direct evidence for the weekly result:
  // finalRank = rank and weekly points = 13 - rank, no baseline required.
  const groupRankCounts = new Map<number, number>()
  for (const row of targetGroup.alliances) {
    const groupRank = normalizeRankForSettlement(row.groupRank)
    if (groupRank != null) groupRankCounts.set(groupRank, (groupRankCounts.get(groupRank) ?? 0) + 1)
  }
  let directSettled = false
  const directSettledIds = new Set<string>()
  for (const row of targetGroup.alliances) {
    const groupRank = normalizeRankForSettlement(row.groupRank)
    if (groupRank == null || groupRankCounts.get(groupRank) !== 1) continue
    directSettledIds.add(row.unionId)
    const weeklyPoints = 13 - groupRank
    if (row.finalRank !== groupRank || row.weeklyPoints !== weeklyPoints) {
      row.finalRank = groupRank
      row.weeklyPoints = weeklyPoints
      directSettled = true
    }
  }

  const deltas = new Map<string, number>()
  for (const row of targetGroup.alliances) {
    if (directSettledIds.has(row.unionId)) continue
    const current = currentScores.get(row.unionId)?.score
    const previous = baseline.get(row.unionId)
    if (current == null || previous == null) continue
    const delta = current - previous
    if (delta >= 1 && delta <= 12) deltas.set(row.unionId, delta)
  }
  const deltaCounts = new Map<number, number>()
  for (const delta of deltas.values()) deltaCounts.set(delta, (deltaCounts.get(delta) || 0) + 1)
  const supportedDeltas = new Map(
    [...deltas].filter(([, delta]) => deltaCounts.get(delta) === 1),
  )
  if (!supportedDeltas.size) {
    return { settled: directSettled, scoreUpdateCount: changedIds.size }
  }

  let settled = directSettled
  for (const row of targetGroup.alliances) {
    if (directSettledIds.has(row.unionId)) continue
    const weeklyPoints = supportedDeltas.get(row.unionId)
    if (weeklyPoints == null) continue
    const finalRank = 13 - weeklyPoints
    row.settlementBaselineScore = baseline.get(row.unionId)
    const source = baselineSources.get(row.unionId)
    if (source) row.settlementBaselineSource = source
    if (row.weeklyPoints !== weeklyPoints || row.finalRank !== finalRank) {
      row.weeklyPoints = weeklyPoints
      row.finalRank = finalRank
      settled = true
    }
  }
  return { settled, scoreUpdateCount: changedIds.size }
}

function autoSettleImportedCapture(
  captures: JiuyouCapture[],
  incoming: JiuyouCapture,
  targetId?: string,
  baselineOverrides = new Map<string, number | null>(),
  blockedGroupKeys = new Set<string>(),
): { settledGroupCount: number; scoreUpdateCount: number } {
  const isFinal = incoming.half === 'final'
  if (isFinal && !isJiuyouFinalSettlementReady(incoming.eventMonth, incoming.createdAt)) {
    return { settledGroupCount: 0, scoreUpdateCount: 0 }
  }
  if (!isFinal && (!incoming.hasSettledScores || incoming.resultWeekIndex < 1)) {
    return { settledGroupCount: 0, scoreUpdateCount: 0 }
  }
  const currentScores = importScoreSnapshot(incoming)
  if (!currentScores.size) return { settledGroupCount: 0, scoreUpdateCount: 0 }
  let candidates = captures.filter((capture) => (
    (!targetId || capture.id === targetId)
    && (isFinal
      ? sameFinalJiuyouSettlementScope(capture, incoming)
      : sameJiuyouScope(capture, incoming))
  ))
  const targetWeekIndex = isFinal ? incoming.weekIndex : incoming.resultWeekIndex
  const exact = candidates.filter((capture) => capture.weekIndex === targetWeekIndex)
  if (exact.length) {
    candidates = exact
  } else {
    candidates = candidates.filter((capture) => (
      capture.resultWeekIndex === targetWeekIndex && capture.weekIndex <= incoming.weekIndex
    ))
  }
  let settledGroupCount = 0
  let scoreUpdateCount = 0
  for (const target of candidates) {
    const overrides = target.id === incoming.id && incoming.resultWeekIndex === 1
      ? new Map(target.groups.flatMap((group) => group.alliances.map((row) => [`${groupIdentity(group)}:${row.unionId}`, 0] as const)))
      : baselineOverrides
    for (const group of target.groups) {
      if (blockedGroupKeys.has(groupIdentity(group))) continue
      const result = settleImportedGroup(
        captures,
        target,
        group,
        currentScores,
        overrides,
        isFinal && target.half === 'final' && target.weekIndex === incoming.weekIndex,
      )
      if (result.settled) settledGroupCount += 1
      scoreUpdateCount += result.scoreUpdateCount
    }
  }
  return { settledGroupCount, scoreUpdateCount }
}

/** Rebuild a downloadable stored snapshot through the same strict collector parser.
 * Review/publication/account bindings and server verification are never restored
 * from an uploaded file. Derived ranks remain in the JSON for analysis; the
 * importer recomputes them only from the existing validated score history.
 */
function normalizeJiuyouStoredExport(root: Record<string, unknown>, id: string): JiuyouCapture {
  assertImportFields(root, new Set(['format', 'version', 'exportedAt', 'source', 'originalAvailable', 'notice', 'capture']), '导入文件')
  if (root.version !== 1 || root.source !== 'stored' || root.originalAvailable !== false) {
    throw new Error('入库导出文件来源或版本无效')
  }
  assertImportTimestamp(root.exportedAt, '导出时间')
  assertImportText(root.notice, '导出说明', 1, 256)
  const snapshot = importRecord(root.capture, '采集数据')
  assertImportFields(snapshot, new Set([...LOCAL_IMPORT_CAPTURE_FIELDS,
    'id', 'reviewedAt', 'publishedAt', 'status', 'finalSettlementVerifiedAt']), '采集数据')
  assertImportText(snapshot.id, '记录编号', 1, 128)
  if (snapshot.status !== 'pending_review' && snapshot.status !== 'confirmed') throw new Error('审核状态格式无效')
  for (const key of ['reviewedAt', 'publishedAt', 'finalSettlementVerifiedAt']) {
    if (snapshot[key] != null) assertImportTimestamp(snapshot[key], '历史记录时间')
  }
  const displayZone = assertImportInteger(snapshot.zone, '战区', 1, JIUYOU_ZONE_COUNT)
  if (!isJiuyouHalf(snapshot.half)) throw new Error('采集数据格式无效')
  const displayHalf = snapshot.half
  const rawGroups = snapshot.groups
  if (!Array.isArray(rawGroups) || rawGroups.length < 1 || rawGroups.length > 48) throw new Error('分组列表格式无效')
  const factionImports: Array<{ gameType: number; groupId: number; factions: JiuyouFaction[] }> = []
  const groups = rawGroups.map(rawGroup => {
    const group = importRecord(rawGroup, '分组数据')
    assertImportFields(group, new Set([...LOCAL_IMPORT_GROUP_FIELDS, 'factions']), '分组数据')
    if (!Array.isArray(group.alliances) || group.alliances.length < 1 || group.alliances.length > 12) {
      throw new Error('分组妖盟列表格式无效')
    }
    const alliances = group.alliances.map(rawAlliance => {
      const row = importRecord(rawAlliance, '妖盟数据')
      assertImportFields(row, new Set([...LOCAL_IMPORT_ALLIANCE_FIELDS, 'finalRank', 'weeklyPoints']), '妖盟数据')
      assertImportOptionalInteger(row.finalRank, '历史结束排名', 1, 12)
      assertImportOptionalInteger(row.weeklyPoints, '历史本周积分', 0, 12)
      return Object.fromEntries([...LOCAL_IMPORT_ALLIANCE_FIELDS].map(key => [key, row[key]]))
    })
    if (group.factions != null) {
      if (!Array.isArray(group.factions) || group.factions.length > 12) throw new Error('阵营列表格式无效')
      const factions = group.factions.map(rawFaction => {
        const faction = importRecord(rawFaction, '阵营数据')
        assertImportFields(faction, new Set(['label', 'unionIds', 'neutral']), '阵营数据')
        if (!Array.isArray(faction.unionIds) || faction.unionIds.length > 12 || typeof faction.neutral !== 'boolean') {
          throw new Error('阵营成员格式无效')
        }
        return { label: assertImportText(faction.label, '阵营名称', 1, 24), neutral: faction.neutral,
          unionIds: faction.unionIds.map(value => assertImportText(value, '阵营妖盟编号', 1, 32, /^\d+$/)) }
      })
      factionImports.push({ gameType: assertImportInteger(group.gameType, '分组类型', 1, 4),
        groupId: assertImportInteger(group.groupId, '分组编号', 100000, Number.MAX_SAFE_INTEGER), factions })
    }
    return { ...Object.fromEntries([...LOCAL_IMPORT_GROUP_FIELDS].filter(key => key !== 'alliances').map(key => [key, group[key]])), alliances }
  })
  // Display location may have been manually corrected. All actual group origins
  // must still pass the standard groupId/detected-location consistency checks.
  const canonical = Object.fromEntries([...LOCAL_IMPORT_CAPTURE_FIELDS].map(key => [key, snapshot[key]]))
  let capture = normalizeJiuyouLocalImport({ format: 'wendingtai-jiuyou-import', version: 1, exportedAt: root.exportedAt,
    capture: { ...canonical, zone: snapshot.detectedZone,
      half: displayHalf === 'final' ? 'final' : snapshot.detectedHalf, groups } }, id)
  if ((capture.half === 'final') !== (displayHalf === 'final')) throw new Error('导出文件周赛或决赛归属不一致')
  capture = { ...capture, zone: displayZone, half: displayHalf }
  for (const factions of factionImports) capture = applyJiuyouFactions(capture, factions)
  return capture
}

function normalizeJiuyouLocalImport(input: unknown, id: string): JiuyouCapture {
  const root = importRecord(input, '导入文件')
  if (root.format === 'wendingtai-jiuyou-capture-export') return normalizeJiuyouStoredExport(root, id)
  assertImportFields(root, LOCAL_IMPORT_ROOT_FIELDS, '导入文件')
  if (root.format !== 'wendingtai-jiuyou-import' || root.version !== 1) {
    throw new Error('导入文件版本不受支持')
  }
  assertImportTimestamp(root.exportedAt, '导出时间')
  const rawCapture = importRecord(root.capture, '采集数据')
  assertImportFields(rawCapture, LOCAL_IMPORT_CAPTURE_FIELDS, '采集数据')
  const eventMonth = assertImportMonth(rawCapture.eventMonth)
  const weekIndex = assertImportInteger(rawCapture.weekIndex, '周次', 1, 4)
  const resultWeekIndex = assertImportInteger(rawCapture.resultWeekIndex, '结算周次', 0, 4)
  const createdAt = assertImportTimestamp(rawCapture.createdAt, '采集时间')
  const zone = assertImportInteger(rawCapture.zone, '战区', 1, JIUYOU_ZONE_COUNT)
  const half = rawCapture.half
  const finalScope = half === 'final'
  const detectedZone = assertImportInteger(rawCapture.detectedZone, '识别战区', 1, JIUYOU_ZONE_COUNT)
  const detectedHalf = rawCapture.detectedHalf
  if (!isJiuyouHalf(half) || !isJiuyouSplitHalf(detectedHalf) || typeof rawCapture.hasSettledScores !== 'boolean') {
    throw new Error('采集数据格式无效')
  }
  const primaryGameType = assertImportInteger(rawCapture.primaryGameType, '分组类型', 1, 4)
  const primaryGroupId = assertImportInteger(rawCapture.primaryGroupId, '分组编号', 100000, Number.MAX_SAFE_INTEGER)
  const rawGroups = rawCapture.groups
  if (!Array.isArray(rawGroups) || rawGroups.length < 1 || rawGroups.length > 48) {
    throw new Error('分组列表格式无效')
  }
  const seenGroups = new Set<string>()
  const seenUnions = new Set<string>()
  const groups = rawGroups.map((rawGroup, groupIndex) => {
    const group = importRecord(rawGroup, `第${groupIndex + 1}个分组`)
    assertImportFields(group, LOCAL_IMPORT_GROUP_FIELDS, '分组数据')
    if (group.groupLabel != null) assertImportText(group.groupLabel, '分组名称', 0, 64)
    const gameType = assertImportInteger(group.gameType, '分组类型', 1, 4)
    const groupId = assertImportInteger(group.groupId, '分组编号', 100000, Number.MAX_SAFE_INTEGER)
    const classification = classifyJiuyouGameType(gameType)
    const location = classifyJiuyouGroupId(groupId, gameType)
    if (!classification || !location || group.tier !== classification.tier) throw new Error('分组数据格式无效')
    const key = `${gameType}:${groupId}`
    if (seenGroups.has(key) || location.zone !== detectedZone || location.half !== detectedHalf
      || (finalScope && gameType !== 3 && gameType !== 4)) {
      throw new Error('分组归属不一致')
    }
    seenGroups.add(key)
    if (!Array.isArray(group.alliances)) throw new Error('分组妖盟列表格式无效')
    // 游戏侧在分组阶段可能已返回少于 12 个妖盟（例如部分精锐组）。
    // 保留真实名单供审核/发布；完整结算状态按现有成员逐行验证，不要求固定成员数。
    if (group.alliances.length < 1) throw new Error('每个分组至少包含 1 个妖盟')
    if (group.alliances.length > 12) throw new Error('每个分组最多包含 12 个妖盟')
    const seedRanks = new Set<number>()
    const alliances = group.alliances.map((rawAlliance, allianceIndex) => {
      const alliance = importRecord(rawAlliance, `第${allianceIndex + 1}个妖盟`)
      assertImportFields(alliance, LOCAL_IMPORT_ALLIANCE_FIELDS, '妖盟数据')
      const seedRank = assertImportInteger(alliance.seedRank, '初始排名', 1, 12)
      const unionId = assertImportText(alliance.unionId, '妖盟编号', 1, 32, /^\d+$/)
      const name = assertImportText(alliance.name, '妖盟名称', 1, 64)
      const leaderName = assertImportText(alliance.leaderName, '盟主名称', 0, 64)
      const power = alliance.power == null ? null : assertImportText(alliance.power, '妖盟战力', 1, 40, /^\d+$/)
      const score = assertImportOptionalInteger(alliance.score, '累计积分', 0, 10_000)
      const overallRank = assertImportOptionalInteger(alliance.overallRank, '总榜排名', 1, 1_000_000)
      const groupRank = assertImportOptionalInteger(alliance.groupRank, '组内名次', 1, 12)
      const cityScore = assertImportOptionalInteger(alliance.cityScore, '组内分数', 0, 1_000_000)
      if (seedRanks.has(seedRank) || seenUnions.has(unionId)) throw new Error('分组妖盟数据重复')
      seedRanks.add(seedRank)
      seenUnions.add(unionId)
      return {
        seedRank, unionId, name, leaderName, power, score, overallRank,
        ...(groupRank != null ? { groupRank } : {}),
        ...(cityScore != null ? { cityScore } : {}),
      }
    })
    return { gameType, groupId, groupLabel: '', tier: classification.tier, alliances }
  })
  const primaryLocation = classifyJiuyouGroupId(primaryGroupId, primaryGameType)
  const expectedPrimaryZone = finalScope ? detectedZone : zone
  const expectedPrimaryHalf = finalScope ? detectedHalf : half
  if (!primaryLocation || primaryLocation.zone !== expectedPrimaryZone
    || primaryLocation.half !== expectedPrimaryHalf
    || (!finalScope && zone !== detectedZone)
    || (!finalScope && half !== detectedHalf)
    || !seenGroups.has(`${primaryGameType}:${primaryGroupId}`)) {
    throw new Error('战区或主分组与导入数据不一致')
  }
  const labels = buildJiuyouGroupLabels(groups)
  const capture = normalizeJiuyouCapture({
    id,
    eventMonth,
    weekIndex,
    resultWeekIndex,
    createdAt,
    reviewedAt: null,
    publishedAt: null,
    status: 'pending_review',
    zone,
    half: isJiuyouFinalSchedule(eventMonth, createdAt) ? 'final' : half,
    detectedZone,
    detectedHalf,
    primaryGameType,
    primaryGroupId,
    hasSettledScores: rawCapture.hasSettledScores,
    groups: groups.map((group) => ({ ...group, groupLabel: labels.get(groupIdentity(group)) || '' })),
  })
  if (capture.eventMonth !== eventMonth || capture.weekIndex !== weekIndex) {
    throw new Error('采集时间与活动月份或周次不一致')
  }
  return { ...capture, accountId: undefined, reviewedAt: null, publishedAt: null, status: 'pending_review' }
}

/**
 * Validate a locally collected, credential-free package and merge it into the
 * server store. A repeated grouping can append only unambiguous missing rows,
 * refresh scores, and settle authoritative results; review, faction, and
 * publication state are never replaced by the upload.
 */
export function importJiuyouLocalPackage(
  store: JiuyouCaptureStore,
  input: unknown,
  options: { id: string },
): JiuyouImportResult {
  const next = normalizeJiuyouCaptureStore(structuredClone(store))
  const incoming = normalizeJiuyouLocalImport(input, options.id)
  const incomingKeys = captureImportKeys(incoming)
  const matches = next.captures.filter((capture) => [...incomingKeys].some((key) => captureImportKeys(capture).has(key)))
  if (matches.some((capture) => !sameJiuyouImportScope(capture, incoming))) {
    throw new Error('导入分组与已有记录战区或半区不一致，未写入')
  }
  if (matches.length > 1) throw new Error('导入分组与多份已有记录冲突，未写入')
  if (!matches.length) {
    next.captures.push(incoming)
    const settlement = autoSettleImportedCapture(next.captures, incoming)
    return {
      store: next,
      capture: incoming,
      status: 'created',
      scoreUpdateCount: settlement.scoreUpdateCount,
      settledGroupCount: settlement.settledGroupCount,
    }
  }

  const existing = matches[0]
  const before = structuredClone(existing)
  const beforeScores = new Map<string, number | null>()
  for (const group of existing.groups) {
    for (const row of group.alliances) beforeScores.set(`${groupIdentity(group)}:${row.unionId}`, row.score)
  }
  const merged = mergeImportedGroups(existing, incoming)
  const settlement = autoSettleImportedCapture(
    next.captures,
    incoming,
    existing.id,
    beforeScores,
    merged.blockedGroupKeys,
  )
  // Preserve the original result week while selecting the pre-merge baseline.
  if (incoming.hasSettledScores) existing.hasSettledScores = true
  existing.resultWeekIndex = Math.max(existing.resultWeekIndex, incoming.resultWeekIndex)
  const status: JiuyouImportStatus = JSON.stringify(existing) !== JSON.stringify(before)
    ? 'updated'
    : 'duplicate'
  return {
    store: next,
    capture: existing,
    status,
    scoreUpdateCount: merged.scoreUpdateCount + settlement.scoreUpdateCount,
    settledGroupCount: settlement.settledGroupCount,
  }
}

function inferFirstWeekGroupSettlement(group: JiuyouGroupCapture): JiuyouGroupCapture {
  if (isJiuyouGroupSettled(group)) return group
  // First-week scores encode the directly observed 1..12 result points.
  // Missing rows or scores do not invalidate results that are present.
  if (group.alliances.length === 0 || group.alliances.length > 12) return group
  const unionIds = group.alliances.map((alliance) => textValue(alliance.unionId))
  const points = group.alliances.map((alliance) => finiteInteger(alliance.score))
  const validPoints = points.filter((score): score is number => score != null && score >= 1 && score <= 12)
  if (unionIds.some((id) => !id) || new Set(unionIds).size !== unionIds.length
    || new Set(validPoints).size !== validPoints.length
    || points.some((score) => score != null && (score < 0 || score > 12))) return group
  return {
    ...group,
    alliances: group.alliances.map((alliance, index) => {
      const weeklyPoints = points[index]
      return weeklyPoints != null && weeklyPoints >= 1
        ? { ...alliance, weeklyPoints, finalRank: 13 - weeklyPoints }
        : alliance
    }),
  }
}

/**
 * The Jiuyou final is not a scored weekly round. Its unique group end rank is
 * authoritative, including for captures imported before final settlement was
 * handled separately from normal weekly score deltas.
 */
function inferFinalGroupSettlement(group: JiuyouGroupCapture, ready: boolean): JiuyouGroupCapture {
  if (!ready) {
    return {
      ...group,
      alliances: group.alliances.map((alliance) => ({
        ...alliance,
        finalRank: null,
        weeklyPoints: null,
      })),
    }
  }
  const unionIds = group.alliances.map((alliance) => textValue(alliance.unionId))
  const identityValid = group.alliances.length > 0 && group.alliances.length <= 12
    && unionIds.every(Boolean) && new Set(unionIds).size === unionIds.length
  const ranks = group.alliances.map((alliance) => (
    normalizeRankForSettlement(alliance.overallRank) ?? normalizeRankForSettlement(alliance.finalRank)
  ))
  const rankCounts = new Map<number, number>()
  for (const rank of ranks) {
    if (rank != null) rankCounts.set(rank, (rankCounts.get(rank) ?? 0) + 1)
  }

  return {
    ...group,
    alliances: group.alliances.map((alliance, index) => ({
      ...alliance,
      finalRank: identityValid && ranks[index] != null && rankCounts.get(ranks[index] as number) === 1
        ? ranks[index]
        : null,
      weeklyPoints: null,
    })),
  }
}

function finiteInteger(value: unknown): number | null {
  const number = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() ? Number(value.trim()) : NaN
  return Number.isSafeInteger(number) ? number : null
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim()
}

function rowValue(row: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (row[key] != null) return row[key]
  }
  return undefined
}

function normalizeDecimalString(value: unknown): string | null {
  const text = textValue(value)
  if (!/^\d+$/.test(text)) return null
  return text.replace(/^0+(?=\d)/, '') || '0'
}

export function scheduledJiuyouWeekIndex(eventMonth: string, createdAt: string, fallback: number): number {
  const parsed = new Date(createdAt)
  if (!/^\d{4}-\d{2}$/.test(eventMonth) || !Number.isFinite(parsed.getTime())) return fallback
  const chinaTime = new Date(parsed.getTime() + 8 * 60 * 60 * 1000)
  const year = chinaTime.getUTCFullYear()
  const month = chinaTime.getUTCMonth() + 1
  if (`${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}` !== eventMonth) return fallback
  let saturdayCount = 0
  for (let day = 1; day <= chinaTime.getUTCDate(); day += 1) {
    if (new Date(Date.UTC(year, month - 1, day)).getUTCDay() === 6) saturdayCount += 1
  }
  return Math.min(4, Math.max(1, saturdayCount))
}

/** Returns the current Jiuyou weekly-cycle period in the China time zone. */
export function currentJiuyouPeriod(now = new Date()): { eventMonth: string; weekIndex: number } {
  const chinaTime = new Date(now.getTime() + 8 * 60 * 60 * 1000)
  const eventMonth = `${chinaTime.getUTCFullYear().toString().padStart(4, '0')}-${String(chinaTime.getUTCMonth() + 1).padStart(2, '0')}`
  return {
    eventMonth,
    weekIndex: scheduledJiuyouWeekIndex(eventMonth, now.toISOString(), 1),
  }
}

function compareDecimalPowerDescending(left: string | null, right: string | null): number {
  const leftPower = BigInt(left || '0')
  const rightPower = BigInt(right || '0')
  if (leftPower === rightPower) return 0
  return leftPower > rightPower ? -1 : 1
}

function compareJiuyouPeriod(left: JiuyouCapture, right: JiuyouCapture): number {
  return left.eventMonth.localeCompare(right.eventMonth)
    || left.weekIndex - right.weekIndex
}

function isJiuyouHalf(value: unknown): value is JiuyouHalf {
  return value === 'upper' || value === 'lower' || value === 'final'
}

function isJiuyouSplitHalf(value: unknown): value is Extract<JiuyouHalf, 'upper' | 'lower'> {
  return value === 'upper' || value === 'lower'
}

/** Returns the Sunday following the fourth scheduled weekly round. */
function jiuyouFinalSundayDay(year: number, month: number): number | null {
  let saturdayCount = 0
  for (let day = 1; day <= 31; day += 1) {
    const candidate = new Date(Date.UTC(year, month - 1, day))
    if (candidate.getUTCMonth() + 1 !== month) break
    if (candidate.getUTCDay() !== 6) continue
    saturdayCount += 1
    if (saturdayCount === 4) return day + 1
  }
  return null
}

/** Final-period captures remain in scope through the end of their event month. */
function isJiuyouFinalSchedule(eventMonth: string, createdAt: string): boolean {
  const parsed = new Date(createdAt)
  if (!/^\d{4}-\d{2}$/.test(eventMonth) || !Number.isFinite(parsed.getTime())) return false
  const chinaTime = new Date(parsed.getTime() + 8 * 60 * 60 * 1000)
  const year = chinaTime.getUTCFullYear()
  const month = chinaTime.getUTCMonth() + 1
  if (`${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}` !== eventMonth) return false
  const finalSundayDay = jiuyouFinalSundayDay(year, month)
  return finalSundayDay != null && chinaTime.getUTCDate() >= finalSundayDay
}

/** Final ranks are authoritative after the fourth-round Sunday 21:00 cutoff. */
function isJiuyouFinalSettlementReady(eventMonth: string, createdAt: string): boolean {
  if (!isJiuyouFinalSchedule(eventMonth, createdAt)) return false
  const parsed = new Date(createdAt)
  const chinaTime = new Date(parsed.getTime() + 8 * 60 * 60 * 1000)
  const finalSundayDay = jiuyouFinalSundayDay(chinaTime.getUTCFullYear(), chinaTime.getUTCMonth() + 1)
  if (finalSundayDay == null) return false
  return chinaTime.getUTCDate() > finalSundayDay
    || (chinaTime.getUTCDate() === finalSundayDay && chinaTime.getUTCHours() >= 21)
}

function jiuyouHalfSortOrder(value: JiuyouHalf): number {
  return value === 'upper' ? 0 : value === 'lower' ? 1 : 2
}

function normalizeRankForSettlement(value: unknown): number | null {
  const rank = finiteInteger(value)
  return rank != null && rank >= 1 && rank <= 12 ? rank : null
}

/** A group is fully settled when every listed row has a unique unionId and a unique 1-12 rank. */
export function isJiuyouGroupSettled(group: JiuyouGroupCapture): boolean {
  if (group.alliances.length === 0) return false
  const unionIds = new Set<string>()
  const ranks = new Set<number>()
  for (const alliance of group.alliances) {
    const unionId = textValue(alliance.unionId)
    const finalRank = normalizeRankForSettlement(alliance.finalRank)
    if (!unionId || unionIds.has(unionId) || finalRank == null || ranks.has(finalRank)) return false
    unionIds.add(unionId)
    ranks.add(finalRank)
  }
  return true
}

interface JiuyouMonthlyIndexEntry {
  monthlyPoints: number
  monthlyRank: number
  qualificationZone: boolean
  qualified: boolean
}

function publicAlliance(
  alliance: JiuyouAllianceRow,
  options: JiuyouPublicProjectionOptions,
  monthlyIndex?: Map<string, JiuyouMonthlyIndexEntry>,
  scopeKey?: string,
  faction?: JiuyouFaction,
): JiuyouPublicAlliance {
  const result: JiuyouPublicAlliance = {
    seedRank: finiteInteger(alliance.seedRank) ?? 0,
    name: textValue(alliance.name),
    leaderName: textValue(alliance.leaderName),
    power: normalizeDecimalString(alliance.power),
    score: finiteInteger(alliance.score),
    overallRank: finiteInteger(alliance.overallRank),
  }
  const finalRank = normalizeRankForSettlement(alliance.finalRank)
  if (finalRank != null) result.finalRank = finalRank
  const weeklyPoints = finiteInteger(alliance.weeklyPoints)
  if (weeklyPoints != null && weeklyPoints >= 1 && weeklyPoints <= 12) result.weeklyPoints = weeklyPoints
  const monthly = monthlyIndex?.get(scopeKey ? `${scopeKey}:${textValue(alliance.unionId)}` : textValue(alliance.unionId))
  if (monthly) {
    result.monthlyPoints = monthly.monthlyPoints
    result.monthlyRank = monthly.monthlyRank
    result.qualificationZone = monthly.qualificationZone
    result.qualified = monthly.qualified
  }
  if (faction) {
    result.factionLabel = faction.label
    result.factionNeutral = faction.neutral === true
  }
  const guildPath = options.guildPathResolver?.(textValue(alliance.unionId), alliance)
  if (textValue(guildPath)) result.guildPath = textValue(guildPath)
  return result
}

// Call in chronological order within one month, week, zone and half.
function mergePublishedGroups(groups: Map<string, JiuyouGroupCapture>, capture: JiuyouCapture) {
  for (const group of capture.groups) {
    const identity = groupIdentity(group)
    const previous = groups.get(identity)
    groups.set(identity, previous ? mergeLatestKnownGroup(previous, group) : group)
  }
}

/**
 * Build the member-facing view. Internal protocol identifiers are deliberately
 * copied only while selecting/filtering and never appear in the returned object.
 */
export function buildJiuyouPublicView(
  captures: JiuyouCapture[],
  filter: JiuyouPublicFilter = {},
  options: JiuyouPublicProjectionOptions = {},
  monthlyIndex?: Map<string, JiuyouMonthlyIndexEntry>,
): JiuyouPublicView {
  const confirmed = captures.filter((capture) => (
    capture && capture.status === 'confirmed'
    && typeof capture.eventMonth === 'string'
    && /^\d{4}-\d{2}$/.test(capture.eventMonth)
    && Number.isSafeInteger(capture.weekIndex)
    && capture.weekIndex > 0
    && Number.isSafeInteger(capture.zone)
    && capture.zone > 0
    && isJiuyouHalf(capture.half)
  ))
  if (!confirmed.length) return { eventMonth: '', weekIndex: 0, rows: [] }

  const requestedMonth = /^\d{4}-\d{2}$/.test(textValue(filter.eventMonth))
    ? textValue(filter.eventMonth)
    : ''
  const requestedWeek = finiteInteger(filter.weekIndex)
  const latestPeriod = confirmed.reduce((latest, capture) => (
    compareJiuyouPeriod(capture, latest) > 0 ? capture : latest
  ))
  const selectedMonth = requestedMonth || latestPeriod.eventMonth
  const monthCaptures = confirmed.filter((capture) => capture.eventMonth === selectedMonth)
  const selectedWeek = requestedWeek != null && requestedWeek > 0
    ? requestedWeek
    : monthCaptures.reduce((latest, capture) => Math.max(latest, capture.weekIndex), 0)
  const currentPeriod = monthCaptures
    .filter((capture) => capture.weekIndex === selectedWeek)
    .sort((left, right) => (
      `${left.createdAt}`.localeCompare(`${right.createdAt}`)
      || left.id.localeCompare(right.id)
    ))
  const latestByZoneHalf = new Map<string, JiuyouCapture>()
  const latestGroupsByZoneHalf = new Map<string, Map<string, JiuyouGroupCapture>>()
  for (const capture of currentPeriod) {
    const key = `${capture.zone}:${capture.half}`
    latestByZoneHalf.set(key, capture)
    const groups = latestGroupsByZoneHalf.get(key) || new Map<string, JiuyouGroupCapture>()
    mergePublishedGroups(groups, capture)
    latestGroupsByZoneHalf.set(key, groups)
  }

  const selectedZone = finiteInteger(filter.zone)
  const selectedHalf = isJiuyouHalf(filter.half) ? filter.half : undefined
  const selectedGroup = textValue(filter.group)
  const rows: JiuyouPublicRow[] = [...latestByZoneHalf.values()]
    .filter((capture) => selectedZone == null || capture.zone === selectedZone)
    .filter((capture) => !selectedHalf || capture.half === selectedHalf)
    .sort((left, right) => left.zone - right.zone || jiuyouHalfSortOrder(left.half) - jiuyouHalfSortOrder(right.half))
    .map((capture) => {
      const scopeKey = `${capture.zone}:${capture.half}`
      const groups = [...(latestGroupsByZoneHalf.get(scopeKey)?.values() || capture.groups)]
        .filter((group) => !selectedGroup || group.groupLabel === selectedGroup)
        .map((group): JiuyouPublicGroup => {
          const tier: JiuyouTier = group.tier === 'divine' ? 'divine' : 'elite'
          const factions = group.factions || []
          const factionsByUnionId = new Map<string, JiuyouFaction>()
          for (const faction of factions) {
            faction.unionIds.forEach((unionId) => factionsByUnionId.set(unionId, faction))
          }
          const result: JiuyouPublicGroup = {
            label: textValue(group.groupLabel),
            tier,
            alliances: [...group.alliances]
            .sort((left, right) => (
              compareDecimalPowerDescending(
                normalizeDecimalString(left.power),
                normalizeDecimalString(right.power),
              )
              || (finiteInteger(left.seedRank) ?? Number.MAX_SAFE_INTEGER)
              - (finiteInteger(right.seedRank) ?? Number.MAX_SAFE_INTEGER)
              || textValue(left.name).localeCompare(textValue(right.name), 'zh-CN')
            ))
            .map((alliance, index) => ({
              ...publicAlliance(
                alliance,
                options,
                monthlyIndex,
                `${capture.zone}:${capture.half}:${tier}`,
                factionsByUnionId.get(textValue(alliance.unionId)),
              ),
              seedRank: index + 1,
            })),
          }
          if (factions.length) {
            result.factions = factions.map((faction) => ({
              label: faction.label,
              allianceCount: faction.unionIds.length,
              neutral: faction.neutral === true,
            }))
          }
          if (isJiuyouGroupSettled(group)) result.settled = true
          const hasPublishedResultSnapshot = capture.half !== 'final'
            && capture.hasSettledScores
            && capture.resultWeekIndex >= capture.weekIndex
            && group.alliances.some((alliance) => (
              finiteInteger(alliance.score) != null || finiteInteger(alliance.overallRank) != null
            ))
          const hasPublishedSettlementResult = group.alliances.some((alliance) => {
            const finalRank = normalizeRankForSettlement(alliance.finalRank)
            const weeklyPoints = finiteInteger(alliance.weeklyPoints)
            return finalRank != null || (weeklyPoints != null && weeklyPoints >= 1 && weeklyPoints <= 12)
          })
          if (result.settled || hasPublishedResultSnapshot || hasPublishedSettlementResult) {
            result.resultAvailable = true
          }
          return result
        })
        .filter((group) => group.label.length > 0)
        .sort((left, right) => left.label.localeCompare(right.label, 'zh-CN'))
      return { zone: capture.zone, half: capture.half, groups }
    })
    .filter((row) => row.groups.length > 0)

  return {
    eventMonth: selectedMonth,
    weekIndex: selectedWeek,
    rows,
  }
}

/**
 * Select one visible zone/half for the client page. Publication is a separate
 * admin action, so only confirmed captures with a publication timestamp enter
 * this projection.
 */
export function buildJiuyouPublicCapture(
  captures: JiuyouCapture[],
  filter: JiuyouPublicFilter = {},
  options: JiuyouPublicProjectionOptions = {},
): JiuyouPublicCapture | null {
  const published = captures.filter((capture) => (
    capture.status === 'confirmed' && Boolean(textValue(capture.publishedAt))
  ))
  if (!published.length) return null
  const requestedZone = finiteInteger(filter.zone)
  const requestedHalf = isJiuyouHalf(filter.half) ? filter.half : undefined
  const monthly = buildJiuyouMonthlyProjection(published, filter.eventMonth, options)
  let view = buildJiuyouPublicView(published, { ...filter, zone: requestedZone ?? undefined, half: requestedHalf }, options, monthly.index)
  if (!view.rows.length && requestedHalf) {
    view = buildJiuyouPublicView(published, { ...filter, zone: requestedZone ?? undefined }, options, monthly.index)
  }
  const row = view.rows[0]
  if (!row) return null
  const source = published
    .filter((capture) => (
      capture.eventMonth === view.eventMonth
      && capture.weekIndex === view.weekIndex
      && capture.zone === row.zone
      && capture.half === row.half
    ))
    .sort((left, right) => (
      `${right.createdAt}`.localeCompare(`${left.createdAt}`)
      || right.id.localeCompare(left.id)
    ))[0]
  if (!source) return null
  return {
    eventMonth: view.eventMonth,
    weekIndex: view.weekIndex,
    publishedAt: textValue(source.publishedAt) || textValue(source.reviewedAt) || source.createdAt,
    zone: row.zone,
    half: row.half,
    groups: row.groups.map((group) => ({ ...group, key: group.label })),
  }
}

export function buildJiuyouPublicNavigation(
  captures: JiuyouCapture[],
  filter: Pick<JiuyouPublicFilter, 'eventMonth' | 'weekIndex'> = {},
): JiuyouPublicNavigation {
  const published = captures.filter((capture) => (
    capture.status === 'confirmed' && Boolean(textValue(capture.publishedAt))
  ))
  const periodsByMonth = new Map<string, { weeks: Set<number>; finalWeeks: Set<number> }>()
  for (const capture of published) {
    if (!/^\d{4}-\d{2}$/.test(capture.eventMonth) || capture.weekIndex < 1) continue
    const period = periodsByMonth.get(capture.eventMonth) || { weeks: new Set<number>(), finalWeeks: new Set<number>() }
    period.weeks.add(capture.weekIndex)
    if (capture.half === 'final') period.finalWeeks.add(capture.weekIndex)
    periodsByMonth.set(capture.eventMonth, period)
  }
  const periods = [...periodsByMonth.entries()]
    .sort(([left], [right]) => right.localeCompare(left))
    .map(([eventMonth, period]) => ({
      eventMonth,
      weeks: [...period.weeks].sort((left, right) => left - right),
      ...(period.finalWeeks.size ? { finalWeeks: [...period.finalWeeks].sort((left, right) => left - right) } : {}),
    }))
  const view = buildJiuyouPublicView(published, filter)
  return {
    eventMonth: view.eventMonth,
    weekIndex: view.weekIndex,
    periods,
    rows: view.rows.map((row) => ({
      zone: row.zone,
      half: row.half,
      groups: row.groups.map((group) => ({
        key: group.label,
        label: group.label,
        tier: group.tier,
      })),
    })),
  }
}

interface JiuyouMonthlyProjection {
  board: JiuyouMonthlyBoard
  index: Map<string, JiuyouMonthlyIndexEntry>
}

/**
 * Build cumulative score leaderboards for both tiers. A duplicate capture for
 * one period is reduced to the newest createdAt/id, then later weekly snapshots
 * replace earlier cumulative scores instead of adding them again.
 */
function buildJiuyouMonthlyProjection(
  captures: JiuyouCapture[],
  eventMonth?: string,
  options: JiuyouPublicProjectionOptions = {},
): JiuyouMonthlyProjection {
  const published = captures.filter((capture) => (
    capture && capture.status === 'confirmed'
    && Boolean(textValue(capture.publishedAt))
    && typeof capture.eventMonth === 'string'
    && /^\d{4}-\d{2}$/.test(capture.eventMonth)
    && Number.isSafeInteger(capture.weekIndex)
    && capture.weekIndex > 0
    && capture.weekIndex <= 4
    && Number.isSafeInteger(capture.zone)
    && capture.zone > 0
    && isJiuyouHalf(capture.half)
  ))
  const availableMonths = [...new Set(published.map((capture) => capture.eventMonth))].sort()
  const selectedMonth = textValue(eventMonth) || availableMonths.at(-1) || ''
  if (!selectedMonth) return { board: { eventMonth: '', rows: [] }, index: new Map() }
  // Do not reduce a period to one whole capture. A rank retry may be newer
  // but partial: it must refresh the rows it actually returned without
  // erasing the last known score of the other current group members.
  const periodCaptures = published
    .filter((item) => item.eventMonth === selectedMonth)
    .sort((left, right) => left.weekIndex - right.weekIndex
      || `${left.createdAt}`.localeCompare(`${right.createdAt}`)
      || left.id.localeCompare(right.id))
  const latestGroupsByScope = new Map<string, Map<string, JiuyouGroupCapture>>()
  const lastScoreByScopeTierUnion = new Map<string, {
    score: number
    finalRank: number | null
    weekIndex: number
    resultWeekIndex: number
  }>()
  for (const capture of periodCaptures) {
    const scope = `${capture.zone}:${capture.half}`
    const groups = latestGroupsByScope.get(scope) || new Map<string, JiuyouGroupCapture>()
    const seenInCapture = new Set<string>()
    for (const group of capture.groups) {
      if (group.tier !== 'divine' && group.tier !== 'elite') continue
      const identity = groupIdentity(group)
      const previous = groups.get(identity)
      groups.set(identity, previous ? mergeLatestKnownGroup(previous, group) : group)
      for (const alliance of group.alliances) {
        const unionId = textValue(alliance.unionId)
        const score = finiteInteger(alliance.score)
        const scoreKey = `${scope}:${group.tier}:${unionId}`
        if (!unionId || score == null || score < 0 || seenInCapture.has(scoreKey)) continue
        seenInCapture.add(scoreKey)
        lastScoreByScopeTierUnion.set(scoreKey, {
          score,
          finalRank: normalizeRankForSettlement(alliance.finalRank),
          weekIndex: capture.weekIndex,
          resultWeekIndex: capture.resultWeekIndex,
        })
      }
    }
    latestGroupsByScope.set(scope, groups)
  }
  const aggregates = new Map<string, {
    zone: number
    half: JiuyouHalf
    tier: JiuyouTier
    unionId: string
    name: string
    leaderName: string
    power: string | null
    monthlyPoints: number
    latestFinalRank?: number
    latestWeekIndex: number
    latestResultWeekIndex: number
  }>()
  for (const [scope, groupMap] of latestGroupsByScope) {
    const [zoneText, halfText] = scope.split(':')
    const zone = Number(zoneText)
    const half = isJiuyouHalf(halfText) ? halfText : null
    if (!Number.isSafeInteger(zone) || zone <= 0 || !half) continue
    const rankedGroups = [...groupMap.values()]
      .sort((left, right) => textValue(left.groupLabel).localeCompare(textValue(right.groupLabel), 'zh-CN'))
    const seenCurrent = new Set<string>()
    for (const group of rankedGroups) {
      for (const alliance of group.alliances) {
        const unionId = textValue(alliance.unionId)
        const key = `${scope}:${group.tier}:${unionId}`
        if (!unionId || seenCurrent.has(key)) continue
        seenCurrent.add(key)
        const score = lastScoreByScopeTierUnion.get(key)
        if (!score) continue
        aggregates.set(key, {
          zone,
          half,
          tier: group.tier,
          unionId,
          name: textValue(alliance.name),
          leaderName: textValue(alliance.leaderName),
          power: normalizeDecimalString(alliance.power),
          monthlyPoints: score.score,
          ...(score.finalRank == null ? {} : { latestFinalRank: score.finalRank }),
          latestWeekIndex: score.weekIndex,
          latestResultWeekIndex: score.resultWeekIndex,
        })
      }
    }
  }

  const byScope = new Map<string, typeof aggregates extends Map<string, infer T> ? T[] : never>()
  for (const item of aggregates.values()) {
    const scope = `${item.zone}:${item.half}:${item.tier}`
    const values = byScope.get(scope) || []
    values.push(item)
    byScope.set(scope, values)
  }
  const index = new Map<string, JiuyouMonthlyIndexEntry>()
  const rows: JiuyouMonthlyRow[] = []
  for (const [scope, values] of byScope) {
    values.sort((left, right) => right.monthlyPoints - left.monthlyPoints
      || compareDecimalPowerDescending(left.power, right.power)
      || left.name.localeCompare(right.name, 'zh-CN')
      || left.unionId.localeCompare(right.unionId))
    const [zoneText, halfText, tierText] = scope.split(':')
    const zone = Number(zoneText)
    const half = isJiuyouHalf(halfText) ? halfText : 'upper'
    const tier: JiuyouTier = tierText === 'divine' ? 'divine' : 'elite'
    rows.push({
      zone,
      half,
      tier,
      alliances: values.map((item, indexInScope) => {
        const monthlyRank = indexInScope + 1
        const qualificationZone = monthlyRank <= (tier === 'divine' ? 6 : 12)
        const qualified = qualificationZone && (tier === 'divine'
          ? item.latestResultWeekIndex >= 4
          : item.latestResultWeekIndex >= item.latestWeekIndex)
        index.set(`${scope}:${item.unionId}`, {
          monthlyPoints: item.monthlyPoints,
          monthlyRank,
          qualificationZone,
          qualified,
        })
        const result: JiuyouMonthlyAlliance = {
          name: item.name,
          leaderName: item.leaderName,
          power: item.power,
          monthlyPoints: item.monthlyPoints,
          monthlyRank,
          qualificationZone,
          qualified,
          latestWeekIndex: item.latestWeekIndex,
          ...(item.latestFinalRank == null ? {} : { latestFinalRank: item.latestFinalRank }),
        }
        const path = options.guildPathResolver?.(item.unionId)
        if (textValue(path)) result.guildPath = textValue(path)
        return result
      }),
    })
  }
  rows.sort((left, right) => left.zone - right.zone
    || jiuyouHalfSortOrder(left.half) - jiuyouHalfSortOrder(right.half)
    || (left.tier === 'divine' ? -1 : 1) - (right.tier === 'divine' ? -1 : 1))
  return { board: { eventMonth: selectedMonth, rows }, index }
}

export function buildJiuyouMonthlyBoard(
  captures: JiuyouCapture[],
  eventMonth?: string,
  options: JiuyouPublicProjectionOptions = {},
): JiuyouMonthlyBoard {
  return buildJiuyouMonthlyProjection(captures, eventMonth, options).board
}

export interface JiuyouZonePowerAlliance {
  rank: number
  unionId: string
  name: string
  leaderName: string
  power: string | null
  tier: JiuyouTier
  groupLabel: string
  half: JiuyouHalf
  guildPath?: string
}

export interface JiuyouZoneMountainRange {
  minSid: number
  maxSid: number
  startName: string
  endName: string
}

export interface JiuyouZonePowerBoard {
  zone: number
  availableZones: number[]
  eventMonth: string
  weekIndex: number
  mountainRange: JiuyouZoneMountainRange | null
  rows: JiuyouZonePowerAlliance[]
}

export interface JiuyouUnionRegionBounds {
  minSid: number | null
  maxSid: number | null
}

export interface JiuyouZonePowerOptions extends JiuyouPublicProjectionOptions {
  zone?: number
  eventMonth?: string
  /** 将妖盟映射到当前跨服范围的起止山头（SID）。 */
  resolveUnionRegionBounds?: (unionId: string) => JiuyouUnionRegionBounds | null | undefined
  /** 山头目录，index = SID - 1。 */
  mountainNames?: readonly string[]
}

function normalizeJiuyouPowerDigits(value: string | null | undefined): string {
  const digits = textValue(value).replace(/,/g, '').trim()
  return /^\d+$/.test(digits) ? digits.replace(/^0+(?=\d)/, '') : ''
}

function compareJiuyouPowerDesc(left: string | null, right: string | null): number {
  const a = normalizeJiuyouPowerDigits(left)
  const b = normalizeJiuyouPowerDigits(right)
  if (a.length !== b.length) return b.length - a.length
  if (a !== b) return a < b ? 1 : -1
  return 0
}

/**
 * 指定战区的「山头范围 + 整个战区九幽参与妖盟战力榜」。
 * 取该月该战区最新已发布周次的上下半区全部分组，联盟按战力降序。
 */
export function buildJiuyouZonePowerBoard(
  captures: JiuyouCapture[],
  options: JiuyouZonePowerOptions = {},
): JiuyouZonePowerBoard | null {
  const zone = finiteInteger(options.zone)
  if (zone == null || zone < 1 || zone > JIUYOU_ZONE_COUNT) return null
  const published = captures.filter((capture) => (
    capture.status === 'confirmed'
    && Boolean(textValue(capture.publishedAt))
    && typeof capture.eventMonth === 'string'
    && /^\d{4}-\d{2}$/.test(capture.eventMonth)
    && Number.isSafeInteger(capture.zone) && capture.zone > 0 && capture.zone <= JIUYOU_ZONE_COUNT
    && Number.isSafeInteger(capture.weekIndex) && capture.weekIndex > 0 && capture.weekIndex <= 4
    && isJiuyouSplitHalf(capture.half)
  ))
  const months = [...new Set(published.map((capture) => capture.eventMonth))].sort()
  const requestedMonth = /^\d{4}-\d{2}$/.test(textValue(options.eventMonth)) ? textValue(options.eventMonth) : ''
  const selectedMonth = requestedMonth || months.at(-1) || ''
  const monthCaptures = published.filter(capture => capture.eventMonth === selectedMonth)
  const availableZones = [...new Set(monthCaptures.map(capture => capture.zone))].sort((a, b) => a - b)
  const zoneCaptures = monthCaptures.filter(capture => capture.zone === zone)
  if (!zoneCaptures.length) {
    return { zone, availableZones, eventMonth: selectedMonth, weekIndex: 0, mountainRange: null, rows: [] }
  }
  const weekIndex = Math.max(...zoneCaptures.map((capture) => capture.weekIndex))
  const perHalf = new Map<JiuyouHalf, Map<string, JiuyouGroupCapture>>()
  const sortedLatest = zoneCaptures
    .filter((capture) => capture.weekIndex === weekIndex)
    .sort((left, right) => (
      `${left.createdAt}`.localeCompare(`${right.createdAt}`)
      || left.id.localeCompare(right.id)
    ))
  for (const capture of sortedLatest) {
    const groups = perHalf.get(capture.half) ?? new Map<string, JiuyouGroupCapture>()
    mergePublishedGroups(groups, capture)
    perHalf.set(capture.half, groups)
  }

  interface Entry {
    unionId: string
    name: string
    leaderName: string
    power: string | null
    tier: JiuyouTier
    groupLabel: string
    half: JiuyouHalf
    guildPath?: string
  }
  const entries = new Map<string, Entry>()
  for (const [half, groups] of perHalf) {
    for (const group of groups.values()) {
      for (const alliance of group.alliances) {
        const unionId = textValue(alliance.unionId)
        if (!unionId) continue
        const existing = entries.get(unionId)
        if (existing && compareJiuyouPowerDesc(existing.power, alliance.power) <= 0) continue
        const guildPath = options.guildPathResolver?.(unionId, alliance)
        entries.set(unionId, {
          unionId,
          name: textValue(alliance.name) || '未命名妖盟',
          leaderName: textValue(alliance.leaderName),
          power: textValue(alliance.power) || null,
          tier: group.tier,
          groupLabel: group.groupLabel,
          half,
          ...(guildPath ? { guildPath } : {}),
        })
      }
    }
  }
  const sorted = [...entries.values()].sort((left, right) => (
    compareJiuyouPowerDesc(left.power, right.power)
    || left.name.localeCompare(right.name)
    || left.unionId.localeCompare(right.unionId)
  ))

  let minSid: number | null = null
  let maxSid: number | null = null
  if (options.resolveUnionRegionBounds) {
    for (const entry of sorted) {
      const bounds = options.resolveUnionRegionBounds(entry.unionId)
      if (!bounds) continue
      const low = bounds.minSid ?? bounds.maxSid
      const high = bounds.maxSid ?? bounds.minSid
      if (low != null) minSid = minSid == null ? low : Math.min(minSid, low)
      if (high != null) maxSid = maxSid == null ? high : Math.max(maxSid, high)
    }
  }
  const names = options.mountainNames || []
  const mountainName = (sid: number) => textValue(names[sid - 1])
  const mountainRange = minSid != null && maxSid != null
    ? {
        minSid,
        maxSid,
        startName: mountainName(minSid),
        endName: mountainName(maxSid),
      }
    : null

  return {
    zone,
    availableZones,
    eventMonth: selectedMonth,
    weekIndex,
    mountainRange,
    rows: sorted.map((entry, index) => ({ rank: index + 1, ...entry })),
  }
}

export function maskJiuyouAccount(value: unknown): string {
  const account = textValue(value)
  if (!account) return ''
  if (account.length <= 2) return `${account[0]}*`
  if (account.length <= 4) return `${account[0]}*${account.at(-1)}`
  return `${account.slice(0, 2)}${'*'.repeat(Math.max(2, account.length - 4))}${account.slice(-2)}`
}

function parseServerRange(value: unknown): { start: number; end: number } | null {
  const match = textValue(value).match(/^(\d{1,})\D+(\d{1,})$/)
  if (!match) return null
  const start = Number(match[1])
  const end = Number(match[2])
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start > 0 && end >= start
    ? { start, end }
    : null
}

/**
 * Convert private credential rows into a stable, secret-free selector list.
 * Rows without an account id remain hidden because they cannot be safely
 * addressed by the accountId-only capture API.
 */
export function buildJiuyouAccountOptions(
  privateRows: JiuyouPrivateAccountRow[],
  runtimeAccounts: JiuyouRuntimeAccountRow[] = [],
  regions: JiuyouAccountRegion[] = [],
  captureUsage: JiuyouAccountUsage[] = [],
): JiuyouAccountOption[] {
  const usageByAccountId = new Map<string, { count: number; lastCaptureAt: string | null }>()
  for (const capture of captureUsage) {
    const accountId = textValue(capture.accountId || (capture as Record<string, unknown>).account_id)
    if (!accountId) continue
    const status = textValue(capture.status)
    const type = textValue(capture.type)
    // Task records are authoritative because local import packages deliberately
    // omit account ids.  A duplicate group has still completed collection and
    // is counted, while settlement jobs only read results and never count as a
    // grouping collection.  Untyped saved captures remain a legacy fallback.
    const isCompletedCapture = type === 'jiuyou-local-export'
      ? status === 'success'
      : type === 'jiuyou-group-capture'
        ? status === 'success' || status === 'duplicate'
        : !type
    if (!isCompletedCapture) continue
    const current = usageByAccountId.get(accountId) || { count: 0, lastCaptureAt: null }
    current.count += 1
    const capturedAt = textValue(capture.finishedAt) || textValue(capture.createdAt)
    if (capturedAt && (!current.lastCaptureAt || capturedAt > current.lastCaptureAt)) current.lastCaptureAt = capturedAt
    usageByAccountId.set(accountId, current)
  }
  const runtimeById = new Map<string, JiuyouRuntimeAccountRow>()
  for (const raw of runtimeAccounts) {
    const row = raw as Record<string, unknown>
    const id = textValue(rowValue(row, 'id', 'accountId', 'account_id'))
    if (id && !runtimeById.has(id)) runtimeById.set(id, raw)
  }
  const regionById = new Map<number, JiuyouAccountRegion>()
  for (const region of regions) {
    const id = finiteInteger(region.id)
    if (id != null && !regionById.has(id)) regionById.set(id, region)
  }
  const normalized = privateRows.map((raw) => {
    const row = raw as Record<string, unknown>
    const accountId = textValue(rowValue(row, 'accountId', 'account_id'))
    const runtime = runtimeById.get(accountId)
    const runtimeRow = (runtime || {}) as Record<string, unknown>
    const regionId = finiteInteger(rowValue(row, 'regionId', 'region_id'))
      ?? finiteInteger(rowValue(runtimeRow, 'regionId', 'region_id'))
      ?? 0
    const region = regionById.get(regionId)
    const crossServerName = textValue(region?.display_name)
      || textValue(region?.displayName)
      || textValue(region?.name)
      || textValue(rowValue(runtimeRow, 'crossServerName', 'cross_server_name'))
      || textValue(rowValue(row, 'crossServerName', 'cross_server_name'))
      || (regionId > 0 ? `跨服 ${regionId}` : '未知跨服')
    const account = textValue(rowValue(row, 'account'))
    const password = textValue(rowValue(row, 'password'))
    const serverRange = textValue(rowValue(row, 'serverRange', 'server_range'))
      || textValue(rowValue(runtimeRow, 'serverRange', 'server_range'))
    const parsedRange = parseServerRange(serverRange)
    const regionStart = finiteInteger(region?.bid)
    const regionEnd = finiteInteger(region?.eid)
    const rawMinSid = region
      ? finiteInteger(rowValue(region as unknown as Record<string, unknown>, 'min_sid', 'minSid'))
      : null
    const minSid = rawMinSid != null && rawMinSid >= 1 ? rawMinSid : null
    const explicitServerStart = finiteInteger(rowValue(runtimeRow, 'serverStart', 'server_start'))
    const serverStart = [explicitServerStart, parsedRange?.start, regionStart].find((value) => (
      value != null && value >= 100_000 && value <= 9_999_999
    )) ?? null
    const hasRange = Boolean(parsedRange && parsedRange.start > 0 && parsedRange.end >= parsedRange.start)
      || (regionStart != null && regionEnd != null && regionEnd >= regionStart)
    const status = !accountId
      ? 'missing_account_id'
      : !account
        ? 'missing_account'
        : !password
          ? 'missing_password'
          : regionId <= 0 || !region
            ? 'missing_region'
        : !hasRange
              ? 'missing_server_range'
              : 'ready'
    const lastVerifiedAt = textValue(rowValue(row, 'lastVerifiedAt', 'last_verified_at'))
      || textValue(rowValue(runtimeRow, 'lastVerifiedAt', 'last_verified_at'))
    return {
      accountId,
      regionId: regionId > 0 ? regionId : null,
      minSid,
      serverStart,
      crossServerName,
      maskedAccount: maskJiuyouAccount(account),
      label: crossServerName,
      status,
      lastVerifiedAt: lastVerifiedAt || null,
      captureCount: usageByAccountId.get(accountId)?.count || 0,
      lastCaptureAt: usageByAccountId.get(accountId)?.lastCaptureAt || null,
    }
  }).filter((row) => row.accountId)

  const countById = new Map<string, number>()
  for (const row of normalized) countById.set(row.accountId, (countById.get(row.accountId) || 0) + 1)
  const seenIds = new Set<string>()
  return normalized
    .sort((left, right) => (
      (left.regionId ?? Number.MAX_SAFE_INTEGER) - (right.regionId ?? Number.MAX_SAFE_INTEGER)
      || left.crossServerName.localeCompare(right.crossServerName, 'zh-CN')
      || left.accountId.localeCompare(right.accountId)
      || left.maskedAccount.localeCompare(right.maskedAccount)
    ))
    .flatMap((row) => {
      if (seenIds.has(row.accountId)) return []
      seenIds.add(row.accountId)
      const duplicate = (countById.get(row.accountId) || 0) > 1
      return [{
        ...row,
        ready: !duplicate && row.status === 'ready',
        status: duplicate ? 'duplicate_config' : row.status,
      }]
    })
}

export function applyJiuyouClassification(
  capture: JiuyouCapture,
  input: { zone: number; half: JiuyouHalf },
): JiuyouCapture {
  if (!Number.isInteger(input.zone) || input.zone < 1 || input.zone > JIUYOU_ZONE_COUNT) {
    throw new Error(`战区编号必须为 1-${JIUYOU_ZONE_COUNT} 的整数`)
  }
  if (!isJiuyouHalf(input.half)) {
    throw new Error('分组范围必须为上半区、下半区或九幽决赛')
  }
  return {
    ...capture,
    zone: input.zone,
    half: input.half,
    status: 'pending_review',
    publishedAt: null,
    reviewedAt: null,
  }
}

export function applyJiuyouFactions(
  capture: JiuyouCapture,
  input: { gameType: number; groupId: number; factions: Array<{ label: string; unionIds: string[]; neutral?: boolean }> },
): JiuyouCapture {
  if (!Number.isSafeInteger(input.gameType) || !Number.isSafeInteger(input.groupId)) {
    throw new Error('分组标识无效')
  }
  const groupIndex = capture.groups.findIndex((group) => (
    group.gameType === input.gameType && group.groupId === input.groupId
  ))
  if (groupIndex < 0) throw new Error('未找到要划分阵营的分组')
  if (!Array.isArray(input.factions) || input.factions.length > 12) {
    throw new Error('每个分组最多可设置 12 个阵营')
  }
  const group = capture.groups[groupIndex]
  const allowedUnionIds = new Set(group.alliances.map((alliance) => textValue(alliance.unionId)).filter(Boolean))
  const assignedUnionIds = new Set<string>()
  const labels = new Set<string>()
  let hasNeutral = false
  const factions = input.factions.map((faction) => {
    const label = textValue(faction?.label)
    if (!label || [...label].length > 24 || /[\u0000-\u001F\u007F]/.test(label)) {
      throw new Error('阵营名称需为 1-24 个可见字符')
    }
    const labelKey = label.toLocaleLowerCase()
    if (labels.has(labelKey)) throw new Error('阵营名称不能重复')
    labels.add(labelKey)
    const neutral = faction?.neutral === true
    if (neutral && hasNeutral) throw new Error('每个分组只能设置一个中立阵营')
    if (neutral) hasNeutral = true
    if (!Array.isArray(faction?.unionIds)) throw new Error('阵营成员无效')
    const unionIds = faction.unionIds.map((unionId) => textValue(unionId))
    if (!unionIds.length) throw new Error('每个阵营至少需要划入一个妖盟')
    for (const unionId of unionIds) {
      if (!allowedUnionIds.has(unionId)) throw new Error('阵营成员不属于当前分组')
      if (assignedUnionIds.has(unionId)) throw new Error('同一妖盟只能归属一个阵营')
      assignedUnionIds.add(unionId)
    }
    return { label, unionIds, neutral }
  })
  return {
    ...capture,
    groups: capture.groups.map((value, index) => index === groupIndex ? { ...value, factions } : value),
    status: 'pending_review',
    publishedAt: null,
    reviewedAt: null,
  }
}

export function confirmJiuyouCapture(capture: JiuyouCapture, reviewedAt: string): JiuyouCapture {
  return {
    ...capture,
    status: 'confirmed',
    reviewedAt,
  }
}

export function publishJiuyouCapture(capture: JiuyouCapture, publishedAt: string): JiuyouCapture {
  if (capture.status !== 'confirmed') {
    throw new Error('九幽分组必须先完成审核')
  }
  return {
    ...capture,
    publishedAt,
  }
}

export function revokeJiuyouPublication(capture: JiuyouCapture): JiuyouCapture {
  if (!capture.publishedAt) {
    throw new Error('九幽分组当前未发布')
  }
  return {
    ...capture,
    publishedAt: null,
    status: 'confirmed',
  }
}
