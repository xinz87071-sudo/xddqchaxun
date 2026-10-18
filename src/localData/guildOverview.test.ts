import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fetchAdminGuildOverviews,
  fetchGuildOverview,
  fetchGuildOverviewJob,
  fetchGuildOverviewRecord,
  fetchGuildOverviewRecords,
  fetchManagedGuildOptions,
  downloadGuildOverviewExport,
  GuildOverviewApiError,
  removeGuildOverviewAccount,
  saveGuildOverviewAccount,
  saveGuildOverviewRecord,
  importLatestGuildOverviewSnapshot,
  setAdminGuildOverviewEnabled,
  startGuildOverviewQuery,
} from './guildOverview'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function stubDownloadDom() {
  const clicked = vi.fn()
  const removed = vi.fn()
  const appended = vi.fn()
  const anchor = { href: '', download: '', hidden: false, click: clicked, remove: removed } as unknown as HTMLAnchorElement
  const createElement = vi.fn(() => anchor)
  vi.stubGlobal('document', { createElement, body: { appendChild: appended } } as unknown as Document)
  const createObjectURL = vi.fn((blob: Blob) => {
    expect(blob).toBeInstanceOf(Blob)
    return 'blob:export-test'
  })
  const revokeObjectURL = vi.fn()
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
  return { anchor, clicked, removed, appended, createElement, createObjectURL, revokeObjectURL }
}

