import type {
  FullUnionPoolArtifact,
  FullUnionPoolResult,
  LocalCrossSnapshot,
  LocalCrossTopUnion,
  ReferenceUnionIndex,
  ReferenceUnionRegion,
  RegionRow,
} from './types.ts'

function asText(value: unknown): string {
  return value == null ? '' : String(value).trim()
}

function asNumber(value: unknown): number | null {
  if (value == null || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function serverIdFromUnionId(value: unknown): number | null {
  const unionId = asText(value)
  if (!/^\d{6,}$/.test(unionId)) return null
  return asNumber(unionId.slice(0, 6))
}

function serverBoundsFromReference(region: ReferenceUnionRegion): Pick<RegionRow, 'bid' | 'eid'> {
  const serverIds = (region.alliances || [])
    .map((alliance) => serverIdFromUnionId(alliance.union_id))
    .filter((serverId): serverId is number => serverId != null)

  if (!serverIds.length) return {}
  return {
    bid: Math.min(...serverIds),
    eid: Math.max(...serverIds),
  }
}

function validGameServerBounds(region: RegionRow): Pick<RegionRow, 'bid' | 'eid'> | null {
  const bid = asNumber(region.bid)
  const eid = asNumber(region.eid)
  if (bid == null || eid == null || bid < 100_000 || eid > 9_999_999 || eid < bid) return null
  return { bid, eid }
}

function powerOf(result: FullUnionPoolResult): string {
  return asText(result.total_power_raw ?? result.total_power) || '0'
}

function comparePowerDesc(left: FullUnionPoolResult, right: FullUnionPoolResult): number {
  try {
    const leftPower = BigInt(powerOf(left))
    const rightPower = BigInt(powerOf(right))
    if (leftPower === rightPower) return 0
    return leftPower > rightPower ? -1 : 1
  } catch {
    return powerOf(right).localeCompare(powerOf(left))
  }
}

function regionFromReference(region: ReferenceUnionRegion, sortOrder: number): RegionRow | null {
  const id = asNumber(region.id)
  if (id == null) return null
  const label = asText(region.label) || `跨服#${id}`
  return {
    id,
    name: label,
    display_name: label,
    sort_order: sortOrder,
    min_sid: asNumber(region.min_sid) ?? undefined,
    max_sid: asNumber(region.max_sid) ?? undefined,
    size: asNumber(region.size) ?? undefined,
    band_label: asText(region.bandLabel) || undefined,
    ...serverBoundsFromReference(region),
  }
}

export function buildFullUnionRegionRows(index: ReferenceUnionIndex): RegionRow[] {
  return (index.regions || [])
    .map((region, indexValue) => regionFromReference(region, indexValue + 1))
    .filter((region): region is RegionRow => region != null)
}

export function mergeFullUnionRegions(
  index: ReferenceUnionIndex,
  storedRegions: RegionRow[],
): RegionRow[] {
  const referenceRegions = buildFullUnionRegionRows(index)
  const storedById = new Map(storedRegions.map((region) => [region.id, region]))
  const merged = referenceRegions.map((region) => {
    const stored = storedById.get(region.id)
    storedById.delete(region.id)
    const storedBounds = stored ? validGameServerBounds(stored) : null
    return stored
      ? {
          ...stored,
          ...region,
          bid: storedBounds?.bid ?? region.bid,
          eid: storedBounds?.eid ?? region.eid,
        }
      : region
  })
  const rows = referenceRegions.length ? merged : [...storedById.values()]
  return rows.sort(
    (left, right) => (left.sort_order ?? left.id) - (right.sort_order ?? right.id),
  )
}

function mapResult(result: FullUnionPoolResult, rank: number): LocalCrossTopUnion {
  const unionId = asText(result.union_id)
  const serverId = asNumber(result.server_id)
  return {
    union_rank: rank,
    union_name: asText(result.alliance_name) || `妖盟 ${unionId}`,
    unionId,
    serverId: serverId ?? undefined,
    server_text: serverId == null ? '' : `server ${serverId}`,
    union_fight_raw: powerOf(result),
    union_fight_text: asText(result.total_power_text),
    amount: asNumber(result.member_count) ?? 0,
    leaderName: asText(result.leader_name),
    cross: result.cross !== false,
    parent_alliance: asText(result.parent_alliance),
    parent_color: asText(result.parent_color),
    queried_at: asText(result.queried_at),
    stale: result.stale === true,
    gradeList: result.grade_list,
  }
}

export function buildFullUnionSnapshots(
  index: ReferenceUnionIndex,
  artifact: FullUnionPoolArtifact,
): LocalCrossSnapshot[] {
  const regions = buildFullUnionRegionRows(index)
  const regionById = new Map(regions.map((region) => [region.id, region]))
  const rowsByRegion = new Map<number, FullUnionPoolResult[]>()

  for (const result of artifact.results || []) {
    if (result.status !== 'success') continue
    const regionId = asNumber(result.source_region_id)
    const unionId = asText(result.union_id)
    if (regionId == null || !unionId) continue
    const rows = rowsByRegion.get(regionId) || []
    rows.push(result)
    rowsByRegion.set(regionId, rows)
    if (!regionById.has(regionId)) {
      const label = asText(result.source_region_label) || `跨服#${regionId}`
      regionById.set(regionId, {
        id: regionId,
        name: label,
        display_name: label,
        sort_order: regions.length + regionById.size + 1,
      })
    }
  }

  const createdAt = asText(artifact.completedAt)
    || (artifact.results || []).map((result) => asText(result.queried_at)).sort().at(-1)
    || asText(index.capturedAt)

  return [...rowsByRegion.entries()]
    .map(([regionId, rows]) => {
      const sorted = [...rows].sort(comparePowerDesc)
      const topUnions = sorted.map((result, indexValue) => mapResult(result, indexValue + 1))
      const crossServers = [...new Set(topUnions
        .map((union) => asNumber(union.serverId))
        .filter((serverId): serverId is number => serverId != null))]
      return {
        regionId,
        region: regionById.get(regionId),
        output: {
          createdAt,
          crossServers,
          crossServerCount: crossServers.length,
          unionCount: topUnions.length,
          topN: topUnions.length,
          topUnions,
          memberCount: topUnions.reduce((sum, union) => sum + (asNumber(union.amount) ?? 0), 0),
        },
      }
    })
    .sort((left, right) => {
      const leftOrder = left.region?.sort_order ?? left.regionId ?? 0
      const rightOrder = right.region?.sort_order ?? right.regionId ?? 0
      return leftOrder - rightOrder
    })
}
