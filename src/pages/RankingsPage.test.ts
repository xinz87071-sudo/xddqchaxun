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
    expect(source).toContain('{ board, sort, trim, allianceTags, realm, attributeMode, direction }')
    expect(source).toContain("params.append('alliance', key)")
    expect(source).toContain('type="checkbox"')
    expect(source).toContain('draftAlliances')
    expect(source).toContain('确定')
  })

  it('limits non-members to the alliance power top 10 without filter bypasses', () => {
    expect(source).toContain("premiumAllowed ? RANKING_TABS : RANKING_TABS.slice(0, 1)")
    expect(source).toContain('非会员可查看妖盟战力榜前 10 名')
    expect(source).toContain('{premiumAllowed && <div className="ranking-controls"')
    expect(source).toContain('const showGuestAccessNote = !authLoading && !premiumAllowed')
    expect(source).not.toContain('{limited &&')
  })

  it('reserves the guest note and ranking row space while async data is loading', () => {
    expect(source).toContain('{showGuestAccessNote && (')
    expect(source).toContain('<RankingLoadingRows />')
    expect(source).toContain('aria-busy={loading}')
    expect(source).toContain('function RankingLoadingRows()')
    expect(source).toContain('Array.from({ length: 10 }')
    expect(source).toContain('ranking-row-skeleton')
  })

  it('offers a server-side high-realm filter on both individual boards', () => {
    expect(source).toContain("board === 'leader_power' || board === 'leader_bonus'")
    expect(source).toContain('按境界筛选')
    expect(source).toContain('全部境界')
    expect(source).toContain('{ board, sort, trim, allianceTags, realm, attributeMode, direction }')
    expect(source).toContain("params.set('realm', next.realm)")
    expect(source).toContain('const RANKING_REALMS = MAJOR_REALMS.filter((realm) => realm.minLevel >= 156)')
    expect(source).toContain('formatRealmRange(option.minLevel, option.maxLevel)')
    expect(source).toContain("maxLevel === Number.POSITIVE_INFINITY ? `Lv.${minLevel}+`")
    expect(source).toContain('const [realmFiltersOpen, setRealmFiltersOpen] = useState(false)')
    expect(source).toContain('ranking-realm-filters')
    expect(source).toContain('distribution-filter-panel distribution-alliance-filter-panel ranking-realm-filter-panel')
    expect(source).toContain('distribution-alliance-tags')
    expect(source).toContain('setRealmFiltersOpen(false)')
    expect(source).toContain('setAllianceFiltersOpen(false)')
    expect(source).not.toContain('<select')
    expect(source).not.toContain('ranking-realm-select')
  })

  it('uses the selected attribute as the primary metric and exposes descending sort only', () => {
    expect(source).toContain('function rankingPrimaryValue')
    expect(source).toContain('rankingPrimaryValue(row, sort)')
    expect(source).toContain("updateParams({ sort: value, direction: 'desc' })")
    expect(source).not.toContain("direction === 'asc' ? ' ↑'")
  })

  it('keeps scalar level modes on the member board and renders them as levels', () => {
    expect(source).toContain('PAIRED_RANKING_ATTRIBUTE_MODES')
    expect(source).toContain("board === 'leader_bonus' ? RANKING_ATTRIBUTE_MODES : PAIRED_RANKING_ATTRIBUTE_MODES")
    expect(source).toContain("attributeLabels.kind === 'scalar'")
    expect(source).toContain('row.attributeValue')
    expect(source).toContain('labels.unit')
    expect(source).toContain('!scalarAttribute')
    expect(source).not.toContain('formatAttrPercent(row.attributeValue)')
  })
})
