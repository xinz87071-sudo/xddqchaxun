import type { LocalCrossTopOutput, ReferenceUnionIndex, RegionRow } from './types.ts'

export interface OwnedCrossAlliance {
  id: string
  name: string
  unionId: string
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
  output: LocalCrossTopOutput
}

function asFiniteNumber(value: unknown): number | null {
  const numberValue = Number(value)
  return Number.isFinite(numberValue) ? numberValue : null
}

function formatBandLabel(size: number | null, fallbackSize: number | null): string {
  if (fallbackSize != null && fallbackSize > 1) return `${fallbackSize}合区`
  if (size == null || size <= 1) return '不合区'

  const mergedCount = size / 8
  return Number.isInteger(mergedCount) && mergedCount > 0
    ? `${mergedCount}合区`
    : `${size}区合并`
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

function getMountainToken(part: string): string | null {
  const token = part.trim().replace(/\d+(?:服)?$/, '')
  return token && token.toUpperCase() !== 'X' ? token : null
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

export function buildMountainBounds(regions: RegionRow[]): Map<number, MountainBounds> {
  const mountainIds = buildMountainIndex(regions)
  const bounds = new Map<number, MountainBounds>()

  for (const region of [...regions].sort((left, right) => (left.sort_order ?? left.id) - (right.sort_order ?? right.id))) {
    const tokens = region.name
      .split('-')
      .map(getMountainToken)
      .filter((token): token is string => token != null)
    const first = tokens.at(0)
    const last = tokens.at(-1)
    bounds.set(region.id, {
      minSid: first ? mountainIds.get(first) ?? null : null,
      maxSid: last ? mountainIds.get(last) ?? null : null,
    })
  }

  return bounds
}

function mapAlliance(output: LocalCrossTopOutput): OwnedCrossAlliance[] {
  return (output.topUnions || [])
    .map<OwnedCrossAlliance | null>((union) => {
      const unionId = String(union.unionId ?? '').trim()
      if (!unionId) return null

      return {
        id: unionId,
        name: union.union_name?.trim() || `妖盟 ${unionId}`,
        unionId,
        totalPower: String(union.union_fight_raw ?? union.union_fight_value ?? ''),
        rank: asFiniteNumber(union.union_rank),
        memberCount: asFiniteNumber(union.amount) ?? 0,
        serverText: union.server_text?.trim() || undefined,
        allianceTag: null,
      }
    })
    .filter((union): union is OwnedCrossAlliance => union !== null)
    .sort((left, right) => (left.rank ?? Number.MAX_SAFE_INTEGER) - (right.rank ?? Number.MAX_SAFE_INTEGER))
}

/** Convert the caller-provided current-plus-history snapshots into page data. */
export function buildOwnedCrossRegions(
  regions: RegionRow[],
  outputs: OwnedCrossRegionOutput[],
): OwnedCrossRegion[] {
  const outputsByRegionId = new Map(outputs.map((entry) => [entry.regionId, entry.output]))
  const mountainBounds = buildMountainBounds(regions)

  return [...regions]
    .sort((left, right) => (left.sort_order ?? left.id) - (right.sort_order ?? right.id))
    .map((region) => {
      const output = outputsByRegionId.get(region.id)
      if (!output) return null

      const alliances = mapAlliance(output)
      if (alliances.length === 0) return null

      const derivedBounds = mountainBounds.get(region.id)
      const minSid = asFiniteNumber(region.min_sid) ?? derivedBounds?.minSid ?? null
      const maxSid = asFiniteNumber(region.max_sid) ?? derivedBounds?.maxSid ?? null
      const mountainSpan = minSid != null && maxSid != null && maxSid >= minSid ? maxSid - minSid + 1 : null
      const serverCount =
        region.bid != null && region.eid != null && region.eid >= region.bid
          ? region.eid - region.bid + 1
          : null
      const size = asFiniteNumber(region.size) ?? serverCount ?? mountainSpan

      return {
        id: region.id,
        label: region.display_name?.trim() || region.name.trim() || `跨区#${region.id}`,
        minSid,
        maxSid,
        size,
        bandLabel: region.band_label?.trim() || formatBandLabel(size, serverCount),
        collectedAt: output.createdAt?.trim() || null,
        alliances,
      }
    })
    .filter((region): region is OwnedCrossRegion => region != null)
}

export function mergeOwnedCrossAllianceTags(
  regions: OwnedCrossRegion[],
  tags: ReadonlyMap<string, OwnedAllianceTagSource>,
): OwnedCrossRegion[] {
  return regions.map((region) => ({
    ...region,
    alliances: region.alliances.map((alliance) => {
      const tag = tags.get(`${region.id}:${alliance.unionId}`)
      return {
        ...alliance,
        allianceTag: tag
          ? { name: tag.tagName, color: tag.tagColor }
          : null,
      }
    }),
  }))
}
