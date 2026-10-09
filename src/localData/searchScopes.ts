import type { MemberSearchFilters } from './memberSearchFilters'
import type { LocalSearchScope } from './types'

export const CROSS_SEARCH_PAGE_SIZE = 50

export const SEARCH_SCOPES: Array<{ value: LocalSearchScope; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'regions', label: '跨服' },
  { value: 'alliances', label: '妖盟' },
  { value: 'members', label: '成员' },
]

export function readSearchScope(value: string | null): LocalSearchScope {
  return SEARCH_SCOPES.some((scope) => scope.value === value) ? value as LocalSearchScope : 'all'
}

export function readSearchOffset(value: string | null): number {
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : 0
}

export function withCrossSearchOffset(params: URLSearchParams, offset: number): URLSearchParams {
  const next = new URLSearchParams(params)
  const validOffset = readSearchOffset(String(offset))
  if (validOffset) next.set('cross_offset', String(validOffset))
  else next.delete('cross_offset')
  return next
}

function hasMemberFilters(filters: MemberSearchFilters): boolean {
  return Boolean(filters.servers?.length || filters.unions?.length || filters.conditions?.length)
}

export function hasSearchCriteria(query: string, scope: LocalSearchScope, filters: MemberSearchFilters): boolean {
  // A scope change, pagination or default sorting is not a search condition.
  // Cross search currently accepts keywords only; it cannot apply member filters.
  return Boolean(query.trim()) || (scope !== 'regions' && hasMemberFilters(filters))
}

export function submittedSearchScope(scope: LocalSearchScope, filters: MemberSearchFilters): LocalSearchScope {
  // Personal attribute/server filters must never redirect an explicit cross search.
  return scope !== 'regions' && hasMemberFilters(filters) ? 'members' : scope
}

export function canSearchCrossRegions(scope: LocalSearchScope, filters: MemberSearchFilters): boolean {
  // These filters describe individual players, not current cross-region bounds.
  return scope === 'regions' || (scope === 'all' && !hasMemberFilters(filters))
}
