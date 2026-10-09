import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const root = path.dirname(fileURLToPath(import.meta.url))

function read(relative: string) {
  return fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/g, '\n')
}

function makeRequestTask(withChunk = true) {
  const task: Record<string, any> = {
    abort: vi.fn(),
    onHeadersReceived: vi.fn(listener => { task.headersListener = listener }),
    onChunkReceived: withChunk ? vi.fn(listener => { task.chunkListener = listener }) : undefined,
    offHeadersReceived: vi.fn(),
    offChunkReceived: vi.fn(),
    headers(event: unknown) { task.headersListener?.(event) },
    chunk(data: ArrayBuffer | Uint8Array | string) { task.chunkListener?.({ data }) },
  }
  return task
}

function miniApi(wx: Record<string, any>, config = { API_BASE_URL: 'https://fixture.test' }) {
  const context: Record<string, unknown> = {
    wx,
    module: { exports: {} },
    exports: {},
    require: (name: string) => name.endsWith('/config') ? config : {},
  }
  vm.runInNewContext(read('services/api.js'), context)
  return (context.module as { exports: Record<string, (...args: any[]) => any> }).exports
}

function mockWx() {
  const store = new Map<string, unknown>([
    ['wendingtai_mini_token', 'access-token-fixture'],
    ['wendingtai_mini_identity', { member: true }],
  ])
  const requests: Array<{ options: Record<string, any>; task: Record<string, any> }> = []
  const wx = {
    getStorageSync: (key: string) => store.get(key),
    setStorageSync: (key: string, value: unknown) => store.set(key, value),
    removeStorageSync: (key: string) => store.delete(key),
    request: (options: Record<string, any>) => {
      const task = makeRequestTask(true)
      requests.push({ options, task })
      return task
    },
  }
  return { wx, requests, store }
}

function searchResponse() {
  return {
    q: '蓬莱山😀', scope: 'members', offset: 50, limit: 50,
    alliances: [], members: [{ name: '蓬莱山😀', playerId: 'p-1' }], regions: [], memberTotal: 61,
  }
}

