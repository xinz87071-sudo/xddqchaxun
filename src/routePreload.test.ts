import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./routePreload.ts', import.meta.url)), 'utf8')

describe('route chunk preloading', () => {
  it('declares dynamic loaders for every non-public route page', () => {
    for (const page of [
      'AccountPage',
      'AdminPage',
      'CrossServersPage',
      'GuildPage',
      'GuildActivityOverviewPage',
      'JiuyouPage',
      'RankingsPage',
      'RegisterPage',
      'SearchPage',
      'PlayerComparePage',
      'AlliancePlannerPage',
    ]) {
      expect(source).toContain(`() => import('./pages/${page}')`)
    }
  })

  it('maps navigation paths to their matching route chunks', () => {
    expect(source).toContain("if (pathname === '/rankings') return preload(loadRankingsPage)")
    expect(source).toContain("if (pathname === '/register') return preload(loadRegisterPage)")
    expect(source).toContain("if (pathname === '/search') return preload(loadSearchPage)")
    expect(source).toContain("if (pathname === '/player-compare') return preload(loadPlayerComparePage)")
    expect(source).toContain("if (pathname === '/alliance-planner') return preload(loadAlliancePlannerPage)")
    expect(source).toContain("if (pathname === '/jiuyou') return preload(loadJiuyouPage)")
    expect(source).toContain("if (pathname === '/admin') return preload(loadAdminPage)")
    expect(source).toContain("if (pathname === '/me') return preload(loadAccountPage)")
    expect(source).toContain("if (pathname.startsWith('/guild/cross/') && pathname.endsWith('/overview'))")
    expect(source).toContain('return preload(loadGuildActivityOverviewPage)')
    expect(source).toContain("if (pathname.startsWith('/guild/')) return preload(loadGuildPage)")
  })

  it('keeps idle preload limited to visible member navigation', () => {
    expect(source).toContain('preloadRoute(\'/rankings\')')
    expect(source).toContain('if (!premiumAllowed) return')
    expect(source).toContain('preloadRoute(\'/cross-servers\')')
    expect(source).toContain('preloadRoute(\'/jiuyou\')')
    expect(source).toContain('preloadRoute(\'/search\')')
    expect(source).not.toContain("preloadRoute('/admin')")
  })
})
