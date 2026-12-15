import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import {
  clearCrossAccountManualRatingScope,
  collectExistingLoginCrossAccount,
  captureMumuLoginMaterialCrossAccount,
  clearLocalDataRequestCache,
  fetchAdminDailyUpdateStatus,
  fetchActiveFullPoolJobs,
  stopFullPoolUpdate,
  fetchAdminRatingManagement,
  fetchAdminCrossRegionOptions,
  startRatingAccountCollection,
  fetchJiuyouAccounts,
  fetchJiuyouSchedule,
  fetchJiuyouDiscussion,
  fetchJiuyouPredictions,
  createJiuyouDiscussionTopic,
  createJiuyouDiscussionReply,
  setJiuyouDiscussionTopicLiked,
  setJiuyouPrediction,
  clearJiuyouPrediction,
  deleteJiuyouDiscussionEntry,
  fetchAdminJiuyouDiscussionEntries,
  deleteAdminJiuyouDiscussionEntry,
  downloadJiuyouLocalExport,
  confirmJiuyouCapture,
  configureCrossRegionRatingAccount,
  downloadOwnedCrossExport,
  fetchJiuyouCaptureJob,
  fetchJiuyouCaptures,
  fetchLocalJiuyou,
  fetchLocalJiuyouPage,
  fetchLocalCrossCoverage,
  fetchManualRatingBackfillJob,
  fetchManualRatingCoverage,
  refreshLoginMaterialCrossAccount,
  fetchLocalCrossMemberHistory,
  fetchLocalCrossPowerHistory,
  fetchGuildTrends,
  fetchOwnGuildTrends,
  fetchLocalRankings,
  fetchLocalSearch,
  fetchLocalSearchProgressive,
  fetchOwnedCrossGuild,
  fetchOwnedCrossRegions,
  saveCrossRegionCredential,
  saveCatalogCrossRegionCredential,
  setCrossGuildManualRatings,
  startJiuyouLocalExport,
  startJiuyouAllGroupCapture,
  startMonthlyRatingUpdate,
  startManualRatingBackfill,
  startCrossAccountManualRatingCollection,
  startCrossAccountJiuyouGroupCapture,
  startJiuyouCapture,
  startFullMemberUpdate,
  startFullUnionUpdate,
  updateCrossAccountSettings,
  updateCrossAccountManualRatingScope,
  updateCrossRegionSettings,
  updateJiuyouCaptureClassification,
  updateJiuyouGroupFactions,
  publishJiuyouCapture,
  revokeJiuyouPublication,
  settleJiuyouCapture,
} from './client'
import type { ManualRatingBackfillJob, RatingUpdateJob } from './types'

