const EXACT_MINI_DATA_PATHS: Record<string, string> = {
  '/api/mini/data/status': '/local-data/status',
  '/api/mini/data/rankings': '/local-data/rankings',
  '/api/mini/data/cross/regions': '/local-data/cross/regions',
  '/api/mini/data/search': '/local-data/search',
  '/api/mini/data/jiuyou': '/local-data/jiuyou',
  '/api/mini/data/guild/trends': '/local-data/guild/trends',
  '/api/mini/data/guild/supreme-lines': '/local-data/guild/supreme-lines',
  '/api/mini/data/compare': '/local-data/compare',
}

// Keep new mini business operations separate from review/read-only grants.
const plannerRoot = '/local-data/alliance-planner'
const jobRoute = /^\/local-data\/alliance-planner\/jobs\/[0-9a-f-]{36}$/
export function isMiniPlanningPath(path: string, method: string | undefined) {
  if (path === '/local-data/cross/merge-simulation') return method === 'GET' || method === 'POST'
  if (jobRoute.test(path)) return method === 'GET' || method === 'DELETE'
  if (path === plannerRoot + '/jobs') return method === 'POST'
  return method === 'GET' && ['readiness','members','saved'].some(key => path === plannerRoot + '/' + key)
}

export function miniPlanningAlias(pathname: string) {
  if (!pathname.startsWith('/api/mini/data/')) return null
  const local = '/local-data/' + pathname.slice('/api/mini/data/'.length)
  return isMiniPlanningPath(local, 'GET') || isMiniPlanningPath(local, 'POST') ? local : null
}

const MINI_CROSS_GUILD_PATH = /^\/api\/mini\/data\/cross\/(\d+)\/union\/([^/]+)(\/export)?$/
const MINI_CROSS_POWER_HISTORY_PATH = /^\/api\/mini\/data\/cross\/(\d+)\/([^/]+)\/power-history$/
const MINI_CROSS_MEMBER_HISTORY_PATH = /^\/api\/mini\/data\/cross\/(\d+)\/([^/]+)\/member\/([^/]+)\/history$/
const MINI_CROSS_RATING_ACCOUNT_PATH = /^\/api\/mini\/data\/cross\/(\d+)\/union\/([^/]+)\/rating-account$/

const LOCAL_CROSS_GUILD_PATH = /^\/local-data\/cross\/\d+\/union\/[^/]+(?:\/export)?$/
const LOCAL_CROSS_POWER_HISTORY_PATH = /^\/local-data\/cross\/\d+\/[^/]+\/power-history$/
const LOCAL_CROSS_MEMBER_HISTORY_PATH = /^\/local-data\/cross\/\d+\/[^/]+\/member\/[^/]+\/history$/
const LOCAL_CROSS_RATING_ACCOUNT_PATH = /^\/local-data\/cross\/\d+\/union\/[^/]+\/rating-account$/

export function isPointsReadPath(pathname: string) {
  return pathname === '/local-data/rankings'
    || pathname === '/local-data/cross/regions'
    || pathname === '/local-data/search'
    || pathname === '/local-data/jiuyou'
    || pathname === '/local-data/guild/trends'
    || pathname === '/local-data/compare'
    || (LOCAL_CROSS_GUILD_PATH.test(pathname) && !pathname.endsWith('/export'))
    || LOCAL_CROSS_POWER_HISTORY_PATH.test(pathname)
    || LOCAL_CROSS_MEMBER_HISTORY_PATH.test(pathname)
}

/**
 * Normalizes the narrow mini-program aliases into the existing website data
 * routes so both clients use the same authorization and persistent data path.
 */
export function miniDatabaseDataPath(pathname: string) {
  const planning = miniPlanningAlias(pathname)
  if (planning) return planning
  if (EXACT_MINI_DATA_PATHS[pathname]) return EXACT_MINI_DATA_PATHS[pathname]

  const guild = pathname.match(MINI_CROSS_GUILD_PATH)
  if (guild) {
    const [, regionId, unionId, exportSuffix = ''] = guild
    return `/local-data/cross/${regionId}/union/${unionId}${exportSuffix}`
  }

  const powerHistory = pathname.match(MINI_CROSS_POWER_HISTORY_PATH)
  if (powerHistory) {
    const [, regionId, unionId] = powerHistory
    return `/local-data/cross/${regionId}/${unionId}/power-history`
  }

  const memberHistory = pathname.match(MINI_CROSS_MEMBER_HISTORY_PATH)
  if (memberHistory) {
    const [, regionId, unionId, memberId] = memberHistory
    return `/local-data/cross/${regionId}/${unionId}/member/${memberId}/history`
  }

  const ratingAccount = pathname.match(MINI_CROSS_RATING_ACCOUNT_PATH)
  if (ratingAccount) {
    const [, regionId, unionId] = ratingAccount
    return `/local-data/cross/${regionId}/union/${unionId}/rating-account`
  }

  return null
}

export function isMiniReadOnlyLocalDataPath(pathname: string) {
  return pathname === '/local-data/status'
    || pathname === '/local-data/rankings'
    || pathname === '/local-data/cross/regions'
    || pathname === '/local-data/search'
    || pathname === '/local-data/jiuyou'
    || pathname === '/local-data/compare'
    || LOCAL_CROSS_GUILD_PATH.test(pathname)
    || LOCAL_CROSS_POWER_HISTORY_PATH.test(pathname)
    || LOCAL_CROSS_MEMBER_HISTORY_PATH.test(pathname)
}

export function isMiniAllowedLocalDataPath(pathname: string, method: string | undefined) {
  if (isMiniPlanningPath(pathname, method)) return true
  if (method === 'GET') return pathname === '/local-data/guild/trends' || pathname === '/local-data/guild/supreme-lines' || isMiniReadOnlyLocalDataPath(pathname)
  return method === 'POST' && LOCAL_CROSS_RATING_ACCOUNT_PATH.test(pathname)
}

/** Review access is a separate, strictly read-only grant; ordinary mini rules stay unchanged. */
export function isMiniReviewAllowedLocalDataPath(pathname: string, method: string | undefined) {
  return method === 'GET'
    && !pathname.endsWith('/export')
    && isMiniReadOnlyLocalDataPath(pathname)
}
