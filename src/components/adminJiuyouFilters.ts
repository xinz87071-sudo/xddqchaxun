import type { JiuyouCapture, JiuyouGroupCapture } from '../localData/types'

export type JiuyouSettlementFilter = 'all' | 'unsettled'

export interface JiuyouAdminCaptureFilters {
  eventMonth: string
  weekIndex: number
  zone: number | null
  settlement: JiuyouSettlementFilter
}

export interface FilteredAdminJiuyouCapture {
  capture: JiuyouCapture
  groups: JiuyouGroupCapture[]
}

/** Mirrors the server-side automatic settlement invariant without exposing admin-only data. */
export function isAdminJiuyouGroupSettled(group: JiuyouGroupCapture): boolean {
  if (group.alliances.length !== 12) return false
  const unionIds = new Set<string>()
  const finalRanks = new Set<number>()
  for (const alliance of group.alliances) {
    const unionId = alliance.unionId.trim()
    const finalRank = alliance.finalRank
    if (!unionId || unionIds.has(unionId) || typeof finalRank !== 'number' || !Number.isInteger(finalRank) || finalRank < 1 || finalRank > 12 || finalRanks.has(finalRank)) {
      return false
    }
    unionIds.add(unionId)
    finalRanks.add(finalRank)
  }
  return finalRanks.size === 12
}

/** True when at least one alliance has a usable post-event rank or score, even if the group is incomplete. */
export function hasAdminJiuyouSettlementResult(group: JiuyouGroupCapture): boolean {
  return group.alliances.some((alliance) => (
    typeof alliance.finalRank === 'number'
      && Number.isInteger(alliance.finalRank)
      && alliance.finalRank >= 1
      && alliance.finalRank <= 12
  ) || (
    typeof alliance.weeklyPoints === 'number'
      && Number.isInteger(alliance.weeklyPoints)
      && alliance.weeklyPoints >= 1
      && alliance.weeklyPoints <= 12
  ))
}

export function filterAdminJiuyouCaptures(
  captures: JiuyouCapture[],
  filters: JiuyouAdminCaptureFilters,
): FilteredAdminJiuyouCapture[] {
  return captures.flatMap((capture) => {
    if (capture.eventMonth !== filters.eventMonth || capture.weekIndex !== filters.weekIndex) return []
    if (filters.zone != null && capture.zone !== filters.zone) return []
    const groups = filters.settlement === 'unsettled'
      ? capture.groups.filter((group) => !isAdminJiuyouGroupSettled(group))
      : capture.groups
    return groups.length ? [{ capture, groups }] : []
  })
}