describe('local data client', () => {
  it('restores owned jobs and sends a job-bound stop request without starting another collection', async () => {
    const requests: Array<{ url: string; method: string }> = []
    vi.stubGlobal('localStorage', { getItem: () => 'local-admin:fixture', setItem: () => undefined, removeItem: () => undefined })
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, method: init?.method || 'GET' })
      return new Response(JSON.stringify(url.endsWith('/active') ? { jobs: [] } : { jobId: 'fixture', status: 'stopping' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
    await fetchActiveFullPoolJobs()
    await stopFullPoolUpdate('union', 'fixture')
    await stopFullPoolUpdate('member', 'fixture')
    expect(requests).toEqual([
      { url: '/local-admin/full-pool/active', method: 'GET' },
      { url: '/local-admin/full-union-pool/jobs/fixture/stop', method: 'POST' },
      { url: '/local-admin/full-member-pool/jobs/fixture/stop', method: 'POST' },
    ])
  })
  it('requests a cancellable private progressive search instead of waiting for JSON', async () => {
    const controller = new AbortController()
    const chunks: string[] = []
    const mocked = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.credentials).toBe('include')
      expect(init?.signal).toBe(controller.signal)
      const body = new ReadableStream<Uint8Array>({ start(stream) {
        stream.enqueue(new TextEncoder().encode('{"type":"meta","q":"蓬莱山","scope":"members","offset":50,"limit":50}\n{"type":"member-total","total":0}\n{"type":"done"}\n'))
        stream.close()
      } })
      return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } })
    })
    vi.stubGlobal('fetch', mocked)
    await fetchLocalSearchProgressive('蓬莱山', 'members', 50, { servers: [310001] }, 50,
      chunk => chunks.push(chunk.type), controller.signal)
    const url = new URL(String(mocked.mock.calls[0][0]), 'http://fixture.test')
    expect(url.searchParams.get('q')).toBe('蓬莱山')
    expect(url.searchParams.get('stream')).toBe('1')
    expect(url.searchParams.get('offset')).toBe('50')
    expect(JSON.parse(url.searchParams.get('filters')!)).toEqual({ servers: [310001] })
    expect(chunks).toEqual(['meta', 'member-total', 'done'])
  })

  it('preserves permission failures without trying to consume them as NDJSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '会员可使用搜索功能' }),
      { status: 403, headers: { 'Content-Type': 'application/json' } })))
    await expect(fetchLocalSearchProgressive('道友', 'all', 50, {}, 0, () => {}, new AbortController().signal))
      .rejects.toMatchObject({ status: 403, message: '会员可使用搜索功能' })
  })
  it('encodes exact alliance keys as repeated parameters with a canonical cache key', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      urls.push(input)
      return new Response(JSON.stringify({ rows: [] }), { status: 200 })
    }))
    const a = 'A,联盟\u001f#123abc'
    await fetchLocalRankings({ board: 'leader_bonus', allianceTags: ['none', a] })
    await fetchLocalRankings({ board: 'leader_bonus', allianceTags: [a, 'none', a] })
    await fetchLocalRankings({ board: 'leader_bonus', allianceTags: [a] })
    expect(urls).toHaveLength(2)
    expect(new URL(urls[0], 'http://fixture').searchParams.getAll('alliance')).toEqual([a, 'none'])
    expect(new URL(urls[1], 'http://fixture').searchParams.getAll('alliance')).toEqual([a])
  })
  it('keeps every ranking attribute mode distinct in the cache and canonicalizes direction', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      urls.push(input)
      return new Response(JSON.stringify({ rows: [] }), { status: 200 })
    }))
    const attributeModes = ['damage', 'heal', 'spirit', 'parry', 'armor', 'universe', 'spinal'] as const
    for (const attributeMode of attributeModes) {
      await fetchLocalRankings({ board: 'leader_bonus', attributeMode, direction: 'desc' })
    }
    await fetchLocalRankings({ board: 'leader_bonus', attributeMode: 'parry', direction: 'asc' })
    await fetchLocalRankings({ board: 'leader_bonus', attributeMode: 'parry', direction: 'desc' })
    expect(urls).toHaveLength(attributeModes.length)
    expect(urls.map(url => new URL(url, 'http://test').searchParams.get('attribute'))).toEqual([...attributeModes])
    expect(urls.every(url => new URL(url, 'http://test').searchParams.get('direction') === 'desc')).toBe(true)
  })
  it('sends mountain range endpoints and keeps each range in a distinct request cache entry', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      urls.push(typeof input === 'string' ? input : input.toString())
      return new Response(JSON.stringify({ rows: [], mountains: {
        minSid: 1, maxSid: 4, names: ['甲山', '乙山', '丙山', '丁山'],
      } }), { status: 200 })
    }))

    await fetchLocalRankings({ board: 'alliance_power', minSid: 2, maxSid: 3 })
    await fetchLocalRankings({ board: 'alliance_power', minSid: 2, maxSid: 3 })
    await fetchLocalRankings({ board: 'alliance_power', minSid: 3, maxSid: 4 })

    expect(urls).toHaveLength(2)
    expect(new URL(urls[0], 'http://test').searchParams.get('min_sid')).toBe('2')
    expect(new URL(urls[0], 'http://test').searchParams.get('max_sid')).toBe('3')
    expect(new URL(urls[1], 'http://test').searchParams.get('min_sid')).toBe('3')
    expect(new URL(urls[1], 'http://test').searchParams.get('max_sid')).toBe('4')
  })
  afterEach(() => {
    clearLocalDataRequestCache()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it.each(['refreshing', 'refreshFailed'] as const)('expires a %s cross snapshot promptly instead of freezing its status for a minute', async (status) => {
    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ rows: [], projection: {
      builtAt: '2026-10-01T00:00:00Z', refreshing: false, refreshFailed: false, [status]: true,
    } }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await fetchOwnedCrossRegions({ all: true })
    now = 2499
    await fetchOwnedCrossRegions({ all: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    now = 2501
    await fetchOwnedCrossRegions({ all: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('keeps the usual cache TTL for a completed cross snapshot', async () => {
    let now = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ rows: [], projection: {
      builtAt: '2026-10-01T00:00:00Z', refreshing: false, refreshFailed: false,
    } }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await fetchOwnedCrossRegions({ all: true })
    now = 16000
    await fetchOwnedCrossRegions({ all: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    now = 61001
    await fetchOwnedCrossRegions({ all: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('loads the signed-in guild trend for a selected date range without placing guild identity in the request', async () => {
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(typeof input === 'string' ? input : input.toString())
      return new Response(JSON.stringify({ month: '2026-08', months: ['2026-08'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await expect(fetchOwnGuildTrends({ startDate: '2026-08-01', endDate: '2026-08-28' })).resolves.toMatchObject({ month: '2026-08' })
    expect(requests).toEqual(['/local-data/guild/trends?startDate=2026-08-01&endDate=2026-08-28'])
  })

  it('passes a selected guild only for the administrator trend workflow', async () => {
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(typeof input === 'string' ? input : input.toString())
      return new Response(JSON.stringify({ month: '2026-08', months: ['2026-08'] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await fetchGuildTrends({ startDate: '2026-08-01', endDate: '2026-08-28', regionId: 408, unionId: '3111907704' })
    expect(requests).toEqual(['/local-data/guild/trends?startDate=2026-08-01&endDate=2026-08-28&regionId=408&unionId=3111907704'])
  })

  it('batch-saves manual cross-guild ratings through the protected local route', async () => {
    const requests: Array<{ url: string; method?: string; body?: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: typeof input === 'string' ? input : input.toString(),
        method: init?.method,
        body: init?.body ? String(init.body) : undefined,
      })
      return new Response(JSON.stringify({
        ok: true,
        rating: 3,
        matched: 2,
        changed: 2,
        unchanged: 0,
        assignments: { 'member-a': 3, 'member-b': 3 },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    await expect(setCrossGuildManualRatings(408, '3111907704', {
      memberIds: ['member-a', 'member-b'],
      rating: 3,
    })).resolves.toMatchObject({ matched: 2, assignments: { 'member-a': 3 } })
    expect(requests).toEqual([{
      url: '/local-data/cross/408/union/3111907704/manual-ratings/batch',
      method: 'POST',
      body: JSON.stringify({ memberIds: ['member-a', 'member-b'], rating: 3 }),
    }])
  })

  it('starts a local Jiuyou export using an existing account id', async () => {
    const requests: Array<{ url: string; method?: string; body?: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: typeof input === 'string' ? input : input.toString(),
        method: init?.method,
        body: init?.body ? String(init.body) : undefined,
      })
      return new Response(JSON.stringify({ ok: true, jobId: 'export-job', status: 'queued' }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await expect(startJiuyouLocalExport({ accountId: 'cross-407-a' })).resolves.toEqual({
      ok: true,
      jobId: 'export-job',
      status: 'queued',
    })
    expect(requests).toEqual([{
      url: '/local-admin/jiuyou/local-exports',
      method: 'POST',
      body: JSON.stringify({ accountId: 'cross-407-a' }),
    }])
  })

  it('passes the fixed segmented refresh mode without exposing proxy configuration', async () => {
    const requests: Array<{ url: string; method?: string; body?: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: typeof input === 'string' ? input : input.toString(),
        method: init?.method,
        body: init?.body ? String(init.body) : undefined,
      })
      return new Response(JSON.stringify({ ok: true, jobId: 'segmented-export-job', status: 'queued' }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await startJiuyouLocalExport({
      accountId: 'cross-407-a',
      collectionMode: 'vpn_chained_socks5',
    })

    expect(requests).toEqual([{
      url: '/local-admin/jiuyou/local-exports',
      method: 'POST',
      body: JSON.stringify({
        accountId: 'cross-407-a',
        collectionMode: 'vpn_chained_socks5',
      }),
    }])
  })

  it('downloads a completed local Jiuyou export package using the server-provided business filename', async () => {
    const requests: string[] = []
    const click = vi.fn()
    const revoke = vi.fn()
    const anchor = { href: '', download: '', click } as unknown as HTMLAnchorElement
    vi.stubGlobal('document', { createElement: vi.fn(() => anchor) })
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:jiuyou-export'),
      revokeObjectURL: revoke,
    })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(typeof input === 'string' ? input : input.toString())
      return new Response(new Blob(['{}']), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Disposition': "attachment; filename*=UTF-8''%E9%97%AE%E9%BC%8E%E5%8F%B0-%E4%B9%9D%E5%B9%BD%E5%88%86%E7%BB%84-2026-08-%E7%AC%AC2%E5%91%A8-%E7%AC%AC1%E6%88%98%E5%8C%BA%E4%B8%8A%E5%8D%8A%E5%8C%BA.json",
        },
      })
    }))

    await downloadJiuyouLocalExport('c5b3fd6e-851b-4c72-a4aa-88a6f86c3447')

    expect(requests).toEqual([
      '/local-admin/jiuyou/local-exports/c5b3fd6e-851b-4c72-a4aa-88a6f86c3447',
    ])
    expect(anchor.download).toBe('问鼎台-九幽分组-2026-08-第2周-第1战区上半区.json')
    expect(click).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledWith('blob:jiuyou-export')
  })

  it('loads the owned cross-region distribution without requesting snapshots', async () => {
    const requests: string[] = []
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(typeof input === 'string' ? input : input.toString())
        return new Response(JSON.stringify({ rows: [], total: 0, offset: 0, limit: 24 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await fetchOwnedCrossRegions({ minSid: 101, maxSid: 164, offset: 24, limit: 12 })

    expect(requests).toEqual([
      '/local-data/cross/regions?sid_min=101&sid_max=164&offset=24&limit=12',
    ])
  })

  it('reuses the complete cross-region response during quick page revisits', async () => {
    const requests: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(typeof input === 'string' ? input : input.toString())
        return new Response(JSON.stringify({
          rows: [],
          total: 0,
          offset: 0,
          limit: 0,
          mountains: { minSid: 1, maxSid: 1, names: ['蓬莱'] },
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await fetchOwnedCrossRegions({ all: true, query: 'cache-probe' })
    await fetchOwnedCrossRegions({ all: true, query: 'cache-probe' })

    expect(requests).toEqual(['/local-data/cross/regions?all=1&q=cache-probe'])
  })

  it('deduplicates concurrent complete cross-region requests', async () => {
    let resolveResponse: ((response: Response) => void) | undefined
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => {
      resolveResponse = resolve
    }))
    vi.stubGlobal('fetch', fetchMock)

    const first = fetchOwnedCrossRegions({ all: true, query: 'shared-request' })
    const second = fetchOwnedCrossRegions({ all: true, query: 'shared-request' })
    resolveResponse?.(new Response(JSON.stringify({
      rows: [], total: 0, offset: 0, limit: 0,
      mountains: { minSid: 1, maxSid: 1, names: ['蓬莱'] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

    await Promise.all([first, second])

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('loads persisted daily update coverage for the admin panel', async () => {
    const requests: string[] = []
    vi.stubGlobal('localStorage', { getItem: () => null })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(typeof input === 'string' ? input : input.toString())
      return new Response(JSON.stringify({
        day: '2026-08-02',
        generatedAt: '2026-08-02T02:00:00+08:00',
        alliances: { updated: 2098, total: 2098, remaining: 0, percent: 100, lastUpdatedAt: '2026-08-02 01:18:56' },
        members: { updated: 98097, total: 121222, remaining: 23125, percent: 80.9, lastUpdatedAt: '2026-08-02 01:40:08' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    const status = await fetchAdminDailyUpdateStatus()

    expect(status.alliances.updated).toBe(2098)
    expect(status.members.remaining).toBe(23125)
    expect(requests).toEqual(['/local-admin/daily-update-status'])
  })

  it('loads only the server-defined current-month rating management summary', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({
      ratingMonth: '2026-10', dataAvailable: true, summary: { missingMembers: 5 }, regions: [],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', request)
    expect((await fetchAdminRatingManagement()).ratingMonth).toBe('2026-10')
    expect(request).toHaveBeenCalledWith('/local-admin/rating-management', expect.objectContaining({
      credentials: 'include',
    }))
  })

  it('loads cross coverage through an administrator-only endpoint', async () => {
    const requests: string[] = []
    vi.stubGlobal('localStorage', { getItem: () => null })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(typeof input === 'string' ? input : input.toString())
      return new Response(JSON.stringify({ summary: {}, regions: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await fetchLocalCrossCoverage()

    expect(requests).toEqual(['/local-admin/cross/coverage'])
  })

  it('requests the local fuzzy-search endpoint with its selected scope', async () => {
    const requests: string[] = []
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(typeof input === 'string' ? input : input.toString())
        return new Response(JSON.stringify({ q: '无极', scope: 'members', alliances: [], members: [], regions: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await fetchLocalSearch('无极', 'members')

    expect(requests).toEqual(['/local-data/search?q=%E6%97%A0%E6%9E%81&scope=members&limit=50'])
  })

  it('requests the selected local ranking board and calculation options', async () => {
    const requests: string[] = []
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(typeof input === 'string' ? input : input.toString())
        return new Response(JSON.stringify({
          board: 'alliance_avg_bonus',
          rows: [],
          limited: false,
          limit: 100,
          sort: 'buff',
          trim: 2,
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await fetchLocalRankings({
      board: 'alliance_avg_bonus',
      sort: 'buff',
      trim: 2,
      allianceTag: '九霄联盟\u001f#49a985',
    })

    expect(requests).toEqual([
      '/local-data/rankings?board=alliance_avg_bonus&sort=buff&trim=2&alliance=%E4%B9%9D%E9%9C%84%E8%81%94%E7%9B%9F%1F%2349a985',
    ])
  })

  it('deduplicates and briefly reuses identical ranking requests', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      board: 'alliance_power',
      rows: [],
      limited: false,
      limit: 100,
      sort: 'sum',
      trim: 0,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await Promise.all([
      fetchLocalRankings({ board: 'alliance_power' }),
      fetchLocalRankings({ board: 'alliance_power' }),
    ])
    await fetchLocalRankings({ board: 'alliance_power' })

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('stores a rating account through the member own-guild endpoint', async () => {
    const requests: Array<{ url: string; body: string }> = []
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({
          url: typeof input === 'string' ? input : input.toString(),
          body: String(init?.body || ''),
        })
        return new Response(JSON.stringify({
          ok: true,
          status: 'saved',
          message: '评级账号已加入跨服采集账号池',
          account: { id: 'rating-408', hasToken: false },
        }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    const result = await configureCrossRegionRatingAccount(408, '4081001', {
      account: 'test-user',
      password: 'test-pass',
    })

    expect(result.status).toBe('saved')
    expect(result.message).toContain('加入跨服采集账号池')

    expect(requests).toEqual([{
      url: '/local-data/cross/408/union/4081001/rating-account',
      body: JSON.stringify({ account: 'test-user', password: 'test-pass' }),
    }])
  })

  it('starts rating collection from the administrator-only account route', async () => {
    const requests: string[] = []
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(typeof input === 'string' ? input : input.toString())
        return new Response(JSON.stringify({
          id: 'rating-job',
          accountId: 'rating-408',
          regionId: 408,
          status: 'running',
          createdAt: '2026-08-01T00:00:00Z',
          finishedAt: null,
          message: 'running',
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await startRatingAccountCollection('rating-408')

    expect(requests).toEqual([
      '/local-admin/cross-accounts/rating-408/rating-collection',
    ])
  })

  it('captures only the current MuMu login JSON for one account', async () => {
    const requests: Array<{ url: string; method?: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: typeof input === 'string' ? input : input.toString(),
        method: init?.method,
      })
      return new Response(JSON.stringify({ jobId: 'mumu-job', status: 'running' }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await captureMumuLoginMaterialCrossAccount('cross-408')

    expect(requests).toEqual([{
      url: '/local-admin/cross-accounts/cross-408/mumu-login-material',
      method: 'POST',
    }])
  })

  it('requests all owned cross regions when the distribution page disables pagination', async () => {
    const requests: string[] = []
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(typeof input === 'string' ? input : input.toString())
        return new Response(JSON.stringify({ rows: [], total: 0, offset: 0, limit: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await fetchOwnedCrossRegions({ all: true } as Parameters<typeof fetchOwnedCrossRegions>[0])

    expect(requests).toEqual(['/local-data/cross/regions?all=1'])
  })

  it('loads a cross-region alliance detail through its dedicated owned-data endpoint', async () => {
    const requests: string[] = []
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(typeof input === 'string' ? input : input.toString())
        return new Response(JSON.stringify({ guild: { id: 4081, name: '无极' }, members: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await fetchOwnedCrossGuild(408, 4081)

    expect(requests).toEqual(['/local-data/cross/408/union/4081'])
  })

  it('preserves the HTTP status when a local alliance detail request is rejected', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: 'authentication_required',
      message: '请登录后访问',
    }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    })))

    await expect(fetchOwnedCrossGuild(408, '4081')).rejects.toMatchObject({ status: 401 })
  })

  it('downloads an owned 64-region member workbook from its dedicated local endpoint', async () => {
    const requests: string[] = []
    const click = vi.fn()
    const revoke = vi.fn()
    const anchor = { href: '', download: '', click } as unknown as HTMLAnchorElement
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal('document', {
      createElement: vi.fn(() => anchor),
    })
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:member-export'),
      revokeObjectURL: revoke,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(typeof input === 'string' ? input : input.toString())
        return new Response(new Blob(['xlsx']), {
          status: 200,
          headers: {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          },
        })
      }),
    )

    await downloadOwnedCrossExport(371, '3100040043', 'region64', '371-372-成员.xlsx')

    expect(requests).toEqual([
      '/local-data/cross/371/union/3100040043/export?scope=region64',
    ])
    expect(anchor.download).toBe('371-372-成员.xlsx')
    expect(click).toHaveBeenCalledOnce()
    expect(revoke).toHaveBeenCalledWith('blob:member-export')
  })

  it('starts collection with an existing login json through the dedicated endpoint', async () => {
    const requests: Array<{ url: string; method?: string }> = []
    vi.stubGlobal('localStorage', {
      getItem: () => 'local-admin:test',
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ url: typeof input === 'string' ? input : input.toString(), method: init?.method })
        return new Response(JSON.stringify({ jobId: 'job-1', status: 'running' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    const result = await collectExistingLoginCrossAccount('cross-408')

    expect(result).toEqual({ jobId: 'job-1', status: 'running' })
    expect(requests).toEqual([
      {
        url: '/local-admin/cross-accounts/cross-408/collect-existing',
        method: 'POST',
      },
    ])
  })


  it('starts login material refresh through the credential endpoint', async () => {
    const requests: Array<{ url: string; method?: string }> = []
    vi.stubGlobal('localStorage', {
      getItem: () => 'local-admin:test',
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ url: typeof input === 'string' ? input : input.toString(), method: init?.method })
        return new Response(JSON.stringify({ jobId: 'job-refresh', status: 'running' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    const result = await refreshLoginMaterialCrossAccount('cross-408')

    expect(result).toEqual({ jobId: 'job-refresh', status: 'running' })
    expect(requests).toEqual([
      {
        url: '/local-admin/cross-accounts/cross-408/refresh-login-material',
        method: 'POST',
      },
    ])
  })
  it('sends explicit server selection bound to the previous login job', async () => {
    const requests: Array<{ url: string; body: unknown }> = []
    vi.stubGlobal('localStorage', { getItem: () => 'local-admin:test', setItem: () => undefined, removeItem: () => undefined })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: input.toString(), body: init?.body ? JSON.parse(String(init.body)) : null })
      return new Response(JSON.stringify({ jobId: 'selected', status: 'running' }), {
        status: 202, headers: { 'Content-Type': 'application/json' },
      })
    }))
    await refreshLoginMaterialCrossAccount('cross-fixture', { serverId: 3105596, selectionJobId: 'previous' })
    expect(requests).toEqual([{ url: '/local-admin/cross-accounts/cross-fixture/refresh-login-material',
      body: { serverId: 3105596, selectionJobId: 'previous' } }])
  })
  it('saves an extra credential for one region without starting collection', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal('localStorage', {
      getItem: () => 'local-admin:test',
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({
          url: typeof input === 'string' ? input : input.toString(),
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        return new Response(JSON.stringify({ accountId: 'cross-408-extra', status: 'saved', rows: [] }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    const result = await saveCrossRegionCredential({
      regionId: 408,
      crossServerName: '金星5-泰威16',
      serverRange: '311185-311216',
      serverStart: 311185,
      serverEnd: 311216,
      account: 'extra',
      password: 'pwd',
      topN: 2,
    })

    expect(result).toMatchObject({ accountId: 'cross-408-extra', status: 'saved' })
    expect(requests).toEqual([
      {
        url: '/local-admin/cross-regions/408/accounts',
        method: 'POST',
        body: {
          regionId: 408,
          crossServerName: '金星5-泰威16',
          serverRange: '311185-311216',
          serverStart: 311185,
          serverEnd: 311216,
          account: 'extra',
          password: 'pwd',
          topN: 2,
        },
      },
    ])
  })

  it('imports account credentials by selecting canonical cross-region metadata', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal('localStorage', { getItem: () => 'local-admin:test' })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      requests.push({
        url,
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })
      return new Response(JSON.stringify(url.endsWith('/options')
        ? { mountainCatalogMaxSid: 1035, rows: [{ id: 408, name: '金星5-泰威16', bid: 311185, eid: 311216, serverRange: '311185-311216', mountainRange: '133-164', mountainMinSid: 133, mountainMaxSid: 164, sortOrder: 408 }] }
        : { accountId: 'cross-408-catalog', status: 'saved', rows: [] }), {
        status: init?.method === 'POST' ? 201 : 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    const options = await fetchAdminCrossRegionOptions()
    expect(options.mountainCatalogMaxSid).toBe(1035)
    const result = await saveCatalogCrossRegionCredential({
      regionId: options.rows[0].id,
      account: 'catalog-account',
      password: 'catalog-password',
    })

    expect(result.accountId).toBe('cross-408-catalog')
    expect(requests).toEqual([
      { url: '/local-admin/cross-regions/options', method: undefined, body: undefined },
      {
        url: '/local-admin/cross-regions/408/accounts',
        method: 'POST',
        body: { source: 'catalog', account: 'catalog-account', password: 'catalog-password' },
      },
    ])
  })

  it('updates topN settings for one account or a whole region', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal('localStorage', {
      getItem: () => 'local-admin:test',
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({
          url: typeof input === 'string' ? input : input.toString(),
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        return new Response(JSON.stringify({ ok: true, rows: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await updateCrossAccountSettings('cross-408-a', { topN: 2 })
    await updateCrossRegionSettings(408, { topN: 2 })

    expect(requests).toEqual([
      {
        url: '/local-admin/cross-accounts/cross-408-a/settings',
        method: 'POST',
        body: { topN: 2 },
      },
      {
        url: '/local-admin/cross-regions/408/settings',
        method: 'POST',
        body: { topN: 2 },
      },
    ])
  })

  it('uses dedicated administrator routes for manual rating scopes and encodes account ids', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({
          url: typeof input === 'string' ? input : input.toString(),
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        return new Response(JSON.stringify({ ok: true, account: { id: 'account/a' }, rows: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await updateCrossAccountManualRatingScope('account/a', { minSid: 129, maxSid: 160 })
    await clearCrossAccountManualRatingScope('account/a')

    expect(requests).toEqual([
      {
        url: '/local-admin/cross-accounts/account%2Fa/manual-rating-scope',
        method: 'POST',
        body: { minSid: 129, maxSid: 160 },
      },
      {
        url: '/local-admin/cross-accounts/account%2Fa/manual-rating-scope',
        method: 'DELETE',
        body: undefined,
      },
    ])
  })

  it('sends an explicit manual rating range to the account collection route', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: typeof input === 'string' ? input : input.toString(),
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })
      return new Response(JSON.stringify({
        jobId: 'manual-account-job',
        status: 'running',
        requestedMinSid: 1000,
        requestedMaxSid: 1050,
      }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await expect(startCrossAccountManualRatingCollection('account/a', { minSid: 1000, maxSid: 1050 }))
      .resolves.toMatchObject({ requestedMinSid: 1000, requestedMaxSid: 1050 })

    expect(requests).toEqual([{
      url: '/local-admin/cross-accounts/account%2Fa/manual-rating-collection',
      method: 'POST',
      body: { minSid: 1000, maxSid: 1050 },
    }])
  })

  it('starts a current-JSON Jiuyou group job for exactly one encoded account without credentials', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: typeof input === 'string' ? input : input.toString(),
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })
      return new Response(JSON.stringify({ ok: true, jobId: 'jiuyou-job', status: 'queued' }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await startCrossAccountJiuyouGroupCapture('account/a?#')

    expect(requests).toEqual([{
      url: '/local-admin/cross-accounts/account%2Fa%3F%23/jiuyou-group-captures',
      method: 'POST',
      body: {},
    }])
  })

  it('uses dedicated coverage and manual rating job routes with exact range payloads', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString()
        requests.push({
          url,
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        const payload = url.includes('/coverage')
          ? { schemaVersion: 1, requestedMinSid: 129, requestedMaxSid: 160 }
          : url.endsWith('/jobs')
            ? { jobId: 'job/one', status: 'pending' }
            : { schemaVersion: 1, type: 'manual-rating-backfill', jobId: 'job/one', status: 'running' }
        return new Response(JSON.stringify(payload), {
          status: url.endsWith('/jobs') ? 202 : 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await fetchManualRatingCoverage()
    await fetchManualRatingCoverage({ minSid: 129, maxSid: 160 })
    const started = await startManualRatingBackfill({ minSid: 129, maxSid: 160 })
    await fetchManualRatingBackfillJob(started.jobId)

    expect(requests).toEqual([
      {
        url: '/local-admin/manual-rating/coverage',
        method: undefined,
        body: undefined,
      },
      {
        url: '/local-admin/manual-rating/coverage?minSid=129&maxSid=160',
        method: undefined,
        body: undefined,
      },
      {
        url: '/local-admin/manual-rating/jobs',
        method: 'POST',
        body: { minSid: 129, maxSid: 160 },
      },
      {
        url: '/local-admin/manual-rating/jobs/job%2Fone',
        method: undefined,
        body: undefined,
      },
    ])
  })

  it('propagates manual rating endpoint error messages and HTTP status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ message: '目标山头范围无效' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })),
    )

    const error = await fetchManualRatingCoverage({ minSid: 160, maxSid: 129 }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ message: '目标山头范围无效', status: 400 })
  })

  it('keeps manual backfill jobs structurally independent from legacy monthly rating jobs', () => {
    expectTypeOf<ManualRatingBackfillJob>().not.toMatchTypeOf<RatingUpdateJob>()
  })

  it('starts rating update in only-pending-month mode when requested', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal('localStorage', {
      getItem: () => 'local-admin:test',
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({
          url: typeof input === 'string' ? input : input.toString(),
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        return new Response(JSON.stringify({ jobId: 'job-rating', status: 'running' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    const result = await startMonthlyRatingUpdate({ onlyPendingMonth: true })

    expect(result).toEqual({ jobId: 'job-rating', status: 'running' })
    expect(requests).toEqual([
      {
        url: '/local-admin/rating-accounts/monthly-update',
        method: 'POST',
        body: { onlyPendingMonth: true },
      },
    ])
  })

  it('keeps explicit concurrency on full and partial monthly updates', async () => {
    const bodies: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ jobId: 'job-rating', status: 'running' }), {
        status: 202, headers: { 'Content-Type': 'application/json' },
      })
    }))
    await startMonthlyRatingUpdate({ concurrency: 1 })
    await startMonthlyRatingUpdate({ concurrency: 12, onlyPendingMonth: true })
    expect(bodies).toEqual([{ concurrency: 1 }, { concurrency: 12, onlyPendingMonth: true }])
  })

  it('uses dedicated administrator routes for Jiuyou capture and review', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString()
        requests.push({
          url,
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        const payload = url.endsWith('/captures') && init?.method === 'POST'
          ? { ok: true, jobId: 'job-1', status: 'queued' }
          : url.includes('/jobs/')
            ? { id: 'job-1', type: 'jiuyou-group-capture', status: 'running', progress: 20 }
          : url.endsWith('/classification') || url.endsWith('/factions') || url.endsWith('/confirm') || url.endsWith('/publish') || url.endsWith('/publish/revoke')
              ? { ok: true, capture: { id: 'capture-1' } }
              : { rows: [], activeJobId: null }
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await fetchJiuyouCaptures()
    await startJiuyouCapture({ account: 'fixture-account', password: 'fixture-password' })
    await fetchJiuyouCaptureJob('job-1')
    await updateJiuyouCaptureClassification('capture-1', { zone: 2, half: 'lower' })
    await updateJiuyouGroupFactions('capture-1', {
      gameType: 2,
      groupId: 100001,
      factions: [{ label: '青龙阵营', unionIds: ['u-1'], neutral: false }],
    })
    await settleJiuyouCapture('capture-1')
    await settleJiuyouCapture('capture-2', 'pool-account-2')
    await confirmJiuyouCapture('capture-1')
    await publishJiuyouCapture('capture-1')
    await revokeJiuyouPublication('capture-1')

    expect(requests).toEqual([
      { url: '/local-admin/jiuyou/captures', method: undefined, body: undefined },
      {
        url: '/local-admin/jiuyou/captures',
        method: 'POST',
        body: { account: 'fixture-account', password: 'fixture-password' },
      },
      { url: '/local-admin/jiuyou/jobs/job-1', method: undefined, body: undefined },
      {
        url: '/local-admin/jiuyou/captures/capture-1/classification',
        method: 'POST',
        body: { zone: 2, half: 'lower' },
      },
      {
        url: '/local-admin/jiuyou/captures/capture-1/factions',
        method: 'POST',
        body: {
          gameType: 2,
          groupId: 100001,
          factions: [{ label: '青龙阵营', unionIds: ['u-1'], neutral: false }],
        },
      },
      { url: '/local-admin/jiuyou/captures/capture-1/settlement', method: 'POST', body: {} },
      { url: '/local-admin/jiuyou/captures/capture-2/settlement', method: 'POST', body: { accountId: 'pool-account-2' } },
      { url: '/local-admin/jiuyou/captures/capture-1/confirm', method: 'POST', body: undefined },
      { url: '/local-admin/jiuyou/captures/capture-1/publish', method: 'POST', body: undefined },
      { url: '/local-admin/jiuyou/captures/capture-1/publish/revoke', method: 'POST', body: undefined },
    ])
  })

  it('starts the all-account Jiuyou grouping batch with an empty request body', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: typeof input === 'string' ? input : input.toString(),
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })
      return new Response(JSON.stringify({ ok: true, jobId: 'batch-job-1', status: 'queued' }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await expect(startJiuyouAllGroupCapture()).resolves.toEqual({
      ok: true,
      jobId: 'batch-job-1',
      status: 'queued',
    })
    expect(requests).toEqual([{
      url: '/local-admin/jiuyou/all-group-captures',
      method: 'POST',
      body: {},
    }])
  })

  it('starts an existing-login-JSON-only Jiuyou batch without account identifiers or credentials', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: typeof input === 'string' ? input : input.toString(),
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })
      return new Response(JSON.stringify({ ok: true, jobId: 'json-batch-job', status: 'queued' }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await startJiuyouAllGroupCapture({ existingLoginJsonOnly: true, concurrency: 3, intervalSeconds: 2.5 })

    expect(requests).toEqual([{
      url: '/local-admin/jiuyou/all-group-captures',
      method: 'POST',
      body: { existingLoginJsonOnly: true, concurrency: 3, intervalSeconds: 2.5 },
    }])
  })

  it('loads sanitized Jiuyou account options and sends accountId without exposing credentials', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    const rows: Array<{ accountId: string; label: string; ready: boolean; minSid?: number; serverStart?: number }> = Array.from({ length: 673 }, (_, index) => ({
      accountId: `history-${index + 1}`,
      label: `历史账号 ${index + 1}`,
      ready: true,
    }))
    rows[0] = { ...rows[0], minSid: 1, serverStart: 1_234_567 }
    const batchRows: Array<{ accountId: string; label: string; ready: boolean; minSid?: number; serverStart?: number }> = Array.from({ length: 75 }, (_, index) => ({
      accountId: `pool-${index + 1}`,
      label: `跨服账号 ${index + 1}`,
      ready: index < 52,
    }))
    batchRows[0] = { ...batchRows[0], minSid: 2, serverStart: 2_345_678 }
    const existingJsonBatchRows: Array<{ accountId: string; label: string; ready: boolean; minSid?: number; serverStart?: number }> = Array.from({ length: 20 }, (_, index) => ({
      accountId: `existing-json-${index + 1}`,
      label: `已有 JSON ${index + 1}`,
      ready: index < 16,
    }))
    existingJsonBatchRows[0] = { ...existingJsonBatchRows[0], minSid: 3, serverStart: 3_456_789 }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({
          url: typeof input === 'string' ? input : input.toString(),
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        return new Response(JSON.stringify({
          rows,
          recentAccountIds: ['history-1'],
          batchRows,
          existingJsonBatchRows,
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    const accounts = await fetchJiuyouAccounts()
    expect(accounts.rows).toHaveLength(673)
    expect(accounts.rows[0]).toEqual({ accountId: 'history-1', label: '历史账号 1', ready: true, minSid: 1, serverStart: 1_234_567 })
    expect(accounts.batchRows).toHaveLength(75)
    expect(accounts.batchRows?.[0]).toEqual({ accountId: 'pool-1', label: '跨服账号 1', ready: true, minSid: 2, serverStart: 2_345_678 })
    expect(accounts.batchRows?.filter((account) => account.ready)).toHaveLength(52)
    expect(accounts.existingJsonBatchRows).toHaveLength(20)
    expect(accounts.existingJsonBatchRows?.[0]).toMatchObject({ minSid: 3, serverStart: 3_456_789 })
    expect(accounts.existingJsonBatchRows?.filter((account) => account.ready)).toHaveLength(16)
    await startJiuyouCapture({ accountId: 'history-1' })

    expect(requests).toEqual([
      { url: '/local-admin/jiuyou/accounts', method: undefined, body: undefined },
      { url: '/local-admin/jiuyou/captures', method: 'POST', body: { accountId: 'history-1' } },
    ])
  })

  it('passes schedule account searches to the server without exposing credentials', async () => {
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(typeof input === 'string' ? input : input.toString())
      return new Response(JSON.stringify({ config: {}, eventMonth: '2026-09', scopes: [], accounts: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await fetchJiuyouSchedule('蓬莱山 13')

    expect(requests).toEqual(['/local-admin/jiuyou/schedule?accountQuery=%E8%93%AC%E8%8E%B1%E5%B1%B1%2013'])
  })

  it('uses scoped member and administrator routes for Jiuyou forum discussions', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      requests.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      return new Response(JSON.stringify(url.includes('/local-admin/') ? { rows: [] } : { scope: {}, topics: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))
    const scope = { eventMonth: '2026-08', weekIndex: 2, zone: 1, half: 'upper' as const, groupLabel: '神威A' }

    await fetchJiuyouDiscussion(scope)
    await createJiuyouDiscussionTopic(scope, { title: '对局分析', body: '测试内容' })
    await createJiuyouDiscussionReply(9, { body: '回复内容', parentReplyId: 7 })
    await setJiuyouDiscussionTopicLiked(9, true)
    await setJiuyouDiscussionTopicLiked(9, false)
    await deleteJiuyouDiscussionEntry('reply', 7)
    await fetchAdminJiuyouDiscussionEntries(25)
    await deleteAdminJiuyouDiscussionEntry('topic', 9, '管理员审核')

    expect(requests).toEqual([
      { url: '/local-data/jiuyou/discussions?eventMonth=2026-08&weekIndex=2&zone=1&half=upper&groupLabel=%E7%A5%9E%E5%A8%81A', method: undefined, body: undefined },
      { url: '/local-data/jiuyou/discussions/topics', method: 'POST', body: { ...scope, title: '对局分析', body: '测试内容' } },
      { url: '/local-data/jiuyou/discussions/topics/9/replies', method: 'POST', body: { body: '回复内容', parentReplyId: 7 } },
      { url: '/local-data/jiuyou/discussions/topics/9/like', method: 'POST', body: {} },
      { url: '/local-data/jiuyou/discussions/topics/9/like', method: 'DELETE', body: {} },
      { url: '/local-data/jiuyou/discussions/replies/7', method: 'DELETE', body: {} },
      { url: '/local-admin/jiuyou/discussions?limit=25', method: undefined, body: undefined },
      { url: '/local-admin/jiuyou/discussions/topics/9', method: 'DELETE', body: { reason: '管理员审核' } },
    ])
  })

  it('uses member-scoped routes for Jiuyou winner predictions', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: typeof input === 'string' ? input : input.toString(),
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })
      return new Response(JSON.stringify({ scope: {}, factions: [], open: true, selectedFactionLabel: null, closesAt: '' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))
    const scope = { eventMonth: '2026-08', weekIndex: 2, zone: 1, half: 'upper' as const, groupLabel: '神威A' }

    await fetchJiuyouPredictions(scope)
    await setJiuyouPrediction(scope, '青龙阵营')
    await clearJiuyouPrediction(scope)

    expect(requests).toEqual([
      { url: '/local-data/jiuyou/predictions?eventMonth=2026-08&weekIndex=2&zone=1&half=upper&groupLabel=%E7%A5%9E%E5%A8%81A', method: undefined, body: undefined },
      { url: '/local-data/jiuyou/predictions', method: 'POST', body: { ...scope, factionLabel: '青龙阵营' } },
      { url: '/local-data/jiuyou/predictions', method: 'DELETE', body: scope },
    ])
  })

  it('loads the public Jiuyou DTO from the member route', async () => {
    const requests: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(typeof input === 'string' ? input : input.toString())
        return new Response(JSON.stringify({ capture: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await fetchLocalJiuyou()
    expect(requests).toEqual(['/local-data/jiuyou'])
  })

  it('requests an exact published Jiuyou month and week', async () => {
    const requests: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(typeof input === 'string' ? input : input.toString())
        return new Response(JSON.stringify({ capture: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await fetchLocalJiuyouPage({
      eventMonth: '2026-08',
      weekIndex: 1,
      zone: 2,
      half: 'lower',
    })
    expect(requests).toEqual([
      '/local-data/jiuyou?eventMonth=2026-08&weekIndex=1&zone=2&half=lower',
    ])
  })

  it('deduplicates and briefly reuses the same Jiuyou page request', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ capture: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const options = { eventMonth: '2026-08', weekIndex: 1, zone: 2, half: 'lower' as const }

    await Promise.all([fetchLocalJiuyouPage(options), fetchLocalJiuyouPage(options)])
    await fetchLocalJiuyouPage(options)

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('returns published Jiuyou navigation without inventing zone options', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({
        capture: null,
        navigation: {
          eventMonth: '2026-08',
          weekIndex: 2,
          periods: [{ eventMonth: '2026-08', weeks: [1, 2] }],
          rows: [{ zone: 3, half: 'lower', groups: [{ key: '神威A', label: '神威A', tier: 'divine' }] }],
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })),
    )

    await expect(fetchLocalJiuyouPage()).resolves.toMatchObject({
      capture: null,
      navigation: { rows: [{ zone: 3, half: 'lower' }] },
    })
  })

  it('starts both full-pool updates in only-pending-today mode when requested', async () => {
    const requests: Array<{ url: string; method?: string; body?: unknown }> = []
    vi.stubGlobal('localStorage', {
      getItem: () => 'local-admin:test',
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({
          url: typeof input === 'string' ? input : input.toString(),
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        return new Response(JSON.stringify({ jobId: 'job-full', status: 'running' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await startFullUnionUpdate({ onlyPendingToday: true })
    await startFullMemberUpdate({ onlyPendingToday: true })

    expect(requests).toEqual([
      {
        url: '/local-admin/full-union-pool/update',
        method: 'POST',
        body: { onlyPendingToday: true },
      },
      {
        url: '/local-admin/full-member-pool/update',
        method: 'POST',
        body: { onlyPendingToday: true },
      },
    ])
  })

  it('loads local cross-region power history from the sqlite-backed endpoint', async () => {
    const requests: string[] = []
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(typeof input === 'string' ? input : input.toString())
        return new Response(
          JSON.stringify({
            rows: [
              {
                recorded_at: '2026-07-25 12:00:00',
                total_power: '100',
                member_count: 65,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }),
    )

    const rows = await fetchLocalCrossPowerHistory(408, 4081, 30)

    expect(rows).toEqual([
      {
        recorded_at: '2026-07-25 12:00:00',
        total_power: '100',
        member_count: 65,
      },
    ])
    expect(requests).toEqual(['/local-data/cross/408/4081/power-history?days=30'])
  })

  it('loads local cross-region member power history from the sqlite-backed endpoint', async () => {
    const requests: string[] = []
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(typeof input === 'string' ? input : input.toString())
        return new Response(
          JSON.stringify({
            rows: [
              {
                recorded_at: '2026-07-25 12:00:00',
                power: '24000000000000000',
                role_level: 123,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }),
    )

    const rows = await fetchLocalCrossMemberHistory(408, 4081, 1001, 30, undefined, true)

    expect(rows).toEqual([
      {
        recorded_at: '2026-07-25 12:00:00',
        power: '24000000000000000',
        role_level: 123,
      },
    ])
    expect(requests).toEqual(['/local-data/cross/408/4081/member/1001/history?days=30&all=1'])
  })
})
