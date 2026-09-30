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
  // A known source row without usable bounds is not evidence that the row is
  // stale. In particular, sparse reference rows may have no alliance-derived
  // server range yet. Keep the submitted identity instead of guessing a
  // match against a broad maintained routing window.
  if (submittedRegion && !submittedBounds) return sourceRegionId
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

function isMergeTier(value: number | null): value is 1 | 4 | 8 | 16 | 32 {
  return value === 1 || value === 4 || value === 8 || value === 16 || value === 32
}

function mergeTierFromBandLabel(value: unknown): 1 | 4 | 8 | 16 | 32 | null {
  const label = asText(value)
  if (label === '不合区') return 1
  const number = label.match(/^(\d+)(?:服|合区)$/)?.[1]
  const tier = number == null ? null : asNumber(number)
  return isMergeTier(tier) ? tier : null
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
  inferFromBounds = true,
): Pick<RegionRow, 'size' | 'band_label'> {
  const declaredSize = asNumber(region.size)
  const serverCount = bounds ? bounds.eid - bounds.bid + 1 : null
  const bandLabel = asText(region.band_label)
  const bandNumber = bandLabel.match(/^(\d+)(?:服|合区)$/)?.[1]
  const declaredBand = mergeTierFromBandLabel(bandLabel)
  // A legal merge tier in the reference catalog is authoritative. A stored
  // source range can be 32 servers wide simply because it is a collection
  // window; it must not overwrite a current 1/4/8/16/32 display tier.
  const declaredTier = isMergeTier(declaredSize)
    ? declaredSize
    : isMergeTier(declaredBand)
      ? declaredBand
      : null
  const size = declaredTier
    ?? (preferBounds && serverCount != null ? serverCount : declaredSize ?? (inferFromBounds ? serverCount : null))
  const bandMatchesSize = !bandNumber || size == null || Number(bandNumber) === size
  return {
    size: size ?? undefined,
    band_label: declaredTier != null
      ? formatBandLabel(declaredTier)
      : bandMatchesSize ? bandLabel || formatBandLabel(size) : formatBandLabel(size),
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

function resultIsFresh(result: FullUnionPoolResult): boolean {
  return result.stale !== true
}

function compareUnionResultFreshness(
  left: FullUnionPoolResult,
  right: FullUnionPoolResult,
  fallbackTimestamp = '',
): number {
  // A current collection row is more useful than a newer persisted fallback.
  // Among rows with the same freshness, the most recently queried row wins.
  return Number(resultIsFresh(left)) - Number(resultIsFresh(right))
    || unionResultTimestamp(left, fallbackTimestamp).localeCompare(
      unionResultTimestamp(right, fallbackTimestamp),
    )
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
  if (!referenceRegions.length) {
    // With no reference topology there is no current merge layout to expose.
    // Keep the stored rows as a last-resort catalog, but do not manufacture a
    // merge tier from a raw collection window's server span.
    return storedRegions
      .map((region) => ({
        ...region,
        ...normalizeRegionPresentation(region, null, false, false),
      }))
      .sort((left, right) => (left.sort_order ?? left.id) - (right.sort_order ?? right.id))
  }

  const storedById = new Map(storedRegions.map((region) => [region.id, region]))
  return referenceRegions.map((region) => {
    const stored = storedById.get(region.id)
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
    // Prefer the reference row's declared tier. Only an invalid/missing
    // reference tier may be repaired from a same-id stored range; the stored
    // range itself is not a current merge declaration.
    // When the reference tier is invalid/missing, a same-id maintained range
    // is the trusted repair source. Otherwise the reference-derived bounds
    // are sufficient and the stored collection window remains metadata only.
    const referenceBounds = validGameServerBounds(region)
    const referenceSize = asNumber(region.size)
    const referenceHasTier = isMergeTier(referenceSize) || mergeTierFromBandLabel(region.band_label) != null
    const presentationBounds = referenceHasTier
      ? referenceBounds || storedBounds
      : storedBounds || referenceBounds
    return {
      ...mergedRegion,
      ...normalizeRegionPresentation(
        region,
        presentationBounds,
        Boolean(storedBounds),
      ),
    }
  }).sort((left, right) => (left.sort_order ?? left.id) - (right.sort_order ?? right.id))
}

/**
 * Build the source/routing catalog without promoting maintained collection
 * windows into the current display topology. Reference rows remain the
 * display rows; maintained-only rows are retained only with their raw server
 * bounds so historical source ids can still resolve to a canonical source.
 */
export function buildFullUnionRoutingRegions(
  index: ReferenceUnionIndex,
  storedRegions: readonly RegionRow[],
): RegionRow[] {
  const displayRegions = mergeFullUnionRegions(index, [...storedRegions])
  const referenceIds = new Set(buildFullUnionRegionRows(index).map((region) => region.id))
  const maintainedOnly = referenceIds.size === 0
    ? []
    : storedRegions
      .filter((region) => !referenceIds.has(region.id))
      .map((region) => {
        const routingRegion = { ...region }
        // A maintained row's bid/eid is a source window, not a display merge
        // tier. Explicitly remove any stale presentation fields so callers
        // cannot accidentally infer 32合区 from this routing-only row.
        delete routingRegion.size
        delete routingRegion.band_label
        return routingRegion
      })
  return [...displayRegions, ...maintainedOnly].sort(
    (left, right) => (left.sort_order ?? left.id) - (right.sort_order ?? right.id),
  )
}

export interface FullUnionGuildEvidence {
  regionId: number
  unionId: string
  serverId?: number
  lastSeenAt?: string
  allianceName?: string
  totalPower?: string | number
  leaderName?: string
}

export interface ResolvedFullUnionGuild {
  requestedRegionId: number
  canonicalRegionId: number
  snapshot: LocalCrossSnapshot
  union: LocalCrossTopUnion
  candidateRegionIds: number[]
}

/**
 * Promote a currently observed alliance into the cross stream when the full
 * pool artifact has not captured it yet. Member status is authoritative for
 * presence; power and name remain explicit fallbacks until a real collection
 * row arrives.
 */
export function mergeFullUnionMemberEvidenceResults(
  artifact: FullUnionPoolArtifact,
  evidence: readonly FullUnionGuildEvidence[],
): FullUnionPoolArtifact {
  const results = [...(artifact.results || [])]
  const existingUnionIds = new Set(
    results
      .filter((result) => result.status === 'success')
      .map((result) => asText(result.union_id))
      .filter(Boolean),
  )
  const grouped = new Map<string, {
    regionId: number
    unionId: string
    serverId?: number
    lastSeenAt: string
    allianceName: string
    totalPower?: string | number
    memberCount: number
    leaderName?: string
  }>()

  for (const row of evidence) {
    const regionId = asNumber(row.regionId)
    const unionId = asText(row.unionId)
    if (regionId == null || regionId <= 0 || !unionId) continue
    const key = `${regionId}:${unionId}`
    const previous = grouped.get(key)
    const lastSeenAt = asText(row.lastSeenAt)
    grouped.set(key, {
      regionId,
      unionId,
      serverId: previous?.serverId ?? asNumber(row.serverId) ?? undefined,
      lastSeenAt: [previous?.lastSeenAt || '', lastSeenAt].sort().at(-1) || '',
      allianceName: previous?.allianceName || asText(row.allianceName),
      totalPower: previous?.totalPower ?? row.totalPower,
      memberCount: (previous?.memberCount || 0) + 1,
      leaderName: previous?.leaderName || asText(row.leaderName) || undefined,
    })
  }

  for (const row of grouped.values()) {
    // A collected/discovered row already gives the cross page a richer
    // representation. The evidence is still passed separately to identity
    // resolution so stale source-region history remains addressable.
    if (existingUnionIds.has(row.unionId)) continue
    const totalPower = asText(row.totalPower)
    results.push({
      status: 'success',
      union_id: row.unionId,
      server_id: serverIdFromUnionId(row.unionId) ?? row.serverId ?? undefined,
      alliance_name: row.allianceName || `妖盟 #${row.unionId}`,
      total_power_raw: totalPower || '0',
      member_count: row.memberCount,
      leader_name: row.leaderName,
      source_region_id: row.regionId,
      queried_at: row.lastSeenAt || undefined,
      stale: true,
    })
    existingUnionIds.add(row.unionId)
  }
  return { ...artifact, results }
}

function resolvedGuildTimestamp(
  snapshot: LocalCrossSnapshot,
  union: LocalCrossTopUnion,
  latestEvidence: string,
): string {
  return [union.queried_at, snapshot.output.createdAt, latestEvidence]
    .map(asText)
    .filter(Boolean)
    .sort()
    .at(-1) || ''
}

/**
 * Resolve a detail URL by the stable alliance identity rather than assuming
 * that its historical region id is still the current source id. Member
 * evidence is preferred over stale snapshot-only rows, with freshness and the
 * requested region used as deterministic tie breakers.
 */
export function resolveFullUnionGuild(
  snapshots: readonly LocalCrossSnapshot[],
  requestedRegionId: number,
  unionIdValue: string | number,
  evidence: readonly FullUnionGuildEvidence[] = [],
): ResolvedFullUnionGuild | null {
  const unionId = asText(unionIdValue)
  if (!unionId) return null
  const evidenceByRegion = new Map<number, { count: number; latest: string }>()
  for (const row of evidence) {
    const regionId = asNumber(row.regionId)
    if (regionId == null || asText(row.unionId) !== unionId) continue
    const current = evidenceByRegion.get(regionId)
    const lastSeenAt = asText(row.lastSeenAt)
    evidenceByRegion.set(regionId, {
      count: (current?.count || 0) + 1,
      latest: [current?.latest || '', lastSeenAt].sort().at(-1) || '',
    })
  }

  const candidates = snapshots.flatMap((snapshot) => {
    const regionId = asNumber(snapshot.regionId)
    if (regionId == null) return []
    const top = (snapshot.output.topUnions || []).filter((row) => asText(row.unionId) === unionId)
    const bundles = (snapshot.output.unions || [])
      .map((bundle) => bundle.union)
      .filter((row): row is LocalCrossTopUnion => row != null && asText(row.unionId) === unionId)
    const rows = top.length ? top : bundles
    const regionEvidence = evidenceByRegion.get(regionId)
    return rows.map((union) => ({
      regionId,
      snapshot,
      union,
      evidenceCount: regionEvidence?.count || 0,
      timestamp: resolvedGuildTimestamp(snapshot, union, regionEvidence?.latest || ''),
    }))
  })

  const knownUnion = candidates
    .slice()
    .sort((left, right) => right.timestamp.localeCompare(left.timestamp))[0]?.union
  for (const [regionId, regionEvidence] of evidenceByRegion) {
    if (candidates.some((candidate) => candidate.regionId === regionId)) continue
    const serverId = evidence.find((row) => (
      asNumber(row.regionId) === regionId && asText(row.unionId) === unionId
    ))?.serverId
    const union: LocalCrossTopUnion = {
      ...(knownUnion || {}),
      unionId,
      union_name: knownUnion?.union_name || `妖盟 #${unionId}`,
      serverId: serverIdFromUnionId(unionId) ?? asNumber(serverId) ?? knownUnion?.serverId ?? undefined,
      amount: regionEvidence.count,
      queried_at: regionEvidence.latest || knownUnion?.queried_at,
      stale: true,
    }
    candidates.push({
      regionId,
      snapshot: {
        regionId,
        output: {
          createdAt: regionEvidence.latest,
          crossServers: union.serverId == null ? [] : [union.serverId],
          crossServerCount: union.serverId == null ? 0 : 1,
          unionCount: 1,
          topN: 1,
          topUnions: [union],
          memberCount: regionEvidence.count,
        },
      },
      union,
      evidenceCount: regionEvidence.count,
      timestamp: resolvedGuildTimestamp(
        { regionId, output: { createdAt: regionEvidence.latest } },
        union,
        regionEvidence.latest,
      ),
    })
  }
  if (!candidates.length) return null

  candidates.sort((left, right) => (
    Number(right.evidenceCount > 0) - Number(left.evidenceCount > 0)
    || right.evidenceCount - left.evidenceCount
    || right.timestamp.localeCompare(left.timestamp)
    || Number(right.regionId === requestedRegionId) - Number(left.regionId === requestedRegionId)
    || left.regionId - right.regionId
  ))
  const winner = candidates[0]
  return {
    requestedRegionId,
    canonicalRegionId: winner.regionId,
    snapshot: winner.snapshot,
    union: winner.union,
    candidateRegionIds: [...new Set(candidates.map((candidate) => candidate.regionId))],
  }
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
  const displayRegions = maintainedRegions.length
    ? mergeFullUnionRegions(index, [...maintainedRegions])
    : buildFullUnionRegionRows(index)
  const routingRegions = maintainedRegions.length
    ? buildFullUnionRoutingRegions(index, maintainedRegions)
    : displayRegions
  const regionById = new Map(displayRegions.map((region) => [region.id, region]))
  const displayRegionIds = new Set(displayRegions.map((region) => region.id))
  const referenceUnionRegionIds = new Map<string, Set<number>>()
  for (const region of index.regions || []) {
    const regionId = asNumber(region.id)
    if (regionId == null) continue
    for (const alliance of region.alliances || []) {
      const unionId = asText(alliance.union_id)
      if (!unionId) continue
      const regionIds = referenceUnionRegionIds.get(unionId) || new Set<number>()
      regionIds.add(regionId)
      referenceUnionRegionIds.set(unionId, regionIds)
    }
  }

  type SnapshotCandidate = {
    regionId: number
    result: FullUnionPoolResult
    displayRegion: boolean
    explicitReferenceUnion: boolean
  }

  const candidateByUnionId = new Map<string, SnapshotCandidate[]>()
  const resultFallbackTimestamp = asText(artifact.completedAt)
    || asText(artifact.startedAt)
  for (const result of artifact.results || []) {
    if (result.status !== 'success') continue
    const sourceRegionId = asNumber(result.source_region_id)
    const unionId = asText(result.union_id)
    if (sourceRegionId == null || !unionId) continue
    const regionId = canonicalSourceRegionId(routingRegions, sourceRegionId, result)
    const candidates = candidateByUnionId.get(unionId) || []
    candidates.push({
      regionId,
      result,
      displayRegion: displayRegionIds.has(regionId),
      explicitReferenceUnion: referenceUnionRegionIds.get(unionId)?.has(regionId) === true,
    })
    candidateByUnionId.set(unionId, candidates)
  }

  // A union can be present under both a historical/current display id and a
  // maintained routing-only alias. Keep one identity globally: choose the
  // display/reference location when it is valid, but take the freshest useful
  // result so current name/power/member data is not left on the alias row.
  const selectedCandidates: SnapshotCandidate[] = []
  for (const candidates of candidateByUnionId.values()) {
    const location = [...candidates].sort((left, right) => (
      Number(right.displayRegion) - Number(left.displayRegion)
      || Number(right.explicitReferenceUnion) - Number(left.explicitReferenceUnion)
      || -compareUnionResultFreshness(left.result, right.result, resultFallbackTimestamp)
      || left.regionId - right.regionId
    ))[0]
    const content = [...candidates].sort((left, right) => (
      -compareUnionResultFreshness(left.result, right.result, resultFallbackTimestamp)
      || Number(right.displayRegion) - Number(left.displayRegion)
      || left.regionId - right.regionId
    ))[0]
    selectedCandidates.push({ ...location, result: content.result })
  }

  const rowsByRegion = new Map<number, FullUnionPoolResult[]>()

  for (const candidate of selectedCandidates) {
    const { regionId, result } = candidate
    const unionId = asText(result.union_id)
    const rows = rowsByRegion.get(regionId) || []
    const existingIndex = rows.findIndex((row) => asText(row.union_id) === unionId)
    if (existingIndex < 0) {
      rows.push(result)
    } else if (compareUnionResultFreshness(
      result,
      rows[existingIndex],
      resultFallbackTimestamp,
    ) >= 0) {
      rows[existingIndex] = result
    }
    rowsByRegion.set(regionId, rows)
    if (!regionById.has(regionId)) {
      const routingRegion = routingRegions.find((region) => region.id === regionId)
      const label = asText(result.source_region_label)
        || asText(routingRegion?.display_name)
        || asText(routingRegion?.name)
        || `跨服#${regionId}`
      regionById.set(regionId, routingRegion
        ? { ...routingRegion, name: label, display_name: label }
        : {
            id: regionId,
            name: label,
            display_name: label,
            sort_order: displayRegions.length + regionById.size + 1,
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
