import type {
  CurrentRegionDefinition,
  LocalCrossTopOutput,
  LocalCrossTopUnion,
  MergeBandLabel,
  MergeTier,
  ReferenceUnionIndex,
  RegionRow,
} from './types.ts'
import { buildPhysicalServerIndex } from './physicalServerIndex.ts'
import {
  createCurrentRegionOwnershipResolver,
  normalizedOwnershipUnionId,
  resolveCurrentRegionOwnership,
  type CurrentRegionOwnershipResolver,
} from './currentRegionOwnership.ts'

export interface OwnedCrossAlliance {
  id: string
  name: string
  unionId: string
  sourceRegionId: number
  totalPower: string
  rank: number | null
  memberCount: number
  serverText?: string
  allianceTag: OwnedAllianceTag | null
}

export interface OwnedAllianceTag {
  name: string
  color: string
}

export interface OwnedAllianceTagSource {
  tagName: string
  tagColor: string
}

export interface OwnedCrossRegion {
  id: number
  /** Reciprocal next-tier preview only; never current ownership. */
  nextRegionId?: number
  sourceRegionIds: number[]
  label: string
  minSid: number | null
  maxSid: number | null
  size: number | null
  bandLabel: string
  collectedAt: string | null
  alliances: OwnedCrossAlliance[]
}

export interface OwnedCrossRegionOutput {
  regionId: number
  region?: RegionRow
  output: LocalCrossTopOutput
}

export interface OwnedCrossAlliancePlacement {
  sourceRegionId: number
  unionId: string
  id: number
  bid: number
  eid: number
  label: string
  minSid: number
  maxSid: number
  size: MergeTier
  bandLabel: MergeBandLabel
}

function asFiniteNumber(value: unknown): number | null {
  const numberValue = Number(value)
  return Number.isFinite(numberValue) ? numberValue : null
}

const UNKNOWN_BAND_LABEL = '待确认'
const MERGE_TIERS = [1, 4, 8, 16, 32] as const

function asMergeTier(value: unknown): MergeTier | null {
  const numberValue = asFiniteNumber(value)
  return numberValue != null && MERGE_TIERS.includes(numberValue as typeof MERGE_TIERS[number])
    ? numberValue as MergeTier
    : null
}

function formatBandLabel(size: number | null): string {
  switch (asMergeTier(size)) {
    case 1: return '不合区'
    case 4: return '4合区'
    case 8: return '8合区'
    case 16: return '16合区'
    case 32: return '32合区'
    default: return UNKNOWN_BAND_LABEL
  }
}

function declaredBandTier(value: unknown): MergeTier | null {
  const label = String(value ?? '').trim()
  switch (label) {
    case '不合区':
    case '1合区':
      return 1
    case '4合区':
      return 4
    case '8合区':
      return 8
    case '16合区':
      return 16
    case '32合区':
      return 32
    default:
      return null
  }
}

function resolveFallbackMerge(region: RegionRow): { size: MergeTier | null; bandLabel: string } {
  // A source row's bid/eid span is a collection/routing window, not evidence
  // that the current region is merged. Only an explicit, legal size or band
  // label may determine the fallback card's merge tier.
  const size = asMergeTier(region.size) ?? declaredBandTier(region.band_label)
  return { size, bandLabel: formatBandLabel(size) }
}

export interface MountainBounds {
  minSid: number | null
  maxSid: number | null
}

export interface MountainCatalog {
  minSid: number
  maxSid: number
  names: string[]
}

function hasMountainRows(reference: Pick<ReferenceUnionIndex, 'mountains'>): boolean {
  return (reference.mountains || []).some((mountain) => {
    const sid = asFiniteNumber(mountain.sid)
    return sid != null && sid > 0 && Boolean(mountain.name?.trim())
  })
}

export function selectMountainReference(
  maintained: ReferenceUnionIndex,
  runtime: ReferenceUnionIndex,
): ReferenceUnionIndex {
  return hasMountainRows(maintained) ? maintained : runtime
}

function getMountainToken(part: string): string | null {
  if (/^区服\d{6,7}$/.test(part.trim())) return part.trim()
  const token = part.trim().replace(/\d+(?:服)?$/, '')
  return token && token.toUpperCase() !== 'X' ? token : null
}

