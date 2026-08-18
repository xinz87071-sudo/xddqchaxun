import { afterEach, describe, expect, it, vi } from 'vitest'
import { SiteAuthError } from './siteAuth.ts'
import { exchangeMiniCode } from './miniWechat.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('wechat mini login exchange', () => {
  it('exchanges a code for an openid without exposing the app secret', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ openid: 'openid-a', session_key: 'secret' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))

    const result = await exchangeMiniCode('wx-code', {
      appId: 'wx-app-id',
      appSecret: 'wx-app-secret',
      fetcher,
    })

    expect(result).toEqual({ openid: 'openid-a' })
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('appid=wx-app-id'), expect.objectContaining({ method: 'GET' }))
    expect(JSON.stringify(result)).not.toContain('session_key')
  })

  it('maps WeChat errors and missing configuration to safe domain errors', async () => {
    await expect(exchangeMiniCode('wx-code', {
      appId: 'wx-app-id',
      appSecret: 'wx-app-secret',
      fetcher: vi.fn(async () => new Response(JSON.stringify({ errcode: 40029, errmsg: 'invalid code' }), { status: 200 })),
    })).rejects.toThrowError(expect.objectContaining({ code: 'invalid_wechat_code', status: 401 }))

    await expect(exchangeMiniCode('wx-code', { fetcher: vi.fn() })).rejects.toThrowError(
      expect.objectContaining({ code: 'miniapp_not_configured', status: 503 }),
    )
  })

  it('rejects malformed codes before making an upstream request', async () => {
    const fetcher = vi.fn()
    await expect(exchangeMiniCode('', {
      appId: 'wx-app-id',
      appSecret: 'wx-app-secret',
      fetcher,
    })).rejects.toThrowError(SiteAuthError)
    expect(fetcher).not.toHaveBeenCalled()
  })
})
