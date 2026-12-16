import type { MountainRangeCatalog, MountainRangeValue } from '../components/mountainRange'
import type { LocalRankingBoard, LocalRankingSort } from '../localData/types'
import type { RankingAttributeMode } from '../localData/rankingAttributes'
import type { RealmFilterKey } from '../utils/realm'

export const EMPTY_RANKING_MOUNTAIN_CATALOG: MountainRangeCatalog = {
  minSid: 1,
  maxSid: 1,
  names: [],
}

export type RankingMountainRangeRequest = Partial<MountainRangeValue>

export function rankingRequestKey(input: {
  board: LocalRankingBoard
  sort: LocalRankingSort
  trim: number
  allianceTags: readonly string[]
  realm: RealmFilterKey
  attributeMode: RankingAttributeMode
  direction: 'desc'
  growthDays?: number
  range: RankingMountainRangeRequest | null
  premiumAllowed: boolean
}) {
  return JSON.stringify([
    input.board,
    input.sort,
    input.trim,
    input.allianceTags,
    input.realm,
    input.attributeMode,
    input.direction,
    input.growthDays ?? 30,
    input.premiumAllowed,
    input.range?.minSid ?? null,
    input.range?.maxSid ?? null,
  ])
}

function parsePositiveInteger(value: string | null): number | null {
  if (value == null || !/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

/** Read valid positive ranking sid endpoints from the URL, preserving one-sided ranges. */
export function parseRankingMountainRange(params: URLSearchParams): RankingMountainRangeRequest | null {
  const minSid = parsePositiveInteger(params.get('sid_min'))
  const maxSid = parsePositiveInteger(params.get('sid_max'))
  if (minSid == null && maxSid == null) return null

  if (minSid != null && maxSid != null) {
    return minSid <= maxSid
      ? { minSid, maxSid }
      : { minSid: maxSid, maxSid: minSid }
  }
  if (minSid != null) return { minSid }
  if (maxSid != null) return { maxSid }
  return null
}

export function hasRankingMountainRangeParams(params: URLSearchParams) {
  return params.has('sid_min') || params.has('sid_max')
}

/** True when each present URL endpoint is valid, unique, and canonically ordered. */
export function isCanonicalRankingMountainRangeParams(
  params: URLSearchParams,
  range: RankingMountainRangeRequest | null,
) {
  if (!hasRankingMountainRangeParams(params)) return true
  const endpointIsCanonical = (key: 'sid_min' | 'sid_max', value: number | undefined) => {
    if (value == null) return !params.has(key)
    return params.getAll(key).length === 1 && params.get(key) === String(value)
  }
  return endpointIsCanonical('sid_min', range?.minSid)
    && endpointIsCanonical('sid_max', range?.maxSid)
}

export function normalizeRankingMountainRange(
  range: MountainRangeValue,
  catalog: MountainRangeCatalog,
): MountainRangeValue {
  const minSid = Math.min(catalog.maxSid, Math.max(catalog.minSid, Math.trunc(range.minSid)))
  const maxSid = Math.min(catalog.maxSid, Math.max(catalog.minSid, Math.trunc(range.maxSid)))
  return minSid <= maxSid
    ? { minSid, maxSid }
    : { minSid: maxSid, maxSid: minSid }
}

export function resolveRankingMountainRange(
  range: RankingMountainRangeRequest | null,
  catalog: MountainRangeCatalog,
): MountainRangeValue {
  return normalizeRankingMountainRange({
    minSid: range?.minSid ?? catalog.minSid,
    maxSid: range?.maxSid ?? catalog.maxSid,
  }, catalog)
}

/** Update only the rankings sid parameters; all unrelated query state is preserved. */
export function setRankingMountainRangeParams(
  params: URLSearchParams,
  range: RankingMountainRangeRequest | null,
) {
  const next = new URLSearchParams(params)
  if (range?.minSid != null) next.set('sid_min', String(range.minSid))
  else next.delete('sid_min')
  if (range?.maxSid != null) next.set('sid_max', String(range.maxSid))
  else next.delete('sid_max')
  return next
}
