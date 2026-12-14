import { beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  params: new URLSearchParams(),
  setParams: vi.fn(),
  fetchLocalSearchProgressive: vi.fn(),
  fetchOwnedCrossRegions: vi.fn(),
  stateUpdates: [] as unknown[],
  stateIndex: 0,
  stateSeeds: [] as unknown[],
}))

// Run the page effects synchronously without adding a DOM or React testing dependency.
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useEffect: (effect: () => unknown) => { effect() },
    useMemo: (factory: () => unknown) => factory(),
    useState: (initial: unknown) => {
      const setState = vi.fn((value: unknown) => { harness.stateUpdates.push(value) })
      const initialValue = typeof initial === 'function' ? (initial as () => unknown)() : initial
      const stateValue = harness.stateIndex < harness.stateSeeds.length ? harness.stateSeeds[harness.stateIndex] : initialValue
      harness.stateIndex += 1
      return [stateValue, setState]
    },
  }
})

vi.mock('../router', () => ({
  Link: () => null,
  useSearchParams: () => [harness.params, harness.setParams],
}))
vi.mock('../localData/client', () => ({
  newPointsVisit: () => 'fixture-search-visit',
  fetchLocalSearchProgressive: harness.fetchLocalSearchProgressive,
  fetchOwnedCrossRegions: harness.fetchOwnedCrossRegions,
}))
vi.mock('../components/PowerText', () => ({ PowerText: () => null }))
vi.mock('../components/MemberSearchFilters', () => ({ MemberSearchFilters: () => null }))
vi.mock('../components/SearchCrossResults', () => ({ SearchCrossResults: () => null }))
// The page now reads auth context; this no-DOM harness must stub that hook too.
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: null }) }))

import { SearchPage } from './SearchPage'

type ElementLike = { type?: unknown; props?: Record<string, unknown> }

function findElement(root: unknown, predicate: (element: ElementLike) => boolean): ElementLike | null {
  if (root == null || typeof root !== 'object') return null
  const element = root as ElementLike
  if (predicate(element)) return element
  const children = element.props?.children
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findElement(child, predicate)
    if (found) return found
  }
  return null
}

function renderPage(): unknown {
  // Hooks and effects are mocked above; calling the component directly yields its real element tree.
  harness.stateIndex = 0
  return SearchPage()
}

beforeEach(() => {
  harness.params = new URLSearchParams()
  harness.setParams.mockReset()
  harness.fetchLocalSearchProgressive.mockReset().mockResolvedValue(undefined)
  harness.fetchOwnedCrossRegions.mockReset().mockResolvedValue({ total: 0, offset: 0, limit: 50, mountains: { minSid: 0, maxSid: 0, names: [] }, rows: [] })
  harness.stateUpdates.length = 0
  harness.stateIndex = 0
  harness.stateSeeds.length = 0
})

