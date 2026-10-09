import fs from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { MEMBER_FILTER_FIELDS, MEMBER_FILTER_OPS } from '../src/localData/memberSearchFilters'

function fixture(requestError?: unknown) {
  // The native Page API is the only mocked boundary; its handlers execute unchanged.
  let page: any
  const requests: URL[] = []
  vm.runInNewContext(fs.readFileSync(new URL('./pages/search/index.js', import.meta.url), 'utf8'), {
    Page: (definition: unknown) => { page = definition },
    require: (name: string) => name.endsWith('/api') ? { get: async (url: string) => {
      requests.push(new URL(url, 'http://fixture'))
      if (requestError) throw requestError
      if (url.includes('batch=1') || url.includes('options=1')) return { servers: [{ id: 310001, label: '蓬莱山1服' }, { id: 310002, label: '蓬莱山2服' }], unresolved: [{ input: '未知山1服', reason: '目录未找到该区服' }], duplicateCount: 1 }
      return { members: [], alliances: [], regions: [], memberTotal: 101 }
    } } : name.endsWith('/auth') ? { ensureLogin: async () => {} } : { formatNumber: String, formatPower: String },
    setTimeout, clearTimeout,
  })
  page.setData = (patch: object, callback?: () => void) => { Object.assign(page.data, patch); callback?.() }
  return { page, requests }
}

describe('mini custom member search', () => {
  it('shares dimensions and typography between condition pickers and numeric fields', () => {
    const markup = fs.readFileSync(new URL('./pages/search/index.wxml', import.meta.url), 'utf8')
    const css = fs.readFileSync(new URL('./pages/search/index.wxss', import.meta.url), 'utf8')
    expect(markup.match(/class="filter-control"/g)).toHaveLength(2)
    expect(markup.match(/class="filter-control filter-value-input"/g)).toHaveLength(2)
    const rule = css.match(/\.filter-control\s*\{([^}]+)\}/)![1]
    for (const declaration of ['height: 68rpx', 'box-sizing: border-box', 'font-size: 25rpx', 'padding: 0 14rpx']) expect(rule).toContain(declaration)
    expect(css).toMatch(/\.filter-values\s*\{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
  })
  it('keeps the complete search label centered without native button padding', () => {
    const markup = fs.readFileSync(new URL('./pages/search/index.wxml', import.meta.url), 'utf8')
    const css = fs.readFileSync(new URL('./pages/search/index.wxss', import.meta.url), 'utf8')
    expect(markup).toMatch(/class="search-button"[^>]*>搜索<\/button>/)
    const rule = css.match(/\.search-button\s*\{([^}]+)\}/)![1]
    for (const declaration of ['padding: 0', 'display: flex', 'align-items: center', 'justify-content: center', 'white-space: nowrap', 'box-sizing: border-box']) {
      expect(rule).toContain(declaration)
    }
  })
  it('defaults to power descending on first search and after resetting filters', async () => {
    const { page, requests } = fixture()
    page.data.input = '测试妖盟'
    page.data.scope = 'alliances'
    await page.search()
    expect(JSON.parse(requests[0].searchParams.get('filters')!)).toMatchObject({ sort: 'power', direction: 'desc' })
    page.data.sortIndex = 1
    page.data.directionIndex = 0
    page.resetFilters()
    page.data.input = '测试妖盟'
    page.data.scope = 'alliances'
    await page.search()
    expect(JSON.parse(requests[1].searchParams.get('filters')!)).toMatchObject({ sort: 'power', direction: 'desc' })
  })
  it('merges a pasted batch without losing selections and retains unresolved text', async () => {
    const { page, requests } = fixture()
    page.data.selectedServers = [{ id: 310001, label: '蓬莱山1服' }]
    page.data.batchText = '蓬莱山1服蓬莱山2服 未知山1服'
    await page.addBatch()
    expect(requests[0].searchParams.get('text')).toBe('蓬莱山1服蓬莱山2服 未知山1服')
    expect(page.data.selectedServers.map((row: { id: number }) => row.id)).toEqual([310001, 310002])
    expect(page.data.batchReport.added).toBe(1)
    expect(page.data.batchReport.skipped).toBe(2)
    expect(page.data.batchText).toBe('未知山1服')
    page.resetFilters()
    expect(page.data.batchText).toBe('')
  })
  it.each([
    [401, '登录已失效，请重新登录后重试'],
    [403, '请先绑定具有搜索权限的网站账号'],
    [400, '区服列表无效，请检查格式和长度'],
    [429, '请求过于频繁，请稍后重试'],
    [500, '批量识别暂时不可用，请稍后重试'],
  ])('handles batch HTTP %s without exposing internal errors', async (status, expected) => {
    const { page } = fixture({ response: { status, data: { message: 'private backend detail' } } })
    page.data.batchText = '蓬莱山1服'
    await page.addBatch()
    expect(page.data.batchError).toBe(expected)
    expect(page.data.batchText).toBe('蓬莱山1服')
    expect(page.data.batchPending).toBe(false)
  })
  it('automatically selects an exact typed server so keyword is optional', async () => {
    const { page } = fixture()
    page.data.serverInput = '蓬莱山1服'
    await page.onServerInput({ detail: { value: '蓬莱山1服' } })
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(page.data.selectedServers.map((row: { id: number }) => row.id)).toEqual([310001])
  })
  it('keeps field and operator definitions consistent with the website', () => {
    const { page } = fixture()
    expect(JSON.parse(JSON.stringify(page.data.fields))).toEqual(MEMBER_FILTER_FIELDS)
    expect(JSON.parse(JSON.stringify(page.data.operators))).toEqual(MEMBER_FILTER_OPS)
  })
  it('submits multi-server custom conditions without needing a keyword and paginates on the server', async () => {
    const { page, requests } = fixture()
    page.data.selectedServers = [{ id: 311099 }, { id: 311100 }]
    page.addCondition()
    page.changeCondition({ currentTarget: { dataset: { index: 0, key: 'value' } }, detail: { value: '20' } })
    await page.search()
    expect(JSON.parse(requests[0].searchParams.get('filters')!)).toMatchObject({ servers: [311099, 311100], conditions: [{ field: 'power', op: 'gt', value: '20' }] })
    expect(requests[0].searchParams.get('scope')).toBe('members')
    await page.nextPage()
    expect(requests[1].searchParams.get('offset')).toBe('50')
    expect(page.data.page).toBe(2)
    page.removeCondition({ currentTarget: { dataset: { index: 0 } } })
    expect(page.data.conditions).toHaveLength(0)
  })
  it('does not submit blank or invalid thresholds', async () => {
    const { page, requests } = fixture()
    page.addCondition()
    await page.search()
    expect(requests).toHaveLength(0)
    expect(page.data.filterError).not.toBe('')
  })
})
