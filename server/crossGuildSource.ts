import type { LocalCrossSnapshot, LocalCrossTopUnion, RegionRow } from '../src/localData/types.ts'
import type { JiuyouCapture } from './jiuyou.ts'
import {
  findRegistrationServerForEntityId,
  serverIdFromUnionId,
} from './registrationDiscovery.ts'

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

export function findPublishedJiuyouCrossAlliance(
  captures: readonly JiuyouCapture[],
  regions: readonly RegionRow[],
  regionId: number,
  unionId: string,
): CrossGuildCatalogAlliance | null {
  const targetUnionId = normalizeUnionId(unionId)
  const matchedServer = findRegistrationServerForEntityId(regions, targetUnionId)
  if (!matchedServer || matchedServer.region.id !== regionId) return null

  const published = captures
    .filter((capture) => (
      capture.status === 'confirmed'
      && String(capture.publishedAt ?? '').trim().length > 0
    ))
    .sort((left, right) => (
      right.eventMonth.localeCompare(left.eventMonth)
      || right.weekIndex - left.weekIndex
      || right.createdAt.localeCompare(left.createdAt)
      || right.id.localeCompare(left.id)
    ))

  for (const capture of published) {
    for (const group of capture.groups) {
      const alliance = group.alliances.find(
        (row) => normalizeUnionId(row.unionId) === targetUnionId,
      )
      if (!alliance) continue
      const regionName = matchedServer.region.display_name || matchedServer.region.name
      return {
        allianceName: String(alliance.name || '').trim() || `妖盟 ${targetUnionId}`,
        regionId,
        regionName,
        unionId: targetUnionId,
        totalPower: String(alliance.power ?? '0').trim() || '0',
        memberCount: 0,
      }
    }
  }
  return null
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
