import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'

const root = path.dirname(fileURLToPath(import.meta.url))
const jobId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const storageKey = 'wendingtai_mini_registration_discovery_job'
const identity = { bound: false, reviewAccess: false, siteUser: null }

function mockStorage(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial))
  return {
    data,
    getStorageSync: vi.fn((key: string) => data.get(key)),
    setStorageSync: vi.fn((key: string, value: unknown) => data.set(key, value)),
    removeStorageSync: vi.fn((key: string) => data.delete(key)),
  }
}

function home(options: { api?: any; identity?: any; ensureLogin?: () => Promise<any>; wx?: any } = {}) {
  let definition: any
  const api = options.api || {
    get: vi.fn(async (url: string) => url.includes('rankings') ? { rows: [] } : {}),
    post: vi.fn(),
  }
  const current = options.identity || identity
  const auth = {
    ensureLogin: vi.fn(options.ensureLogin || (async () => current)),
    refreshIdentity: vi.fn(async () => current),
  }
  const dependencies: Record<string, any> = {
    '../../services/api': api,
    '../../services/auth': auth,
    '../../services/theme': { syncPage: vi.fn() },
    '../../services/share': { createShareMessage: vi.fn() },
    '../../services/format': { formatNumber: String, formatTrillionPower: String },
  }
  vm.runInNewContext(fs.readFileSync(path.join(root, 'pages/index/index.js'), 'utf8'), {
    Page: (value: any) => { definition = value },
    require: (name: string) => dependencies[name],
    wx: options.wx || {},
    setTimeout,
    clearTimeout,
  })
  const page = { ...definition, data: { ...definition.data }, setData(values: any) { Object.assign(this.data, values) } }
  return { page, api, auth }
}

