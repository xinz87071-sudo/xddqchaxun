import { SiteAuthError } from './siteAuth.ts'

interface MiniWechatPayload {
  openid?: unknown
  errcode?: unknown
  errmsg?: unknown
}

export interface MiniWechatExchangeConfig {
  appId?: string
  appSecret?: string
  fetcher?: typeof fetch
}

function clean(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

export async function exchangeMiniCode(codeValue: unknown, config: MiniWechatExchangeConfig = {}) {
  const code = clean(codeValue)
  if (!code || code.length > 512 || /[\r\n]/.test(code)) {
    throw new SiteAuthError('invalid_wechat_code', 401, '微信登录凭证无效')
  }
  const appId = clean(config.appId || process.env.WENDINGTAI_MINI_APP_ID)
  const appSecret = clean(config.appSecret || process.env.WENDINGTAI_MINI_APP_SECRET)
  if (!appId || !appSecret) {
    throw new SiteAuthError('miniapp_not_configured', 503, '小程序登录暂未配置')
  }
  const fetcher = config.fetcher || fetch
  const url = new URL('https://api.weixin.qq.com/sns/jscode2session')
  url.searchParams.set('appid', appId)
  url.searchParams.set('secret', appSecret)
  url.searchParams.set('js_code', code)
  url.searchParams.set('grant_type', 'authorization_code')

  let response: Response
  try {
    response = await fetcher(url.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(8_000),
    })
  } catch {
    throw new SiteAuthError('miniapp_upstream_unavailable', 503, '微信登录服务暂时不可用')
  }
  if (!response.ok) {
    throw new SiteAuthError('miniapp_upstream_unavailable', 503, '微信登录服务暂时不可用')
  }
  let payload: MiniWechatPayload
  try {
    payload = await response.json() as MiniWechatPayload
  } catch {
    throw new SiteAuthError('invalid_wechat_code', 401, '微信登录凭证无效')
  }
  if (payload.errcode !== undefined && Number(payload.errcode) !== 0) {
    throw new SiteAuthError('invalid_wechat_code', 401, '微信登录凭证无效')
  }
  const openid = clean(payload.openid)
  if (!openid || openid.length > 256) {
    throw new SiteAuthError('invalid_wechat_code', 401, '微信登录凭证无效')
  }
  return { openid }
}
