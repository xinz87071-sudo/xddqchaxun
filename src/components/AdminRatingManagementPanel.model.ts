import type { AdminRatingManagement, RatingCoverageState, RatingManagementRegion } from '../localData/ratingManagement'
import { formatNumber } from '../utils/format'

export interface AdminRatingManagementViewOptions {
  showAll?: boolean
  selectedRegionKey?: string | null
  query?: string
  limit?: number
  hideComplete?: boolean
  hidePartial?: boolean
}

export interface AdminRatingManagementRegionView extends RatingManagementRegion {
  statusLabel: string
  statusExplanation: string
  mountainNameRange: string
  mountainSidRange: string
  serverRangeLabel: string
  ratedRatio: number | null
  needsAttention: boolean
}

export interface AdminRatingManagementViewModel {
  available: boolean
  ratingMonth: string
  generatedAt: string
  missingMemberCount: number | null
  missingRegionCount: number | null
  missingQuotaGuildCount: number | null
  unknownQuotaGuildCount: number | null
  estimatedAccountCount: number | null
  unassignedRegionCount: number | null
  distributionRegions: RatingManagementRegion[]
  regions: AdminRatingManagementRegionView[]
  totalFilteredRegionCount: number
  hasMore: boolean
}

export interface AdminRatingDistributionState {
  hideComplete: boolean
  hidePartial: boolean
  selectedRegionKey: string | null
}

export type AdminRatingDistributionAction =
  | { type: 'select-region'; regionKey: string }
  | { type: 'clear-selection' }
  | { type: 'set-hide-complete'; hidden: boolean; regions: readonly RatingManagementRegion[] }
  | { type: 'set-hide-partial'; hidden: boolean; regions: readonly RatingManagementRegion[] }

export const initialAdminRatingDistributionState: AdminRatingDistributionState = {
  hideComplete: false,
  hidePartial: false,
  selectedRegionKey: null,
}

export function isDistributionRegionHidden(
  state: RatingCoverageState,
  options: Pick<AdminRatingManagementViewOptions, 'hideComplete' | 'hidePartial'> = {},
) {
  return (state === 'complete' && options.hideComplete === true)
    || (state === 'partial' && options.hidePartial === true)
}

/** Filters only the distribution tiles, preserving the original region order. */
export function filterAdminRatingDistributionRegions(
  regions: readonly RatingManagementRegion[],
  options: Pick<AdminRatingManagementViewOptions, 'hideComplete' | 'hidePartial'> = {},
) {
  return regions.filter((region) => !isDistributionRegionHidden(distributionStateFor(region), options))
}

/**
 * Keeps tile filtering and selection in sync: when a selected tile becomes
 * hidden it is deselected, while selections in the remaining states persist.
 */
export function reduceAdminRatingDistributionState(
  current: AdminRatingDistributionState,
  action: AdminRatingDistributionAction,
): AdminRatingDistributionState {
  if (action.type === 'select-region') {
    return {
      ...current,
      selectedRegionKey: current.selectedRegionKey === action.regionKey ? null : action.regionKey,
    }
  }
  if (action.type === 'clear-selection') {
    return { ...current, selectedRegionKey: null }
  }

  const next = action.type === 'set-hide-complete'
    ? { ...current, hideComplete: action.hidden }
    : { ...current, hidePartial: action.hidden }
  const selectedRegion = current.selectedRegionKey
    ? action.regions.find((region) => region.key === current.selectedRegionKey)
    : null
  return selectedRegion && isDistributionRegionHidden(distributionStateFor(selectedRegion), next)
    ? { ...next, selectedRegionKey: null }
    : next
}

function isNeedsAttention(state: RatingCoverageState) {
  return state === 'partial' || state === 'missing' || state === 'unknown'
}

function regionNeedsAttention(region: RatingManagementRegion) {
  return isNeedsAttention(region.state)
    || region.unions.some(union => union.backfillReason != null && union.backfillReason !== 'complete')
}

export function distributionStateFor(region: RatingManagementRegion): RatingCoverageState {
  return region.state === 'complete' && regionNeedsAttention(region) ? 'partial' : region.state
}

export function regionStatusLabel(region: RatingManagementRegion) {
  return (region.state === 'complete' && regionNeedsAttention(region))
    || (region.state === 'partial' && region.unions.some(union => union.backfillReason != null))
    ? '待补全' : stateLabel(region.state)
}

export function regionStatusExplanation(region: RatingManagementRegion) {
  if (region.unions.some(union => union.backfillReason != null)) {
    if (!regionNeedsAttention(region)) return '成员评级与四档名额上限已齐'
    if (region.state === 'unknown') return '部分妖盟的成员评级或名额尚无法核验'
    return '仍需补齐成员评级或四档名额上限'
  }
  return region.state === 'complete' && regionNeedsAttention(region)
    ? '有妖盟仍需补评级或核查名额' : stateExplanation(region.state, region.missingMembers)
}

export function stateLabel(state: RatingCoverageState) {
  switch (state) {
    case 'complete': return '已齐'
    case 'partial': return '部分缺失'
    case 'missing': return '无评级'
    case 'unknown': return '待核查'
    case 'no_targets': return '无目标'
  }
}

