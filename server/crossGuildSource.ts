import type { LocalCrossSnapshot, LocalCrossTopUnion } from '../src/localData/types.ts'
import { serverIdFromUnionId } from './registrationDiscovery.ts'

export interface CrossGuildCatalogAlliance {
  allianceName: string
  regionId: number
  regionName: string
  unionId: string
  totalPower: string
  memberCount: number
}

export interface CrossGuildSource {
  snapshot: LocalCrossSnapshot
  union: LocalCrossTopUnion
}

function normalizeUnionId(value: unknown) {
  return String(value ?? '').trim()
}

export function resolveCrossGuildSource(
  regionId: number,
  unionId: string,
  snapshot: LocalCrossSnapshot | undefined,
  alliance: CrossGuildCatalogAlliance | null,
): CrossGuildSource | null {
  const targetUnionId = normalizeUnionId(unionId)
  const snapshotUnion = (snapshot?.output.topUnions || []).find(
    (row) => normalizeUnionId(row.unionId) === targetUnionId,
  )
  if (snapshot && snapshotUnion) {
    return { snapshot, union: snapshotUnion }
  }

  if (
    !alliance
    || alliance.regionId !== regionId
    || normalizeUnionId(alliance.unionId) !== targetUnionId
  ) {
    return null
  }

  const serverId = serverIdFromUnionId(targetUnionId)
  const union: LocalCrossTopUnion = {
    union_name: alliance.allianceName,
    unionId: targetUnionId,
    serverId: serverId ?? undefined,
    server_text: serverId == null ? '' : `server ${serverId}`,
    union_fight_raw: alliance.totalPower,
    amount: alliance.memberCount,
    cross: true,
  }
  const topUnions = [...(snapshot?.output.topUnions || []), union]

  return {
    union,
    snapshot: {
      regionId,
      region: snapshot?.region || {
        id: regionId,
        name: alliance.regionName,
        display_name: alliance.regionName,
      },
      output: {
        ...snapshot?.output,
        unionCount: topUnions.length,
        topN: topUnions.length,
        topUnions,
      },
    },
  }
}
