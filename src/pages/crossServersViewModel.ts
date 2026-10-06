import type { OwnedCrossRegion } from '../localData/ownedCrossRegions'
import type { OwnedCrossAlliance } from '../localData/ownedCrossRegions'
import type { CrossMergeStage } from './crossMergeStages'

export const ALL_ALLIANCE_TAGS = 'all'
export const NO_ALLIANCE_TAG = 'none'

export function ownedAlliancePath(
  alliance: Pick<OwnedCrossAlliance, 'sourceRegionId' | 'unionId'>,
) {
  return `/guild/cross/${alliance.sourceRegionId}/${encodeURIComponent(alliance.unionId)}`
}

export interface CrossServerFilter {
  query: string
  minSid: number
  maxSid: number
  allianceTag?: string
  mergeTier?: CrossMergeStage | null
}

export interface MountainRange {
  minSid: number
  maxSid: number
}

export interface AllianceTagFilterOption {
  key: string
  name: string
  color: string
  minSid: number
  maxSid: number
  count: number
}

export function allianceTagFilterKey(tag: { name: string; color: string }) {
  return `${tag.name}\u001f${tag.color.toLocaleLowerCase()}`
}

export function reconcileMountainRange(
  current: MountainRange,
  previousCatalog: MountainRange | null,
  nextCatalog: MountainRange,
): MountainRange {
  if (nextCatalog.minSid > nextCatalog.maxSid) return current
  const clamp = (value: number) => Math.min(nextCatalog.maxSid, Math.max(nextCatalog.minSid, value))
  if (!previousCatalog) return { ...nextCatalog }

  const minSid = current.minSid <= previousCatalog.minSid
    ? nextCatalog.minSid
    : clamp(current.minSid)
  const maxSid = current.maxSid >= previousCatalog.maxSid
    ? nextCatalog.maxSid
    : clamp(current.maxSid)
  return minSid <= maxSid ? { minSid, maxSid } : { ...nextCatalog }
}

export function buildAllianceTagFilterOptions(regions: OwnedCrossRegion[]): AllianceTagFilterOption[] {
  const options = new Map<string, AllianceTagFilterOption>()
  for (const region of regions) {
    for (const alliance of region.alliances) {
      if (!alliance.allianceTag || region.minSid == null || region.maxSid == null) continue
      const key = allianceTagFilterKey(alliance.allianceTag)
      const current = options.get(key)
      options.set(key, {
        key,
        name: alliance.allianceTag.name,
        color: alliance.allianceTag.color,
        minSid: Math.min(current?.minSid ?? region.minSid, region.minSid),
        maxSid: Math.max(current?.maxSid ?? region.maxSid, region.maxSid),
        count: (current?.count ?? 0) + 1,
      })
    }
  }
  return [...options.values()].sort((left, right) => (
    left.minSid - right.minSid || left.name.localeCompare(right.name, 'zh-CN')
  ))
}

export function filterOwnedCrossRegions(
  regions: OwnedCrossRegion[],
  { query, minSid, maxSid, allianceTag = ALL_ALLIANCE_TAGS, mergeTier = null }: CrossServerFilter,
): OwnedCrossRegion[] {
  const keyword = query.trim().toLocaleLowerCase()
  const from = Math.min(minSid, maxSid)
  const to = Math.max(minSid, maxSid)

  const selectedTag = allianceTag.toLocaleLowerCase()

  return regions.flatMap((region) => {
    if (mergeTier != null && region.size !== mergeTier) return []
    const rangeMatches =
      region.minSid != null && region.maxSid != null && region.maxSid >= from && region.minSid <= to
    if (!rangeMatches) return []
    const regionMatchesKeyword = !keyword
      || region.label.toLocaleLowerCase().includes(keyword)
      || String(region.id).includes(keyword)
    const alliances = region.alliances.filter((alliance) => {
      const tagMatches = selectedTag === ALL_ALLIANCE_TAGS
        || (selectedTag === NO_ALLIANCE_TAG
          ? !alliance.allianceTag
          : alliance.allianceTag != null
            && allianceTagFilterKey(alliance.allianceTag).toLocaleLowerCase() === selectedTag)
      const keywordMatches = regionMatchesKeyword
        || alliance.name.toLocaleLowerCase().includes(keyword)
        || alliance.unionId.includes(keyword)
      return tagMatches && keywordMatches
    })
    return alliances.length ? [{ ...region, alliances }] : []
  })
}
