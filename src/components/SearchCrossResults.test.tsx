import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BrowserRouter } from '../router'
import type { OwnedCrossRegionsResponse } from '../localData/client'
import { CrossRegionCard } from './CrossRegionCard'
import { SearchCrossResults } from './SearchCrossResults'

const data: OwnedCrossRegionsResponse = {
  total: 1, offset: 0, limit: 50, mountains: { minSid: 721, maxSid: 724, names: [] },
  rows: [{ id: 1048, sourceRegionIds: [1048, 1049], label: '衔月山13-婆娑山-玄紫山4',
    minSid: 722, maxSid: 724, size: 32, bandLabel: '32合区', collectedAt: null,
    alliances: [
      { id: '1049:31144645414', name: 'AK·仙雾', unionId: '31144645414', sourceRegionId: 1049,
        rank: 1, memberCount: 62, totalPower: '86760000000000', allianceTag: { name: 'AK', color: '#ff3366' } },
      { id: '1048:31144475621', name: 'AK·倚楼观雨', unionId: '31144475621', sourceRegionId: 1048,
        rank: 2, memberCount: 55, totalPower: '58970000000000', allianceTag: null },
    ],
  }],
}

function render(input: { data?: OwnedCrossRegionsResponse | null; loading?: boolean; error?: string | null; offset?: number } = {}) {
  return renderToStaticMarkup(<BrowserRouter ssrPath="/search">
    <SearchCrossResults data={input.data === undefined ? data : input.data} loading={input.loading ?? false}
      error={input.error ?? null} offset={input.offset ?? 0} onPageChange={() => {}} onRetry={() => {}} />
  </BrowserRouter>)
}

describe('cross-server search cards', () => {
  it('renders the identical shared cross card, retaining all alliances and source links', () => {
    const markup = render()
    const sharedCard = renderToStaticMarkup(<BrowserRouter ssrPath="/search"><CrossRegionCard region={data.rows[0]} /></BrowserRouter>)
    expect(markup).toContain(sharedCard)
    expect(markup).toContain('跨服 (1)')
    expect(markup).toContain('32合区')
    expect(markup).toContain('AK·仙雾')
    expect(markup).toContain('AK·倚楼观雨')
    expect(markup).toContain('href="/guild/cross/1049/31144645414"')
    expect(markup).toContain('href="/guild/cross/1048/31144475621"')
  })

  it.each(['refreshing', 'refreshFailed'] as const)('keeps cards without a snapshot notice when %s', (status) => {
    const markup = render({ data: { ...data, projection: {
      builtAt: '2026-10-19T15:05:29Z', refreshing: false, refreshFailed: false, [status]: true,
    } } })
    expect(markup).toContain('AK·仙雾')
    expect(markup).not.toContain('跨服数据正在后台更新')
    expect(markup).not.toContain('后台更新暂未成功')
    expect(markup).not.toContain('最近完整快照')
    expect(markup).not.toContain('distribution-update-note')
  })

  it('does not declare an empty result before the cross request finishes or after an error', () => {
    const loading = render({ data: null, loading: true })
    expect(loading).toContain('搜索跨服中…')
    expect(loading).not.toContain('未找到匹配跨服')
    const failed = render({ data: null, error: '跨服查询失败' })
    expect(failed).toContain('role="alert"')
    expect(failed).toContain('重试')
    expect(failed).not.toContain('未找到匹配跨服')
    expect(render({ data: { ...data, rows: [], total: 0 } })).toContain('未找到匹配跨服')
  })

  it('uses independent cross pagination and disables buttons at the ends', () => {
    const first = render({ data: { ...data, total: 51 } })
    expect(first).toContain('aria-label="跨服结果分页"')
    expect(first).toContain('跨服上一页" disabled=""')
    expect(first).toContain('<span>1 / 2</span>')
    const last = render({ data: { ...data, total: 51 }, offset: 50 })
    expect(last).toContain('跨服下一页" disabled=""')
    expect(last).toContain('<span>2 / 2</span>')
    expect(render()).not.toContain('跨服结果分页')
  })
})