describe('guild overview API', () => {
  it('loads one guild with credentials and no-store cache settings', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: typeof input === 'string' ? input : input.toString(), init })
      return jsonResponse({ ok: true, enabled: true })
    }))

    await fetchGuildOverview(408, '3111907704')
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('/local-data/cross/408/union/3111907704/overview')
    expect(requests[0].init?.credentials).toBe('include')
    expect(requests[0].init?.cache).toBe('no-store')
    const getHeaders = requests[0].init?.headers
    expect(getHeaders).toBeInstanceOf(Headers)
    if (!(getHeaders instanceof Headers)) throw new Error('Expected request headers')
    expect(getHeaders.get('Accept')).toBe('application/json')
  })

  it('saves shared pool credentials and unlinks the guild account under the account endpoint', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: typeof input === 'string' ? input : input.toString(), init })
      return jsonResponse({ ok: true, enabled: true, account: { configured: true } })
    }))

    // Runtime callers can still carry stale attributes from an older client.
    const legacyInput = {
      regionId: 4,
      unionId: '3111222333',
      username: 'game-user',
      password: 'secret-password',
      serverId: 3111222333,
      label: 'legacy label',
    }
    await saveGuildOverviewAccount(legacyInput)
    await removeGuildOverviewAccount(4, '3111222333')

    expect(requests[0].url).toBe('/local-data/cross/4/union/3111222333/overview/account')
    expect(requests[0].init?.method).toBe('PUT')
    expect(JSON.parse(String(requests[0].init?.body))).toEqual({
      username: 'game-user',
      password: 'secret-password',
    })
    expect(requests[0].url).not.toContain('game-user')
    expect(requests[0].url).not.toContain('secret-password')
    const putHeaders = requests[0].init?.headers
    if (!(putHeaders instanceof Headers)) throw new Error('Expected PUT request headers')
    expect(putHeaders.get('Content-Type')).toBe('application/json')
    expect(requests[1].url).toBe('/local-data/cross/4/union/3111222333/overview/account')
    expect(requests[1].init?.method).toBe('DELETE')
    expect(requests[1].init?.credentials).toBe('include')
    expect(requests[1].init?.cache).toBe('no-store')
  })

  it('submits the selected API-provided activity identifier and polls the encoded job path', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: typeof input === 'string' ? input : input.toString(), init })
      return jsonResponse({ ok: true, job: { id: 'job/1', activity: 'rotating-event-v2', status: 'running' } })
    }))

    await startGuildOverviewQuery(8, '3111222333', 'rotating-event-v2', undefined, 'record/1')
    await fetchGuildOverviewJob(8, '3111222333', 'job/1')

    expect(requests[0].url).toBe('/local-data/cross/8/union/3111222333/overview/queries')
    expect(requests[0].init?.method).toBe('POST')
    expect(JSON.parse(String(requests[0].init?.body))).toEqual({ activity: 'rotating-event-v2', recordId: 'record/1' })
    expect(requests[1].url).toBe('/local-data/cross/8/union/3111222333/overview/jobs/job%2F1')
    for (const request of requests) {
      expect(request.init?.credentials).toBe('include')
      expect(request.init?.cache).toBe('no-store')
    }
  })

  it('keeps recordId optional for existing query clients', async () => {
    let body = ''
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      body = String(init?.body)
      return jsonResponse({ ok: true, job: { id: 'job-legacy', activity: 'weiyang', status: 'running' } })
    }))

    await startGuildOverviewQuery(8, '3111222333', 'weiyang')
    expect(JSON.parse(body)).toEqual({ activity: 'weiyang' })
  })

  it('downloads an encoded activity or table export as a Blob and releases the temporary URL', async () => {
    const dom = stubDownloadDom()
    const requests: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: typeof input === 'string' ? input : input.toString(), init })
      return new Response('xlsx-payload', {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': "attachment; filename=\"fallback.xlsx\"; filename*=UTF-8''%E5%A6%96%E7%9B%9F%E5%8C%85%E8%A1%A8.xlsx",
        },
      })
    }))

    await downloadGuildOverviewExport({ regionId: 408, unionId: '3111907704', recordId: 'record/春季', tableId: 'enemy/id #1' })

    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('/local-data/cross/408/union/3111907704/overview/records/record%2F%E6%98%A5%E5%AD%A3/export/tables/enemy%2Fid%20%231')
    expect(requests[0].init?.credentials).toBe('include')
    expect(requests[0].init?.cache).toBe('no-store')
    expect(requests[0].init?.headers).toEqual({
      Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    expect(dom.anchor.download).toBe('妖盟包表.xlsx')
    expect(dom.createElement).toHaveBeenCalledWith('a')
    expect(dom.appended).toHaveBeenCalledWith(dom.anchor)
    expect(dom.clicked).toHaveBeenCalledOnce()
    expect(dom.removed).toHaveBeenCalledOnce()
    expect(dom.createObjectURL).toHaveBeenCalledOnce()
    const firstObjectUrlCall = dom.createObjectURL.mock.calls.at(0)
    if (!firstObjectUrlCall) throw new Error('Expected one object URL call')
    const downloadedBlob = firstObjectUrlCall[0]
    if (!(downloadedBlob instanceof Blob)) throw new Error('Expected a Blob download')
    expect(await downloadedBlob.text()).toBe('xlsx-payload')
    expect(dom.revokeObjectURL).toHaveBeenCalledWith('blob:export-test')
  })

  it('uses fixed export errors and never creates a download for failed responses', async () => {
    const dom = stubDownloadDom()
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      error: 'overview_snapshot_required',
      message: 'must not echo private server text',
    }, 409)))

    await expect(downloadGuildOverviewExport({ regionId: 4, unionId: '3111222333', recordId: 'record-1' }))
      .rejects.toMatchObject({
        name: 'GuildOverviewApiError',
        status: 409,
        code: 'overview_snapshot_required',
        message: '暂无可导出的成功快照，请先查询该活动。',
      } satisfies Partial<GuildOverviewApiError>)
    expect(dom.clicked).not.toHaveBeenCalled()
    expect(dom.createObjectURL).not.toHaveBeenCalled()
  })

  it('does not start a download when its request is aborted before the response is processed', async () => {
    const dom = stubDownloadDom()
    let resolveFetch!: (response: Response) => void
    const pendingResponse = new Promise<Response>((resolve) => { resolveFetch = resolve })
    vi.stubGlobal('fetch', vi.fn(() => pendingResponse))
    const controller = new AbortController()

    const pending = downloadGuildOverviewExport({
      regionId: 4,
      unionId: '3111222333',
      recordId: 'record-1',
      signal: controller.signal,
    })
    controller.abort()
    resolveFetch(new Response('xlsx-payload', { headers: { 'Content-Disposition': 'attachment; filename="file.xlsx"' } }))

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(dom.clicked).not.toHaveBeenCalled()
    expect(dom.createObjectURL).not.toHaveBeenCalled()
  })

  it('loads admin configuration and managed guild choices without caching', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: typeof input === 'string' ? input : input.toString(), init })
      return jsonResponse({ ok: true, enabled: true, guilds: [], rows: [] })
    }))

    await fetchAdminGuildOverviews()
    await fetchManagedGuildOptions()
    await setAdminGuildOverviewEnabled(9, '3111987654', true)

    expect(requests.map(({ url }) => url)).toEqual([
      '/local-admin/guild-overviews',
      '/api/admin/managed-alliances?status=all',
      '/local-admin/guild-overviews/9/3111987654',
    ])
    expect(requests[2].init?.method).toBe('PUT')
    expect(JSON.parse(String(requests[2].init?.body))).toEqual({ enabled: true })
    expect(requests.every(({ init }) => init?.credentials === 'include' && init.cache === 'no-store')).toBe(true)
  })

  it('lists, loads, creates, updates, and imports a selected manual activity record', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: typeof input === 'string' ? input : input.toString(), init })
      return jsonResponse({ ok: true, records: [], record: { id: 'record/1', activity: 'wanmeng', label: '第一轮', snapshot: null } })
    }))
    const input = {
      activity: 'wanmeng' as const,
      label: '第一轮',
      startDate: '2026-10-18',
      endDate: '2026-10-18',
      seasonName: '秋季赛',
      seasonStartDate: '2026-10-01',
      seasonEndDate: '2026-10-31',
    }

    await fetchGuildOverviewRecords(4, '3111222333')
    await fetchGuildOverviewRecord(4, '3111222333', 'record/1')
    await saveGuildOverviewRecord(4, '3111222333', input)
    await saveGuildOverviewRecord(4, '3111222333', input, 'record/1')
    await importLatestGuildOverviewSnapshot(4, '3111222333', 'record/1')

    expect(requests.map(({ url, init }) => [url, init?.method])).toEqual([
      ['/local-data/cross/4/union/3111222333/overview/records', undefined],
      ['/local-data/cross/4/union/3111222333/overview/records/record%2F1', undefined],
      ['/local-data/cross/4/union/3111222333/overview/records', 'POST'],
      ['/local-data/cross/4/union/3111222333/overview/records/record%2F1', 'PUT'],
      ['/local-data/cross/4/union/3111222333/overview/records/record%2F1/import-latest', 'POST'],
    ])
    expect(JSON.parse(String(requests[2].init?.body))).toEqual(input)
    expect(JSON.parse(String(requests[3].init?.body))).toEqual(input)
    expect(requests.every(({ init }) => init?.credentials === 'include' && init.cache === 'no-store')).toBe(true)
  })

  it('maps allowlisted server errors to fixed messages and keeps status without exposing raw response text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      ok: false,
      error: 'collection_busy',
      message: 'server text must not be echoed with private values',
    }, 409)))

    await expect(startGuildOverviewQuery(5, '3111907704', 'rotating-event-1')).rejects.toMatchObject({
      name: 'GuildOverviewApiError',
      status: 409,
      code: 'collection_busy',
      message: '其他采集任务正在执行，请稍后查询，避免账号顶号。',
    } satisfies Partial<GuildOverviewApiError>)
  })

  it('maps account validation failures without asking the user to enter a game server ID', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'invalid_account' }, 400)))

    await expect(fetchGuildOverview(5, '3111907704'))
      .rejects.toMatchObject({
        name: 'GuildOverviewApiError',
        status: 400,
        code: 'invalid_account',
        message: '账号配置无效，请检查账号和密码。',
      } satisfies Partial<GuildOverviewApiError>)
  })
})