function mountainLookupKey(value: string): string {
  return (getMountainToken(value) || value.trim()).replace(/山$/, '')
}

function buildMountainIndex(regions: RegionRow[]): Map<string, number> {
  const mountainIds = new Map<string, number>()
  let nextMountainId = 1

  for (const region of [...regions].sort((left, right) => (left.sort_order ?? left.id) - (right.sort_order ?? right.id))) {
    const tokens = region.name
      .split('-')
      .map(getMountainToken)
      .filter((token): token is string => token != null)
    for (const token of tokens) {
      if (!mountainIds.has(token)) mountainIds.set(token, nextMountainId++)
    }
  }
  return mountainIds
}

export function buildMountainCatalog(
  regions: RegionRow[],
  reference: Pick<ReferenceUnionIndex, 'mountains' | 'mountainMaxSid'> = {},
): MountainCatalog {
  const publicMountains = (reference.mountains || []).flatMap((mountain) => {
    const sid = asFiniteNumber(mountain.sid)
    const name = mountain.name?.trim()
    return sid != null && sid > 0 && name ? [{ sid, name }] : []
  })
  if (publicMountains.length) {
    const minSid = Math.min(...publicMountains.map((mountain) => mountain.sid))
    const maxSid = Math.max(
      asFiniteNumber(reference.mountainMaxSid) ?? 0,
      ...publicMountains.map((mountain) => mountain.sid),
    )
    const names = Array.from({ length: maxSid }, () => '')
    for (const mountain of publicMountains) names[mountain.sid - 1] = mountain.name
    return { minSid, maxSid, names }
  }

  const explicit = regions.flatMap((region) => {
    const minSid = asFiniteNumber(region.min_sid)
    const maxSid = asFiniteNumber(region.max_sid)
    if (minSid == null || maxSid == null || minSid <= 0 || maxSid < minSid) return []
    return [{ region, minSid, maxSid }]
  })
  if (explicit.length) {
    const minSid = Math.min(...explicit.map((row) => row.minSid))
    const maxSid = Math.max(...explicit.map((row) => row.maxSid))
    const names = Array.from({ length: maxSid }, () => '')
    for (const { region, minSid: firstSid, maxSid: lastSid } of explicit) {
      const tokens = region.name
        .split('-')
        .map(getMountainToken)
        .filter((token): token is string => token != null)
      if (!tokens.length) continue
      if (tokens.length === lastSid - firstSid + 1) {
        tokens.forEach((token, index) => { names[firstSid + index - 1] = token })
      } else {
        names[firstSid - 1] = tokens[0]
        names[lastSid - 1] = tokens.at(-1) || tokens[0]
      }
    }
    return { minSid, maxSid, names }
  }

  const mountainIds = buildMountainIndex(regions)
  return {
    minSid: mountainIds.size ? 1 : 0,
    maxSid: mountainIds.size,
    names: [...mountainIds.keys()],
  }
}

export function buildMountainBounds(
  regions: RegionRow[],
  reference: Pick<ReferenceUnionIndex, 'mountains'> = {},
): Map<number, MountainBounds> {
  const referenceMountainIds = new Map<string, number>()
  const exactNames = new Map<string, number>()
  const physical = buildPhysicalServerIndex(reference)
  for (const server of physical.values()) {
    if (server.mountainSid != null && server.indexedMountainName) exactNames.set(server.label, server.mountainSid)
  }
  for (const mountain of reference.mountains || []) {
    const sid = asFiniteNumber(mountain.sid)
    const key = mountainLookupKey(mountain.name || '')
    if (sid != null && sid > 0 && key) {
      referenceMountainIds.set(key, sid)
      if (mountain.name) exactNames.set(mountain.name.trim(), sid)
    }
  }
  const mountainIds = referenceMountainIds.size ? referenceMountainIds : buildMountainIndex(regions)
  const resolveMountainId = (raw: string | undefined, serverId?: number) => {
    // A bare name can conflate 陈伯 and 陈伯山, or collapse every 区服NNNNNNN.
    const sid = physical.get(Number(serverId))?.mountainSid
    if (sid != null) return sid
    const label = raw?.trim().replace(/（源服）$/, '') || ''
    const token = getMountainToken(label)
    if (!token) return null
    const exact = exactNames.get(label) ?? exactNames.get(token)
    if (exact != null) return exact
    const key = referenceMountainIds.size ? mountainLookupKey(token) : token
    return mountainIds.get(key) ?? null
  }
  const bounds = new Map<number, MountainBounds>()

  for (const region of [...regions].sort((left, right) => (left.sort_order ?? left.id) - (right.sort_order ?? right.id))) {
    const tokens = region.name.split('-').filter(part => getMountainToken(part) != null)
    const first = tokens.at(0)
    const last = tokens.at(-1)
    bounds.set(region.id, {
      minSid: resolveMountainId(first, region.bid),
      maxSid: resolveMountainId(last, region.eid),
    })
  }

  return bounds
}

