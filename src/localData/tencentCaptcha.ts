export const CAPTCHA_APP_ID = '190330050' as const
export const TENCENT_CAPTCHA_SCRIPT_URL = 'https://turing.captcha.qcloud.com/TCaptcha.js'
export const TENCENT_CAPTCHA_LOAD_TIMEOUT_MS = 15_000

export interface TencentCaptchaProof {
  ret: 0
  errorCode?: 0
  ticket: string
  randstr: string
}

export type TencentCaptchaResult =
  | { kind: 'success'; proof: TencentCaptchaProof }
  | { kind: 'closed' }
  | { kind: 'error' }

export interface TencentCaptchaInstance {
  show(): void
  destroy?: () => void
}

type TencentCaptchaCallback = (result: unknown) => void
type TencentCaptchaConstructor = new (
  appid: string,
  callback: TencentCaptchaCallback,
  options: Record<string, unknown>,
) => TencentCaptchaInstance

declare global {
  interface Window {
    TencentCaptcha?: TencentCaptchaConstructor
  }
}

const pendingLoads = new WeakMap<Document, Promise<TencentCaptchaConstructor>>()

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function safeProofPart(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string' || value.length < 1 || value.length > maxLength) return null
  if (!/^[\x21-\x7e]+$/.test(value)) return null
  return value
}

/** Normalize only the documented callback fields; callback errors never escape. */
export function normalizeTencentCaptchaResult(value: unknown): TencentCaptchaResult {
  const raw = asRecord(value)
  if (!raw) return { kind: 'error' }
  if (raw.ret === 2) return { kind: 'closed' }
  if (raw.ret !== 0 || (raw.errorCode !== undefined && raw.errorCode !== 0)) return { kind: 'error' }

  const ticket = safeProofPart(raw.ticket, 4_096)
  const randstr = safeProofPart(raw.randstr, 512)
  if (!ticket || !randstr || /trerror_/i.test(ticket) || /trerror_/i.test(randstr)) return { kind: 'error' }

  return {
    kind: 'success',
    proof: {
      ret: 0,
      ...(raw.errorCode === 0 ? { errorCode: 0 as const } : {}),
      ticket,
      randstr,
    },
  }
}

function getConstructor(win: Window): TencentCaptchaConstructor | null {
  return typeof win.TencentCaptcha === 'function' ? win.TencentCaptcha : null
}

/** Load the Tencent SDK only when called from the user-triggered open action. */
export function loadTencentCaptchaSdk(
  win: Window = window,
  doc: Document = document,
): Promise<TencentCaptchaConstructor> {
  const loadedConstructor = getConstructor(win)
  if (loadedConstructor) return Promise.resolve(loadedConstructor)

  const pending = pendingLoads.get(doc)
  if (pending) return pending

  const promise = new Promise<TencentCaptchaConstructor>((resolve, reject) => {
    const existingScript = doc.querySelector<HTMLScriptElement>('script[data-game-login-tcaptcha="true"]')
    const script = existingScript || doc.createElement('script')
    let settled = false
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      script.removeEventListener('load', onLoad)
      script.removeEventListener('error', onError)
      if (timeoutId !== undefined) clearTimeout(timeoutId)
      timeoutId = undefined
    }
    const fail = () => {
      if (settled) return
      settled = true
      cleanup()
      script.remove()
      reject(new Error('captcha-sdk-unavailable'))
    }
    const onLoad = () => {
      if (settled) return
      const constructor = getConstructor(win)
      if (!constructor) {
        fail()
        return
      }
      settled = true
      cleanup()
      resolve(constructor)
    }
    const onError = () => fail()
    script.addEventListener('load', onLoad, { once: true })
    script.addEventListener('error', onError, { once: true })
    timeoutId = setTimeout(fail, TENCENT_CAPTCHA_LOAD_TIMEOUT_MS)
    if (!existingScript) {
      script.async = true
      script.src = TENCENT_CAPTCHA_SCRIPT_URL
      script.dataset.gameLoginTcaptcha = 'true'
      doc.head.appendChild(script)
    }
  })
  pendingLoads.set(doc, promise)
  const clearPendingLoad = () => {
    if (pendingLoads.get(doc) === promise) pendingLoads.delete(doc)
  }
  void promise.then(clearPendingLoad, clearPendingLoad)
  return promise
}

export async function createTencentCaptcha(
  callback: (result: TencentCaptchaResult) => void,
  isStillCurrent: () => boolean = () => true,
): Promise<TencentCaptchaInstance> {
  const Constructor = await loadTencentCaptchaSdk()
  // The user can change identity, cancel, or navigate away while the SDK is loading.
  // In that case, do not construct a popup-capable SDK instance at all.
  if (!isStillCurrent()) throw new Error('stale-captcha')
  return new Constructor(CAPTCHA_APP_ID, (raw) => callback(normalizeTencentCaptchaResult(raw)), {})
}
