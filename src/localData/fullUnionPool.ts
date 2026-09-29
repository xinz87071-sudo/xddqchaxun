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
  const prefixLength = unionId.length >= 11 ? 7 : 6
  return asNumber(unionId.slice(0, prefixLength))
}

function canonicalSourceRegionId(
  regions: readonly RegionRow[],
  sourceRegionId: number,
  result: FullUnionPoolResult,
): number {
  // The API's server_id is six digits even for the newer eleven-digit union
  // format. For routing, the union id's format-aware prefix is authoritative;
  // use server_id only for non-standard ids where no prefix can be derived.
  const serverId = serverIdFromUnionId(result.union_id) ?? asNumber(result.server_id)
  if (serverId == null) return sourceRegionId

  const submittedRegion = regions.find((region) => region.id === sourceRegionId)
  const submittedBounds = submittedRegion ? validGameServerBounds(submittedRegion) : null
  if (!submittedRegion) return sourceRegionId
  // A current source row is authoritative when its maintained range already
  // contains the union's home server. Only repair rows whose stored source
  // region is demonstrably incompatible; otherwise broad/overlapping catalog
  // ranges can collapse hundreds of legitimate source regions into one.
  if (submittedBounds && serverId >= submittedBounds.bid && serverId <= submittedBounds.eid) {
    return sourceRegionId
  }

  const matches = regions.filter((region) => {
    const bounds = validGameServerBounds(region)
    return bounds != null && serverId >= bounds.bid && serverId <= bounds.eid
  })
  if (!matches.length) return sourceRegionId

  // Historical discovery rows can carry the region they were submitted under
  // rather than the server's actual source region. Use the maintained server
  // range as the canonical identity so a union cannot appear in a wrong
  // cross-region page (for example 310168/310341 under region 425).
  return matches.sort((left, right) => {
    const leftBounds = validGameServerBounds(left)!
    const rightBounds = validGameServerBounds(right)!
    return (leftBounds.eid - leftBounds.bid) - (rightBounds.eid - rightBounds.bid)
      || (left.sort_order ?? left.id) - (right.sort_order ?? right.id)
  })[0].id
}

type GameServerBounds = { bid: number; eid: number }

function serverBoundsFromReference(region: ReferenceUnionRegion): Partial<GameServerBounds> {
  const serverIds = (region.alliances || [])
    .map((alliance) => serverIdFromUnionId(alliance.union_id))
    .filter((serverId): serverId is number => serverId != null)

  if (!serverIds.length) return {}
  return {
    bid: Math.min(...serverIds),
    eid: Math.max(...serverIds),
  }
}

function validGameServerBounds(region: RegionRow): GameServerBounds | null {
  const bid = asNumber(region.bid)
  const eid = asNumber(region.eid)
  const bidText = bid == null ? '' : String(Math.trunc(bid))
  const eidText = eid == null ? '' : String(Math.trunc(eid))
  if (
    bid == null
    || eid == null
    || bid < 100_000
    || eid > 9_999_999
    || eid < bid
    || bidText.length !== eidText.length
    || eid - bid > 128
  ) return null
  return { bid, eid }
}

function formatBandLabel(size: number | null): string | undefined {
  if (size == null || size <= 0) return undefined
  if (size <= 1) return '不合区'
  return `${size}合区`
}

function richerRegionLabel(reference: RegionRow, stored: RegionRow): string {
  const referenceLabel = asText(reference.display_name) || asText(reference.name)
  const storedLabel = asText(stored.display_name) || asText(stored.name)
  const segmentCount = (value: string) => value.split('-').filter((segment) => segment.trim()).length
  return segmentCount(storedLabel) > segmentCount(referenceLabel) ? storedLabel : referenceLabel
}