interface OwnedAllianceCandidate {
  alliance: OwnedCrossAlliance
  queriedAt: string
  sourceOrder: number
}

type RegionDefinition = RegionRow | CurrentRegionDefinition

function isCurrentRegion(region: RegionDefinition): region is CurrentRegionDefinition {
  return Array.isArray((region as CurrentRegionDefinition).sourceRegionIds)
}

/**
 * Decide whether one guild from a source output belongs to a standard current
 * definition.  The shared resolver first checks globally unique explicit
 * union ownership, then admits a new union by a unique home-server range.
 * Equal-width overlap is deliberately unresolved, so one source output cannot
 * be copied into every current card that mentions the source.
 */
function unionBelongsToCurrentRegion(
  union: Pick<LocalCrossTopUnion, 'unionId' | 'serverId'>,
  sourceRegionId: number,
  region: CurrentRegionDefinition,
  allCurrentRegions: readonly CurrentRegionDefinition[],
  resolveOwnership?: CurrentRegionOwnershipResolver<CurrentRegionDefinition>,
): boolean {
  const resolved = resolveOwnership
    ? resolveOwnership(sourceRegionId, union)
    : resolveCurrentRegionOwnership(allCurrentRegions, sourceRegionId, union)
  return resolved?.id === region.id
}

/**
 * Keep one source output limited to the guilds owned by a current definition.
 *
 * The source region id remains the persisted/collection identity.  Callers
 * that render another projection (coverage, registrations, or a card) should
 * pass the same selected current definitions so a shared source such as 900
 * is not copied into every card.  The returned output keeps the original
 * shape, but its counts and server list are recomputed from the retained
 * `topUnions`.
 */
export function filterOutputForCurrentRegion(
  output: LocalCrossTopOutput,
  sourceRegionId: number,
  region: CurrentRegionDefinition,
  allCurrentRegions: readonly CurrentRegionDefinition[],
  resolveOwnership?: CurrentRegionOwnershipResolver<CurrentRegionDefinition>,
): LocalCrossTopOutput {
  const topUnions = (output.topUnions || []).filter((union) => unionBelongsToCurrentRegion(
    union,
    sourceRegionId,
    region,
    allCurrentRegions,
    resolveOwnership,
  ))
  const topUnionIds = new Set(topUnions.map((union) => normalizedOwnershipUnionId(union.unionId)).filter(Boolean))
  const unions = (output.unions || []).filter((bundle) => {
    const union = bundle.union
    if (!union) return false
    const unionId = normalizedOwnershipUnionId(union.unionId)
    // When a ranked top list exists it is the authoritative membership set;
    // do not let a stale detail bundle from another shared-source definition
    // leak into the selected card.  Outputs containing only details still use
    // the same home/source ownership resolver for legacy fixtures.
    return topUnions.length
      ? topUnionIds.has(unionId)
      : unionBelongsToCurrentRegion(
          union,
          sourceRegionId,
          region,
          allCurrentRegions,
          resolveOwnership,
        )
  })
  const crossServers = [...new Set(topUnions
    .map((union) => asFiniteNumber(union.serverId))
    .filter((serverId): serverId is number => serverId != null))]
  const createdAt = topUnions
    .map((union) => union.queried_at || output.createdAt || '')
    .filter(Boolean).sort().at(-1) || output.createdAt
  return {
    ...output,
    createdAt,
    topUnions,
    unions,
    crossServers,
    crossServerCount: crossServers.length,
    unionCount: topUnions.length,
    topN: topUnions.length,
    memberCount: topUnions.reduce((sum, union) => sum + (asFiniteNumber(union.amount) ?? 0), 0),
  }
}

