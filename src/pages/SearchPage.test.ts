import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./SearchPage.tsx', import.meta.url)), 'utf8')
const crossPage = fs.readFileSync(fileURLToPath(new URL('./CrossServersPage.tsx', import.meta.url)), 'utf8')
const styles = fs.readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

describe('SearchPage cross integration', () => {
  it('starts cross-only searches without waiting for member history or reusing legacy minimal region metadata', () => {
    expect(source).toContain("if (!submitted || scope === 'regions')")
    expect(source).toContain('fetchOwnedCrossRegions({ query: query.trim(), offset: crossOffset, limit: CROSS_SEARCH_PAGE_SIZE }')
    expect(source).toContain('controller.abort()')
    expect(source).not.toContain('data.regions.map')
    expect(source).not.toContain('all: true')
    expect(source).toContain('<SearchCrossResults')
    expect(crossPage).toContain('<CrossRegionCard')
  })

  it('retains separate member/cross pagination and the current typed query when choosing a scope', () => {
    expect(source).toContain("params.get('cross_offset')")
    expect(source).toContain("next.set('cross_offset', String(nextCrossOffset))")
    expect(source).toContain('setSearchParams(input.trim(), item.value)')
    expect(source).toContain('setParams(withCrossSearchOffset(params, nextOffset))')
  })

  it('requires a non-empty trimmed keyword before rendering or requesting cross results', () => {
    expect(source).toContain('const submitted = appliedFilters == null || hasSearchCriteria(query, scope, appliedFilters)')
    expect(source).toContain('Boolean(query.trim()) && appliedFilters != null && canSearchCrossRegions(scope, appliedFilters)')
    expect(source).toContain('if (!submitted || !crossVisible)')
    expect(source).toContain('{submitted && loading && !data?.members.length && !alliancesReady &&')
    expect(source).toContain('{submitted && (data || crossData) && !loading && !crossLoading &&')
    expect(source).toContain('{submitted && data && (')
  })

  it('hides the background batch-loading notice without changing progressive result handling', () => {
    expect(source).not.toContain('已显示先到达的结果，正在获取后续批次')
    expect(source).toContain('loading && !data?.members.length && !alliancesReady')
    expect(source).toContain('搜索中…')
    expect(source).toContain('applyLocalSearchChunk(previous, chunk)')
  })

  it('uses the cross page desktop and mobile card styles on search instead of a clipped table', () => {
    expect(styles).toContain('.main-search .distribution-region-heading,')
    expect(styles).toContain('.main-search .distribution-table,\n  .main-cross-servers .distribution-table {\n    min-width: 0;')
    expect(styles).toContain('.main-search .distribution-alliance-row,')
    expect(styles).toContain('"rank name power"')
    expect(styles).toContain('"rank id server"')
  })
})
