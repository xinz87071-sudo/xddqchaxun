import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
describe('player comparison website entrypoints', () => {
  it('places the navigation link inside the premium navigation block', () => {
    const layout = source('../../components/Layout.tsx')
    const block = layout.slice(layout.indexOf('{playerCompareAllowed && ('), layout.indexOf('{guildPath && ('))
    expect(block).toContain('to="/player-compare"')
    expect(block).toContain('玩家属性对比')
    expect(block).toContain("preloadRoute('/player-compare')")
    expect(layout).toContain('const playerCompareAllowed = premiumAllowed')
  })
  it('keeps the normal guild-detail link and adds an encoded member comparison entry in search results', () => {
    const search = source('../../pages/SearchPage.tsx')
    expect(search).toContain('to={`/guild/cross/${member.regionId}/${member.unionId}?member=${encodeURIComponent(member.playerId)}`}')
    expect(search).toContain('to={comparePath(member.regionId, member.unionId, member.playerId)}')
  })
  it('supplies member-drawer comparison links for premium members and administrators', () => {
    expect(source('../../pages/GuildPage.tsx')).toContain("compareHref={premiumAccess && isLocalCrossGuild && unionId ? comparePath(localCrossRegionId, unionId, String(selected.id)) : undefined}")
  })
  it('renders the search result comparison entry for premium members and administrators', () => {
    expect(source('../../pages/SearchPage.tsx')).toContain("hasPremiumAccess(user?.role) && <small><Link to={comparePath(member.regionId, member.unionId, member.playerId)}>加入属性对比</Link></small>")
  })
})
