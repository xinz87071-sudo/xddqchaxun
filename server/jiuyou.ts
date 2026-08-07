export type JiuyouHalf = 'upper' | 'lower'
export type JiuyouTier = 'elite' | 'divine'
export type JiuyouReviewStatus = 'pending_review' | 'confirmed'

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
  /** 由赛后累计积分差自动还原的本周结束排名。旧采集文件没有此字段。 */
  finalRank?: number | null
  /** 由赛前、赛后累计积分差得到的本周积分。 */
  weeklyPoints?: number | null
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
  eventMonth: string
  weekIndex: number
  resultWeekIndex: number
  createdAt: string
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
  /** 只有 12 个妖盟都完成唯一的 1-12 名次时才会出现。 */
  settled?: boolean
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
  status?: unknown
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

export function classifyJiuyouGroupId(groupId: number): JiuyouGroupLocation | null {
  if (!Number.isSafeInteger(groupId) || groupId < 100000) return null
  const rangeIndex = Math.floor(groupId / 100000)
  return {
    zone: Math.floor((rangeIndex + 1) / 2),
    half: rangeIndex % 2 === 1 ? 'upper' : 'lower',
  }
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
    if (!classifyJiuyouGameType(target.gameType) || !classifyJiuyouGroupId(target.groupId)) continue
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
  return { version: 1, captures }
}

