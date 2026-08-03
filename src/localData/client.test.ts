import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  collectExistingLoginCrossAccount,
  clearLocalDataRequestCache,
  fetchAdminDailyUpdateStatus,
  configureCrossRegionRatingAccount,
  downloadOwnedCrossExport,
  fetchRatingAccountJob,
  refreshLoginMaterialCrossAccount,
  fetchLocalCrossMemberHistory,
  fetchLocalCrossPowerHistory,
  fetchLocalRankings,
  fetchLocalSearch,
  fetchOwnedCrossGuild,
  fetchOwnedCrossRegions,
  saveCrossRegionCredential,
  startMonthlyRatingUpdate,
  startFullMemberUpdate,
  startFullUnionUpdate,
  updateCrossAccountSettings,
  updateCrossRegionSettings,
} from './client'

describe('local data client', () => {
  afterEach(() => {
    clearLocalDataRequestCache()
    vi.unstubAllGlobals()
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
          status: 'collecting',
          jobId: 'rating-job',
          refreshError: '',
          account: { id: 'rating-408', hasToken: false },
        }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    await configureCrossRegionRatingAccount(408, '4081001', {
      account: 'test-user',
      password: 'test-pass',
    })

    expect(requests).toEqual([{
      url: '/local-data/cross/408/union/4081001/rating-account',
      body: JSON.stringify({ account: 'test-user', password: 'test-pass' }),
    }])
  })

  it('polls rating progress through the same own-guild scope', async () => {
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

    await fetchRatingAccountJob(408, '4081001', 'rating-job')

    expect(requests).toEqual([
      '/local-data/cross/408/union/4081001/rating-account/jobs/rating-job',
    ])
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

    const rows = await fetchLocalCrossMemberHistory(408, 4081, 1001, 30)

    expect(rows).toEqual([
      {
        recorded_at: '2026-07-25 12:00:00',
        power: '24000000000000000',
        role_level: 123,
      },
    ])
    expect(requests).toEqual(['/local-data/cross/408/4081/member/1001/history?days=30'])
  })
})