function normalizeRegionPresentation(
  region: RegionRow,
  bounds: GameServerBounds | null,
  preferBounds: boolean,
): Pick<RegionRow, 'size' | 'band_label'> {
  const declaredSize = asNumber(region.size)
  const serverCount = bounds ? bounds.eid - bounds.bid + 1 : null
  const size = preferBounds && serverCount != null && (declaredSize == null || declaredSize !== serverCount)
    ? serverCount
    : declaredSize ?? serverCount
  const bandLabel = asText(region.band_label)
  const bandNumber = bandLabel.match(/^(\d+)(?:服|合区)$/)?.[1]
  const bandMatchesSize = !bandNumber || size == null || Number(bandNumber) === size
  return {
    size: size ?? undefined,
    band_label: bandMatchesSize ? bandLabel || formatBandLabel(size) : formatBandLabel(size),
  }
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

function rangeEndpointSuffix(value: string): string {
  return value.match(/\d+(?:服)?$/)?.[0] || ''
}

function fullMountainRangeLabel(
  region: ReferenceUnionRegion,
  mountainNameBySid: ReadonlyMap<number, string>,
): string {
  const label = asText(region.label)
  const minSid = asNumber(region.min_sid)
  const maxSid = asNumber(region.max_sid)
  if (
    !label
    || minSid == null
    || maxSid == null
    || !Number.isInteger(minSid)
    || !Number.isInteger(maxSid)
    || minSid >= maxSid
  ) return label

  const mountainNames: string[] = []
  for (let sid = minSid; sid <= maxSid; sid += 1) {
    const name = asText(mountainNameBySid.get(sid))
    if (!name) return label
    mountainNames.push(name)
  }
  const endpoints = label.split('-').map((part) => part.trim()).filter(Boolean)
  if (endpoints.length < 2) return label
  mountainNames[0] += rangeEndpointSuffix(endpoints[0])
  mountainNames[mountainNames.length - 1] += rangeEndpointSuffix(endpoints.at(-1) || '')
  return mountainNames.join('-')
}

function regionFromReference(
  region: ReferenceUnionRegion,
  sortOrder: number,
  mountainNameBySid: ReadonlyMap<number, string>,
): RegionRow | null {
  const id = asNumber(region.id)
  if (id == null) return null
  const label = fullMountainRangeLabel(region, mountainNameBySid) || `跨服#${id}`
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
  const mountainNameBySid = new Map<number, string>()
  for (const mountain of index.mountains || []) {
    const sid = asNumber(mountain.sid)
    const name = asText(mountain.name)
    if (sid != null && Number.isInteger(sid) && name) mountainNameBySid.set(sid, name)
  }
  return (index.regions || [])
    .map((region, indexValue) => regionFromReference(region, indexValue + 1, mountainNameBySid))
    .filter((region): region is RegionRow => region != null)
}

function unionResultKey(result: FullUnionPoolResult): string {
  return `${asText(result.source_region_id)}:${asText(result.union_id)}`
}

function unionResultTimestamp(result: FullUnionPoolResult, fallback = ''): string {
  return asText(result.queried_at) || fallback
}

export interface RegistrationDiscoveryResultSource {
  union_id?: string | number
  server_id?: string | number
  alliance_name?: string
  total_power?: string | number
  total_power_raw?: string | number
  region_id?: string | number
  source_region_id?: string | number
  region_label?: string
  source_region_label?: string
  member_count?: string | number
  captured_at?: string
}

/**
 * Keep the current collection result when present and fill missing alliances
 * from their latest persisted history row so display does not lose old data
 * merely because today's collection was incomplete.
 */
export function mergeFullUnionPoolHistory(
  artifact: FullUnionPoolArtifact,
  historicalRows: FullUnionPoolResult[],
): FullUnionPoolArtifact {
  const resultByKey = new Map<string, FullUnionPoolResult>()
  const currentFallback = asText(artifact.completedAt) || asText(artifact.startedAt)

  for (const result of historicalRows) {
    if (result.status !== 'success' || !asText(result.source_region_id) || !asText(result.union_id)) continue
    resultByKey.set(unionResultKey(result), { ...result, stale: true })
  }
  for (const result of artifact.results || []) {
    if (result.status !== 'success' || !asText(result.source_region_id) || !asText(result.union_id)) continue
    const key = unionResultKey(result)
    const previous = resultByKey.get(key)
    const currentTimestamp = unionResultTimestamp(result, currentFallback)
    const previousTimestamp = previous ? unionResultTimestamp(previous) : ''
    if (!previous || currentTimestamp >= previousTimestamp) resultByKey.set(key, result)
  }

  return {
    ...artifact,
    results: [...resultByKey.values()],
  }
}

export interface FullUnionResolvedNameSource {
  union_id?: string | number
  alliance_name?: string
  source_alliance_name?: string
}

function isResolvedAllianceName(nameValue: unknown, unionIdValue: unknown): boolean {
  const name = asText(nameValue)
  const unionId = asText(unionIdValue)
  if (!name) return false
  if (!unionId) return true
  const compact = name.replace(/\s+/g, '')
  return compact !== `妖盟#${unionId}` && compact !== `妖盟${unionId}`
}

/**
 * Registration discovery is durable and can be newer than the scheduled full
 * artifact. Add discovery-only alliances to the cross stream, but treat it as
 * fallback metadata so it cannot replace fresh collected power/member values.
 */
export function mergeRegistrationDiscoveryResults(
  artifact: FullUnionPoolArtifact,
  discoveries: readonly RegistrationDiscoveryResultSource[],
): FullUnionPoolArtifact {
  const results = [...(artifact.results || [])]
  const indexByKey = new Map<string, number>()
  const indexByUnionId = new Map<string, number>()
  results.forEach((result, index) => {
    const key = unionResultKey(result)
    const unionId = asText(result.union_id)
    if (result.status === 'success' && !key.startsWith(':') && !key.endsWith(':')) indexByKey.set(key, index)
    if (result.status === 'success' && unionId && !indexByUnionId.has(unionId)) indexByUnionId.set(unionId, index)
  })

  for (const discovery of discoveries) {
    const unionId = asText(discovery.union_id)
    const regionId = asText(discovery.source_region_id ?? discovery.region_id)
    if (!unionId || !regionId) continue
    const key = `${regionId}:${unionId}`
    const previousIndex = indexByKey.get(key) ?? indexByUnionId.get(unionId)
    if (previousIndex != null) {
      const previous = results[previousIndex]
      const discoveredName = asText(discovery.alliance_name)
      results[previousIndex] = {
        ...previous,
        server_id: previous.server_id ?? discovery.server_id,
        source_region_label: previous.source_region_label
          || asText(discovery.source_region_label ?? discovery.region_label)
          || undefined,
        alliance_name: isResolvedAllianceName(previous.alliance_name, unionId)
          ? previous.alliance_name
          : discoveredName || previous.alliance_name,
      }
      continue
    }

    const totalPower = asText(discovery.total_power_raw ?? discovery.total_power)
    results.push({
      status: 'success',
      union_id: unionId,
      server_id: discovery.server_id ?? serverIdFromUnionId(unionId) ?? undefined,
      alliance_name: asText(discovery.alliance_name),
      total_power: discovery.total_power,
      total_power_raw: totalPower || undefined,
      member_count: asNumber(discovery.member_count) ?? 0,
      source_region_id: asNumber(regionId) ?? regionId,
      source_region_label: asText(discovery.source_region_label ?? discovery.region_label) || undefined,
      queried_at: asText(discovery.captured_at),
      stale: true,
    })
    indexByKey.set(key, results.length - 1)
    indexByUnionId.set(unionId, results.length - 1)
  }
  return { ...artifact, results }
}

/** Fill stale display placeholders from the durable discovery catalog. */
export function mergeFullUnionResolvedNames(
  artifact: FullUnionPoolArtifact,
  sources: readonly FullUnionResolvedNameSource[],
): FullUnionPoolArtifact {
  const resolvedNameByUnionId = new Map<string, string>()
  for (const source of sources) {
    const unionId = asText(source.union_id)
    const name = asText(source.alliance_name) || asText(source.source_alliance_name)
    if (unionId && isResolvedAllianceName(name, unionId)) resolvedNameByUnionId.set(unionId, name)
  }
  return {
    ...artifact,
    results: (artifact.results || []).map((result) => {
      const unionId = asText(result.union_id)
      if (isResolvedAllianceName(result.alliance_name, unionId)) return result
      const resolvedName = resolvedNameByUnionId.get(unionId)
      return resolvedName ? { ...result, alliance_name: resolvedName } : result
    }),
  }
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
    const displayName = stored ? richerRegionLabel(region, stored) : asText(region.display_name) || asText(region.name)
    const mergedRegion = stored
      ? {
          ...stored,
          ...region,
          name: displayName,
          display_name: displayName,
          bid: storedBounds?.bid ?? region.bid,
          eid: storedBounds?.eid ?? region.eid,
        }
      : region
    const bounds = validGameServerBounds(mergedRegion)
    return {
      ...mergedRegion,
      ...normalizeRegionPresentation(mergedRegion, bounds, Boolean(storedBounds)),
    }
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
  maintainedRegions: readonly RegionRow[] = [],
): LocalCrossSnapshot[] {
  const regions = buildFullUnionRegionRows(index)
  const canonicalRegions = maintainedRegions.length ? maintainedRegions : regions
  const regionById = new Map(regions.map((region) => [region.id, region]))
  const rowsByRegion = new Map<number, FullUnionPoolResult[]>()

  for (const result of artifact.results || []) {
    if (result.status !== 'success') continue
    const sourceRegionId = asNumber(result.source_region_id)
    const unionId = asText(result.union_id)
    if (sourceRegionId == null || !unionId) continue
    const regionId = canonicalSourceRegionId(canonicalRegions, sourceRegionId, result)
    const rows = rowsByRegion.get(regionId) || []
    const existingIndex = rows.findIndex((row) => asText(row.union_id) === unionId)
    if (existingIndex < 0) {
      rows.push(result)
    } else if (unionResultTimestamp(result) >= unionResultTimestamp(rows[existingIndex])) {
      rows[existingIndex] = result
    }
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
