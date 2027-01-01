import { extraAttributeMap } from './attributeCatalog.ts'
import { sanitizeLoginDiagnostics } from './loginDiagnostics.js'
import type {
  CrossCoverage,
  CrossCoverageRow,
  CurrentRegionDefinition,
  LocalCrossAllianceMember,
  LocalCrossAllianceRankingRow,
  LocalGuildData,
  LocalMemberAttrsOutput,
  LocalRawMember,
  LocalUnionMembersOutput,
  RegionRow,
  SafeCrossAccount,
  StoredCrossAccount,
  LocalCrossTopOutput,
  LocalCrossTopUnion,
  LocalCrossSnapshot,
  CrossCoverageUnionSummary,
} from './types.ts'
import {
  normalizeManualGuildRating,
  projectGuildRatings,
  type ManualGuildRating,
} from '../../server/guildManualRatings.ts'
import {
  createCurrentRegionOwnershipResolver,
  explicitOwnershipUnionIds,
  ownershipHomeServerId,
  resolveCurrentRegionOwnership,
  sourceBelongsToCurrentRegion,
  type CurrentRegionOwnershipDefinition,
  type CurrentRegionOwnershipResolver,
} from './currentRegionOwnership.ts'

function toNumber(value: unknown, fallback = 0): number {
  if (value == null || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function toNullableNumber(value: unknown): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function toStringValue(value: unknown, fallback = ''): string {
  if (value == null) return fallback
  return String(value)
}

function normalizeDate(value: string | undefined): string {
  if (!value) return new Date().toISOString()
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(value)) {
    return `${value.replace(' ', 'T')}+08:00`
  }
  return value
}

function attrNumber(raw: Record<string, string | number | null | undefined> | undefined, key: string) {
  return toNumber(raw?.[key])
}

function attrRaw(raw: Record<string, string | number | null | undefined> | undefined, key: string) {
  const value = raw?.[key]
  return value == null || value === '' ? null : value
}

function memberPower(member: LocalRawMember): string {
  return toStringValue(member.fight_raw ?? member.fightValue ?? member.fight_value, '0')
}

function comparePowerDesc(a: LocalRawMember, b: LocalRawMember): number {
  try {
    const pa = BigInt(memberPower(a))
    const pb = BigInt(memberPower(b))
    if (pa === pb) return 0
    return pa > pb ? -1 : 1
  } catch {
    return memberPower(b).localeCompare(memberPower(a))
  }
}

const POWER_UNIT_SCALES: Record<string, bigint> = {
  '': 1n,
  '万': 10_000n,
  '亿': 100_000_000n,
  '万亿': 1_000_000_000_000n,
  '兆': 1_000_000_000_000n,
  '京': 10_000_000_000_000_000n,
}

function comparablePowerText(value: string): bigint | null {
  const text = value.replace(/,/g, '').trim()
  const match = text.match(/^(-?)(\d+(?:\.\d+)?)(京|万亿|兆|亿|万)?$/)
  if (!match) return null
  const [, sign, numeric, unit = ''] = match
  const [wholeText, fractionText = ''] = numeric.split('.')
  const precision = 6
  const fraction = BigInt((fractionText + '0'.repeat(precision)).slice(0, precision))
  const scaled = (BigInt(wholeText) * 10n ** BigInt(precision) + fraction)
    * (POWER_UNIT_SCALES[unit] ?? 1n)
  return sign === '-' ? -scaled : scaled
}

function comparePowerTextDesc(a: string, b: string): number {
  const pa = comparablePowerText(a)
  const pb = comparablePowerText(b)
  if (pa != null && pb != null) {
    if (pa === pb) return 0
    return pa > pb ? -1 : 1
  }
  if (pa != null) return -1
  if (pb != null) return 1
  return String(b).localeCompare(String(a))
}

function sumPower(members: LocalRawMember[]): string {
  let total = 0n
  for (const member of members) {
    try {
      total += BigInt(memberPower(member))
    } catch {
      // 忽略异常战力文本。
    }
  }
  return total.toString()
}

function localMemberId(member: LocalRawMember): number {
  return toNumber(member.playerId || member.idx_in_response)
}

function countRate(members: Array<{ rate: number | string | null }>, rate: number): number {
  return members.filter((m) => Number(m.rate ?? 0) === rate).length
}

interface GameGradeLimits {
  supreme: number
  peak: number
  elite: number
  carefree: number
}

function gameGradeLimits(union: LocalCrossTopUnion): GameGradeLimits | null {
  const limits = new Map<number, number>()
  for (const grade of union.gradeList || []) {
    const rate = toNumber(grade.rate, 0)
    const limit = toNullableNumber(grade.limit)
    if (rate < 1 || rate > 4 || limit == null || limit < 0) continue
    limits.set(rate, limit)
  }
  if (![1, 2, 3, 4].every((rate) => limits.has(rate))) return null
  return {
    supreme: limits.get(4) as number,
    peak: limits.get(3) as number,
    elite: limits.get(2) as number,
    carefree: limits.get(1) as number,
  }
}

export function buildLocalGuildData(
  unionOutput: LocalUnionMembersOutput,
  attrsOutput: LocalMemberAttrsOutput,
  options: {
    guildName?: string
    regionName?: string
    guildId?: number
  } = {},
): LocalGuildData {
  const attrByPlayer = new Map<number, NonNullable<LocalMemberAttrsOutput['results']>[number]>()
  for (const result of attrsOutput.results || []) {
    const id = localMemberId(result.member || {})
    if (id) attrByPlayer.set(id, result)
  }

  const rawMembers = [...(unionOutput.members || [])].sort(comparePowerDesc)
  const members = rawMembers.map((member, index) => {
    const id = localMemberId(member)
    const result = attrByPlayer.get(id)
    const raw = result?.selectedRaw
    return {
      id,
      role_name: toStringValue(member.name, `成员${index + 1}`),
      role_level: toNumber(member.realmsId),
      rate: member.rate ?? null,
      damage_buff: attrNumber(raw, '增伤'),
      damage_reduction: attrNumber(raw, '减伤'),
      strong_heal: attrNumber(raw, '强疗'),
      weak_heal: attrNumber(raw, '弱疗'),
      strong_spirit: attrNumber(raw, '强灵'),
      weak_spirit: attrNumber(raw, '弱灵'),
      parry: attrRaw(raw, '格挡'),
      reduce_parry: attrRaw(raw, '抗格挡'),
      breaking_armor: attrRaw(raw, '破甲'),
      reduce_breaking_armor: attrRaw(raw, '抗破甲'),
      extra_attributes: extraAttributeMap(raw),
      universe_level: toNullableNumber(result?.universe_level),
      universe_puzzle_level: toNullableNumber(result?.universe_puzzle_level),
      divine_spinal_level: toNullableNumber(result?.divine_spinal_level),
      latest_power: memberPower(member),
    }
  })

  const latestAt = normalizeDate(attrsOutput.createdAt || unionOutput.createdAt)
  const totalPower = sumPower(rawMembers)
  const gradeS = countRate(members, 4)
  const gradeA = countRate(members, 3)
  const gradeB = countRate(members, 2)
  const gradeC = countRate(members, 1)
  const topMembers = rawMembers.slice(0, 3)
  const serverId = toNullableNumber(unionOutput.serverId)

  return {
    guild: {
      id: options.guildId ?? toNumber(unionOutput.unionId),
      name: options.guildName || '本地采集妖盟',
      total_power: totalPower,
      union_id: toStringValue(unionOutput.unionId),
      region_id: 0,
      region_name: options.regionName || (serverId ? `server ${serverId}` : '本地采集'),
      parent_alliance: '',
      parent_color: '',
      flagship: false,
      last_update_at: latestAt,
      grade_s_num: gradeS,
      grade_s_max: gradeS,
      grade_a_num: gradeA,
      grade_a_max: gradeA,
      grade_b_num: gradeB,
      grade_b_max: gradeB,
      grade_c_num: gradeC,
      grade_c_max: gradeC,
      leaders: topMembers.map((m, i) => ({
        player_name: toStringValue(m.name, `成员${i + 1}`),
        power: memberPower(m),
        player_rank: i + 1,
      })),
      has_rating: members.some((m) => normalizeManualGuildRating(m.rate) != null),
      grades: {
        S: { current: gradeS, max: gradeS },
        A: { current: gradeA, max: gradeA },
        B: { current: gradeB, max: gradeB },
        C: { current: gradeC, max: gradeC },
      },
      is_own_alliance: true,
    },
    members,
    departed: [],
    changes: { days: 0, joined: 0, left: 0 },
    history: [
      {
        total_power: totalPower,
        member_count: members.length,
        recorded_at: latestAt,
      },
    ],
    supreme: {
      insufficient: true,
      s_count: gradeS,
      a_count: gradeA,
      total: members.length,
      rank_s1_power: '',
      rank_end_power: '',
      prediction: '',
    },
    meta: {
      source: 'local-outputs',
      createdAt: latestAt,
      unionCreatedAt: unionOutput.createdAt,
      attrsCreatedAt: attrsOutput.createdAt,
      unionId: toStringValue(unionOutput.unionId),
      serverId,
      slogan: unionOutput.slogan,
    },
  }
}

function unionPower(row: LocalCrossTopUnion): string {
  return toStringValue(row.union_fight_raw ?? row.union_fight_value ?? row.union_fight_text, '0')
}

function snapshotRegionName(snapshot: LocalCrossSnapshot): string {
  return snapshot.region?.display_name || snapshot.region?.name || `跨服#${snapshot.regionId ?? 0}`
}

export function buildLocalCrossAllianceRankings(
  snapshots: LocalCrossSnapshot[],
): LocalCrossAllianceRankingRow[] {
  const rows: LocalCrossAllianceRankingRow[] = []
  for (const snapshot of snapshots) {
    const regionId = snapshot.regionId ?? 0
    for (const [index, union] of (snapshot.output.topUnions || []).entries()) {
      const unionId = toStringValue(union.unionId)
      const serverId = toNullableNumber(union.serverId)
      rows.push({
        id: toNumber(union.unionId, regionId * 100 + index + 1),
        unionId,
        name: toStringValue(union.union_name, `妖盟 ${unionId || index + 1}`),
        regionId,
        regionName: snapshotRegionName(snapshot),
        serverId,
        serverText: toStringValue(union.server_text, serverId ? `server ${serverId}` : ''),
        rank: toNullableNumber(union.union_rank),
        totalPower: unionPower(union),
        memberCount: toNumber(union.amount),
        leaderName: toStringValue(union.leaderName),
        createdAt: normalizeDate(union.queried_at || snapshot.output.createdAt),
      })
    }
  }
  return rows.sort((a, b) => comparePowerTextDesc(a.totalPower, b.totalPower))
}

export function buildLocalCrossAllianceMembers(
  output: LocalCrossTopOutput,
  unionId: number | string,
): LocalCrossAllianceMember[] {
  const targetId = toStringValue(unionId)
  const bundle = (output.unions || []).find((row) => toStringValue(row.union?.unionId) === targetId)
  const members = (bundle?.memberResults || []).map((result, index) => {
    const member = result.member || {}
    const serverId = toNullableNumber(member.serverId)
    return {
      id: localMemberId(member) || index + 1,
      name: toStringValue(member.name, `成员${index + 1}`),
      serverId,
      serverText: toStringValue(member.server_text, serverId ? `server ${serverId}` : ''),
      roleLevel: toNumber(member.realmsId),
      position: member.position ?? null,
      rate: member.rate ?? null,
      power: memberPower(member),
      damageBuff: attrNumber(result.selectedRaw, '增伤'),
      damageReduction: attrNumber(result.selectedRaw, '减伤'),
      strongHeal: attrNumber(result.selectedRaw, '强疗'),
      weakHeal: attrNumber(result.selectedRaw, '弱疗'),
      strongSpirit: attrNumber(result.selectedRaw, '强灵'),
      weakSpirit: attrNumber(result.selectedRaw, '弱灵'),
      parry: attrRaw(result.selectedRaw, '格挡'),
      reduceParry: attrRaw(result.selectedRaw, '抗格挡'),
      breakingArmor: attrRaw(result.selectedRaw, '破甲'),
      reduceBreakingArmor: attrRaw(result.selectedRaw, '抗破甲'),
      extraAttributes: extraAttributeMap(result.selectedRaw),
      universeLevel: toNullableNumber(result.universe_level),
      universePuzzleLevel: toNullableNumber(result.universe_puzzle_level),
      divineSpinalLevel: toNullableNumber(result.divine_spinal_level),
    }
  })
  return members.sort((a, b) => comparePowerTextDesc(a.power, b.power))
}

function sumMemberRowsPower(members: Array<{ latest_power: string }>): string {
  let total = 0n
  for (const member of members) {
    try {
      total += BigInt(member.latest_power || '0')
    } catch {
      // 忽略异常战力文本。
    }
  }
  return total.toString()
}

export function buildLocalCrossGuildData(
  snapshot: LocalCrossSnapshot,
  unionId: number | string,
  options: {
    ratingProjection?: {
      gameRatingAvailable: boolean
      manualRatings: Map<string, ManualGuildRating>
    }
  } = {},
): LocalGuildData | null {
  const targetId = toStringValue(unionId)
  const bundle = (snapshot.output.unions || []).find((row) => toStringValue(row.union?.unionId) === targetId)
  const union = (snapshot.output.topUnions || []).find((row) => toStringValue(row.unionId) === targetId)
    || bundle?.union
  if (!union) return null

  const memberRows = buildLocalCrossAllianceMembers(snapshot.output, targetId)
  const members = memberRows.map((member) => ({
    id: member.id,
    server_id: member.serverId,
    role_name: member.name,
    role_level: member.roleLevel,
    rate: member.rate,
    damage_buff: member.damageBuff,
    damage_reduction: member.damageReduction,
    strong_heal: member.strongHeal,
    weak_heal: member.weakHeal,
    strong_spirit: member.strongSpirit,
    weak_spirit: member.weakSpirit,
    parry: member.parry,
    reduce_parry: member.reduceParry,
    breaking_armor: member.breakingArmor,
    reduce_breaking_armor: member.reduceBreakingArmor,
    extra_attributes: member.extraAttributes,
    universe_level: member.universeLevel,
    universe_puzzle_level: member.universePuzzleLevel,
    divine_spinal_level: member.divineSpinalLevel,
    latest_power: member.power,
  }))
  const latestAt = normalizeDate(union.queried_at || snapshot.output.createdAt)
  const unionPowerText = unionPower(union)
  const totalPower = unionPowerText !== '0' || !members.length ? unionPowerText : sumMemberRowsPower(members)
  const ratingProjection = options.ratingProjection
    ? projectGuildRatings({
      members: members.map((member) => ({ playerId: String(member.id), gameRate: member.rate })),
      manualRatings: options.ratingProjection.manualRatings,
      gameRatingAvailable: options.ratingProjection.gameRatingAvailable,
    })
    : null
  const displayMembers = ratingProjection
    ? members.map((member) => ({
      ...member,
      rate: ratingProjection.ratings.get(String(member.id)) ?? null,
    }))
    : members
  const gradeS = ratingProjection ? ratingProjection.counts.supreme : countRate(members, 4)
  const gradeA = ratingProjection ? ratingProjection.counts.peak : countRate(members, 3)
  const gradeB = ratingProjection ? ratingProjection.counts.elite : countRate(members, 2)
  const gradeC = ratingProjection ? ratingProjection.counts.carefree : countRate(members, 1)
  const collectedGradeLimits = gameGradeLimits(union)
  const usesGameRatings = options.ratingProjection?.gameRatingAvailable ?? true
  const ratingHasQuota = usesGameRatings && collectedGradeLimits != null
  const gradeSMax = collectedGradeLimits?.supreme ?? 0
  const gradeAMax = collectedGradeLimits?.peak ?? 0
  const gradeBMax = collectedGradeLimits?.elite ?? 0
  const gradeCMax = collectedGradeLimits?.carefree ?? 0
  const serverId = toNullableNumber(union.serverId)
  const regionId = snapshot.regionId ?? 0

  return {
    guild: {
      id: toNumber(union.unionId),
      name: toStringValue(union.union_name, `妖盟 ${targetId}`),
      total_power: totalPower,
      union_id: targetId,
      region_id: regionId,
      region_name: snapshotRegionName(snapshot),
      parent_alliance: '',
      parent_color: '',
      flagship: false,
      last_update_at: latestAt,
      grade_s_num: gradeS,
      grade_s_max: gradeSMax,
      grade_a_num: gradeA,
      grade_a_max: gradeAMax,
      grade_b_num: gradeB,
      grade_b_max: gradeBMax,
      grade_c_num: gradeC,
      grade_c_max: gradeCMax,
      leaders: displayMembers.slice(0, 3).map((member, index) => ({
        player_name: member.role_name,
        power: member.latest_power,
        player_rank: index + 1,
      })),
      has_rating: displayMembers.some((member) => normalizeManualGuildRating(member.rate) != null),
      rating_has_quota: ratingHasQuota,
      grades: {
        S: { current: gradeS, max: gradeSMax },
        A: { current: gradeA, max: gradeAMax },
        B: { current: gradeB, max: gradeBMax },
        C: { current: gradeC, max: gradeCMax },
      },
      is_own_alliance: false,
    },
    members: displayMembers,
    departed: [],
    changes: { days: 0, joined: 0, left: 0 },
    history: [
      {
        total_power: totalPower,
        member_count: members.length || toNumber(union.amount),
        recorded_at: latestAt,
      },
    ],
    supreme: {
      insufficient: true,
      s_count: gradeS,
      a_count: gradeA,
      total: members.length,
      rank_s1_power: '',
      rank_end_power: '',
      prediction: '',
    },
    meta: {
      source: 'local-outputs',
      createdAt: latestAt,
      unionCreatedAt: snapshot.output.createdAt,
      attrsCreatedAt: snapshot.output.createdAt,
      unionId: targetId,
      serverId,
      slogan: toStringValue(union.leaderName),
    },
  }
}

type CoverageRegion = RegionRow | CurrentRegionDefinition

function sourceRegionIds(region: CoverageRegion): number[] {
  return 'sourceRegionIds' in region ? region.sourceRegionIds : [region.id]
}

function coverageRegionName(region: CoverageRegion): string {
  return 'displayName' in region
    ? region.displayName || region.name
    : region.display_name || region.name
}

function coverageRegionSortOrder(region: CoverageRegion): number {
  return 'sortOrder' in region ? region.sortOrder : region.sort_order ?? region.id
}

function serverRange(region: CoverageRegion): { bid: number | null; eid: number | null } {
  const bid = toNullableNumber(region.bid ?? ('min_sid' in region ? region.min_sid : undefined))
  const eid = toNullableNumber(region.eid ?? ('max_sid' in region ? region.max_sid : undefined))
  return { bid, eid }
}

function countCoveredServers(bid: number | null, eid: number | null, captured: Set<number>): number {
  if (bid == null || eid == null || eid < bid) return 0
  let count = 0
  for (let sid = bid; sid <= eid; sid += 1) {
    if (captured.has(sid)) count += 1
  }
  return count
}

function configuredTopNForRegion(accounts: StoredCrossAccount[], regionIds: Set<number>): number {
  const configured = accounts
    .filter((account) => account.regionId != null && regionIds.has(account.regionId))
    .map((account) => toNumber(account.topN, 0))
    .filter((value) => value > 0)
  return configured.length ? Math.max(...configured) : 3
}

function configuredTopNForAccounts(accounts: StoredCrossAccount[]): number {
  const configured = accounts
    .map((account) => toNumber(account.topN, 0))
    .filter((value) => value > 0)
  return configured.length ? Math.max(...configured) : 3
}

function explicitRegionUnionIds(region: CoverageRegion): Set<string> {
  if (!('unionIds' in region)) return new Set()
  return new Set((region.unionIds || [])
    .map((unionId) => toStringValue(unionId).trim())
    .filter(Boolean))
}

function homeServerIdFromIdentity(value: unknown): number | null {
  return ownershipHomeServerId(value)
}

function serverInRange(serverId: number | null, bid: number | null, eid: number | null): boolean {
  return serverId != null && bid != null && eid != null && serverId >= bid && serverId <= eid
}

function ownershipRegion(
  region: CoverageRegion,
  bid: number | null,
  eid: number | null,
): CurrentRegionOwnershipDefinition {
  return {
    id: region.id,
    sourceRegionIds: sourceRegionIds(region),
    unionIds: 'unionIds' in region ? region.unionIds : undefined,
    bid,
    eid,
  }
}

function summaryBelongsToRegion(
  summary: CrossCoverageUnionSummary,
  region: CurrentRegionOwnershipDefinition,
  ownershipRegions: readonly CurrentRegionOwnershipDefinition[],
  sourceRegionId: number | null,
  resolveOwnership?: CurrentRegionOwnershipResolver<CurrentRegionOwnershipDefinition>,
): boolean {
  const resolved = resolveOwnership
    ? resolveOwnership(sourceRegionId, {
        unionId: summary.unionId,
        serverId: summary.serverId,
      })
    : resolveCurrentRegionOwnership(ownershipRegions, sourceRegionId, {
        unionId: summary.unionId,
        serverId: summary.serverId,
      })
  return resolved?.id === region.id
}

function unionBelongsToRegion(
  union: Pick<LocalCrossTopUnion, 'unionId' | 'serverId'>,
  region: CurrentRegionOwnershipDefinition,
  ownershipRegions: readonly CurrentRegionOwnershipDefinition[],
  sourceRegionId: number,
  resolveOwnership?: CurrentRegionOwnershipResolver<CurrentRegionOwnershipDefinition>,
): boolean {
  const resolved = resolveOwnership
    ? resolveOwnership(sourceRegionId, union)
    : resolveCurrentRegionOwnership(ownershipRegions, sourceRegionId, union)
  return resolved?.id === region.id
}

/**
 * A snapshot can be collected through a neighboring physical source id even
 * though its unions belong to another current definition.  Project such an
 * alias snapshot per union before coverage aggregates it; retaining the
 * complete raw snapshot would leak the neighboring source's other unions.
 */
function projectPhysicalAliasSnapshot(
  snapshot: LocalCrossSnapshot,
  region: CurrentRegionOwnershipDefinition,
  ownershipRegions: readonly CurrentRegionOwnershipDefinition[],
  sourceIds: ReadonlySet<number>,
  resolveOwnership?: CurrentRegionOwnershipResolver<CurrentRegionOwnershipDefinition>,
): LocalCrossSnapshot | null {
  const sourceRegionId = snapshot.regionId
  if (sourceRegionId == null || sourceIds.has(sourceRegionId)) return snapshot

  const topUnions = (snapshot.output.topUnions || []).filter((union) => (
    unionBelongsToRegion(union, region, ownershipRegions, sourceRegionId, resolveOwnership)
  ))
  const unions = (snapshot.output.unions || []).filter((detail) => (
    detail.union != null
    && unionBelongsToRegion(detail.union, region, ownershipRegions, sourceRegionId, resolveOwnership)
  ))
  if (!topUnions.length && !unions.length) return null

  return {
    ...snapshot,
    output: {
      ...snapshot.output,
      topUnions,
      unions,
      unionCount: topUnions.length,
      memberCount: topUnions.length
        ? topUnions.reduce((sum, union) => sum + toNumber(union.amount), 0)
        : snapshot.output.memberCount,
    },
  }
}

function accountServerRange(account: StoredCrossAccount): { start: number; end: number } | null {
  const explicitStart = toNullableNumber(account.serverStart)
  const explicitEnd = toNullableNumber(account.serverEnd)
  if (explicitStart != null && explicitEnd != null && explicitEnd >= explicitStart) {
    return { start: explicitStart, end: explicitEnd }
  }
  const values = String(account.serverRange || '').match(/\d+/g)?.map(Number) || []
  if (values.length >= 2 && Number.isSafeInteger(values[0]) && Number.isSafeInteger(values[1]) && values[1] >= values[0]) {
    return { start: values[0], end: values[1] }
  }
  return null
}

function accountBelongsToRegion(
  account: StoredCrossAccount,
  region: CoverageRegion,
  sourceIds: Set<number>,
  ownershipRegions: readonly CurrentRegionOwnershipDefinition[],
  resolveOwnership?: CurrentRegionOwnershipResolver<CurrentRegionOwnershipDefinition>,
): boolean {
  if (account.regionId == null) return false
  const sourceKnown = sourceIds.has(account.regionId)

  const accountRegion = ownershipRegions.find((candidate) => candidate.id === region.id)
  if (!accountRegion) return false
  const accountRange = accountServerRange(account)
  if (accountRange) {
    const sourceCandidates = ownershipRegions.filter((candidate) => (
      !sourceKnown || sourceBelongsToCurrentRegion(candidate, account.regionId as number)
    ))
    const overlapping = sourceCandidates.filter((candidate) => {
      const candidateBid = toNullableNumber(candidate.bid)
      const candidateEid = toNullableNumber(candidate.eid)
      return candidateBid != null
        && candidateEid != null
        && accountRange.start <= candidateEid
        && accountRange.end >= candidateBid
    })
    if (overlapping.length === 1) return overlapping[0].id === region.id
    const containing = overlapping.filter((candidate) => {
      const candidateBid = toNullableNumber(candidate.bid)
      const candidateEid = toNullableNumber(candidate.eid)
      return candidateBid != null
        && candidateEid != null
        && candidateBid <= accountRange.start
        && candidateEid >= accountRange.end
    })
    if (containing.length === 1) return containing[0].id === region.id
    return false
  }

  const homeServerId = homeServerIdFromIdentity(account.playerId)
    ?? toNullableNumber(account.serverId)
  if (homeServerId != null) {
    const resolved = resolveOwnership
      ? resolveOwnership(account.regionId, { serverId: homeServerId })
      : resolveCurrentRegionOwnership(ownershipRegions, account.regionId, {
          serverId: homeServerId,
        })
    return resolved?.id === region.id
  }

  // An explicit union-scoped current region has no safe account assignment
  // without a home/range identity.  Legacy single-source rows retain their
  // historical source association through the resolver's sole-owner fallback.
  if (!sourceKnown || explicitOwnershipUnionIds(accountRegion).size) return false
  const resolved = resolveOwnership
    ? resolveOwnership(account.regionId, {})
    : resolveCurrentRegionOwnership(ownershipRegions, account.regionId, {})
  return resolved?.id === region.id
}

interface CoverageUnionObservation {
  summary: CrossCoverageUnionSummary
  queriedAt?: string
}

const unionObservationsCache = new WeakMap<LocalCrossTopOutput, CoverageUnionObservation[]>()
const unionSummariesCache = new WeakMap<LocalCrossTopOutput, CrossCoverageUnionSummary[]>()

function buildUnionObservations(output: LocalCrossTopOutput | undefined): CoverageUnionObservation[] {
  if (!output) return []
  const cached = unionObservationsCache.get(output)
  if (cached) return cached
  const observations = (output.topUnions || []).map((union, index) => {
    const serverId = toNullableNumber(union.serverId)
    const power = unionPower(union)
    return {
      summary: {
        rank: toNullableNumber(union.union_rank) ?? index + 1,
        unionId: toStringValue(union.unionId),
        name: toStringValue(union.union_name, `妖盟 ${index + 1}`),
        serverId,
        serverText: toStringValue(union.server_text, serverId ? `server ${serverId}` : ''),
        totalPower: power,
        totalPowerText: toStringValue(union.union_fight_text, power),
        memberCount: toNumber(union.amount),
        leaderName: toStringValue(union.leaderName),
      },
      queriedAt: toStringValue(union.queried_at).trim() || undefined,
    }
  })
  unionObservationsCache.set(output, observations)
  return observations
}

function buildUnionSummaries(output: LocalCrossTopOutput | undefined): CrossCoverageUnionSummary[] {
  if (!output) return []
  const cached = unionSummariesCache.get(output)
  if (cached) return cached
  const summaries = buildUnionObservations(output).map((observation) => observation.summary)
  unionSummariesCache.set(output, summaries)
  return summaries
}

function normalizeOptionalDate(value: unknown): string | undefined {
  const text = toStringValue(value).trim()
  return text ? normalizeDate(text) : undefined
}

function latestAtForScopedSnapshot(
  snapshot: LocalCrossSnapshot,
  region: CurrentRegionOwnershipDefinition,
  ownershipRegions: readonly CurrentRegionOwnershipDefinition[],
  resolveOwnership?: CurrentRegionOwnershipResolver<CurrentRegionOwnershipDefinition>,
): string | undefined {
  const observations = buildUnionObservations(snapshot.output)
    .filter((observation) => summaryBelongsToRegion(
      observation.summary,
      region,
      ownershipRegions,
      snapshot.regionId ?? null,
      resolveOwnership,
    ))
  if (!observations.length) return undefined
  const snapshotDate = normalizeOptionalDate(snapshot.output.createdAt)
  return observations
    .map((observation) => normalizeOptionalDate(observation.queriedAt) || snapshotDate)
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1)
}

