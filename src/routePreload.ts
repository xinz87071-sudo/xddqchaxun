export const loadAlliancePlannerPage = () => import('./pages/AlliancePlannerPage')
export const loadAccountPage = () => import('./pages/AccountPage')
export const loadAdminPage = () => import('./pages/AdminPage')
export const loadCrossServersPage = () => import('./pages/CrossServersPage')
export const loadGuildPage = () => import('./pages/GuildPage')
export const loadGuildActivityOverviewPage = () => import('./pages/GuildActivityOverviewPage')
export const loadOwnGuildTrendPage = () => import('./pages/OwnGuildTrendPage')
export const loadJiuyouPage = () => import('./pages/JiuyouPage')
export const loadRankingsPage = () => import('./pages/RankingsPage')
export const loadRegisterPage = () => import('./pages/RegisterPage')
export const loadSearchPage = () => import('./pages/SearchPage')
export const loadPlayerComparePage = () => import('./pages/PlayerComparePage')

function preload(loader: () => Promise<unknown>) {
  void loader().catch(() => undefined)
}

/** Load only the route chunk a user is likely to visit next. */
export function preloadRoute(pathname: string) {
  if (pathname === '/rankings') return preload(loadRankingsPage)
  if (pathname === '/register') return preload(loadRegisterPage)
  if (pathname === '/search') return preload(loadSearchPage)
  if (pathname === '/alliance-planner') return preload(loadAlliancePlannerPage)
  if (pathname === '/player-compare') return preload(loadPlayerComparePage)
  if (pathname === '/cross-servers' || pathname.startsWith('/cross-servers/')) {
    return preload(loadCrossServersPage)
  }
  if (pathname === '/jiuyou') return preload(loadJiuyouPage)
  if (pathname === '/admin') return preload(loadAdminPage)
  if (pathname === '/me') return preload(loadAccountPage)
  if (pathname === '/guild/trends') return preload(loadOwnGuildTrendPage)
  if (pathname.startsWith('/guild/cross/') && pathname.endsWith('/overview')) {
    return preload(loadGuildActivityOverviewPage)
  }
  if (pathname.startsWith('/guild/')) return preload(loadGuildPage)
}

/** Keep the first idle prefetch narrowly scoped to routes already visible in navigation. */
export function preloadIdleRoutes(premiumAllowed: boolean) {
  preloadRoute('/rankings')
  if (!premiumAllowed) return
  preloadRoute('/cross-servers')
  preloadRoute('/jiuyou')
  preloadRoute('/search')
}
