// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const authMock = vi.hoisted(() => ({ user: null as any, loading: false }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => authMock }))

import { GameLoginCaptchaPanel } from './GameLoginCaptchaPanel'

const baseChallenge = {
  id: 'challenge_id_1234567890',
  attemptId: 'attempt-123',
  appid: '190330050',
  accountLabel: '账号****42',
  source: 'cross-account-refresh',
  jobId: 'job_123',
  createdAt: '2099-01-01T00:00:00.000Z',
  expiresAt: '2099-01-01T00:03:00.000Z',
}

let root: Root | null = null
let container: HTMLDivElement | null = null
let fetchMock: ReturnType<typeof vi.fn>
let instances: FakeCaptcha[]
let onConstruct: ((callback: (value: unknown) => void) => void) | null

class FakeCaptcha {
  readonly callback: (value: unknown) => void
  readonly show = vi.fn()
  readonly destroy = vi.fn()

  constructor(appid: string, callback: (value: unknown) => void) {
    if (appid !== '190330050') throw new Error('wrong-app-id')
    this.callback = callback
    instances.push(this)
    onConstruct?.(callback)
  }
}

function jsonResponse(status: number, value: unknown) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => value,
  } as Response
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function mountPanel() {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root?.render(<GameLoginCaptchaPanel />))
  await flush()
  return container
}

function setSdk() {
  ;(window as Window & { TencentCaptcha?: unknown }).TencentCaptcha = FakeCaptcha
}