describe('miniapp progressive search transport', () => {
  it('parses multiple NDJSON chunks across split UTF-8, Chinese, emoji, line boundaries and done', async () => {
    const { wx, requests } = mockWx()
    const api = miniApi(wx)
    const chunks: any[] = []
    const request = api.getProgressiveSearch('/api/mini/data/search?q=%E8%93%AC&stream=1', {
      meta: { q: '蓬莱山😀', scope: 'members', offset: 50, limit: 50 },
      onChunk: (chunk: unknown) => chunks.push(chunk),
    })
    expect(requests).toHaveLength(1)
    expect(requests[0].options.enableChunked).toBe(true)
    expect(requests[0].options.header.Authorization).toBe('Bearer access-token-fixture')
    requests[0].task.headers({ statusCode: 200, header: { 'content-type': 'application/x-ndjson; charset=utf-8' } })

    const payload = [
      { type: 'meta', q: '蓬莱山😀', scope: 'members', offset: 50, limit: 50 },
      { type: 'members', rows: [{ name: '蓬莱山😀', playerId: 'p-1' }] },
      { type: 'member-total', total: 61 },
      { type: 'done' },
    ].map(row => JSON.stringify(row)).join('\n')
    const bytes = new TextEncoder().encode(payload)
    const emoji = new TextEncoder().encode('😀')
    const emojiAt = bytes.findIndex((value, index) => value === emoji[0] && bytes[index + 1] === emoji[1])
    expect(emojiAt).toBeGreaterThan(0)
    // Split in the middle of a four-byte emoji and in the middle of a JSON line.
    requests[0].task.chunk(bytes.subarray(0, emojiAt + 2))
    requests[0].task.chunk(bytes.subarray(emojiAt + 2, Math.floor(bytes.length / 2)))
    requests[0].task.chunk(bytes.subarray(Math.floor(bytes.length / 2)))
    requests[0].options.success({ statusCode: 200, data: '' })
    await expect(request.promise).resolves.toBe('')
    expect(chunks.map(chunk => chunk.type)).toEqual(['meta', 'members', 'member-total', 'done'])
    expect(chunks[1].rows[0].name).toBe('蓬莱山😀')
    expect(chunks[2].total).toBe(61)
  })

  it('recognizes a JSON response when the server ignores stream=1 without replaying the request', async () => {
    const { wx, requests } = mockWx()
    const api = miniApi(wx)
    const chunks: any[] = []
    const request = api.getProgressiveSearch('/api/mini/data/search?q=x&stream=1', {
      meta: { q: 'x', scope: 'all', offset: 0, limit: 50 }, onChunk: (chunk: unknown) => chunks.push(chunk),
    })
    requests[0].task.headers({ header: { 'content-type': 'application/json; charset=utf-8', 'X-Wendingtai-Stream-Status': '200' } })
    requests[0].task.chunk(new TextEncoder().encode(JSON.stringify(searchResponse())))
    expect(chunks).toEqual([])
    requests[0].options.success({ statusCode: 200, data: searchResponse() })
    await request.promise
    expect(requests).toHaveLength(1)
    expect(chunks.map(chunk => chunk.type)).toEqual(['meta', 'regions', 'alliances', 'members', 'member-total', 'done'])
    expect(chunks.find(chunk => chunk.type === 'members').rows[0].name).toBe('蓬莱山😀')
    expect(chunks.find(chunk => chunk.type === 'member-total').total).toBe(61)
  })

  it('buffers safely when DevTools omits header statusCode, then parses only after 2xx success', async () => {
    const { wx, requests } = mockWx()
    const api = miniApi(wx)
    const chunks: any[] = []
    const request = api.getProgressiveSearch('/api/mini/data/search?stream=1', { onChunk: (chunk: unknown) => chunks.push(chunk) })
    requests[0].task.headers({ header: { 'content-type': 'application/x-ndjson' } })
    const payload = new TextEncoder().encode('{"type":"meta","q":"x","scope":"all","offset":0,"limit":50}\n{"type":"members","rows":[{"name":"跨chunk😀"}]}\n{"type":"done"}')
    requests[0].task.chunk(payload.subarray(0, 31))
    requests[0].task.chunk(payload.subarray(31, 53))
    requests[0].task.chunk(payload.subarray(53))
    expect(chunks).toEqual([])
    requests[0].options.success({ statusCode: 200, data: '' })
    await request.promise
    expect(chunks.map(chunk => chunk.type)).toEqual(['meta', 'members', 'done'])
    expect(chunks[1].rows[0].name).toBe('跨chunk😀')
  })

  it('uses the 200-only NDJSON marker for early rendering when the DevTools header omits statusCode', async () => {
    const { wx, requests } = mockWx()
    const api = miniApi(wx)
    const chunks: any[] = []
    const request = api.getProgressiveSearch('/api/mini/data/search?stream=1', { onChunk: (chunk: unknown) => chunks.push(chunk) })
    requests[0].task.headers({ header: {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'X-Wendingtai-Stream-Status': '200',
    } })
    requests[0].task.chunk(new TextEncoder().encode('{"type":"meta","q":"x","scope":"members","offset":0,"limit":50}\n'))
    const member = new TextEncoder().encode('{"type":"members","rows":[{"name":"流式成员😀"}]}\n')
    requests[0].task.chunk(member.subarray(0, 27))
    expect(chunks.map(chunk => chunk.type)).toEqual(['meta'])
    requests[0].task.chunk(member.subarray(27))
    expect(chunks.map(chunk => chunk.type)).toEqual(['meta', 'members'])
    expect(chunks[1].rows[0].name).toBe('流式成员😀')
    requests[0].task.chunk(new TextEncoder().encode('{"type":"member-total","total":1}\n{"type":"done"}\n'))
    expect(chunks.map(chunk => chunk.type)).toEqual(['meta', 'members', 'member-total', 'done'])
    requests[0].options.success({ statusCode: 200, data: '' })
    await request.promise
  })

  it('requires the stream-status marker to be exactly 200', async () => {
    const { wx, requests } = mockWx()
    const api = miniApi(wx)
    const chunks: any[] = []
    const request = api.getProgressiveSearch('/api/mini/data/search?stream=1', { onChunk: (chunk: unknown) => chunks.push(chunk) })
    requests[0].task.headers({ header: {
      'content-type': 'application/x-ndjson', 'X-Wendingtai-Stream-Status': '200 ',
    } })
    requests[0].task.chunk(new TextEncoder().encode('{"type":"meta","q":"x","scope":"all","offset":0,"limit":50}\n{"type":"done"}\n'))
    expect(chunks).toEqual([])
    requests[0].options.success({ statusCode: 200, data: '' })
    await request.promise
    expect(chunks.map(chunk => chunk.type)).toEqual(['meta', 'done'])
  })

  it.each([401, 403])('rejects HTTP %s before treating response bytes as search data', async status => {
    const { wx, requests, store } = mockWx()
    const api = miniApi(wx)
    const chunks: any[] = []
    const request = api.getProgressiveSearch('/api/mini/data/search?stream=1', { onChunk: (chunk: unknown) => chunks.push(chunk) })
    requests[0].task.headers({ statusCode: status, header: {
      'content-type': 'application/x-ndjson', 'X-Wendingtai-Stream-Status': '200',
    } })
    requests[0].task.chunk(new TextEncoder().encode('{"type":"meta","q":"fake"}\n'))
    await expect(request.promise).rejects.toMatchObject({ response: { status } })
    expect(chunks).toEqual([])
    if (status === 401) {
      expect(store.has('wendingtai_mini_token')).toBe(false)
      expect(store.has('wendingtai_mini_identity')).toBe(false)
    }
  })

  it('still rejects a final non-2xx success callback even after a marker-authorized partial chunk', async () => {
    const { wx, requests } = mockWx()
    const api = miniApi(wx)
    const chunks: any[] = []
    const request = api.getProgressiveSearch('/api/mini/data/search?stream=1', { onChunk: (chunk: unknown) => chunks.push(chunk) })
    requests[0].task.headers({ header: {
      'content-type': 'application/x-ndjson', 'X-Wendingtai-Stream-Status': '200',
    } })
    requests[0].task.chunk(new TextEncoder().encode('{"type":"meta","q":"x","scope":"members","offset":0,"limit":50}\n{"type":"members","rows":[{"name":"partial"}]}\n'))
    expect(chunks.map(chunk => chunk.type)).toEqual(['meta', 'members'])
    requests[0].options.success({ statusCode: 503, data: { message: 'service unavailable' } })
    await expect(request.promise).rejects.toMatchObject({ response: { status: 503 } })
  })

  it('falls back to ordinary JSON on old runtimes and strips stream=1 from that request', async () => {
    const { wx, requests } = mockWx()
    wx.canIUse = () => false
    wx.request = (options: Record<string, any>) => {
      const task = makeRequestTask(false)
      requests.push({ options, task })
      options.success({ statusCode: 200, data: searchResponse() })
      return task
    }
    const api = miniApi(wx)
    const chunks: any[] = []
    const request = api.getProgressiveSearch('/api/mini/data/search?q=x&stream=1&scope=members', {
      meta: { q: 'x', scope: 'members', offset: 0, limit: 50 }, onChunk: (chunk: unknown) => chunks.push(chunk),
    })
    await request.promise
    expect(requests).toHaveLength(1)
    expect(requests[0].options.url).toBe('https://fixture.test/api/mini/data/search?q=x&scope=members')
    expect(requests[0].options.enableChunked).toBeUndefined()
    expect(requests[0].options.header.Authorization).toBe('Bearer access-token-fixture')
    expect(chunks.map(chunk => chunk.type)).toContain('done')
  })

  it('aborts an unsupported RequestTask before a single JSON fallback, and reports missing done/network failure', async () => {
    const { wx, requests } = mockWx()
    wx.request = (options: Record<string, any>) => {
      const task = makeRequestTask(requests.length !== 0)
      requests.push({ options, task })
      if (requests.length === 2) options.success({ statusCode: 200, data: searchResponse() })
      return task
    }
    const api = miniApi(wx)
    const fallback = api.getProgressiveSearch('/api/mini/data/search?stream=1&q=x')
    await fallback.promise
    expect(requests).toHaveLength(2)
    expect(requests[0].task.abort).toHaveBeenCalledOnce()
    expect(requests[1].options.url).toBe('https://fixture.test/api/mini/data/search?q=x')

    const missingDone = api.getProgressiveSearch('/api/mini/data/search?stream=1')
    const stream = requests[2]
    stream.task.headers({ statusCode: 200, header: { 'content-type': 'application/x-ndjson' } })
    stream.task.chunk(new TextEncoder().encode('{"type":"meta","q":"x","scope":"all","offset":0,"limit":50}\n{"type":"member-total","total":0}'))
    stream.options.success({ statusCode: 200, data: '' })
    await expect(missingDone.promise).rejects.toThrow('搜索连接中断')

    const failed = api.getProgressiveSearch('/api/mini/data/search?stream=1')
    const network = requests[3]
    network.task.headers({ statusCode: 200, header: { 'content-type': 'application/x-ndjson' } })
    network.options.fail({ errMsg: 'request:fail network error' })
    await expect(failed.promise).rejects.toMatchObject({ errMsg: 'request:fail network error' })
  })

  it('exposes a real RequestTask.abort handle and rejects it as cancellation', async () => {
    const { wx, requests } = mockWx()
    const api = miniApi(wx)
    const request = api.getProgressiveSearch('/api/mini/data/search?stream=1')
    request.abort()
    expect(requests[0].task.abort).toHaveBeenCalledOnce()
    await expect(request.promise).rejects.toMatchObject({ name: 'AbortError', canceled: true })
  })

  it('rejects an overlong NDJSON line and aborts the network task instead of growing an unbounded buffer', async () => {
    const { wx, requests } = mockWx()
    const api = miniApi(wx)
    const request = api.getProgressiveSearch('/api/mini/data/search?stream=1')
    requests[0].task.headers({ statusCode: 200, header: { 'content-type': 'application/x-ndjson' } })
    requests[0].task.chunk(new Uint8Array(2 * 1024 * 1024 + 1).fill(0x61))
    await expect(request.promise).rejects.toThrow('搜索结果行过大')
    expect(requests[0].task.abort).toHaveBeenCalledOnce()
  })
})

