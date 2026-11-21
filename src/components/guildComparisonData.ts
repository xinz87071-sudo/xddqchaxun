import type { Member } from '../api/types.ts'
import type { OwnedAllianceTag, OwnedCrossRegion } from '../localData/ownedCrossRegions.ts'
import { comparePower } from '../utils/format.ts'

export const ALL_COMPARE_ALLIANCES = 'all'
export const NO_COMPARE_ALLIANCE = 'none'

/** 接口属性值为百分数乘十，图表统一显示为整数百分比。 */
export function formatDistributionPercent(
  value: number | string | null | undefined,
): string {
  if (value == null || value === '') return '—'
  const raw = typeof value === 'number' ? value : Number(String(value).replace(/,/g, ''))
  if (!Number.isFinite(raw)) return String(value)
  return `${Math.round(raw / 10).toLocaleString('zh-CN')}%`
}

export interface GuildDistributionPoint {
  id: string
  guildName: string
  name: string
  rank: number
  x: number
  y: number
  powerRaw: string
  level: number
  rate: Member['rate']
  damageBuff: number
  damageReduction: number
}

export interface GuildCompareCandidate {
  regionId: number
  regionName: string
  minSid: number | null
  maxSid: number | null
  unionId: string
  name: string
  totalPower: string
  memberCount: number
  allianceTag: OwnedAllianceTag | null
}

export function compareAllianceKey(tag: OwnedAllianceTag): string {
  return `${tag.name}\u001f${tag.color.toLocaleLowerCase()}`
}

function pointOf(guildName: string, member: Member, rank: number): GuildDistributionPoint {
  const powerRaw = String(member.latest_power || '0')
  return {
    id: String(member.id),
    guildName,
    name: member.role_name,
    rank,
    x: rank,
    y: Number(powerRaw),
    powerRaw,
    level: Number(member.role_level || 0),
    rate: member.rate,
    damageBuff: Number(member.damage_buff || 0),
    damageReduction: Number(member.damage_reduction || 0),
  }
}

export function buildPowerDistributionSeries(
  guildName: string,
  members: Member[],
): GuildDistributionPoint[] {
  return [...members]
    .filter((member) => Number(member.latest_power) > 0)
    .sort((left, right) => -comparePower(left.latest_power, right.latest_power))
    .map((member, index) => pointOf(guildName, member, index + 1))
}

export function selectTopMembersByPower(members: Member[], limit: number | null): Member[] {
  if (limit == null) return members
  return [...members]
    .filter((member) => Number(member.latest_power) > 0)
    .sort((left, right) => -comparePower(left.latest_power, right.latest_power))
    .slice(0, Math.max(0, Math.floor(limit)))
}

export function buildBonusDistributionSeries(
  guildName: string,
  members: Member[],
): GuildDistributionPoint[] {
  return members
    .filter((member) => Number(member.damage_buff) > 0 && Number(member.damage_reduction) > 0)
    .map((member, index) => {
      const point = pointOf(guildName, member, index + 1)
      return {
        ...point,
        x: point.damageBuff,
        y: point.damageReduction,
      }
    })
}

export function buildGuildDistributionSeries(
  guildName: string,
  members: Member[],
  rankLimit: number | null,
): { power: GuildDistributionPoint[]; bonus: GuildDistributionPoint[] } {
  const selectedMembers = selectTopMembersByPower(members, rankLimit)
  return {
    power: buildPowerDistributionSeries(guildName, selectedMembers),
    bonus: buildBonusDistributionSeries(guildName, selectedMembers),
  }
}

export function buildGuildCompareCandidates(
  regions: OwnedCrossRegion[],
  current?: { regionId: number; unionId: string },
): GuildCompareCandidate[] {
  return regions
    .flatMap((region) => region.alliances.map((alliance) => ({
      regionId: alliance.sourceRegionId,
      regionName: region.label,
      minSid: region.minSid,
      maxSid: region.maxSid,
      unionId: alliance.unionId,
      name: alliance.name,
      totalPower: alliance.totalPower,
      memberCount: alliance.memberCount,
      allianceTag: alliance.allianceTag,
    })))
    .filter((row) => !current
      || row.regionId !== current.regionId
      || row.unionId !== current.unionId)
    .sort((left, right) => (
      -comparePower(left.totalPower, right.totalPower)
      || left.name.localeCompare(right.name, 'zh-CN')
    ))
}

export function filterGuildCompareCandidates(
  rows: GuildCompareCandidate[],
  query: string,
  allianceKey: string,
): GuildCompareCandidate[] {
  const keyword = query.trim().toLocaleLowerCase()
  const selectedAlliance = allianceKey.toLocaleLowerCase()
  return rows.filter((row) => {
    const textMatches = !keyword
      || row.name.toLocaleLowerCase().includes(keyword)
      || row.unionId.toLocaleLowerCase().includes(keyword)
      || row.regionName.toLocaleLowerCase().includes(keyword)
    const allianceMatches = selectedAlliance === ALL_COMPARE_ALLIANCES
      || (selectedAlliance === NO_COMPARE_ALLIANCE
        ? row.allianceTag == null
        : row.allianceTag != null
          && compareAllianceKey(row.allianceTag).toLocaleLowerCase() === selectedAlliance)
    return textMatches && allianceMatches
  })
}
