// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CAPTCHA_APP_ID,
  createTencentCaptcha,
  loadTencentCaptchaSdk,
  normalizeTencentCaptchaResult,
  TENCENT_CAPTCHA_LOAD_TIMEOUT_MS,
  TENCENT_CAPTCHA_SCRIPT_URL,
  type TencentCaptchaInstance,
} from './tencentCaptcha'

afterEach(() => {
  delete (window as Window & { TencentCaptcha?: unknown }).TencentCaptcha
  document.querySelectorAll('script[data-game-login-tcaptcha="true"]').forEach((script) => script.remove())
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('Tencent CAPTCHA adapter', () => {
  it('does not add the vendor script before the lazy loader is invoked', async () => {
    const doc = document.implementation.createHTMLDocument('fixture')
    const ctor = vi.fn(function FakeCaptcha() { return { show: vi.fn() } as unknown as TencentCaptchaInstance })
    const win = { TencentCaptcha: ctor } as unknown as Window
    expect(doc.querySelector('script')).toBeNull()

    const loaded = await loadTencentCaptchaSdk(win, doc)
    expect(loaded).toBe(ctor)
    expect(doc.querySelector('script')).toBeNull()
  })

  it('injects the exact SDK URL only on demand and does not make a real network request', async () => {
    const doc = document.implementation.createHTMLDocument('fixture')
    const win = {} as Window
    const pending = loadTencentCaptchaSdk(win, doc)
    const script = doc.querySelector<HTMLScriptElement>('script[data-game-login-tcaptcha="true"]')
    expect(script?.src).toBe(TENCENT_CAPTCHA_SCRIPT_URL)
    expect(script?.async).toBe(true)

    const ctor = vi.fn(function FakeCaptcha() { return { show: vi.fn() } as unknown as TencentCaptchaInstance })
    ;(win as Window & { TencentCaptcha?: unknown }).TencentCaptcha = ctor
    script?.dispatchEvent(new Event('load'))
    await expect(pending).resolves.toBe(ctor)
    expect(ctor).not.toHaveBeenCalled()
  })

  it('times out a stalled SDK load, removes its script, and permits only a later user-triggered retry', async () => {
    vi.useFakeTimers()
    const doc = document.implementation.createHTMLDocument('fixture')
    const win = {} as Window
    const first = loadTencentCaptchaSdk(win, doc)
    const failed = first.catch((error: unknown) => error)
    const firstScript = doc.querySelector<HTMLScriptElement>('script[data-game-login-tcaptcha="true"]')
    expect(firstScript).not.toBeNull()

    await vi.advanceTimersByTimeAsync(TENCENT_CAPTCHA_LOAD_TIMEOUT_MS)
    expect(await failed).toMatchObject({ message: 'captcha-sdk-unavailable' })
    expect(firstScript?.isConnected).toBe(false)
    expect(doc.querySelector('script[data-game-login-tcaptcha="true"]')).toBeNull()

    const retry = loadTencentCaptchaSdk(win, doc)
    const retryScript = doc.querySelector<HTMLScriptElement>('script[data-game-login-tcaptcha="true"]')
    expect(retryScript).not.toBe(firstScript)
    const ctor = vi.fn(function FakeCaptcha() { return { show: vi.fn() } as unknown as TencentCaptchaInstance })
    ;(win as Window & { TencentCaptcha?: unknown }).TencentCaptcha = ctor
    retryScript?.dispatchEvent(new Event('load'))
    await expect(retry).resolves.toBe(ctor)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('constructs with the pinned app id, normalizes the callback and blocks stale construction', async () => {
    const show = vi.fn()
    let vendorCallback: ((raw: unknown) => void) | undefined
    const ctor = vi.fn(function FakeCaptcha(appid: string, callback: (raw: unknown) => void) {
      expect(appid).toBe('190330050')
      vendorCallback = callback
      return { show } as unknown as TencentCaptchaInstance
    })
    ;(window as Window & { TencentCaptcha?: unknown }).TencentCaptcha = ctor
    const callback = vi.fn()
    const instance = await createTencentCaptcha(callback)
    expect(instance.show).toBe(show)
    instance.show()
    expect(show).toHaveBeenCalledOnce()
    vendorCallback?.({ ret: 0, ticket: 'opaque-ticket', randstr: 'opaque-rand' })
    expect(callback).toHaveBeenCalledWith({
      kind: 'success',
      proof: { ret: 0, ticket: 'opaque-ticket', randstr: 'opaque-rand' },
    })

    const staleCallback = vi.fn()
    const currentCtor = vi.fn()
    ;(window as Window & { TencentCaptcha?: unknown }).TencentCaptcha = currentCtor
    await expect(createTencentCaptcha(staleCallback, () => false)).rejects.toThrow('stale-captcha')
    expect(currentCtor).not.toHaveBeenCalled()
    expect(CAPTCHA_APP_ID).toBe('190330050')
  })

  it.each([
    [{ ret: 2, ticket: 'close', randstr: 'x' }, { kind: 'closed' }],
    [{ ret: 1, ticket: 'ticket', randstr: 'x' }, { kind: 'error' }],
    [{ ret: 0, errorCode: 17, ticket: 'ticket', randstr: 'x' }, { kind: 'error' }],
    [{ ret: 0, ticket: 'trerror_123', randstr: 'x' }, { kind: 'error' }],
    [{ ret: 0, ticket: 'ticket-trerror_123', randstr: 'x' }, { kind: 'error' }],
    [{ ret: 0, ticket: 'ticket', randstr: 'trerror_123' }, { kind: 'error' }],
    [{ ret: 0, ticket: 'contains space', randstr: 'x' }, { kind: 'error' }],
    [{ ret: 0, ticket: '票据', randstr: 'x' }, { kind: 'error' }],
    [{ ret: 0, ticket: 'ticket', randstr: '' }, { kind: 'error' }],
    [null, { kind: 'error' }],
  ])('normalizes vendor callback %j to a safe result', (raw, expected) => {
    expect(normalizeTencentCaptchaResult(raw)).toEqual(expected)
  })
})