async function openFirstChallenge(target: HTMLElement) {
  const button = target.querySelector<HTMLButtonElement>('.game-login-captcha-panel__primary')
  if (!button) throw new Error('missing-open-button')
  await act(async () => button.click())
  await flush()
  return button
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  authMock.user = { id: 7, role: 'member' }
  authMock.loading = false
  instances = []
  onConstruct = null
  const challenges = [baseChallenge]
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/game-login/captchas' && (!init || init.method === 'GET')) {
      return jsonResponse(200, { challenges, serverNow: new Date().toISOString() })
    }
    if (url.endsWith('/cancel')) return jsonResponse(200, { ok: true })
    if (url.endsWith('/proof')) return jsonResponse(202, { ok: true })
    return jsonResponse(404, { message: 'PRIVATE' })
  })
  vi.stubGlobal('fetch', fetchMock)
  document.querySelectorAll('script[data-game-login-tcaptcha="true"]').forEach((script) => script.remove())
  delete (window as Window & { TencentCaptcha?: unknown }).TencentCaptcha
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = null
  container?.remove()
  container = null
  document.querySelectorAll('script[data-game-login-tcaptcha="true"]').forEach((script) => script.remove())
  delete (window as Window & { TencentCaptcha?: unknown }).TencentCaptcha
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('shared manual game-login captcha panel', () => {
  it('does not poll or expose task state while signed out, and starts after identity becomes authenticated', async () => {
    authMock.user = null
    const target = await mountPanel()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(target.textContent).toBe('')

    authMock.user = { id: 7, role: 'member' }
    await act(async () => root?.render(<GameLoginCaptchaPanel />))
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(target.textContent).toContain('账号****42')
  })

  it('recovers masked pending tasks on mount and loads the external SDK only after a click', async () => {
    const target = await mountPanel()
    expect(target.textContent).toContain('账号****42')
    expect(target.textContent).toContain('刷新登录 JSON')
    expect(target.textContent).toContain('任务 job_123')
    expect(target.textContent).toContain('成功后原任务继续')
    expect(target.textContent).not.toContain(baseChallenge.id)
    expect(document.querySelector('script[data-game-login-tcaptcha="true"]')).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await openFirstChallenge(target)
    const script = document.querySelector<HTMLScriptElement>('script[data-game-login-tcaptcha="true"]')
    expect(script?.src).toBe('https://turing.captcha.qcloud.com/TCaptcha.js')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    setSdk()
    await act(async () => script?.dispatchEvent(new Event('load')))
    await flush()
    expect(instances).toHaveLength(1)
    expect(instances[0]?.show).toHaveBeenCalledOnce()
  })

  it('invalidates a pending SDK load when the user cancels before the script finishes', async () => {
    const target = await mountPanel()
    await openFirstChallenge(target)
    const script = document.querySelector<HTMLScriptElement>('script[data-game-login-tcaptcha="true"]')
    expect(target.textContent).toContain('正在打开')
    const cancel = target.querySelector<HTMLButtonElement>('.game-login-captcha-panel__secondary')
    await act(async () => cancel?.click())
    await flush()
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/cancel'))).toBe(true)

    setSdk()
    await act(async () => script?.dispatchEvent(new Event('load')))
    await flush()
    expect(instances).toHaveLength(0)
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/proof'))).toBe(false)
  })

  it('allows ret=2 to close and reopen the same task, and submits a successful callback only once', async () => {
    const otherChallenge = {
      ...baseChallenge,
      id: 'challenge_id_abcdefghij',
      attemptId: 'attempt-456',
      source: '妖盟活动查询',
      jobId: 'guild_job_456789',
    }
    const challenges = [baseChallenge, otherChallenge]
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/game-login/captchas' && (!init || init.method === 'GET')) {
        return jsonResponse(200, { challenges, serverNow: new Date().toISOString() })
      }
      if (url.endsWith('/cancel')) return jsonResponse(200, { ok: true })
      if (url.endsWith('/proof')) return jsonResponse(202, { ok: true })
      return jsonResponse(404, {})
    })
    setSdk()
    const target = await mountPanel()
    await openFirstChallenge(target)
    expect(instances).toHaveLength(1)
    expect(target.textContent).toContain('妖盟活动查询')
    expect(target.textContent).toContain('任务 job_123')
    expect(target.textContent).toContain('任务 b_456789')

    await act(async () => instances[0]?.callback({ ret: 2, ticket: 'do-not-show', randstr: 'do-not-show' }))
    await flush()
    expect(target.textContent).toContain('可重新打开同一验证')
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/proof'))).toBe(false)
    expect(instances[0]?.destroy).toHaveBeenCalledOnce()

    await openFirstChallenge(target)
    expect(instances).toHaveLength(2)
    expect(instances[1]?.show).toHaveBeenCalledOnce()
    const ticket = 'TICKET_SUPER_SECRET'
    const randstr = 'RANDSTR_SUPER_SECRET'
    await act(async () => {
      instances[1]?.callback({ ret: 0, ticket, randstr })
      instances[1]?.callback({ ret: 0, ticket: 'DUPLICATE_SECRET', randstr })
      await Promise.resolve()
    })
    await flush()

    const proofCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/proof'))
    expect(proofCalls).toHaveLength(1)
    expect(JSON.parse(String(proofCalls[0]?.[1]?.body))).toMatchObject({ ticket, randstr, attemptId: baseChallenge.attemptId })
    expect(target.textContent).not.toContain(ticket)
    expect(target.textContent).not.toContain(randstr)
    expect(target.textContent).not.toContain('DUPLICATE_SECRET')
    expect(window.location.href).not.toContain(ticket)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('prevents another task opening while proof submission is pending', async () => {
    const second = { ...baseChallenge, id: 'challenge_id_abcdefghij', attemptId: 'attempt-456', accountLabel: '第二账号**2' }
    const challenges = [baseChallenge, second]
    let resolveProof: ((value: Response) => void) | undefined
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/game-login/captchas' && (!init || init.method === 'GET')) return Promise.resolve(jsonResponse(200, { challenges }))
      if (url.endsWith('/proof')) return new Promise<Response>((resolve) => { resolveProof = resolve })
      if (url.endsWith('/cancel')) return Promise.resolve(jsonResponse(200, { ok: true }))
      return Promise.resolve(jsonResponse(404, {}))
    })
    setSdk()
    const target = await mountPanel()
    await openFirstChallenge(target)
    await act(async () => instances[0]?.callback({ ret: 0, ticket: 'secret', randstr: 'secret-rand' }))
    await flush()
    const openButtons = Array.from(target.querySelectorAll<HTMLButtonElement>('.game-login-captcha-panel__primary'))
    expect(openButtons).toHaveLength(2)
    expect(openButtons[1]?.disabled).toBe(true)
    resolveProof?.(jsonResponse(202, { ok: true }))
    await flush()
  })

  it('preserves submitting state when the SDK constructor invokes success synchronously', async () => {
    const second = { ...baseChallenge, id: 'challenge_id_abcdefghij', attemptId: 'attempt-456', accountLabel: '第二账号**2' }
    const challenges = [baseChallenge, second]
    let resolveProof: ((value: Response) => void) | undefined
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/game-login/captchas' && (!init || init.method === 'GET')) {
        return Promise.resolve(jsonResponse(200, { challenges, serverNow: new Date().toISOString() }))
      }
      if (url.endsWith('/proof')) return new Promise<Response>((resolve) => { resolveProof = resolve })
      if (url.endsWith('/cancel')) return Promise.resolve(jsonResponse(200, { ok: true }))
      return Promise.resolve(jsonResponse(404, {}))
    })
    onConstruct = (callback) => callback({ ret: 0, ticket: 'sync-ticket', randstr: 'sync-rand' })
    setSdk()
    const target = await mountPanel()
    await openFirstChallenge(target)

    const openButtons = Array.from(target.querySelectorAll<HTMLButtonElement>('.game-login-captcha-panel__primary'))
    expect(openButtons[0]?.textContent).toContain('正在提交')
    expect(openButtons[1]?.disabled).toBe(true)
    expect(instances[0]?.show).not.toHaveBeenCalled()
    expect(instances[0]?.destroy).toHaveBeenCalledOnce()
    resolveProof?.(jsonResponse(202, { ok: true }))
    await flush()
  })

  it('ignores callbacks after identity changes and unmount', async () => {
    setSdk()
    const target = await mountPanel()
    await openFirstChallenge(target)
    const oldIdentityCallback = instances[0]?.callback

    authMock.user = { id: 8, role: 'member' }
    await act(async () => root?.render(<GameLoginCaptchaPanel />))
    await flush()
    await act(async () => oldIdentityCallback?.({ ret: 0, ticket: 'STALE_IDENTITY_SECRET', randstr: 'stale' }))
    await flush()
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/proof'))).toBe(false)
    expect(instances[0]?.destroy).toHaveBeenCalledOnce()

    const button = target.querySelector<HTMLButtonElement>('.game-login-captcha-panel__primary')
    await act(async () => button?.click())
    await flush()
    const unmountCallback = instances.at(-1)?.callback
    if (root) await act(async () => root?.unmount())
    root = null
    await act(async () => unmountCallback?.({ ret: 0, ticket: 'STALE_UNMOUNT_SECRET', randstr: 'stale' }))
    await flush()
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/proof'))).toBe(false)
  })

  it('uses server time for expiry and never auto-cancels; explicit cancel remains available', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-22T01:00:00.000Z'))
    const expiring = { ...baseChallenge, expiresAt: '2026-10-22T01:00:01.000Z' }
    let deny = true
    const challenges = [expiring]
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/game-login/captchas' && (!init || init.method === 'GET')) {
        return deny ? jsonResponse(403, { message: 'PRIVATE' }) : jsonResponse(200, {
          challenges,
          serverNow: '2026-10-22T01:00:00.000Z',
        })
      }
      if (String(input).endsWith('/cancel')) return jsonResponse(200, { ok: true })
      return jsonResponse(404, {})
    })
    const target = await mountPanel()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    deny = false
    authMock.user = { id: 7, role: 'admin' }
    await act(async () => root?.render(<GameLoginCaptchaPanel />))
    await flush()
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/api/game-login/captchas')).toHaveLength(2)

    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    await flush()
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/cancel'))).toBe(false)
    expect(target.textContent).toContain('已到期，等待服务端清理')
    const cancel = target.querySelector<HTMLButtonElement>('.game-login-captcha-panel__secondary')
    expect(cancel?.disabled).toBe(false)
    await act(async () => cancel?.click())
    await flush()
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/cancel'))).toBe(true)
  })

  it('does not expire or cancel early when the browser clock is five minutes ahead', async () => {
    vi.useFakeTimers()
    const localNow = new Date('2026-10-22T01:05:00.000Z')
    const serverNowMs = Date.parse('2026-10-22T01:00:00.000Z')
    vi.setSystemTime(localNow)
    const expiring = { ...baseChallenge, expiresAt: '2026-10-22T01:03:00.000Z' }
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/game-login/captchas' && (!init || init.method === 'GET')) {
        const serverNow = new Date(serverNowMs + (Date.now() - localNow.getTime())).toISOString()
        return jsonResponse(200, { challenges: [expiring], serverNow })
      }
      if (url.endsWith('/cancel')) return jsonResponse(200, { ok: true })
      return jsonResponse(404, {})
    })
    const target = await mountPanel()
    const open = target.querySelector<HTMLButtonElement>('.game-login-captcha-panel__primary')
    expect(target.textContent).toContain('剩余 180 秒')
    expect(open?.disabled).toBe(false)

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    await flush()
    expect(target.textContent).toContain('剩余 170 秒')
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/cancel'))).toBe(false)
    expect(open?.disabled).toBe(false)
  })
})