export function buildCrossCoverage(
  regions: CoverageRegion[],
  crossTopInput: LocalCrossTopOutput | LocalCrossSnapshot[] | null | undefined,
  accounts: StoredCrossAccount[] = [],
): CrossCoverage {
  const snapshots = normalizeCrossSnapshots(crossTopInput)
  const ownershipRegions = regions.map((region) => {
    const { bid, eid } = serverRange(region)
    return ownershipRegion(region, bid, eid)
  })
  const resolveOwnership = createCurrentRegionOwnershipResolver(ownershipRegions)
  const projectedSnapshots = new WeakMap<LocalCrossSnapshot, Map<number, LocalCrossSnapshot | null>>()
  const projectForRegion = (
    snapshot: LocalCrossSnapshot,
    region: CurrentRegionOwnershipDefinition,
    sourceIds: ReadonlySet<number>,
  ) => {
    let byRegion = projectedSnapshots.get(snapshot)
    if (!byRegion) {
      byRegion = new Map()
      projectedSnapshots.set(snapshot, byRegion)
    }
    if (!byRegion.has(region.id)) {
      byRegion.set(region.id, projectPhysicalAliasSnapshot(
        snapshot, region, ownershipRegions, sourceIds, resolveOwnership,
      ))
    }
    return byRegion.get(region.id) ?? null
  }
  const capturedServers = snapshots.flatMap((snapshot) => snapshot.output.crossServers || [])
    .map((sid: number | string) => toNumber(sid))
    .filter((sid): sid is number => sid > 0)
  const captured = new Set(capturedServers)
  const rows: CrossCoverageRow[] = regions
    .map((region) => {
      const sourceIds = new Set(sourceRegionIds(region))
      const { bid, eid } = serverRange(region)
      const currentOwnershipRegion = ownershipRegion(region, bid, eid)
      const regionUnionIds = explicitRegionUnionIds(region)
      const unionScoped = regionUnionIds.size > 0
      const totalServerCount = bid != null && eid != null && eid >= bid
        ? eid - bid + 1
        : toNumber(region.size, 0)
      const scopedSummariesCache = new WeakMap<LocalCrossSnapshot, CrossCoverageUnionSummary[]>()
      const scopedSummaries = (snapshot: LocalCrossSnapshot) => {
        let cached = scopedSummariesCache.get(snapshot)
        if (!cached) {
          cached = buildUnionSummaries(snapshot.output)
            .filter((summary) => summaryBelongsToRegion(
              summary,
              currentOwnershipRegion,
              ownershipRegions,
              snapshot.regionId ?? null,
              resolveOwnership,
            ))
          scopedSummariesCache.set(snapshot, cached)
        }
        return cached
      }
      const capturedInRangeCache = new WeakMap<LocalCrossSnapshot, boolean>()
      const capturedInRange = (snapshot: LocalCrossSnapshot) => {
        let cached = capturedInRangeCache.get(snapshot)
        if (cached === undefined) {
          cached = (snapshot.output.crossServers || [])
            .map((sid) => toNullableNumber(sid))
            .some((sid) => serverInRange(sid, bid, eid))
          capturedInRangeCache.set(snapshot, cached)
        }
        return cached
      }
      const latestAtCache = new WeakMap<LocalCrossSnapshot, string | undefined>()
      const scopedLatestAt = (snapshot: LocalCrossSnapshot) => {
        if (!latestAtCache.has(snapshot)) {
          latestAtCache.set(snapshot, latestAtForScopedSnapshot(
            snapshot,
            currentOwnershipRegion,
            ownershipRegions,
            resolveOwnership,
          ))
        }
        return latestAtCache.get(snapshot)
      }
      const matchingSnapshots = snapshots.filter((snapshot) => (
        snapshot.regionId != null
        && (sourceIds.has(snapshot.regionId)
          || projectForRegion(snapshot, currentOwnershipRegion, sourceIds) != null)
      ))
      const fallbackSnapshot = matchingSnapshots.length === 0
        && snapshots.length === 1
        && snapshots[0].regionId == null
        ? snapshots[0]
        : undefined
      const candidateSnapshots = fallbackSnapshot
        ? [fallbackSnapshot]
        : matchingSnapshots.map((snapshot) => (
            projectForRegion(snapshot, currentOwnershipRegion, sourceIds) || snapshot
          ))
      const regionSnapshots = unionScoped
        ? candidateSnapshots.filter((snapshot) => (
            scopedSummaries(snapshot).length > 0 || capturedInRange(snapshot)
          ))
        : candidateSnapshots
      const regionAccounts = accounts.filter((account) => (
        accountBelongsToRegion(account, region, sourceIds, ownershipRegions, resolveOwnership)
      ))
      const hasCurrentDefinition = 'sourceRegionIds' in region
      const hasDeclaredBand = hasCurrentDefinition
        ? Boolean(region.bandLabel)
        : Boolean(region.band_label)
      const fullPoolRegion = Boolean(
        regionSnapshots.length
        && region.size != null
        && hasDeclaredBand
        && (!unionScoped || regionSnapshots.some((snapshot) => scopedSummaries(snapshot).length > 0))
      )
      const rawCoveredServerCount = fullPoolRegion
        ? toNumber(region.size, regionSnapshots[0]?.output.crossServers?.length || 0)
        : countCoveredServers(bid, eid, captured)
      const status: CrossCoverageRow['status'] =
        regionAccounts.length > 0
        || fullPoolRegion
        || (totalServerCount > 0 && rawCoveredServerCount === totalServerCount)
          ? 'covered'
          : 'missing'
      const coveredServerCount = status === 'covered' && totalServerCount > 0
        ? totalServerCount
        : rawCoveredServerCount
      const latestAt = unionScoped
        ? regionSnapshots
          .map((snapshot) => scopedLatestAt(snapshot))
          .filter((value): value is string => Boolean(value))
          .sort()
          .at(-1)
        : regionSnapshots
          .map((snapshot) => normalizeDate(snapshot.output.createdAt))
          .filter(Boolean)
          .sort()
          .at(-1)
      const unionById = new Map<string, CrossCoverageUnionSummary>()
      for (const snapshot of [...regionSnapshots].sort((left, right) => (
        toStringValue(left.output.createdAt).localeCompare(toStringValue(right.output.createdAt))
      ))) {
        for (const [index, summary] of scopedSummaries(snapshot).entries()) {
          unionById.set(summary.unionId || `${snapshot.regionId ?? 'unknown'}:${index}`, summary)
        }
      }
      const unionSummaries = status === 'covered'
        ? [...unionById.values()].sort((left, right) => (
            (left.rank ?? Number.MAX_SAFE_INTEGER) - (right.rank ?? Number.MAX_SAFE_INTEGER)
            || left.unionId.localeCompare(right.unionId)
          ))
        : []
      const summaryMemberCount = unionSummaries.reduce((sum, union) => sum + union.memberCount, 0)
      const memberCount = unionScoped
        ? summaryMemberCount
        : Math.max(
            summaryMemberCount,
            regionSnapshots.reduce((sum, snapshot) => sum + toNumber(snapshot.output.memberCount), 0),
          )
      return {
        id: region.id,
        name: region.name,
        displayName: coverageRegionName(region),
        bid,
        eid,
        sortOrder: coverageRegionSortOrder(region),
        status,
        coveredServerCount,
        totalServerCount,
        latestAt: status === 'covered' ? latestAt : undefined,
        topUnionCount: unionSummaries.length,
        configuredTopN: unionScoped
          ? configuredTopNForAccounts(regionAccounts)
          : configuredTopNForRegion(accounts, sourceIds),
        collectedTopN: status === 'covered' ? unionSummaries.length : 0,
        unionSummaries,
        memberCount: status === 'covered' ? memberCount : 0,
        accountCount: regionAccounts.length,
      }
    })
    .sort((a, b) => a.sortOrder - b.sortOrder)

  return {
    summary: {
      total: rows.length,
      covered: rows.filter((r) => r.status === 'covered').length,
      missing: rows.filter((r) => r.status === 'missing').length,
    },
    rows,
    coveredRegionIds: rows.filter((r) => r.status === 'covered').map((r) => r.id),
    missingRegionIds: rows.filter((r) => r.status === 'missing').map((r) => r.id),
  }
}

