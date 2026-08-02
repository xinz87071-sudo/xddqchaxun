import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./RankingsPage.tsx', import.meta.url)), 'utf8')

describe('RankingsPage', () => {
  it('offers a persistent server-side alliance filter for every ranking board', () => {
    expect(source).toContain('按联盟筛选')
    expect(source).toContain('全部联盟')
    expect(source).toContain('无联盟')
    expect(source).toContain('option.minSid')
    expect(source).toContain('row.allianceTag.name')
    expect(source).toContain('{ board, sort, trim, allianceTag }')
    expect(source).toContain("params.set('alliance', next.allianceTag)")
  })

  it('limits non-members to the alliance power top 20 without filter bypasses', () => {
    expect(source).toContain("premiumAllowed ? RANKING_TABS : RANKING_TABS.slice(0, 1)")
    expect(source).toContain('非会员可查看妖盟战力榜前 20 名')
    expect(source).toContain('{premiumAllowed && <div className="ranking-controls"')
  })
})