function miniSearchPage(api: Record<string, any>) {
  let definition: Record<string, any> | null = null
  const context: Record<string, unknown> = {
    Page: (page: Record<string, any>) => { definition = page },
    wx: {},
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
  return definition
}

function deferredSearchApi() {
  const requests: Array<Record<string, any>> = []
  return {
    requests,
    api: {
      getProgressiveSearch(path: string, options: any) {
        let resolve!: (value: unknown) => void
        let reject!: (error: unknown) => void
        const promise = new Promise((yes, no) => { resolve = yes; reject = no })
        const request = { path, options, promise, resolve, reject, aborted: false,
          abort() { this.aborted = true; this.reject({ name: 'AbortError', canceled: true }) } }
        requests.push(request)
        return request
      },
    },
  }
}

async function letSearchRequestStart() {
  await new Promise(resolve => setTimeout(resolve, 0))
}

function finishSearchRequest(request: Record<string, any>, meta: Record<string, unknown>, members: Array<Record<string, unknown>>) {
  request.options.onChunk({ type: 'meta', q: meta.q, scope: 'members', offset: meta.offset || 0, limit: 50 })
  request.options.onChunk({ type: 'members', rows: members })
  request.options.onChunk({ type: 'member-total', total: meta.total || members.length })
  request.options.onChunk({ type: 'done' })
  request.resolve({})
}

describe('miniapp progressive search page lifecycle', () => {
  it('aborts superseded searches, ignores stale chunks, streams filtered page results and cancels on hide', async () => {
    const requests: Array<{ path: string; options: any; resolve: (value: unknown) => void; reject: (error: unknown) => void; aborted: boolean }> = []
    const api = {
      getProgressiveSearch(path: string, options: any) {
        let resolve!: (value: unknown) => void
        let reject!: (error: unknown) => void
        const promise = new Promise((yes, no) => { resolve = yes; reject = no })
        const request = { path, options, promise, resolve, reject, aborted: false, abort() { this.aborted = true; this.reject({ name: 'AbortError', canceled: true }) } }
        requests.push(request)
        return request
      },
    }
    const page = miniSearchPage(api)
    page.data.input = '蓬莱山😀'
    page.data.selectedServers = [{ id: 310001 }]
    page.addCondition()
    page.changeCondition({ currentTarget: { dataset: { index: 0, key: 'value' } }, detail: { value: '20' } })

    const first = page.search()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(requests).toHaveLength(1)
    const old = requests[0]
    expect(old.path).toContain('stream=1')
    expect(decodeURIComponent(new URL(old.path, 'https://fixture').searchParams.get('filters')!)).toContain('310001')

    page.data.input = '新词'
    const second = page.search()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(old.aborted).toBe(true)
    old.options.onChunk({ type: 'meta', q: '旧词', scope: 'members', offset: 0, limit: 50 })
    old.options.onChunk({ type: 'members', rows: [{ name: '旧结果' }] })
    const current = requests[1]
    current.options.onChunk({ type: 'meta', q: '新词', scope: 'members', offset: 0, limit: 50 })
    current.options.onChunk({ type: 'members', rows: [{ name: '新结果', playerId: 'new', power: 123 }] })
    expect(page.data.members.map((row: any) => row.name)).toEqual(['新结果'])
    expect(page.data.resultCount).toBe(1)
    expect(page.data.loading).toBe(true)
    current.options.onChunk({ type: 'member-total', total: 101 })
    current.options.onChunk({ type: 'done' })
    current.resolve({})
    await Promise.all([first, second])
    expect(page.data.loading).toBe(false)
    expect(page.data.memberTotal).toBe(101)
    expect(page.data.pages).toBe(3)

    const next = page.nextPage()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(requests[2].path).toContain('offset=50')
    page.onHide()
    expect(requests[2].aborted).toBe(true)
    requests[2].options.onChunk({ type: 'meta', q: 'ignored', scope: 'members', offset: 50, limit: 50 })
    await next
    expect(page.data.query).toBe('新词')
    expect(page.data.loading).toBe(false)

    page.onShow()
    const unload = page.search()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(requests).toHaveLength(4)
    page.onUnload()
    expect(requests[3].aborted).toBe(true)
    requests[3].options.onChunk({ type: 'meta', q: 'unloaded', scope: 'members', offset: 0, limit: 50 })
    await unload
    expect(page.data.query).toBe('新词')
  })

  it('preserves ordinary filtering, pagination metadata and renders existing results beside loading', async () => {
    const paths: string[] = []
    const api = { get: async (path: string) => {
      paths.push(path)
      return { q: 'keyword', scope: 'members', offset: Number(new URL(path, 'https://fixture').searchParams.get('offset')), limit: 50,
        alliances: [], members: [{ name: '成员' }], memberTotal: 51, regions: [] }
    } }
    const page = miniSearchPage(api)
    page.data.input = 'keyword'
    page.data.selectedGuilds = [{ id: 'g-1' }]
    page.addCondition()
    page.changeCondition({ currentTarget: { dataset: { index: 0, key: 'value' } }, detail: { value: '7.25' } })
    await page.search()
    await page.nextPage()
    expect(paths.map(path => new URL(path, 'https://fixture').searchParams.get('offset'))).toEqual(['0', '50'])
    expect(JSON.parse(new URL(paths[0], 'https://fixture').searchParams.get('filters')!).unions).toEqual(['g-1'])
    expect(page.data.memberTotal).toBe(51)
    expect(page.data.page).toBe(2)
    expect(page.data.pages).toBe(2)
    const markup = read('pages/search/index.wxml')
    expect(markup).toContain('wx:if="{{(loading || crossLoading) && !alliances.length && !members.length && !crossRows.length}}"')
    expect(markup).toContain('wx:if="{{resultReady && !accessDenied}}"')
    expect(markup).toContain('scope !== \'regions\' && searchDone')
  })

  it.each([undefined, 401, 403, 503])('clears the old successful search when a new query fails with status %s before its first chunk', async status => {
    const { api, requests } = deferredSearchApi()
    const page = miniSearchPage(api)
    page.data.input = '旧词'
    const oldSearch = page.search()
    await letSearchRequestStart()
    const oldRequest = requests[0]
    finishSearchRequest(oldRequest, { q: '旧词', offset: 0, total: 51 }, [{ name: '旧结果', playerId: 'old' }])
    await oldSearch
    expect(page.data.resultReady).toBe(true)
    expect(page.data.members.map((row: any) => row.name)).toEqual(['旧结果'])

    page.data.input = '新词'
    const newSearch = page.search()
    await letSearchRequestStart()
    oldRequest.options.onChunk({ type: 'members', rows: [{ name: '过期结果', playerId: 'stale' }] })
    requests[1].reject(status == null
      ? { errMsg: 'request:fail timeout' }
      : { response: { status, data: { message: 'private backend detail' } } })
    await newSearch

    expect(page.data.resultReady).toBe(false)
    expect(page.data.searchDone).toBe(false)
    expect(page.data.members).toEqual([])
    expect(page.data.alliances).toEqual([])
    expect(page.data.resultCount).toBe(0)
    expect(page.data.memberTotal).toBe(0)
    expect(page.data.memberTotalReady).toBe(false)
    expect(page.data.offset).toBe(0)
    expect(page.data.page).toBe(1)
    expect(page.data.query).toBe('新词')
    expect(page.data.error).not.toContain('已收到的结果保留')
    expect(page.data.accessDenied).toBe(status === 403)
  })

  it('clears previous page results when the next-page request fails before receiving this request metadata', async () => {
    const { api, requests } = deferredSearchApi()
    const page = miniSearchPage(api)
    page.data.input = 'keyword'
    const firstPage = page.search()
    await letSearchRequestStart()
    finishSearchRequest(requests[0], { q: 'keyword', offset: 0, total: 101 }, [{ name: '第一页成员', playerId: 'page-1' }])
    await firstPage
    expect(page.data.page).toBe(1)

    const nextPage = page.nextPage()
    await letSearchRequestStart()
    expect(requests[1].path).toContain('offset=50')
    requests[1].reject({ response: { status: 503, data: {} } })
    await nextPage
    expect(page.data.resultReady).toBe(false)
    expect(page.data.members).toEqual([])
    expect(page.data.resultCount).toBe(0)
    expect(page.data.memberTotal).toBe(0)
    expect(page.data.offset).toBe(0)
    expect(page.data.page).toBe(1)
    expect(page.data.error).toBe('暂无可展示内容')
  })

  it('retains only the current request partial rows when the stream fails after meta and members', async () => {
    const { api, requests } = deferredSearchApi()
    const page = miniSearchPage(api)
    page.data.input = 'current'
    const search = page.search()
    await letSearchRequestStart()
    requests[0].options.onChunk({ type: 'meta', q: 'current', scope: 'members', offset: 0, limit: 50 })
    requests[0].options.onChunk({ type: 'members', rows: [{ name: '当前部分结果', playerId: 'current-1' }] })
    requests[0].reject({ response: { status: 503, data: {} } })
    await search
    expect(page.data.resultReady).toBe(true)
    expect(page.data.members.map((row: any) => row.name)).toEqual(['当前部分结果'])
    expect(page.data.resultCount).toBe(1)
    expect(page.data.error).toBe('搜索未完成，已收到的结果保留，请重试')
  })

  it('applies the same early-failure cleanup to the ordinary JSON page fallback', async () => {
    let calls = 0
    const api = { get: async () => {
      calls += 1
      if (calls > 1) throw { response: { status: 500, data: {} } }
      return { q: 'old', scope: 'members', offset: 0, limit: 50, alliances: [],
        members: [{ name: '旧JSON结果', playerId: 'old-json' }], regions: [], memberTotal: 1 }
    } }
    const page = miniSearchPage(api)
    page.data.input = 'old'
    await page.search()
    expect(page.data.resultReady).toBe(true)
    expect(page.data.members.map((row: any) => row.name)).toEqual(['旧JSON结果'])

    page.data.input = 'new'
    await page.search()
    expect(page.data.resultReady).toBe(false)
    expect(page.data.members).toEqual([])
    expect(page.data.resultCount).toBe(0)
    expect(page.data.error).toBe('暂无可展示内容')
  })
})