function normalizeJiuyouAlliance(value: unknown, fallbackRank: number): JiuyouAllianceRow {
  const row = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const finalRankRaw = finiteInteger(rowValue(row, 'finalRank', 'final_rank'))
  const finalRank = finalRankRaw != null && finalRankRaw >= 1 && finalRankRaw <= 12 ? finalRankRaw : null
  const weeklyPoints = finalRank != null ? 13 - finalRank : null
  return {
    seedRank: finiteInteger(rowValue(row, 'seedRank', 'seed_rank', 'rank')) ?? fallbackRank,
    unionId: textValue(rowValue(row, 'unionId', 'union_id')),
    name: textValue(rowValue(row, 'name', 'unionName', 'union_name')),
    leaderName: textValue(rowValue(row, 'leaderName', 'masterName', 'leader_name')),
    power: normalizeDecimalString(rowValue(row, 'power', 'fightPower', 'fight_value')),
    score: finiteInteger(rowValue(row, 'score', 'unionScore', 'union_score')),
    overallRank: finiteInteger(rowValue(row, 'overallRank', 'unionRank', 'union_rank')),
    finalRank,
    weeklyPoints,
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

function normalizeJiuyouCapture(value: Record<string, unknown>): JiuyouCapture {
  const storedZone = finiteInteger(rowValue(value, 'zone')) ?? 0
  const storedHalf = isJiuyouHalf(rowValue(value, 'half')) ? rowValue(value, 'half') as JiuyouHalf : 'upper'
  const rawGroups = Array.isArray(value.groups) ? value.groups : []
  let groups = rawGroups
    .filter((group) => Boolean(group) && typeof group === 'object')
    .map(normalizeJiuyouGroup)
  const primaryGameType = finiteInteger(rowValue(value, 'primaryGameType', 'primary_game_type')) ?? 0
  const primaryGroupId = finiteInteger(rowValue(value, 'primaryGroupId', 'primary_group_id')) ?? 0
  const primaryLocation = classifyJiuyouGroupId(primaryGroupId)
    || groups.map((group) => classifyJiuyouGroupId(group.groupId)).find(Boolean)
  const persistedDetectedZone = finiteInteger(rowValue(value, 'detectedZone', 'detected_zone'))
  const persistedDetectedHalf = isJiuyouHalf(rowValue(value, 'detectedHalf', 'detected_half'))
    ? rowValue(value, 'detectedHalf', 'detected_half') as JiuyouHalf
    : null
  const legacyLocation = legacyJiuyouGameTypeLocation(primaryGameType)
  const oldAutoZone = persistedDetectedZone ?? legacyLocation?.zone ?? storedZone
  const oldAutoHalf = persistedDetectedHalf ?? legacyLocation?.half ?? storedHalf
  const followsAutomaticClassification = storedZone === oldAutoZone && storedHalf === oldAutoHalf
  const zone = followsAutomaticClassification && primaryLocation ? primaryLocation.zone : storedZone
  const half = followsAutomaticClassification && primaryLocation ? primaryLocation.half : storedHalf
  const detectedZone = primaryLocation?.zone ?? persistedDetectedZone ?? zone
  const detectedHalf = primaryLocation?.half ?? persistedDetectedHalf ?? half
  const eventMonth = textValue(value.eventMonth)
  const createdAt = textValue(value.createdAt)
  const weekIndex = scheduledJiuyouWeekIndex(eventMonth, createdAt, finiteInteger(value.weekIndex) ?? 0)
  const resultWeekIndex = finiteInteger(value.resultWeekIndex) ?? 0
  if (weekIndex === 1 && resultWeekIndex >= 1) groups = groups.map(inferFirstWeekGroupSettlement)
  return {
    id: textValue(value.id),
    accountId: textValue(value.accountId || value.account_id) || undefined,
    eventMonth,
    weekIndex,
    resultWeekIndex,
    createdAt,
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

function inferFirstWeekGroupSettlement(group: JiuyouGroupCapture): JiuyouGroupCapture {
  if (isJiuyouGroupSettled(group) || group.alliances.length !== 12) return group
  const unionIds = new Set<string>()
  const scores = new Set<number>()
  for (const alliance of group.alliances) {
    const unionId = textValue(alliance.unionId)
    const score = finiteInteger(alliance.score)
    if (!unionId || unionIds.has(unionId) || score == null || score < 1 || score > 12 || scores.has(score)) {
      return group
    }
    unionIds.add(unionId)
    scores.add(score)
  }
  return {
    ...group,
    alliances: group.alliances.map((alliance) => {
      const weeklyPoints = finiteInteger(alliance.score) as number
      return { ...alliance, weeklyPoints, finalRank: 13 - weeklyPoints }
    }),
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

function scheduledJiuyouWeekIndex(eventMonth: string, createdAt: string, fallback: number): number {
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
  return value === 'upper' || value === 'lower'
}

function normalizeRankForSettlement(value: unknown): number | null {
  const rank = finiteInteger(value)
  return rank != null && rank >= 1 && rank <= 12 ? rank : null
}

/** A divine group is settled only when all twelve rows have unique 1-12 ranks. */
export function isJiuyouGroupSettled(group: JiuyouGroupCapture): boolean {
  if (group.alliances.length !== 12) return false
  const unionIds = new Set<string>()
  const ranks = new Set<number>()
  for (const alliance of group.alliances) {
    const unionId = textValue(alliance.unionId)
    const finalRank = normalizeRankForSettlement(alliance.finalRank)
    if (!unionId || unionIds.has(unionId) || finalRank == null || ranks.has(finalRank)) return false
    unionIds.add(unionId)
    ranks.add(finalRank)
  }
  return ranks.size === 12 && [...ranks].every((rank) => rank >= 1 && rank <= 12)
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
  const currentPeriod = monthCaptures.filter((capture) => capture.weekIndex === selectedWeek)
  const latestByZoneHalf = new Map<string, JiuyouCapture>()
  for (const capture of currentPeriod) {
    const key = `${capture.zone}:${capture.half}`
    const existing = latestByZoneHalf.get(key)
    if (!existing || `${capture.createdAt}`.localeCompare(`${existing.createdAt}`) > 0
      || (`${capture.createdAt}` === `${existing.createdAt}` && capture.id > existing.id)) {
      latestByZoneHalf.set(key, capture)
    }
  }

  const selectedZone = finiteInteger(filter.zone)
  const selectedHalf = isJiuyouHalf(filter.half) ? filter.half : undefined
  const selectedGroup = textValue(filter.group)
  const rows: JiuyouPublicRow[] = [...latestByZoneHalf.values()]
    .filter((capture) => selectedZone == null || capture.zone === selectedZone)
    .filter((capture) => !selectedHalf || capture.half === selectedHalf)
    .sort((left, right) => left.zone - right.zone || (left.half === 'upper' ? -1 : 1) - (right.half === 'upper' ? -1 : 1))
    .map((capture) => {
      const groups = capture.groups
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
  const zone = finiteInteger(filter.zone) ?? 1
  const half = isJiuyouHalf(filter.half) ? filter.half : 'upper'
  const monthly = buildJiuyouMonthlyProjection(published, filter.eventMonth, options)
  const view = buildJiuyouPublicView(published, { ...filter, zone, half }, options, monthly.index)
  const row = view.rows[0]
  if (!row) return null
  const source = published
    .filter((capture) => (
      capture.eventMonth === view.eventMonth
      && capture.weekIndex === view.weekIndex
      && capture.zone === zone
      && capture.half === half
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
  const periodsByMonth = new Map<string, Set<number>>()
  for (const capture of published) {
    if (!/^\d{4}-\d{2}$/.test(capture.eventMonth) || capture.weekIndex < 1) continue
    const weeks = periodsByMonth.get(capture.eventMonth) || new Set<number>()
    weeks.add(capture.weekIndex)
    periodsByMonth.set(capture.eventMonth, weeks)
  }
  const periods = [...periodsByMonth.entries()]
    .sort(([left], [right]) => right.localeCompare(left))
    .map(([eventMonth, weeks]) => ({
      eventMonth,
      weeks: [...weeks].sort((left, right) => left - right),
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

function capturePeriodKey(capture: JiuyouCapture): string {
  return `${capture.eventMonth}:${capture.weekIndex}:${capture.zone}:${capture.half}`
}

function latestCaptureByPeriod(captures: JiuyouCapture[]): JiuyouCapture[] {
  const latest = new Map<string, JiuyouCapture>()
  for (const capture of captures) {
    const key = capturePeriodKey(capture)
    const existing = latest.get(key)
    if (!existing || `${capture.createdAt}`.localeCompare(`${existing.createdAt}`) > 0
      || (`${capture.createdAt}` === `${existing.createdAt}` && capture.id > existing.id)) {
      latest.set(key, capture)
    }
  }
  return [...latest.values()]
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
  const latestByScope = new Map<string, JiuyouCapture>()
  for (const capture of latestCaptureByPeriod(published.filter((item) => item.eventMonth === selectedMonth))) {
    const scope = `${capture.zone}:${capture.half}`
    const existing = latestByScope.get(scope)
    if (!existing || capture.weekIndex > existing.weekIndex
      || (capture.weekIndex === existing.weekIndex
        && (`${capture.createdAt}`.localeCompare(`${existing.createdAt}`) > 0
          || (`${capture.createdAt}` === `${existing.createdAt}` && capture.id > existing.id)))) {
      latestByScope.set(scope, capture)
    }
  }
  const periodCaptures = [...latestByScope.values()]
    .sort((left, right) => left.zone - right.zone
      || (left.half === 'upper' ? -1 : 1) - (right.half === 'upper' ? -1 : 1))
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
  for (const capture of periodCaptures) {
    const seenInPeriod = new Set<string>()
    const rankedGroups = capture.groups
      .filter((group) => group.tier === 'divine' || group.tier === 'elite')
      .sort((left, right) => textValue(left.groupLabel).localeCompare(textValue(right.groupLabel), 'zh-CN'))
    for (const group of rankedGroups) {
      for (const alliance of group.alliances) {
        const unionId = textValue(alliance.unionId)
        const score = finiteInteger(alliance.score)
        const finalRank = normalizeRankForSettlement(alliance.finalRank)
        const periodKey = `${group.tier}:${unionId}`
        if (!unionId || score == null || score < 0 || seenInPeriod.has(periodKey)) continue
        seenInPeriod.add(periodKey)
        const key = `${capture.zone}:${capture.half}:${group.tier}:${unionId}`
        const existing = aggregates.get(key)
        if (!existing) {
          aggregates.set(key, {
            zone: capture.zone,
            half: capture.half,
            tier: group.tier,
            unionId,
            name: textValue(alliance.name),
            leaderName: textValue(alliance.leaderName),
            power: normalizeDecimalString(alliance.power),
            monthlyPoints: score,
            ...(finalRank == null ? {} : { latestFinalRank: finalRank }),
            latestWeekIndex: capture.weekIndex,
            latestResultWeekIndex: capture.resultWeekIndex,
          })
        } else if (capture.weekIndex >= existing.latestWeekIndex) {
          existing.monthlyPoints = score
          existing.latestFinalRank = finalRank ?? undefined
          existing.latestWeekIndex = capture.weekIndex
          existing.latestResultWeekIndex = capture.resultWeekIndex
          existing.name = textValue(alliance.name)
          existing.leaderName = textValue(alliance.leaderName)
          existing.power = normalizeDecimalString(alliance.power)
        }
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
    || (left.half === 'upper' ? -1 : 1) - (right.half === 'upper' ? -1 : 1)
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
    const current = usageByAccountId.get(accountId) || { count: 0, lastCaptureAt: null }
    current.count += 1
    const createdAt = textValue(capture.createdAt)
    if (createdAt && (!current.lastCaptureAt || createdAt > current.lastCaptureAt)) current.lastCaptureAt = createdAt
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
  if (!Number.isInteger(input.zone) || input.zone < 1 || input.zone > 99) {
    throw new Error('战区编号必须为 1-99 的整数')
  }
  if (input.half !== 'upper' && input.half !== 'lower') {
    throw new Error('半区必须为上半区或下半区')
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
