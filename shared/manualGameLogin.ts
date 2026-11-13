/** Only explicit interactive task starters opt into browser-driven CAPTCHA. */
export const MANUAL_GAME_LOGIN_HEADER = 'X-Game-Login-Mode'
export const MANUAL_GAME_LOGIN_MODE = 'manual'
export const MANUAL_GAME_LOGIN_HEADERS = { [MANUAL_GAME_LOGIN_HEADER]: MANUAL_GAME_LOGIN_MODE } as const

/** New opt-in, deliberately separate from legacy interactive-task metadata. */
export const MANUAL_JSON_CAPTCHA_HEADER = 'x-xddq-captcha-mode'
export const MANUAL_JSON_CAPTCHA_HEADERS = { [MANUAL_JSON_CAPTCHA_HEADER]: 'manual' } as const

export function manualJsonCaptchaAccountId(method: string | undefined, url: string | undefined, mode: unknown): string | null {
  if (method !== 'POST' || mode !== 'manual' || !url) return null
  const match = url.split('?')[0].match(/^\/local-admin\/cross-accounts\/([^/]+)\/refresh-login-material$/)
  if (!match) return null
  try {
    const accountId = decodeURIComponent(match[1])
    const invalidCharacter = [...accountId].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
    return accountId.length > 0 && accountId.length <= 256 && !accountId.includes('/') && !accountId.includes('\\') && !invalidCharacter
      ? accountId : null
  } catch { return null }
}

const TASK_START_ROUTES = [
  /^\/local-admin\/cross-accounts\/[^/]+\/(?:refresh-login-material|rating-collection|manual-rating-collection|jiuyou-group-captures)$/,
  /^\/local-admin\/(?:rating-accounts\/monthly-update|full-union-pool\/update|full-member-pool\/update|manual-rating\/jobs)$/,
  /^\/local-admin\/jiuyou\/(?:captures|all-group-captures|local-exports)$/,
  /^\/local-admin\/jiuyou\/schedule\/runs$/,
  /^\/local-admin\/jiuyou\/captures\/[^/]+\/settlement$/,
  /^\/local-admin\/guixu\/collections$/,
  /^\/local-data\/cross\/\d+\/union\/[^/]+\/overview\/queries$/,
]

/** Metadata only: route-specific authentication and grants remain mandatory. */
export function isManualGameLoginTask(method: string | undefined, pathname: string, mode: unknown): boolean {
  return method === 'POST' && mode === MANUAL_GAME_LOGIN_MODE
    && TASK_START_ROUTES.some(route => route.test(pathname))
}
