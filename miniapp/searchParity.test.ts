import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const root = path.dirname(fileURLToPath(import.meta.url))

function read(relative: string) {
  return fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/g, '\n')
}

function miniSearchPage(api: Record<string, any>) {
  let definition: Record<string, any> | null = null
  const navigation: string[] = []
  const context: Record<string, unknown> = {
    Page: (page: Record<string, any>) => { definition = page },
    wx: {
      navigateTo: ({ url }: { url: string }) => navigation.push(url),
      switchTab: vi.fn(),
    },
    module: { exports: {} },
    exports: {},
    require: (name: string) => {
      if (name.endsWith('/api')) return api
      if (name.endsWith('/auth')) return { ensureLogin: async () => {} }
      if (name.endsWith('/format')) return { formatNumber: String, formatPower: String }
      return { syncPage: () => {}, createShareMessage: () => ({}) }
    },
    setTimeout,
    clearTimeout,
  }
  vm.runInNewContext(read('pages/search/index.js'), context)
  if (!definition) throw new Error('Search page did not register')
  definition.setData = (patch: Record<string, unknown>, callback?: () => void) => { Object.assign(definition!.data, patch); callback?.() }
  return { page: definition, navigation }
}

function deferredApi() {
  const members: Array<Record<string, any>> = []
  const crosses: Array<Record<string, any>> = []
  function request(path: string, options?: any) {
    let resolve!: (value: unknown) => void
    let reject!: (error: unknown) => void
    const promise = new Promise((yes, no) => { resolve = yes; reject = no })
    const task = {
      path, options, promise, resolve, reject, aborted: false,
      abort() { this.aborted = true; this.reject({ name: 'AbortError', canceled: true }) },
    }
    return task
  }
  return {
    members,
    crosses,
    api: {
      getProgressiveSearch: vi.fn((path: string, options: any) => {
        const task = request(path, options)
        members.push(task)
        return task
      }),
      getCancelable: vi.fn((path: string) => {
        const task = request(path)
        crosses.push(task)
        return task
      }),
      get: vi.fn(async () => ({})),
    },
  }
}

async function flush() {
  await new Promise(resolve => setTimeout(resolve, 0))
}

function finishMember(request: Record<string, any>, q: string, options: {
  offset?: number
  alliances?: Array<Record<string, unknown>>
  members?: Array<Record<string, unknown>>
  total?: number
  scope?: string
  includeLightRegions?: boolean
} = {}) {
  request.options.onChunk({ type: 'meta', q, scope: options.scope || 'all', offset: options.offset || 0, limit: 50 })
  if (options.includeLightRegions) request.options.onChunk({ type: 'regions', rows: [{ id: 'lightweight-not-a-card' }] })
  if (options.alliances) request.options.onChunk({ type: 'alliances', rows: options.alliances })
  if (options.members) request.options.onChunk({ type: 'members', rows: options.members })
  request.options.onChunk({ type: 'member-total', total: options.total == null ? (options.members || []).length : options.total })
  request.options.onChunk({ type: 'done' })
  request.resolve({})
}

function finishCross(request: Record<string, any>, result: Record<string, any>) {
  request.resolve(result)
}