function normalizeCrossSnapshots(
  input: LocalCrossTopOutput | LocalCrossSnapshot[] | null | undefined,
): LocalCrossSnapshot[] {
  if (Array.isArray(input)) {
    return input.filter((snapshot) => Boolean(snapshot?.output))
  }
  return input ? [{ output: input }] : []
}

export function sanitizeCrossAccount(
  account: StoredCrossAccount,
  homeMountain?: { sid: number; name: string } | null | number,
): SafeCrossAccount {
  const {
    token, loginMaterialPath, loginDiagnostics, ratingReviewStatus: _legacyReviewStatus,
    loginMethod: rawLoginMethod, ...safe
  } = account
  const projection = typeof homeMountain === 'number' ? undefined : homeMountain
  const loginMethod = rawLoginMethod === 'legacy' || rawLoginMethod === 'ni' ? rawLoginMethod : undefined
  return {
    ...safe,
    ...(loginMethod ? { loginMethod } : {}),
    hasToken: Boolean(token),
    hasLoginMaterial: safe.tokenStatus === 'valid' && Boolean(loginMaterialPath),
    ...(loginDiagnostics ? { loginDiagnostics: sanitizeLoginDiagnostics(loginDiagnostics) } : {}),
    ...(projection === undefined
      ? {}
      : {
          homeMountainSid: projection?.sid ?? null,
          homeMountainName: projection?.name ?? null,
        }),
  }
}