describe('SearchPage empty-search request guard', () => {
  it('does not fetch any results for an untouched empty search', () => {
    renderPage()
    expect(harness.fetchLocalSearchProgressive).not.toHaveBeenCalled()
    expect(harness.fetchOwnedCrossRegions).not.toHaveBeenCalled()
  })

  it('does not fetch for a whitespace-only URL keyword', () => {
    harness.params = new URLSearchParams({ q: ' \t\n ' })
    renderPage()
    expect(harness.fetchOwnedCrossRegions).not.toHaveBeenCalled()
    expect(harness.fetchLocalSearchProgressive).not.toHaveBeenCalled()
  })

  it('does not display a stale loading status for an empty search', () => {
    harness.stateSeeds[0] = { servers: [], unions: [], conditions: [], sort: 'default', direction: 'desc' }
    harness.stateSeeds[1] = 0
    harness.stateSeeds[2] = ''
    harness.stateSeeds[3] = null
    harness.stateSeeds[4] = true
    const page = renderPage()
    expect(findElement(page, (element) => element.props?.role === 'status')).toBeNull()
  })

  it('requests cross results for a real keyword and trims the submitted query', () => {
    harness.params = new URLSearchParams({ q: '  雁霞山  ' })
    renderPage()
    expect(harness.fetchOwnedCrossRegions).toHaveBeenCalledOnce()
    expect(harness.fetchOwnedCrossRegions.mock.calls[0]?.[0]).toMatchObject({ query: '雁霞山', offset: 0, limit: 50 })
    expect(harness.fetchLocalSearchProgressive).toHaveBeenCalledOnce()
  })

  it('keeps filter-only member searches without requesting all cross regions', () => {
    harness.params = new URLSearchParams({ filters: JSON.stringify({ servers: [3114415] }) })
    renderPage()
    expect(harness.fetchLocalSearchProgressive).toHaveBeenCalledOnce()
    expect(harness.fetchLocalSearchProgressive.mock.calls[0]?.slice(0, 4)).toEqual([
      '', 'all', 50, { servers: [3114415], unions: [], conditions: [], sort: 'default', direction: 'desc' },
    ])
    expect(harness.fetchOwnedCrossRegions).not.toHaveBeenCalled()
  })

  it('preserves invalid-filter validation instead of turning the error path into a broad search', () => {
    harness.params = new URLSearchParams({ filters: '[]' })
    renderPage()
    expect(harness.stateUpdates).toContain('筛选条件格式错误')
    expect(harness.fetchOwnedCrossRegions).not.toHaveBeenCalled()
    expect(harness.fetchLocalSearchProgressive).not.toHaveBeenCalled()
  })

  it('hides old result data and hit counts when the current query is empty', () => {
    harness.stateSeeds[0] = { servers: [], unions: [], conditions: [], sort: 'default', direction: 'desc' }
    harness.stateSeeds[3] = { alliances: [], members: [], memberTotal: 0 }
    harness.stateSeeds[8] = { total: 826 }
    const page = renderPage()
    expect(findElement(page, (element) => element.props?.className === 'search-results')).toBeNull()
    expect(findElement(page, (element) => element.props?.className === 'search-result-count')).toBeNull()
  })

  it('does not fetch all cross regions when switching an empty query to the cross scope', () => {
    const page = renderPage()
    const crossTab = findElement(page, (element) => element.type === 'button'
      && element.props?.role === 'tab' && element.props.children === '跨服')
    expect(crossTab).not.toBeNull()
    ;(crossTab?.props?.onClick as (() => void) | undefined)?.()

    const nextParams = harness.setParams.mock.calls[0]?.[0] as URLSearchParams | undefined
    expect(nextParams?.get('scope')).toBe('regions')
    harness.params = new URLSearchParams(nextParams)
    renderPage()

    expect(harness.fetchOwnedCrossRegions).not.toHaveBeenCalled()
    expect(harness.fetchLocalSearchProgressive).not.toHaveBeenCalled()
  })

  it('resetting a submitted query returns to the no-request empty state', () => {
    harness.params = new URLSearchParams({ q: '雁霞山', run: '1' })
    const page = renderPage()
    const reset = findElement(page, (element) => element.type === 'button' && element.props?.['aria-label'] === '重置全部筛选')
    expect(reset).not.toBeNull()
    ;(reset?.props?.onClick as (() => void) | undefined)?.()

    const resetParams = harness.setParams.mock.calls[0]?.[0] as URLSearchParams | undefined
    expect(resetParams?.toString()).toBe('')
    harness.params = new URLSearchParams(resetParams)
    harness.fetchLocalSearchProgressive.mockClear()
    harness.fetchOwnedCrossRegions.mockClear()
    renderPage()

    expect(harness.fetchOwnedCrossRegions).not.toHaveBeenCalled()
    expect(harness.fetchLocalSearchProgressive).not.toHaveBeenCalled()
  })
})