async function flushPromises() {
  for (let index = 0; index < 16; index += 1) await Promise.resolve()
}

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('home guild discovery', () => {
  it('offers adding to ordinary WeChat visitors and hides the entry for read-only identity', async () => {
    const { page } = home()
    await page.load()
    expect(page.data.canAddGuild).toBe(true)
    page.openDiscovery()
    expect(page.data.discoveryOpen).toBe(true)

    const { page: readOnly } = home({ identity: { ...identity, reviewAccess: true } })
    await readOnly.load()
    readOnly.openDiscovery()
    expect(readOnly.data.canAddGuild).toBe(false)
    expect(readOnly.data.discoveryOpen).toBe(false)

    const view = fs.readFileSync(path.join(root, 'pages/index/index.wxml'), 'utf8')
    expect(view).toContain('bindtap="openDiscovery"')
    expect(view).not.toContain('审核')
  })

  it('rechecks identity before submit and hides the entry if the account changed to read-only', async () => {
    const api = { get: vi.fn(), post: vi.fn() }
    const { page } = home({ api, ensureLogin: async () => ({ ...identity, reviewAccess: true }) })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    await page.submitDiscovery()
    expect(api.post).not.toHaveBeenCalled()
    expect(page.data.canAddGuild).toBe(false)
    expect(page.data.discoveryError).toBe('当前账号暂不支持添加')
    expect(page.data.discoveryError).not.toContain('审核')
  })

  it('rejects malformed IDs and preserves a pasted 20-digit ID as a string', async () => {
    const storage = mockStorage()
    const api = { post: vi.fn(), get: vi.fn() }
    const { page } = home({ api, wx: storage })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: 'bad' })
    await page.submitDiscovery()
    expect(api.post).not.toHaveBeenCalled()
    expect(page.data.discoveryError).toContain('数字妖盟 ID')

    api.post.mockResolvedValue({ jobId })
    api.get.mockResolvedValue({ id: jobId, status: 'success', result: { allianceName: '测试盟' } })
    page.load = vi.fn()
    page.setData({ discoveryUnionId: '#12345678901234567890' })
    await page.submitDiscovery()
    expect(api.post).toHaveBeenCalledWith('/api/mini/registration/discovery', { unionId: '12345678901234567890' })
    expect(page.data.discoveryJob.status).toBe('success')
    expect(page.data.discoveryStatusText).toBe('测试盟已添加')
    expect(page.load).toHaveBeenCalledOnce()
    expect(storage.data.has(storageKey)).toBe(false)
    page.closeDiscovery()
    expect(page.data.discoveryOpen).toBe(false)
  })

  it('polls serially every two seconds, de-duplicates a double submit, then refreshes home on success', async () => {
    vi.useFakeTimers()
    const api = {
      post: vi.fn(async () => ({ jobId })),
      get: vi.fn()
        .mockResolvedValueOnce({ id: jobId, status: 'queued' })
        .mockResolvedValueOnce({ id: jobId, status: 'success', result: { allianceName: '测试盟' } }),
    }
    const { page } = home({ api })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    page.load = vi.fn()
    await page.submitDiscovery()
    expect(page.data.discoveryBusy).toBe(true)
    await page.submitDiscovery()
    expect(api.post).toHaveBeenCalledOnce()
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(1999)
    expect(api.get).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(page.data.discoveryBusy).toBe(false)
    expect(page.data.discoveryJob.status).toBe('success')
    expect(page.load).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not start overlapping progress GETs when the retry action is tapped twice', async () => {
    let resolve: (value: any) => void = () => {}
    const api = { post: vi.fn(), get: vi.fn(() => new Promise((done) => { resolve = done })) }
    const { page } = home({ api })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryJob: { id: jobId, unionId: '3114326072', status: 'queued' } })
    const first = page.resumeDiscovery()
    const second = page.resumeDiscovery()
    expect(api.get).toHaveBeenCalledOnce()
    resolve({ id: jobId, status: 'queued' })
    await Promise.all([first, second])
    expect(api.post).not.toHaveBeenCalled()
  })

  it('allows closing while an accepted job is polling, then reopens and queries the same job', async () => {
    vi.useFakeTimers()
    const storage = mockStorage()
    const api = {
      post: vi.fn(async () => ({ jobId })),
      get: vi.fn(async () => ({ id: jobId, status: 'queued' })),
    }
    const { page } = home({ api, wx: storage })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    await page.submitDiscovery()
    expect(api.get).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(1)

    const pollVersion = page._discoveryPollVersion
    page.closeDiscovery()
    expect(page.data.discoveryOpen).toBe(false)
    expect(page.data.discoveryBusy).toBe(false)
    expect(page._discoveryPollVersion).toBeGreaterThan(pollVersion)
    expect(vi.getTimerCount()).toBe(0)
    expect(storage.data.get(storageKey)).toEqual({ jobId, unionId: '3114326072' })

    page.openDiscovery()
    await flushPromises()
    expect(page.data.discoveryOpen).toBe(true)
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(api.post).toHaveBeenCalledOnce()
    page.onUnload()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps a late accepted POST after close so reopening can query instead of resubmitting', async () => {
    const storage = mockStorage()
    let resolve: (value: any) => void = () => {}
    const api = { post: vi.fn(() => new Promise((done) => { resolve = done })), get: vi.fn(async () => ({ id: jobId, status: 'queued' })) }
    const { page } = home({ api, wx: storage })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    const submission = page.submitDiscovery()
    await flushPromises()
    expect(api.post).toHaveBeenCalledOnce()

    page.closeDiscovery()
    resolve({ jobId })
    await submission
    expect(page.data.discoveryOpen).toBe(false)
    expect(page.data.discoveryJob.id).toBe(jobId)
    expect(api.get).not.toHaveBeenCalled()
    expect(storage.data.get(storageKey)).toEqual({ jobId, unionId: '3114326072' })

    page.openDiscovery()
    await flushPromises()
    expect(api.get).toHaveBeenCalledOnce()
    expect(api.post).toHaveBeenCalledOnce()
  })

  it('stops polling while hidden and resumes the accepted job on foreground without another POST', async () => {
    vi.useFakeTimers()
    let resolve: (value: any) => void = () => {}
    const api = {
      post: vi.fn(() => new Promise((done) => { resolve = done })),
      get: vi.fn(async () => ({ id: jobId, status: 'queued' })),
    }
    const { page } = home({ api })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    const pending = page.submitDiscovery()
    await flushPromises()
    expect(api.post).toHaveBeenCalledOnce()

    page.onHide()
    resolve({ jobId })
    await pending
    expect(api.get).not.toHaveBeenCalled()
    expect(page.data.discoveryJob.id).toBe(jobId)

    page.load = vi.fn()
    page.onShow()
    await flushPromises()
    expect(api.get.mock.calls.filter(([url]) => url !== '/api/announcements')).toHaveLength(1)
    expect(api.post).toHaveBeenCalledOnce()
    page.onUnload()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('restores a persisted job in a new page instance and only GETs its public status', async () => {
    const storage = mockStorage()
    const firstApi = {
      post: vi.fn(async () => ({ jobId })),
      get: vi.fn(async () => ({ id: jobId, status: 'queued' })),
    }
    const first = home({ api: firstApi, wx: storage })
    first.page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    await first.page.submitDiscovery()
    expect(storage.data.get(storageKey)).toEqual({ jobId, unionId: '3114326072' })
    first.page.onUnload()

    const restoredApi = {
      post: vi.fn(),
      get: vi.fn(async (url: string) => url.includes('/registration/discovery/')
        ? { id: jobId, status: 'success', result: { allianceName: '恢复测试盟' } }
        : url.includes('rankings') ? { rows: [] } : {}),
    }
    const restored = home({ api: restoredApi, wx: storage })
    restored.page.onShow()
    await flushPromises()
    expect(restored.page.data.discoveryJob).toMatchObject({ id: jobId, unionId: '3114326072', status: 'queued' })
    expect(restored.page.data.discoveryOpen).toBe(false)
    restored.page.openDiscovery()
    await flushPromises()
    expect(restoredApi.get).toHaveBeenCalledWith(`/api/mini/registration/discovery/${jobId}`)
    expect(restoredApi.post).not.toHaveBeenCalled()
    expect(restored.page.data.discoveryJob.status).toBe('success')
    expect(storage.data.has(storageKey)).toBe(false)
  })

  it('clears a stale restored 404 job and leaves the same ID ready for an explicit new submission', async () => {
    const storage = mockStorage({ [storageKey]: { jobId, unionId: '3114326072' } })
    let progressReads = 0
    const api = {
      post: vi.fn(async () => ({ jobId })),
      get: vi.fn(async (url: string) => {
        if (!url.includes('/registration/discovery/')) return url.includes('rankings') ? { rows: [] } : {}
        progressReads += 1
        if (progressReads === 1) throw { response: { status: 404, data: { message: 'missing' } } }
        return { id: jobId, status: 'success', result: { allianceName: '重新提交妖盟' } }
      }),
    }
    const { page } = home({ api, wx: storage })
    page.onShow()
    await flushPromises()
    page.openDiscovery()
    await flushPromises()
    expect(page.data.discoveryJob).toBeNull()
    expect(page.data.discoveryUnionId).toBe('3114326072')
    expect(page.data.discoveryError).toBe('任务已失效，请重新提交')
    expect(storage.data.has(storageKey)).toBe(false)

    page.load = vi.fn()
    await page.submitDiscovery()
    expect(api.post).toHaveBeenCalledOnce()
    expect(api.post).toHaveBeenCalledWith('/api/mini/registration/discovery', { unionId: '3114326072' })
    expect(api.get.mock.calls.filter(([url]) => url !== '/api/announcements')).toHaveLength(4) // rankings/status plus the 404 and new job reads
    expect(page.data.discoveryJob.status).toBe('success')
  })

  it('keeps an accepted job after query errors, and retry uses GET rather than a second POST', async () => {
    const storage = mockStorage()
    const api = {
      post: vi.fn(async () => ({ jobId })),
      get: vi.fn()
        .mockRejectedValueOnce({ response: { status: 503, data: { message: 'internal details' } } })
        .mockResolvedValueOnce({ id: jobId, status: 'failed', message: '当前没有可用的游戏采集会话，请稍后重试' }),
    }
    const { page } = home({ api, wx: storage })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    await page.submitDiscovery()
    expect(page.data.discoveryError).toBe('进度暂不可用，请稍后重试')
    expect(page.data.discoveryJob).toMatchObject({ id: jobId, status: 'queued' })
    expect(storage.data.has(storageKey)).toBe(true)

    await page.resumeDiscovery()
    expect(page.data.discoveryJob.status).toBe('failed')
    expect(page.data.discoveryStatusText).toBe('当前没有可用的游戏采集会话，请稍后重试')
    expect(storage.data.has(storageKey)).toBe(false)
    expect(api.post).toHaveBeenCalledOnce()
    expect(api.get).toHaveBeenCalledTimes(2)
  })

  it('rejects malformed accepted job IDs and unknown or mismatched query states without false success', async () => {
    const storage = mockStorage()
    const badPostApi = { post: vi.fn(async () => ({ jobId: 'not-a-uuid' })), get: vi.fn() }
    const badPost = home({ api: badPostApi, wx: storage })
    badPost.page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    await badPost.page.submitDiscovery()
    expect(badPost.page.data.discoveryJob).toBeNull()
    expect(storage.data.has(storageKey)).toBe(false)

    const api = {
      post: vi.fn(async () => ({ jobId })),
      get: vi.fn()
        .mockResolvedValueOnce({ id: jobId, status: 'unknown' })
        .mockResolvedValueOnce({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', status: 'success' })
        .mockResolvedValueOnce({ id: jobId, status: 'success', result: { allianceName: '可信妖盟' } }),
    }
    const { page } = home({ api, wx: storage })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    page.load = vi.fn()
    await page.submitDiscovery()
    expect(page.data.discoveryJob).toMatchObject({ id: jobId, status: 'queued' })
    expect(page.data.discoveryError).toBe('获取进度失败，请稍后重试')
    expect(storage.data.has(storageKey)).toBe(true)
    await page.resumeDiscovery()
    expect(page.data.discoveryJob.status).toBe('queued')
    expect(page.data.discoveryJob.status).not.toBe('success')
    await page.resumeDiscovery()
    expect(page.data.discoveryJob.status).toBe('success')
    expect(page.load).toHaveBeenCalledOnce()
    expect(api.post).toHaveBeenCalledOnce()
  })

  it.each([
    [{ response: { status: 401, data: { error: 'mini_auth_required', message: 'internal' } } }, '登录状态已失效，请重新登录后重试'],
    [{ response: { status: 403, data: { error: 'alliance_excluded', message: '该妖盟已被管理员暂停收录' } } }, '该妖盟已被管理员暂停收录'],
    [{ response: { status: 409, data: { error: 'collection_busy', message: 'internal' } } }, '当前采集繁忙，请稍后重试'],
    [{ response: { status: 429, data: { error: 'registration_discovery_rate_limited', message: 'internal' } } }, '提交过于频繁，请稍后再试'],
  ])('shows a short actionable submit error for %#', async (error, expected) => {
    const api = { post: vi.fn().mockRejectedValue(error), get: vi.fn() }
    const { page } = home({ api })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    await page.submitDiscovery()
    expect(page.data.discoveryError).toBe(expected)
    expect(page.data.discoveryBusy).toBe(false)
    expect(api.get).not.toHaveBeenCalled()
  })

  it('offers retry after submit timeout without persisting an unaccepted job', async () => {
    const storage = mockStorage()
    const api = { post: vi.fn().mockRejectedValueOnce({ errMsg: 'request:fail timeout' }).mockResolvedValue({ jobId }), get: vi.fn(async () => ({ id: jobId, status: 'success' })) }
    const { page } = home({ api, wx: storage })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    await page.submitDiscovery()
    expect(page.data.discoveryError).toBe('连接超时，请稍后重试')
    expect(storage.data.has(storageKey)).toBe(false)
    await page.submitDiscovery()
    expect(api.post).toHaveBeenCalledTimes(2)
    expect(page.data.discoveryJob.status).toBe('success')
  })

  it('refreshes login only after a query 401 retry and never resubmits the accepted job', async () => {
    const api = {
      post: vi.fn(async () => ({ jobId })),
      get: vi.fn()
        .mockRejectedValueOnce({ response: { status: 401, data: {} } })
        .mockResolvedValueOnce({ id: jobId, status: 'success' }),
    }
    const { page, auth } = home({ api })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    page.load = vi.fn()
    await page.submitDiscovery()
    expect(page.data.discoveryError).toBe('登录状态已失效，请重新登录后重试')
    await page.resumeDiscovery()
    expect(auth.ensureLogin).toHaveBeenCalledTimes(2)
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(api.post).toHaveBeenCalledOnce()
    expect(page.load).toHaveBeenCalledOnce()
    expect(page.data.discoveryJob.status).toBe('success')
  })

  it('stops polling at the 180th request and clears timers on close/unload', async () => {
    vi.useFakeTimers()
    const api = { get: vi.fn(async () => ({ id: jobId, status: 'running', phase: 'members' })), post: vi.fn() }
    const { page } = home({ api })
    page._discoveryPollVersion = 5
    page.setData({ discoveryOpen: true, discoveryJob: { id: jobId, unionId: '3114326072', status: 'running' }, discoveryBusy: true })
    await page.pollDiscovery(jobId, 5, 179)
    expect(api.get).toHaveBeenCalledOnce()
    expect(page.data.discoveryBusy).toBe(false)
    expect(page.data.discoveryError).toBe('仍在处理中，请稍后查看进度')
    expect(vi.getTimerCount()).toBe(0)
    page.closeDiscovery()
    page.onUnload()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores late query and submit replies after unload while retaining only an already accepted locator', async () => {
    const storage = mockStorage()
    let resolveQuery: (value: any) => void = () => {}
    const api = {
      post: vi.fn(async () => ({ jobId })),
      get: vi.fn(() => new Promise((done) => { resolveQuery = done })),
    }
    const { page } = home({ api, wx: storage })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    page.load = vi.fn()
    const query = page.submitDiscovery()
    await flushPromises()
    expect(api.get).toHaveBeenCalledOnce()
    expect(storage.data.get(storageKey)).toEqual({ jobId, unionId: '3114326072' })

    page.onUnload()
    resolveQuery({ id: jobId, status: 'success', result: { allianceName: '迟到结果' } })
    await query
    expect(page.data.discoveryJob.status).toBe('queued')
    expect(page.load).not.toHaveBeenCalled()
    expect(storage.data.get(storageKey)).toEqual({ jobId, unionId: '3114326072' })
  })

  it('does not apply or persist a late submit response after unload', async () => {
    const storage = mockStorage()
    let resolvePost: (value: any) => void = () => {}
    const api = { post: vi.fn(() => new Promise((done) => { resolvePost = done })), get: vi.fn() }
    const { page } = home({ api, wx: storage })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    const submission = page.submitDiscovery()
    await flushPromises()
    expect(api.post).toHaveBeenCalledOnce()
    page.onUnload()
    resolvePost({ jobId })
    await submission
    expect(page.data.discoveryJob).toBeNull()
    expect(api.get).not.toHaveBeenCalled()
    expect(storage.data.has(storageKey)).toBe(false)
  })

  it('remains compatible with legacy wx mocks that have no storage API', async () => {
    const api = { post: vi.fn(async () => ({ jobId })), get: vi.fn(async () => ({ id: jobId, status: 'success' })) }
    const { page } = home({ api, wx: {} })
    page.setData({ canAddGuild: true, discoveryOpen: true, discoveryUnionId: '3114326072' })
    await expect(page.submitDiscovery()).resolves.toBeUndefined()
    expect(api.post).toHaveBeenCalledOnce()
    expect(page.data.discoveryJob.status).toBe('success')
  })
})
