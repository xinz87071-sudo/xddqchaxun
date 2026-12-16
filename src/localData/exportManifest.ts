import { extraAttributeMap } from './attributeCatalog.ts'
import { buildLocalCrossAllianceMembers } from './normalizers.ts'
import { resolveCurrentRegionOwnership } from './currentRegionOwnership.ts'
import type {
  CurrentRegionDefinition,
  LocalCrossTopOutput,
  LocalCrossTopUnion,
  LocalCrossUnionDetail,
} from './types.ts'

export interface ExportMember {
  rank: number
  name: string
  rate: number | string | null
  power: string
  level: number
  damageBuff: number
  damageReduction: number
  strongHeal: number
  weakHeal: number
  strongSpirit: number
  weakSpirit: number
  parry?: string | number | null
  reduceParry?: string | number | null
  breakingArmor?: string | number | null
  reduceBreakingArmor?: string | number | null
  extraAttributes?: Record<string, string>
}

export interface ExportGuild {
  unionId: string
  name: string
  members: ExportMember[]
}

export interface ExportRegionSource {
  regionId: number
  regionName: string
  output: LocalCrossTopOutput
}

export interface ExportRegionPayload {
  regionId: number
  regionName: string
  guilds: ExportGuild[]
}

function idText(value: unknown): string {
  return value == null ? '' : String(value).trim()
}