describe('miniapp search parity', () => {
  it('orders the four scopes and sends no request for blank/sort/offset-only submissions', async () => {
    const { api } = deferredApi()
    const { page } = miniSearchPage(api)
    expect(page.data.scopes.map((scope: any) => scope.label)).toEqual(['全部', '跨服', '妖盟', '成员'])

    page.data.input = '   '
    page.data.sortIndex = 4
    await page.search()
    page.changeSort({ currentTarget: { dataset: { key: 'sortIndex' } }, detail: { value: 1 } })
    await page.performSearch(50)
    await page.performCrossSearch(50)
    page.data.scope = 'regions'
    await page.search()
    expect(api.getProgressiveSearch).not.toHaveBeenCalled()
    expect(api.getCancelable).not.toHaveBeenCalled()
    expect(api.get).not.toHaveBeenCalled()
    expect(page.data.searched).toBe(false)
    expect(page.data.resultCount).toBe(0)
  })

  it('ignores residual member filters in explicit cross scope and searches valid filters without a keyword', async () => {
    const calls = deferredApi()
    const { page } = miniSearchPage(calls.api)
    page.data.input = '蓬莱山'
    page.data.scope = 'regions'
    page.data.selectedServers = [{ id: 310001 }]
    page.data.selectedGuilds = [{ id: 'hidden-guild' }]
    page.addCondition()
    // An invalid hidden condition is ignored by explicit regions, which accepts only q.
    const crossSearch = page.search()
    await flush()
    expect(calls.crosses).toHaveLength(1)
    expect(calls.crosses[0].path).toBe('/api/mini/data/cross/regions?q=%E8%93%AC%E8%8E%B1%E5%B1%B1&limit=50&offset=0')
    expect(calls.members).toHaveLength(0)
    finishCross(calls.crosses[0], { rows: [], total: 0, offset: 0, limit: 50 })
    await crossSearch

    page.data.input = ''
    page.data.scope = 'all'
    page.data.conditions = []
    const filtered = page.search()
    await flush()
    expect(calls.members).toHaveLength(1)
    expect(calls.members[0].path).toContain('scope=members')
    expect(calls.crosses).toHaveLength(1)
    finishMember(calls.members[0], '', { scope: 'members', members: [{ name: '筛选命中', playerId: 'p-filter' }], total: 1 })
    await filtered
    expect(page.data.scope).toBe('members')
    expect(page.data.members.map((row: any) => row.name)).toEqual(['筛选命中'])
  })

  it('runs independent cross and member searches, counts the cross total, renders full rows and pages independently', async () => {
    const calls = deferredApi()
    const { page, navigation } = miniSearchPage(calls.api)
    page.data.input = '蓬莱山'
    const search = page.search()
    await flush()
    expect(calls.members).toHaveLength(1)
    expect(calls.crosses).toHaveLength(1)
    expect(calls.crosses[0].path).toContain('/api/mini/data/cross/regions?q=%E8%93%AC%E8%8E%B1%E5%B1%B1&limit=50&offset=0')

    const fullRow = { id: 'display-region', label: '测试跨服', minSid: 1, maxSid: 200,
      alliances: [{ id: 'alliance-row', name: '真实妖盟', sourceRegionId: 77, unionId: 'u-9' }] }
    finishMember(calls.members[0], '蓬莱山', {
      alliances: [{ name: '搜索妖盟', regionId: 9, unionId: 'u-local' }],
      members: [{ name: '搜索成员', playerId: 'p-1' }], total: 61, includeLightRegions: true,
    })
    finishCross(calls.crosses[0], { rows: [fullRow], total: 101, offset: 0, limit: 50 })
    await search
    expect(page.data.crossRows).toEqual([fullRow])
    expect(page.data.crossRows[0]).toBe(fullRow)
    expect(page.data.resultCount).toBe(163) // cross total + member total + one alliance
    expect(page.data.resultCount).not.toBe(64) // ignores the /search lightweight regions event

    const markup = read('pages/search/index.wxml')
    const config = JSON.parse(read('pages/search/index.json'))
    expect(config.usingComponents['cross-region-card']).toBe('/components/cross-region-card/index')
    expect(markup).toContain('<cross-region-card region="{{item}}" bind:openguild="openGuild" />')
    page.openGuild({ detail: { row: { regionId: fullRow.alliances[0].sourceRegionId, unionId: fullRow.alliances[0].unionId } } })
    expect(navigation).toEqual(['/pages/guild-detail/index?regionId=77&unionId=u-9'])

    const memberPage = page.nextPage()
    await flush()
    expect(calls.members).toHaveLength(2)
    expect(calls.members[1].path).toContain('offset=50')
    expect(calls.crosses).toHaveLength(1)
    expect(page.data.crossTotal).toBe(101)
    finishMember(calls.members[1], '蓬莱山', { offset: 50, members: [{ name: '第二页', playerId: 'p-2' }], total: 61 })
    await memberPage
    expect(page.data.crossRows).toEqual([fullRow])
    expect(page.data.crossOffset).toBe(0)

    const crossPage = page.nextCrossPage()
    await flush()
    expect(calls.crosses).toHaveLength(2)
    expect(calls.crosses[1].path).toContain('offset=50')
    expect(calls.members).toHaveLength(2)
    finishCross(calls.crosses[1], { rows: [{ ...fullRow, id: 'second-page' }], total: 101, offset: 50, limit: 50 })
    await crossPage
    expect(page.data.crossPage).toBe(2)
    expect(page.data.offset).toBe(50)
  })

  it('aborts both superseded tasks, ignores late responses and cancels requests on hide', async () => {
    const calls = deferredApi()
    const { page } = miniSearchPage(calls.api)
    page.data.input = 'old'
    const oldSearch = page.search()
    await flush()
    const oldMember = calls.members[0]
    const oldCross = calls.crosses[0]

    page.data.input = 'new'
    const newSearch = page.search()
    await flush()
    expect(oldMember.aborted).toBe(true)
    expect(oldCross.aborted).toBe(true)
    expect(calls.members).toHaveLength(2)
    expect(calls.crosses).toHaveLength(2)
    oldMember.options.onChunk({ type: 'meta', q: 'old', scope: 'all', offset: 0, limit: 50 })
    oldMember.options.onChunk({ type: 'members', rows: [{ name: '过期成员' }] })
    oldCross.resolve({ rows: [{ id: 'stale' }], total: 999, offset: 0 })
    expect(page.data.members).toEqual([])
    expect(page.data.crossRows).toEqual([])

    const currentMember = calls.members[1]
    const currentCross = calls.crosses[1]
    page.onHide()
    expect(currentMember.aborted).toBe(true)
    expect(currentCross.aborted).toBe(true)
    currentMember.options.onChunk({ type: 'members', rows: [{ name: '隐藏后成员' }] })
    currentCross.resolve({ rows: [{ id: 'hidden' }], total: 200, offset: 0 })
    await Promise.all([oldSearch, newSearch])
    expect(page.data.members).toEqual([])
    expect(page.data.crossRows).toEqual([])
    expect(page.data.loading).toBe(false)
    expect(page.data.crossLoading).toBe(false)
  })

  it('keeps first-result loading semantics, handles 403, and retries one section without discarding the other', async () => {
    const calls = deferredApi()
    const { page } = miniSearchPage(calls.api)
    const markup = read('pages/search/index.wxml')
    expect(markup).toContain('!alliances.length && !members.length && !crossRows.length')

    page.data.input = 'query'
    const search = page.search()
    await flush()
    const member = calls.members[0]
    const cross = calls.crosses[0]
    member.options.onChunk({ type: 'meta', q: 'query', scope: 'all', offset: 0, limit: 50 })
    expect(page.data.resultReady).toBe(false) // metadata alone is not treated as visible result data.
    expect(page.data.loading).toBe(true)
    member.options.onChunk({ type: 'members', rows: [{ name: '首批成员', playerId: 'first' }] })
    expect(page.data.members).toHaveLength(1)
    expect(page.data.loading).toBe(true)
    expect(markup).toContain('wx:if="{{(loading || crossLoading) && !alliances.length && !members.length && !crossRows.length}}"')

    finishCross(cross, { rows: [{ id: 'full-cross' }], total: 80, offset: 0 })
    member.reject({ response: { status: 503, data: { message: 'private detail' } } })
    await search
    expect(page.data.members.map((row: any) => row.name)).toEqual(['首批成员'])
    expect(page.data.crossRows).toEqual([{ id: 'full-cross' }])
    expect(page.data.error).toBe('搜索未完成，已收到的结果保留，请重试')
    const crossCount = calls.crosses.length
    const retryMember = page.retryMemberSearch()
    await flush()
    expect(calls.members).toHaveLength(2)
    expect(calls.crosses).toHaveLength(crossCount)
    finishMember(calls.members[1], 'query', { members: [{ name: '重试成员', playerId: 'retry' }], total: 1 })
    await retryMember
    expect(page.data.crossRows).toEqual([{ id: 'full-cross' }])

    page.data.input = 'cross retry'
    const crossRetrySearch = page.search()
    await flush()
    const memberBeforeCrossRetry = calls.members.length
    finishMember(calls.members[memberBeforeCrossRetry - 1], 'cross retry', { members: [{ name: '保留成员', playerId: 'keep' }], total: 1 })
    calls.crosses[calls.crosses.length - 1].reject({ response: { status: 503, data: {} } })
    await crossRetrySearch
    expect(page.data.members.map((row: any) => row.name)).toEqual(['保留成员'])
    expect(page.data.crossError).toBe('跨服搜索失败，请重试')
    const memberCountBeforeCrossRetry = calls.members.length
    const crossRetry = page.retryCrossSearch()
    await flush()
    expect(calls.members).toHaveLength(memberCountBeforeCrossRetry)
    expect(calls.crosses).toHaveLength(3)
    expect(page.data.members.map((row: any) => row.name)).toEqual(['保留成员'])
    finishCross(calls.crosses[2], { rows: [{ id: 'retried-full-cross' }], total: 2, offset: 0 })
    await crossRetry
    expect(page.data.members.map((row: any) => row.name)).toEqual(['保留成员'])
    expect(page.data.crossRows).toEqual([{ id: 'retried-full-cross' }])

    const accessCalls = deferredApi()
    const { page: deniedPage } = miniSearchPage(accessCalls.api)
    deniedPage.data.input = 'forbidden'
    const deniedSearch = deniedPage.search()
    await flush()
    accessCalls.members[0].reject({ response: { status: 403 } })
    finishCross(accessCalls.crosses[0], { rows: [{ id: 'must-clear' }], total: 1 })
    await deniedSearch
    expect(deniedPage.data.accessDenied).toBe(true)
    expect(deniedPage.data.members).toEqual([])
    expect(deniedPage.data.crossRows).toEqual([])
  })
})
