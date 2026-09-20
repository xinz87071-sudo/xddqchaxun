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

function buildUnionSummaries(output: LocalCrossTopOutput | undefined): CrossCoverageUnionSummary[] {
  return (output?.topUnions || []).map((union, index) => {
    const serverId = toNullableNumber(union.serverId)
    const power = unionPower(union)
    return {
      rank: toNullableNumber(union.union_rank) ?? index + 1,
      unionId: toStringValue(union.unionId),
      name: toStringValue(union.union_name, `妖盟 ${index + 1}`),
      serverId,
      serverText: toStringValue(union.server_text, serverId ? `server ${serverId}` : ''),
      totalPower: power,
      totalPowerText: toStringValue(union.union_fight_text, power),
      memberCount: toNumber(union.amount),
      leaderName: toStringValue(union.leaderName),
    }
  })
}

export function buildCrossCoverage(
  regions: CoverageRegion[],
  crossTopInput: LocalCrossTopOutput | LocalCrossSnapshot[] | null | undefined,
  accounts: StoredCrossAccount[] = [],
): CrossCoverage {
  const snapshots = normalizeCrossSnapshots(crossTopInput)
  const capturedServers = snapshots.flatMap((snapshot) => snapshot.output.crossServers || [])
    .map((sid: number | string) => toNumber(sid))
    .filter((sid): sid is number => sid > 0)
  const captured = new Set(capturedServers)
  const rows: CrossCoverageRow[] = regions
    .map((region) => {
      const sourceIds = new Set(sourceRegionIds(region))
      const { bid, eid } = serverRange(region)
      const totalServerCount = bid != null && eid != null && eid >= bid
        ? eid - bid + 1
        : toNumber(region.size, 0)
      const matchingSnapshots = snapshots.filter((snapshot) => (
        snapshot.regionId != null && sourceIds.has(snapshot.regionId)
      ))
      const fallbackSnapshot = matchingSnapshots.length === 0
        && snapshots.length === 1
        && snapshots[0].regionId == null
        ? snapshots[0]
        : undefined
      const regionSnapshots = fallbackSnapshot ? [fallbackSnapshot] : matchingSnapshots
      const regionAccounts = accounts.filter((account) => (
        account.regionId != null && sourceIds.has(account.regionId)
      ))
      const hasCurrentDefinition = 'sourceRegionIds' in region
      const hasDeclaredBand = hasCurrentDefinition
        ? Boolean(region.bandLabel)
        : Boolean(region.band_label)
      const fullPoolRegion = Boolean(regionSnapshots.length && region.size != null && hasDeclaredBand)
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
      const latestAt = regionSnapshots
        .map((snapshot) => normalizeDate(snapshot.output.createdAt))
        .filter(Boolean)
        .sort()
        .at(-1)
      const unionById = new Map<string, CrossCoverageUnionSummary>()
      for (const snapshot of [...regionSnapshots].sort((left, right) => (
        toStringValue(left.output.createdAt).localeCompare(toStringValue(right.output.createdAt))
      ))) {
        for (const [index, summary] of buildUnionSummaries(snapshot.output).entries()) {
          unionById.set(summary.unionId || `${snapshot.regionId ?? 'unknown'}:${index}`, summary)
        }
      }
      const unionSummaries = status === 'covered'
        ? [...unionById.values()].sort((left, right) => (
            (left.rank ?? Number.MAX_SAFE_INTEGER) - (right.rank ?? Number.MAX_SAFE_INTEGER)
            || left.unionId.localeCompare(right.unionId)
          ))
        : []
      const memberCount = Math.max(
        unionSummaries.reduce((sum, union) => sum + union.memberCount, 0),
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
        configuredTopN: configuredTopNForRegion(accounts, sourceIds),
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
  const { token, loginMaterialPath, ratingReviewStatus: _legacyReviewStatus, ...safe } = account
  const projection = typeof homeMountain === 'number' ? undefined : homeMountain
  return {
    ...safe,
    hasToken: Boolean(token),
    hasLoginMaterial: safe.tokenStatus === 'valid' && Boolean(loginMaterialPath),
    ...(projection === undefined
      ? {}
      : {
          homeMountainSid: projection?.sid ?? null,
          homeMountainName: projection?.name ?? null,
        }),
  }
}
