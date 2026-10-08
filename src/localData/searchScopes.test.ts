import { describe, expect, it } from 'vitest'
import { canSearchCrossRegions, readSearchOffset, readSearchScope, SEARCH_SCOPES, submittedSearchScope, withCrossSearchOffset } from './searchScopes'

describe('search scopes', () => {
  it('adds an explicit cross-server scope without changing the existing URL values', () => {
    expect(SEARCH_SCOPES).toEqual([
      { value: 'all', label: '全部' }, { value: 'regions', label: '跨服' },
      { value: 'alliances', label: '妖盟' }, { value: 'members', label: '成员' },
    ])
    expect(readSearchScope('regions')).toBe('regions')
    expect(readSearchScope('members')).toBe('members')
    expect(readSearchScope('unknown')).toBe('all')
    expect(readSearchScope(null)).toBe('all')
  })

  it('does not redirect an explicit cross search into personal member search', () => {
    const filters = { servers: [3114415], unions: ['31144154987'] }
    expect(submittedSearchScope('regions', filters)).toBe('regions')
    expect(submittedSearchScope('all', filters)).toBe('members')
    expect(submittedSearchScope('all', {})).toBe('all')
  })

  it('includes cross cards in all results without applying personal filters to cross bounds', () => {
    expect(canSearchCrossRegions('all', {})).toBe(true)
    expect(canSearchCrossRegions('regions', { servers: [3114415] })).toBe(true)
    expect(canSearchCrossRegions('all', { servers: [3114415] })).toBe(false)
    expect(canSearchCrossRegions('all', { conditions: [{ field: 'power', op: 'gte', value: '1' }] })).toBe(false)
    expect(canSearchCrossRegions('members', {})).toBe(false)
    expect(canSearchCrossRegions('alliances', {})).toBe(false)
  })

  it('rejects malformed and negative independent cross pagination offsets', () => {
    expect(readSearchOffset('50')).toBe(50)
    for (const value of [null, '', '-1', 'NaN', 'Infinity', '3.5', '9007199254740993']) {
      expect(readSearchOffset(value)).toBe(0)
    }
  })

  it('changes cross pages without changing the member offset or raw applied filters', () => {
    const params = new URLSearchParams({ q: '雁霞山', run: '1', filters: '{}', offset: '100' })
    const next = withCrossSearchOffset(params, 50)
    expect(next.get('cross_offset')).toBe('50')
    expect(next.get('offset')).toBe('100')
    expect(next.get('filters')).toBe('{}')
    expect(next.get('q')).toBe('雁霞山')
    expect(params.has('cross_offset')).toBe(false)
    expect(withCrossSearchOffset(next, 0).has('cross_offset')).toBe(false)
  })
})
