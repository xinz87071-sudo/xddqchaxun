import { classifyCrossAccountLoginState } from '../localData/crossAccountState'
import type { ManualRatingScope, SafeCrossAccount } from '../localData/types'
import type { MountainRangeValue } from './mountainRange'

export type AccountPoolStatusFilter = 'all' | 'available' | 'unavailable' | 'risk' | 'rating'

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
  return accounts.filter((account) => {
    const loginState = classifyCrossAccountLoginState(account)
    const statusMatches = options.status === 'all'
      || (options.status === 'available' && loginState === 'available')
      || (options.status === 'unavailable' && loginState !== 'available')
      || (options.status === 'risk' && loginState === 'risk')
      || (options.status === 'rating' && account.ratingAccount === true)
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
}
