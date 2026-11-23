import { classifyCrossAccountLoginState } from '../localData/crossAccountState'
import type { ManualRatingMissingRange, ManualRatingScope, SafeCrossAccount } from '../localData/types'
import { mergeManualRatingRangesAcrossNoTargetGaps } from './manualRatingBackfillViewModel'
import type { MountainRangeValue } from './mountainRange'

export type AccountPoolStatusFilter = 'all' | 'available' | 'verified' | 'unavailable' | 'risk' | 'rating' | 'player-submitted'

type PlayerSubmittedAccount = SafeCrossAccount & {
  playerSubmittedAt?: string | null
}

/**
 * Player-submitted accounts are identified by the submission timestamp.  Keep
 * this small compatibility projection here so the view model remains usable
 * while older API responses (and older local type declarations) omit the
 * optional field.
 */
export function getPlayerSubmittedAt(account: SafeCrossAccount): string | null {
  const value = (account as PlayerSubmittedAccount).playerSubmittedAt
  return typeof value === 'string' && value.trim() ? value : null
}

export function isPlayerSubmittedAccount(account: SafeCrossAccount): boolean {
  return getPlayerSubmittedAt(account) !== null
}

function playerSubmissionSortValue(account: SafeCrossAccount): number {
  const value = getPlayerSubmittedAt(account)
  if (!value) return Number.NEGATIVE_INFINITY
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY
}

function formatMountainSid(value: number) {
  return String(value).padStart(3, '0')
}

export function formatAccountHomeMountain(account: Pick<SafeCrossAccount, 'homeMountainSid' | 'homeMountainName'>) {
  const sid = account.homeMountainSid
  if (!Number.isSafeInteger(sid) || Number(sid) <= 0) return '未知'
  const name = String(account.homeMountainName || '').trim()
  const mountainName = name ? (name.endsWith('山') ? name : `${name}山`) : '山头'
  return `${formatMountainSid(Number(sid))} ${mountainName}`
}

export function formatManualRatingScope(scope: ManualRatingScope | null | undefined) {
  if (!scope) return '未配置'
  return `${formatMountainSid(scope.minSid)}–${formatMountainSid(scope.maxSid)} 山头`
}

function formatMountainRanges(ranges: readonly ManualRatingMissingRange[]) {
  if (!ranges.length) return '无'
  return ranges.map((range) => (
    range.minSid === range.maxSid ? String(range.minSid) : `${range.minSid}–${range.maxSid}`
  )).join('、')
}

export function formatRatingCoverageRanges(
  incompleteRanges: readonly ManualRatingMissingRange[] = [],
  noTargetRanges: readonly ManualRatingMissingRange[] = [],
) {
  return formatMountainRanges(mergeManualRatingRangesAcrossNoTargetGaps(incompleteRanges, noTargetRanges))
}

function positiveIntegerSortValue(value: number | null | undefined): number {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : Number.POSITIVE_INFINITY
}

export function sortCrossAccountsByHomeMountain(accounts: readonly SafeCrossAccount[]): SafeCrossAccount[] {
  return [...accounts].sort((left, right) => (
    positiveIntegerSortValue(left.homeMountainSid) - positiveIntegerSortValue(right.homeMountainSid)
    || positiveIntegerSortValue(left.serverId) - positiveIntegerSortValue(right.serverId)
    || (left.crossServerName || left.label).localeCompare(right.crossServerName || right.label, 'zh-CN')
    || left.id.localeCompare(right.id)
  ))
}

export function filterCrossAccounts(
  accounts: readonly SafeCrossAccount[],
  options: {
    query: string
    status: AccountPoolStatusFilter
    range: MountainRangeValue
    catalogRange: MountainRangeValue
  },
) {
  const normalized = options.query.trim().toLocaleLowerCase()
  const includesFullRange = options.range.minSid <= options.catalogRange.minSid
    && options.range.maxSid >= options.catalogRange.maxSid
  const filtered = accounts.filter((account) => {
    const loginState = classifyCrossAccountLoginState(account)
    const statusMatches = options.status === 'all'
      || (options.status === 'available' && (loginState === 'available' || loginState === 'verified'))
      || (options.status === 'verified' && loginState === 'verified')
      || (options.status === 'unavailable' && loginState !== 'available' && loginState !== 'verified')
      || (options.status === 'risk' && loginState === 'risk')
      || (options.status === 'rating' && account.ratingAccount === true)
      || (options.status === 'player-submitted' && isPlayerSubmittedAccount(account))
    const sid = account.homeMountainSid
    const rangeMatches = Number.isSafeInteger(sid) && Number(sid) > 0
      ? Number(sid) >= options.range.minSid && Number(sid) <= options.range.maxSid
      : includesFullRange
    const queryMatches = !normalized || [
      account.id,
      account.label,
      account.crossServerName,
      account.regionId,
      account.serverRange,
      account.lastError,
      formatAccountHomeMountain(account),
      Number.isSafeInteger(sid) && Number(sid) > 0 ? formatMountainSid(Number(sid)) : '',
    ].some((value) => String(value || '').toLocaleLowerCase().includes(normalized))
    return statusMatches && rangeMatches && queryMatches
  })

  if (options.status !== 'player-submitted') return filtered
  return [...filtered].sort((left, right) => (
    playerSubmissionSortValue(right) - playerSubmissionSortValue(left)
    || left.id.localeCompare(right.id)
  ))
}