export function stateExplanation(state: RatingCoverageState, missingMembers = 0) {
  switch (state) {
    case 'complete': return missingMembers > 0
      ? `实际缺 ${formatNumber(missingMembers)} 人，按容差计为已齐`
      : '本月评级已齐'
    case 'partial': return '本月仍有成员缺失评级'
    case 'missing': return '本月暂无有效评级'
    case 'unknown': return '当月覆盖尚待核查'
    case 'no_targets': return '当前范围暂无目标妖盟'
  }
}

function mountainRangeLabels(region: RatingManagementRegion) {
  const minSid = region.minSid
  const maxSid = region.maxSid
  const sidPart = minSid == null && maxSid == null
    ? '山头范围待映射'
    : minSid == null
      ? `第${maxSid}山头`
      : maxSid == null || maxSid === minSid
        ? `第${minSid}山头`
        : `第${minSid}–${maxSid}山头`
  const startName = region.startMountainName || (minSid == null ? null : `第${minSid}山头`)
  const endName = region.endMountainName || (maxSid == null ? null : `第${maxSid}山头`)
  const namePart = startName && endName
    ? startName === endName ? startName : `${startName}—${endName}`
    : startName || endName || '山头范围待映射'
  return { mountainNameRange: namePart, mountainSidRange: sidPart }
}

function serverRangeLabel(region: RatingManagementRegion) {
  const { serverStart, serverEnd } = region
  if (serverStart == null && serverEnd == null) return '区服范围待映射'
  if (serverStart == null) return `区服至 ${formatNumber(serverEnd!)}`
  if (serverEnd == null || serverEnd === serverStart) return `区服 ${formatNumber(serverStart)}`
  return `区服 ${formatNumber(serverStart)}–${formatNumber(serverEnd)}`
}

export function memberRatingRatio(region: RatingManagementRegion): number | null {
  if (region.unions.some(union => union.quotaStatus != null) && region.unions.every(union => union.rosterKnown)) {
    return region.totalMembers > 0 ? Math.max(0, Math.min(1, region.ratedMembers / region.totalMembers)) : null
  }
  if (region.state === 'unknown' || region.state === 'no_targets') return null
  if (region.state === 'complete') return 1
  if (region.state === 'missing') return 0
  if (!region.totalMembers) return null
  return Math.max(0, Math.min(1, region.ratedMembers / region.totalMembers))
}

/**
 * Stateless projection for the current-month management view. It preserves the
 * backend's region order and never folds unknown/no-target regions into missing
 * or complete coverage.
 */
export function buildAdminRatingManagementView(
  data: AdminRatingManagement,
  options: AdminRatingManagementViewOptions = {},
): AdminRatingManagementViewModel {
  const available = data.dataAvailable
  const selectedKey = options.selectedRegionKey || null
  const relevantRegions = selectedKey
    ? data.regions.filter((region) => region.key === selectedKey)
    : options.showAll
      ? data.regions
      : data.regions.filter(regionNeedsAttention)
  const query = options.query?.trim().toLocaleLowerCase() || ''
  const numericQuery = /^\d+$/.test(query) && Number.isSafeInteger(Number(query))
    ? Number(query)
    : null
  const matchingRegions = query
    ? relevantRegions.filter((region) => {
      // A plain mountain/server number means containment, not a substring of
      // e.g. "310001"; this also locates the middle of a larger range.
      if (numericQuery != null) {
        const [start, end] = query.length < 6
          ? [region.minSid, region.maxSid]
          : [region.serverStart, region.serverEnd]
        return start != null && end != null && numericQuery >= start && numericQuery <= end
      }
      const { mountainNameRange, mountainSidRange } = mountainRangeLabels(region)
      const searchable = [
        region.name,
        region.startMountainName,
        region.endMountainName,
        region.minSid,
        region.maxSid,
        region.serverStart,
        region.serverEnd,
        mountainNameRange,
        mountainSidRange,
      ].filter((value) => value != null).join(' ').toLocaleLowerCase()
      return searchable.includes(query)
    })
    : relevantRegions
  const limit = Math.max(1, Math.trunc(options.limit ?? 30))
  const unions = data.regions.flatMap(region => region.unions)
  const quotaChecked = available && unions.some(union => union.quotaStatus != null)

  return {
    available,
    ratingMonth: data.ratingMonth,
    generatedAt: data.generatedAt,
    missingMemberCount: available ? data.summary.missingMembers : null,
    missingRegionCount: available ? data.summary.missingRegions : null,
    missingQuotaGuildCount: quotaChecked ? unions.filter(union => union.quotaStatus === 'missing').length : null,
    unknownQuotaGuildCount: quotaChecked ? unions.filter(union => !union.quotaStatus || union.quotaStatus === 'unknown').length : null,
    estimatedAccountCount: available ? data.summary.estimatedAccounts : null,
    unassignedRegionCount: available ? data.summary.unassignedRegions : null,
    distributionRegions: available ? filterAdminRatingDistributionRegions(data.regions, options) : [],
    regions: available ? matchingRegions.slice(0, limit).map((region) => ({
      ...region,
      statusLabel: regionStatusLabel(region),
      statusExplanation: regionStatusExplanation(region),
      ...mountainRangeLabels(region),
      serverRangeLabel: serverRangeLabel(region),
      ratedRatio: memberRatingRatio(region),
      needsAttention: regionNeedsAttention(region),
    })) : [],
    totalFilteredRegionCount: available ? matchingRegions.length : 0,
    hasMore: available && matchingRegions.length > limit,
  }
}