function mapAlliance(
  output: LocalCrossTopOutput,
  sourceRegionId: number,
  sourceOrder: number,
): OwnedAllianceCandidate[] {
  return (output.topUnions || [])
    .map<OwnedAllianceCandidate | null>((union) => {
      const unionId = String(union.unionId ?? '').trim()
      if (!unionId) return null

      return {
        alliance: {
          id: unionId,
          name: union.union_name?.trim() || `妖盟 ${unionId}`,
          unionId,
          sourceRegionId,
          totalPower: String(union.union_fight_raw ?? union.union_fight_value ?? ''),
          rank: asFiniteNumber(union.union_rank),
          memberCount: asFiniteNumber(union.amount) ?? 0,
          serverText: union.server_text?.trim() || undefined,
          allianceTag: null,
        },
        queriedAt: union.queried_at?.trim() || output.createdAt?.trim() || '',
        sourceOrder,
      }
    })
    .filter((union): union is OwnedAllianceCandidate => union !== null)
}

function numericPower(union: Pick<OwnedCrossAlliance, 'totalPower'>): bigint {
  try {
    const value = union.totalPower.replace(/,/g, '').trim()
    return /^\d+$/.test(value) ? BigInt(value) : 0n
  } catch {
    return 0n
  }
}

function compareAlliancePower(left: OwnedAllianceCandidate, right: OwnedAllianceCandidate) {
  const leftPower = numericPower(left.alliance)
  const rightPower = numericPower(right.alliance)
  if (leftPower !== rightPower) return leftPower > rightPower ? -1 : 1
  return (left.alliance.rank ?? Number.MAX_SAFE_INTEGER) - (right.alliance.rank ?? Number.MAX_SAFE_INTEGER)
    || left.sourceOrder - right.sourceOrder
    || left.alliance.unionId.localeCompare(right.alliance.unionId)
}

function rerankAlliances(alliances: OwnedCrossAlliance[]): OwnedCrossAlliance[] {
  return alliances
    .map((alliance, sourceOrder) => ({ alliance, queriedAt: '', sourceOrder }))
    .sort(compareAlliancePower)
    .map((candidate, index) => ({ ...candidate.alliance, rank: index + 1 }))
}

function aggregateAlliances(
  sourceRegionIds: number[],
  outputsByRegionId: ReadonlyMap<number, LocalCrossTopOutput>,
): OwnedCrossAlliance[] {
  const latestByUnionId = new Map<string, OwnedAllianceCandidate>()
  sourceRegionIds.forEach((sourceRegionId, sourceOrder) => {
    const output = outputsByRegionId.get(sourceRegionId)
    if (!output) return
    for (const candidate of mapAlliance(output, sourceRegionId, sourceOrder)) {
      const previous = latestByUnionId.get(candidate.alliance.unionId)
      if (
        !previous
        || candidate.queriedAt > previous.queriedAt
        || (candidate.queriedAt === previous.queriedAt && candidate.sourceOrder < previous.sourceOrder)
      ) latestByUnionId.set(candidate.alliance.unionId, candidate)
    }
  })
  return [...latestByUnionId.values()]
    .sort(compareAlliancePower)
    .map((candidate, index) => ({ ...candidate.alliance, rank: index + 1 }))
}

export type CrossRegionHeading = Pick<OwnedCrossRegion, 'id' | 'label' | 'minSid' | 'maxSid'>

export function compareCrossRegionHeadings(left: CrossRegionHeading, right: CrossRegionHeading): number {
  return (left.minSid ?? Number.MAX_SAFE_INTEGER) - (right.minSid ?? Number.MAX_SAFE_INTEGER)
    || (left.maxSid ?? Number.MAX_SAFE_INTEGER) - (right.maxSid ?? Number.MAX_SAFE_INTEGER)
    || left.label.localeCompare(right.label, 'zh-CN', { numeric: true, sensitivity: 'base' })
    || left.id - right.id
}

function compareOwnedCrossRegions(left: OwnedCrossRegion, right: OwnedCrossRegion): number {
  return compareCrossRegionHeadings(left, right)
    || left.sourceRegionIds.join(',').localeCompare(right.sourceRegionIds.join(','), 'en', { numeric: true })
}

