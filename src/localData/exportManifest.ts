import { buildLocalCrossAllianceMembers } from './normalizers.ts'
import type { LocalCrossTopOutput } from './types.ts'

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