function numericValue(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function nullableInteger(value: unknown): number | null {
  if (value == null || value === '') return null
  const parsed = Number(value)
  return Number.isInteger(parsed) ? parsed : null
}

function rawAttributeText(value: unknown): string | null {
  return value == null || value === '' ? null : String(value)
}

function normalizedUnionId(value: unknown): string {
  return idText(value)
}

function unionBelongsToRegion(
  union: Pick<LocalCrossTopUnion, 'unionId' | 'serverId'>,
  sourceRegionId: number,
  region: CurrentRegionDefinition,
  ownershipRegions: readonly CurrentRegionDefinition[],
): boolean {
  const unionId = normalizedUnionId(union.unionId)
  if (!unionId) return false
  return resolveCurrentRegionOwnership(ownershipRegions, sourceRegionId, union)?.id === region.id
}

function timestampForUnion(union: LocalCrossTopUnion | undefined, output: LocalCrossTopOutput): string {
  return idText(union?.queried_at) || idText(output.createdAt)
}

interface TimestampedTopUnion {
  union: LocalCrossTopUnion
  updatedAt: string
}

interface TimestampedUnionDetail {
  detail: LocalCrossUnionDetail
  updatedAt: string
}

function mergeCurrentRegionOutputs(
  region: CurrentRegionDefinition,
  sourceEntries: readonly ExportRegionSource[],
  ownershipRegions: readonly CurrentRegionDefinition[],
): LocalCrossTopOutput {
  const topByUnion = new Map<string, TimestampedTopUnion>()
  const detailByUnion = new Map<string, TimestampedUnionDetail>()
  let createdAt = ''

  for (const source of sourceEntries) {
    const sourceRegionId = source.regionId
    createdAt = [createdAt, idText(source.output.createdAt)].sort().at(-1) || ''
    for (const union of source.output.topUnions || []) {
      if (!unionBelongsToRegion(union, sourceRegionId, region, ownershipRegions)) continue
      const unionId = normalizedUnionId(union.unionId)
      if (!unionId) continue
      const existing = topByUnion.get(unionId)
      const updatedAt = timestampForUnion(union, source.output)
      if (!existing || updatedAt >= existing.updatedAt) {
        topByUnion.set(unionId, { union, updatedAt })
      }
    }
    for (const detail of source.output.unions || []) {
      const union = detail.union
      if (!union || !unionBelongsToRegion(union, sourceRegionId, region, ownershipRegions)) continue
      const unionId = normalizedUnionId(union.unionId)
      if (!unionId) continue
      const existing = detailByUnion.get(unionId)
      const updatedAt = timestampForUnion(union, source.output)
      if (!existing || updatedAt >= existing.updatedAt) {
        detailByUnion.set(unionId, { detail, updatedAt })
      }
    }
  }

  const topUnions = [...topByUnion.values()].map((entry) => entry.union).sort((left, right) => (
    (nullableInteger(left.union_rank) ?? Number.MAX_SAFE_INTEGER)
      - (nullableInteger(right.union_rank) ?? Number.MAX_SAFE_INTEGER)
    || normalizedUnionId(left.unionId).localeCompare(normalizedUnionId(right.unionId))
  ))
  const topUnionIds = new Set(topUnions.map((union) => normalizedUnionId(union.unionId)))
  const unions = [...detailByUnion.entries()]
    .filter(([unionId]) => topUnionIds.has(unionId) || topUnionIds.size === 0)
    .map(([, entry]) => entry.detail)
  const crossServers = [...new Set(topUnions
    .map((union) => nullableInteger(union.serverId))
    .filter((serverId): serverId is number => serverId != null))]
  const ownLatestAt = [...topByUnion.values(), ...detailByUnion.values()]
    .map((entry) => entry.updatedAt).filter(Boolean).sort().at(-1)
  return {
    createdAt: ownLatestAt || createdAt,
    crossServers,
    crossServerCount: crossServers.length,
    unionCount: topUnions.length,
    topN: topUnions.length,
    memberCount: topUnions.reduce((sum, union) => sum + numericValue(union.amount), 0),
    topUnions,
    unions,
  }
}

export function buildHistoryUnionBundle(
  union: LocalCrossTopUnion,
  rows: Array<Record<string, unknown>>,
): LocalCrossUnionDetail | null {
  const unionId = idText(union.unionId)
  if (!unionId || !rows.length) return null
  return {
    union,
    memberCount: rows.length,
    okCount: rows.filter((row) => Boolean(row.attrs_updated_at)).length,
    memberResults: rows.map((row) => ({
      ok: Boolean(row.attrs_updated_at),
      universe_level: nullableInteger(row.universe_level),
      universe_puzzle_level: nullableInteger(row.universe_puzzle_level),
      divine_spinal_level: nullableInteger(row.divine_spinal_level),
      member: {
        playerId: idText(row.player_id),
        serverId: idText(row.server_id),
        name: idText(row.player_name),
        fight_raw: idText(row.fight_power) || '0',
        realmsId: numericValue(row.realm_id),
        position: idText(row.position),
        rate: row.rate == null ? null : idText(row.rate),
      },
      selectedRaw: {
        增伤: idText(row.damage_buff),
        减伤: idText(row.damage_reduction),
        强疗: idText(row.strong_heal),
        弱疗: idText(row.weak_heal),
        强灵: idText(row.strong_spirit),
        弱灵: idText(row.weak_spirit),
        格挡: rawAttributeText(row.parry),
        抗格挡: rawAttributeText(row.reduce_parry),
        破甲: rawAttributeText(row.breaking_armor),
        抗破甲: rawAttributeText(row.reduce_breaking_armor),
        ...extraAttributeMap(row.extra_attributes),
      },
    })),
  }
}

export function buildExportGuilds(output: LocalCrossTopOutput): ExportGuild[] {
  const topByUnionId = new Map(
    (output.topUnions || []).map((union) => [idText(union.unionId), union]),
  )
  const seen = new Set<string>()
  const guilds: ExportGuild[] = []

  for (const bundle of output.unions || []) {
    const unionId = idText(bundle.union?.unionId)
    if (!unionId || seen.has(unionId)) continue
    seen.add(unionId)
    const members = buildLocalCrossAllianceMembers(output, unionId)
      .map((member, index) => ({
        rank: index + 1,
        name: member.name,
        rate: member.rate,
        power: member.power,
        level: member.roleLevel,
        damageBuff: member.damageBuff,
        damageReduction: member.damageReduction,
        strongHeal: member.strongHeal,
        weakHeal: member.weakHeal,
        strongSpirit: member.strongSpirit,
        weakSpirit: member.weakSpirit,
        parry: member.parry,
        reduceParry: member.reduceParry,
        breakingArmor: member.breakingArmor,
        reduceBreakingArmor: member.reduceBreakingArmor,
        extraAttributes: member.extraAttributes,
      }))
    if (!members.length) continue
    const top = topByUnionId.get(unionId)
    guilds.push({
      unionId,
      name: idText(top?.union_name) || idText(bundle.union?.union_name) || `妖盟 ${unionId}`,
      members,
    })
  }
  return guilds
}

function guildUpdatedAt(output: LocalCrossTopOutput, unionId: string): string {
  const top = (output.topUnions || []).find((union) => idText(union.unionId) === unionId)
  const detail = (output.unions || []).find((bundle) => idText(bundle.union?.unionId) === unionId)
  return [top?.queried_at, detail?.union?.queried_at]
    .map(idText)
    .filter(Boolean)
    .sort()
    .at(-1) || idText(output.createdAt)
}

/** Keep source-region payloads stable while retaining only the newest copy of each guild. */
export function buildDeduplicatedExportRegions(
  sources: readonly ExportRegionSource[],
): ExportRegionPayload[] {
  const projected = sources.map((source) => ({
    regionId: source.regionId,
    regionName: source.regionName,
    output: source.output,
    guilds: buildExportGuilds(source.output),
  }))
  const winnerByUnionId = new Map<string, { sourceIndex: number; updatedAt: string }>()
  for (const [sourceIndex, source] of projected.entries()) {
    for (const guild of source.guilds) {
      const updatedAt = guildUpdatedAt(source.output, guild.unionId)
      const current = winnerByUnionId.get(guild.unionId)
      if (!current || updatedAt > current.updatedAt) {
        winnerByUnionId.set(guild.unionId, { sourceIndex, updatedAt })
      }
    }
  }
  return projected.map((source, sourceIndex) => ({
    regionId: source.regionId,
    regionName: source.regionName,
    guilds: source.guilds.filter((guild) => (
      winnerByUnionId.get(guild.unionId)?.sourceIndex === sourceIndex
    )),
  }))
}

/**
 * Project source-region outputs into the selected standard current
 * definitions.  A legacy source may occur in more than one definition; each
 * top/detail union is therefore filtered by explicit unionIds or by its home
 * server range before outputs are merged under the current display id.
 */
export function buildCurrentExportRegionSources(
  regions: readonly CurrentRegionDefinition[],
  sources: readonly ExportRegionSource[],
  ownershipRegions: readonly CurrentRegionDefinition[] = regions,
): ExportRegionSource[] {
  return regions.map((region) => {
    return {
      regionId: region.id,
      regionName: region.displayName || region.name,
      // Physical sources may still use a historical neighbouring alias.  The
      // unique union/home owner, not the source list alone, decides which rows
      // belong to this current export; keep the original source ids intact.
      output: mergeCurrentRegionOutputs(region, sources, ownershipRegions),
    }
  })
}