/** Convert the caller-provided current-plus-history snapshots into page data. */
export function buildOwnedCrossRegions(
  regions: RegionDefinition[],
  outputs: OwnedCrossRegionOutput[],
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'> = {},
): OwnedCrossRegion[] {
  const outputsByRegionId = new Map(outputs.map((entry) => [entry.regionId, entry.output]))
  const currentRegions = regions.filter(isCurrentRegion) as CurrentRegionDefinition[]
  const resolveOwnership = createCurrentRegionOwnershipResolver(currentRegions)
  const coveredSourceRegionIds = new Set(regions.flatMap((region) => (
    isCurrentRegion(region) ? [region.id, ...region.sourceRegionIds] : [region.id]
  )))
  const outputHasCurrentOwnership = (entry: OwnedCrossRegionOutput): boolean => (
    currentRegions.some((current) => {
      const projected = filterOutputForCurrentRegion(
        entry.output,
        entry.regionId,
        current,
        currentRegions,
        resolveOwnership,
      )
      return Boolean(projected.topUnions?.length || projected.unions?.length)
    })
  )
  const fallbackRegions = outputs
    .filter((entry) => (
      entry.regionId > 0
      && entry.region != null
      && !coveredSourceRegionIds.has(entry.regionId)
      && !outputHasCurrentOwnership(entry)
    ))
    .map((entry) => ({ ...entry.region!, id: entry.regionId }))
  const projectedRegions: RegionDefinition[] = [...regions, ...fallbackRegions]
  const sourceLikeRegions: RegionRow[] = projectedRegions.map((region) => isCurrentRegion(region)
    ? {
        id: region.id,
        name: region.name,
        display_name: region.displayName,
        sort_order: region.sortOrder,
        min_sid: region.minSid ?? undefined,
        max_sid: region.maxSid ?? undefined,
        bid: region.bid ?? undefined,
        eid: region.eid ?? undefined,
        size: region.size,
        band_label: region.bandLabel,
      }
    : region)
  const mountainBounds = buildMountainBounds(sourceLikeRegions, mountainReference)
  const hasAuthoritativeMountainReference = hasMountainRows(mountainReference)

  const ownedRegions: Array<OwnedCrossRegion | null> = projectedRegions
    .map((region): OwnedCrossRegion | null => {
      const sourceRegionIds = isCurrentRegion(region) ? region.sourceRegionIds : [region.id]
      const regionOutputsById = new Map<number, LocalCrossTopOutput>()
      const addProjectedOutput = (
        sourceRegionId: number,
        output: LocalCrossTopOutput,
      ) => {
        if (output.topUnions?.length || output.unions?.length) {
          regionOutputsById.set(sourceRegionId, output)
        }
      }
      for (const sourceRegionId of sourceRegionIds) {
        const output = outputsByRegionId.get(sourceRegionId)
        if (!output) continue
        const projected = isCurrentRegion(region)
          ? filterOutputForCurrentRegion(
              output,
              sourceRegionId,
              region,
              currentRegions,
              resolveOwnership,
            )
          : output
        addProjectedOutput(sourceRegionId, projected)
      }
      // A physical collection source can be a neighboring historical alias
      // of the canonical current owner.  Keep the alliance's real source id,
      // but admit only the individual unions globally owned by this card;
      // never add the alias to the definition's sourceRegionIds.
      if (isCurrentRegion(region)) {
        for (const entry of outputs) {
          if (entry.regionId <= 0 || regionOutputsById.has(entry.regionId)) continue
          const projected = filterOutputForCurrentRegion(
            entry.output,
            entry.regionId,
            region,
            currentRegions,
            resolveOwnership,
          )
          addProjectedOutput(entry.regionId, projected)
        }
      }
      const regionOutputs = [...regionOutputsById.values()]
      if (!regionOutputs.length) return null
      const outputSourceRegionIds = [...regionOutputsById.keys()]
      const alliances = aggregateAlliances(outputSourceRegionIds, regionOutputsById)
      if (alliances.length === 0) return null

      const derivedBounds = mountainBounds.get(region.id)
      const minSid = isCurrentRegion(region)
        ? hasAuthoritativeMountainReference
          ? derivedBounds?.minSid ?? region.minSid ?? null
          : region.minSid ?? derivedBounds?.minSid ?? null
        : hasAuthoritativeMountainReference
          ? derivedBounds?.minSid ?? asFiniteNumber(region.min_sid) ?? null
          : asFiniteNumber(region.min_sid) ?? derivedBounds?.minSid ?? null
      const maxSid = isCurrentRegion(region)
        ? hasAuthoritativeMountainReference
          ? derivedBounds?.maxSid ?? region.maxSid ?? null
          : region.maxSid ?? derivedBounds?.maxSid ?? null
        : hasAuthoritativeMountainReference
          ? derivedBounds?.maxSid ?? asFiniteNumber(region.max_sid) ?? null
          : asFiniteNumber(region.max_sid) ?? derivedBounds?.maxSid ?? null
      const fallbackMerge = isCurrentRegion(region) ? null : resolveFallbackMerge(region)
      const size = isCurrentRegion(region) ? region.size : fallbackMerge?.size ?? null
      const label = isCurrentRegion(region)
        ? region.displayName
        : region.display_name?.trim() || region.name.trim() || `跨区#${region.id}`
      const collectedAt = regionOutputs
        .map((output) => output.createdAt?.trim() || '')
        .filter(Boolean)
        .sort()
        .at(-1) || null

      return {
        id: region.id,
        sourceRegionIds,
        label,
        minSid,
        maxSid,
        size,
        bandLabel: isCurrentRegion(region)
          ? region.bandLabel
          : fallbackMerge?.bandLabel ?? UNKNOWN_BAND_LABEL,
        collectedAt,
        alliances,
      }
    })
  return ownedRegions
    .filter((region): region is OwnedCrossRegion => region != null)
    .sort(compareOwnedCrossRegions)
}

