import { buildLocalCrossAllianceMembers } from './normalizers.ts'
import type {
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
}

export interface ExportGuild {
  unionId: string
  name: string
  members: ExportMember[]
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
