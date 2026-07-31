import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  collectExistingLoginCrossAccount,
  refreshLoginMaterialCrossAccount,
  fetchLocalCrossMemberHistory,
  fetchLocalCrossPowerHistory,
  saveCrossRegionCredential,
  startDailyUpdateCrossAccounts,
  updateCrossAccountSettings,
  updateCrossRegionSettings,
} from './client'

describe('local data client', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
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

  it('starts daily update in only-pending-today mode when requested', async () => {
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
        return new Response(JSON.stringify({ jobId: 'job-daily', status: 'running' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    const result = await startDailyUpdateCrossAccounts({ onlyPendingToday: true })

    expect(result).toEqual({ jobId: 'job-daily', status: 'running' })
    expect(requests).toEqual([
      {
        url: '/local-admin/cross-accounts/daily-update',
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