/**
 * Split snapshot-only historical cards into current server windows inferred by
 * the server layer. Alliance detail/history identity remains the original
 * source region id even when its display card changes.
 */
export function reprojectFallbackOwnedCrossRegions(
  regions: OwnedCrossRegion[],
  placements: ReadonlyMap<string, OwnedCrossAlliancePlacement>,
): OwnedCrossRegion[] {
  if (!placements.size) return regions

  const projected = new Map<number, OwnedCrossRegion>()
  const retained: OwnedCrossRegion[] = []
  for (const region of regions) {
    const remaining: OwnedCrossAlliance[] = []
    for (const alliance of region.alliances) {
      const placement = placements.get(`${alliance.sourceRegionId}:${alliance.unionId}`)
      if (!placement) {
        remaining.push(alliance)
        continue
      }

      const current = projected.get(placement.id)
      if (current) {
        current.sourceRegionIds = [...new Set([...current.sourceRegionIds, alliance.sourceRegionId])]
        current.collectedAt = [current.collectedAt, region.collectedAt]
          .filter((value): value is string => Boolean(value))
          .sort()
          .at(-1) || null
        if (!current.alliances.some((row) => (
          row.sourceRegionId === alliance.sourceRegionId && row.unionId === alliance.unionId
        ))) current.alliances.push(alliance)
      } else {
        projected.set(placement.id, {
          id: placement.id,
          sourceRegionIds: [alliance.sourceRegionId],
          label: placement.label,
          minSid: placement.minSid,
          maxSid: placement.maxSid,
          size: placement.size,
          bandLabel: placement.bandLabel,
          collectedAt: region.collectedAt,
          alliances: [alliance],
        })
      }
    }
    if (remaining.length) retained.push({ ...region, alliances: rerankAlliances(remaining) })
  }

  return [...retained, ...[...projected.values()].map((region) => ({
    ...region,
    alliances: rerankAlliances(region.alliances),
  }))].sort(compareOwnedCrossRegions)
}

export function mergeOwnedCrossAllianceTags(
  regions: OwnedCrossRegion[],
  tags: ReadonlyMap<string, OwnedAllianceTagSource>,
): OwnedCrossRegion[] {
  return regions.map((region) => ({
    ...region,
    alliances: region.alliances.map((alliance) => {
      const tag = tags.get(`${alliance.sourceRegionId}:${alliance.unionId}`)
      return {
        ...alliance,
        allianceTag: tag
          ? { name: tag.tagName, color: tag.tagColor }
          : null,
      }
    }),
  }))
}
