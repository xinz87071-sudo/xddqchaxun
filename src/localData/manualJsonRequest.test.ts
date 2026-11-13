import { afterEach, describe, expect, it, vi } from 'vitest'
import { refreshLoginMaterialCrossAccount } from './client'

afterEach(() => vi.unstubAllGlobals())

describe('explicit manual JSON request', () => {
  it('keeps the normal refresh automatic and adds the new header only when explicitly selected', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ jobId: 'fixture', status: 'running' }),
      { headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetch)
    await refreshLoginMaterialCrossAccount('fixture')
    await refreshLoginMaterialCrossAccount('fixture', undefined, { captchaMode: 'manual' })
    const calls = fetch.mock.calls as unknown as Array<[string, RequestInit]>
    expect(new Headers(calls[0][1].headers).has('x-xddq-captcha-mode')).toBe(false)
    expect(new Headers(calls[1][1].headers).get('x-xddq-captcha-mode')).toBe('manual')
    expect(calls[1][0]).toBe('/local-admin/cross-accounts/fixture/refresh-login-material')
  })

  it('does not alter a role-server selection payload in manual mode', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ jobId: 'fixture', status: 'running' }),
      { headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetch)
    await refreshLoginMaterialCrossAccount('cross-fixture', { serverId: 310001, selectionJobId: 'previous' }, { captchaMode: 'manual' })
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(new Headers(init.headers).get('x-xddq-captcha-mode')).toBe('manual')
    expect(JSON.parse(init.body as string)).toEqual({ serverId: 310001, selectionJobId: 'previous' })
  })
})
