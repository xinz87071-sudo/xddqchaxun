import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement, type ComponentType, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Router } from 'wouter'
import { rankingRequestKey } from './rankingMountainRange'
import type {
  LocalAllianceBonusRankingRow,
  LocalAllianceGrowthRankingRow,
  LocalLeaderBonusRankingRow,
  LocalRankingRow,
  LocalRankingSort,
} from '../localData/types'
import { RankingRow } from './RankingRow'

const source = fs.readFileSync(fileURLToPath(new URL('./RankingsPage.tsx', import.meta.url)), 'utf8')
const rowSource = fs.readFileSync(fileURLToPath(new URL('./RankingRow.tsx', import.meta.url)), 'utf8')
const SsrRouter = Router as ComponentType<{ ssrPath: string; children?: ReactNode }>

const rowBase = {
  regionId: 1,
  regionName: '第一区',
  unionId: 'u-1',
  allianceName: '青云盟',
  memberCount: 1,
  recordedAt: '2026-10-07 00:00:00',
  allianceTag: null,
}

function memberBonusRow(overrides: Partial<LocalLeaderBonusRankingRow> = {}): LocalLeaderBonusRankingRow {
  return {
    ...rowBase,
    board: 'leader_bonus',
    playerId: 'p-1',
    playerName: '道友甲',
    roleLevel: 200,
    power: '123456789012345',
    attributeMode: 'damage',
    attributeValue: 0,
    ...overrides,
  }
}

function allianceBonusRow(overrides: Partial<LocalAllianceBonusRankingRow> = {}): LocalAllianceBonusRankingRow {
  return {
    ...rowBase,
    board: 'alliance_avg_bonus',
    avgBonusSum: 0,
    avgDamageBuff: 0,
    avgDamageReduction: 0,
    attributeMode: 'damage',
    ...overrides,
  }
}

function allianceGrowthRow(overrides: Partial<LocalAllianceGrowthRankingRow> = {}): LocalAllianceGrowthRankingRow {
  return {
    ...rowBase,
    board: 'alliance_avg_bonus_growth',
    growthDays: 30,
    attributeMode: 'damage',
    attributeFirst: '0',
    attributeSecond: '0',
    attributeSum: '0',
    attributeValue: '0',
    ...overrides,
  }
}

function renderRow(row: LocalRankingRow, sort: LocalRankingSort = 'sum') {
  return renderToStaticMarkup(createElement(
    SsrRouter,
    { ssrPath: '/rankings' },
    createElement(RankingRow, { index: 0, row, sort }),
  ))
}

describe('RankingsPage', () => {
  it('offers a persistent server-side alliance filter for every ranking board', () => {
    expect(source).toContain('按联盟筛选')
    expect(source).toContain('全部联盟')
    expect(source).toContain('无联盟')
    expect(source).toContain('option.minSid')
    expect(rowSource).toContain('row.allianceTag.name')
    expect(source).toContain('...(premiumAllowed && requestMountainRange')
    expect(source).toContain('minSid: requestMountainRange.minSid')
    expect(source).toContain('maxSid: requestMountainRange.maxSid')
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
    expect(source).toContain('aria-busy={rankingPending}')
    expect(source).toContain('function RankingLoadingRows()')
    expect(source).toContain('Array.from({ length: 10 }')
    expect(source).toContain('ranking-row-skeleton')
  })

  it('does not reuse a member ranking response for the guest access class', () => {
    const request = {
      board: 'alliance_power',
      sort: 'sum',
      trim: 0,
      allianceTags: ['all'],
      realm: 'all',
      attributeMode: 'damage',
      direction: 'desc',
      range: null,
    } as const
    const memberKey = rankingRequestKey({ ...request, premiumAllowed: true })
    const guestKey = rankingRequestKey({ ...request, premiumAllowed: false })

    expect(memberKey).not.toBe(guestKey)
    expect(source).toContain('const currentData = loadedState?.key === requestKey && loadedState.retryKey === retryKey')
    expect(source).toContain('const rankingPending = loading || currentData == null')
    expect(source).toContain('aria-busy={rankingPending}')
  })

  it('offers a server-side high-realm filter on both individual boards', () => {
    expect(source).toContain("board === 'leader_power' || board === 'leader_bonus'")
    expect(source).toContain('按境界筛选')
    expect(source).toContain('全部境界')
    expect(source).toContain('...(premiumAllowed && requestMountainRange')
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

  it('reuses the shared mountain range filter before primary filters for every premium board', () => {
    expect(source).toContain("import { MountainRangeFilter } from '../components/MountainRangeFilter'")
    expect(source).toContain('className="ranking-mountain-range"')
    expect(source).toContain('catalog={mountainCatalog}')
    expect(source).toContain('value={mountainRangeForDisplay}')
    expect(source).toContain('onReset={() => updateParams({ mountainRange: null })}')
    expect(source.indexOf('className="ranking-mountain-range"'))
      .toBeLessThan(source.indexOf('className="ranking-primary-filters"'))
    expect(source).toContain('disabled={!mountainCatalogIsValid}')
    expect(source).toContain('setRankingMountainRangeParams(current, selectedRange)')
    expect(source).toContain('window.setTimeout(() =>')
    expect(source).toContain('}, 150)')
    expect(source).toContain('window.clearTimeout(timer)')
    expect(source).toContain('controller.abort()')
    expect(source).toContain('premiumAllowed ? parseRankingMountainRange(searchParams) : null')
    expect(source).toContain('|| hasMountainRangeQuery')
    expect(source).toContain('range: requestMountainRange')
    expect(source).toContain('params.delete(\'sid_min\')')
    expect(source).toContain('params.delete(\'sid_max\')')
    expect(source).not.toContain('1055')
    expect(source).not.toContain('1035')
  })

  it('uses the selected attribute as the primary metric and exposes descending sort only', () => {
    expect(rowSource).toContain('function rankingPrimaryValue')
    expect(rowSource).toContain('rankingPrimaryValue(row, sort)')
    expect(source).toContain("updateParams({ sort: value, direction: 'desc' })")
    expect(source).not.toContain("direction === 'asc' ? ' ↑'")
  })

  it('keeps scalar level modes on the member board and renders them as levels', () => {
    expect(source).toContain('PAIRED_RANKING_ATTRIBUTE_MODES')
    expect(source).toContain('MEMBER_ATTRIBUTE_MODES')
    expect(source).toContain("mode.kind !== 'extra'")
    expect(source).toContain('primaryAttributeModes')
    expect(rowSource).toContain("labels.kind === 'scalar'")
    expect(rowSource).toContain('row.attributeValue')
    expect(rowSource).toContain('labels.unit')
    expect(source).toContain('pairedAttribute')
    expect(source).not.toContain('formatAttrPercent(row.attributeValue)')
  })

  it('offers grouped extra attributes and formats member values and averages', () => {
    expect(source).toContain('EXTRA_ATTRIBUTE_GROUPS')
    expect(source).toContain('EXTRA_RANKING_ATTRIBUTE_MODES')
    expect(source).toContain('更多属性')
    expect(source).toContain('selectedExtraGroup')

    const memberDodge = renderRow(memberBonusRow({ attributeMode: 'dodge', attributeValue: '19050' }))
    expect(memberDodge).toContain('<strong>1,905%</strong>')
    expect(memberDodge).toContain('<span>闪避</span>')
    expect(memberDodge).not.toContain('强疗')

    const memberAttack = renderRow(memberBonusRow({
      attributeMode: 'attack', attributeValue: '900719925474099312345',
    }))
    expect(memberAttack).toContain('<strong>900719925474099312345</strong>')
    expect(memberAttack).toContain('<span>攻击</span>')
    expect(memberAttack).not.toContain('%')

    const missing = renderRow(memberBonusRow({ attributeMode: 'dodge', attributeValue: '' }))
    expect(missing).toContain('<strong>—</strong>')

    const allianceAverage = renderRow(allianceBonusRow({
      attributeMode: 'attack', attributeValue: '58416263291927.5',
    }))
    expect(allianceAverage).toContain('<strong>58416263291927.5</strong>')
    expect(allianceAverage).toContain('平均攻击')
    expect(allianceAverage).not.toContain('平均增伤')

    const alliancePercent = renderRow(allianceBonusRow({
      attributeMode: 'shield', attributeValue: '23',
    }))
    expect(alliancePercent).toContain('<strong>2.3%</strong>')
    expect(alliancePercent).toContain('平均护盾')
  })

  it('renders member parry as raw strings, preserving explicit zero and large integers', () => {
    const large = '900719925474099312345678901234567890'
    const html = renderRow(memberBonusRow({
      attributeMode: 'parry',
      attributeFirst: '0',
      attributeSecond: large,
      attributeSum: large,
      damageBuff: 12340,
      damageReduction: 56780,
      bonusSum: 69120,
    }))
    const armorHtml = renderRow(memberBonusRow({
      attributeMode: 'armor',
      attributeFirst: '0',
      attributeSecond: large,
      attributeSum: large,
      damageBuff: 12340,
      damageReduction: 56780,
      bonusSum: 69120,
    }))

    expect(html).toContain('格挡 0')
    expect(html).toContain(`抗格挡 ${large}`)
    expect(html).toContain(`<strong>${large}</strong>`)
    expect(html).not.toContain('%')
    expect(armorHtml).toContain('破甲 0')
    expect(armorHtml).toContain(`抗破甲 ${large}`)
    expect(armorHtml).not.toContain('%')
  })

  it('renders alliance armor as raw strings and leaves missing combat values empty', () => {
    const largeAverage = '9007199254740993.25'
    const html = renderRow(allianceBonusRow({
      attributeMode: 'armor',
      attributeFirst: '0',
      attributeSecond: largeAverage,
      attributeSum: largeAverage,
      avgDamageBuff: 12340,
      avgDamageReduction: 56780,
      avgBonusSum: 69120,
    }))
    const missing = renderRow(memberBonusRow({
      attributeMode: 'parry',
      damageBuff: 12340,
      damageReduction: 56780,
      bonusSum: 69120,
    }))
    const parryAlliance = renderRow(allianceBonusRow({
      attributeMode: 'parry',
      attributeFirst: '0',
      attributeSecond: '900719925474099312345678901234567890',
      attributeSum: '900719925474099312345678901234567890',
      avgDamageBuff: 12340,
      avgDamageReduction: 56780,
      avgBonusSum: 69120,
    }))

    expect(html).toContain('平均破甲 0')
    expect(html).toContain(`平均抗破甲 ${largeAverage}`)
    expect(html).toContain(`<strong>${largeAverage}</strong>`)
    expect(html).not.toContain('%')
    expect(missing).toContain('格挡 —')
    expect(missing).toContain('抗格挡 —')
    expect(missing).toContain('<strong>—</strong>')
    expect(missing).not.toContain('%')
    expect(parryAlliance).toContain('平均格挡 0')
    expect(parryAlliance).toContain('平均抗格挡 900719925474099312345678901234567890')
    expect(parryAlliance).not.toContain('%')
  })

  it('keeps healing metrics on the existing percentage formatter', () => {
    const html = renderRow(memberBonusRow({
      attributeMode: 'heal',
      attributeFirst: 1234,
      attributeSecond: 987,
      attributeSum: 2221,
      damageBuff: 99999,
      damageReduction: 88888,
      bonusSum: 188887,
    }))

    expect(html).toContain('强疗 123.4%')
    expect(html).toContain('弱疗 98.7%')
    expect(html).toContain('<strong>222.1%</strong>')
    expect(html).not.toContain('9999.9%')
  })

  it('adds the alliance average growth board with selectable day windows', () => {
    expect(source).toContain("{ key: 'alliance_avg_bonus_growth', label: '妖盟平均属性增幅榜' }")
    expect(source).toContain('RANKING_GROWTH_DAY_OPTIONS')
    expect(source).toContain('统计周期')
    expect(source).toContain("params.set('days', String(next.growthDays))")
    expect(source).toContain('updateParams({ growthDays: days })')
    expect(source).toContain("params.delete('days')")
    expect(source).toContain('growthDays')
    expect(rankingRequestKey({
      board: 'alliance_avg_bonus_growth',
      sort: 'sum',
      trim: 0,
      allianceTags: ['all'],
      realm: 'all',
      attributeMode: 'damage',
      direction: 'desc',
      growthDays: 7,
      range: null,
      premiumAllowed: true,
    })).not.toBe(rankingRequestKey({
      board: 'alliance_avg_bonus_growth',
      sort: 'sum',
      trim: 0,
      allianceTags: ['all'],
      realm: 'all',
      attributeMode: 'damage',
      direction: 'desc',
      growthDays: 30,
      range: null,
      premiumAllowed: true,
    }))
  })

  it('rounds only display values to two decimals, including signed percentages and large raw attributes', () => {
    expect(renderRow(allianceGrowthRow({ attributeMode: 'universe', attributeValue: '114.453125' })))
      .toContain('<strong>+114.45级</strong>')
    expect(renderRow(allianceGrowthRow({ attributeMode: 'universe', attributeValue: '-0.0049' })))
      .toContain('<strong>0级</strong>')
    expect(renderRow(allianceBonusRow({ attributeMode: 'dodge', attributeValue: '1234.5678' })))
      .toContain('<strong>123.46%</strong>')
    expect(renderRow(memberBonusRow({ attributeMode: 'attack', attributeValue: '900719925474099312345.995' })))
      .toContain('<strong>900719925474099312346</strong>')
    expect(renderRow({ ...rowBase, board: 'alliance_avg_level', avgLevel: 100.125, maxLevel: 102 }))
      .toContain('Lv.100.13')
  })

  it('renders growth deltas with explicit signs for paired, extra and scalar attributes', () => {
    const paired = renderRow(allianceGrowthRow({
      attributeFirst: '400',
      attributeSecond: '-40',
      attributeSum: '360',
      attributeValue: '360',
    }))
    expect(paired).toContain('<strong>+36%</strong>')
    expect(paired).toContain('近30日 平均增伤增幅 +40%')
    expect(paired).toContain('平均减伤增幅 -4%')
    expect(paired).not.toContain('+-')

    const zero = renderRow(allianceGrowthRow({
      attributeFirst: '0',
      attributeSecond: '0',
      attributeSum: '0',
      attributeValue: '0',
    }))
    expect(zero).toContain('<strong>0%</strong>')
    expect(zero).toContain('近30日 平均增伤增幅 0%')
    expect(zero).not.toContain('+0%')

    const attack = renderRow(allianceGrowthRow({
      growthDays: 7,
      attributeMode: 'attack',
      attributeValue: '900719925474099312345',
    }))
    expect(attack).toContain('<strong>+900719925474099312345</strong>')
    expect(attack).toContain('近7日 平均攻击增幅')
    expect(attack).not.toContain('%')

    const dodge = renderRow(allianceGrowthRow({
      attributeMode: 'dodge',
      attributeValue: '19050',
    }))
    expect(dodge).toContain('<strong>+1,905%</strong>')
    expect(dodge).toContain('近30日 平均闪避增幅')
    expect(renderRow(allianceGrowthRow({ attributeMode: 'dodge', attributeValue: '0.01' }))).toContain('<strong>0%</strong>')
    expect(renderRow(allianceGrowthRow({ attributeMode: 'dodge', attributeValue: '-0.25' }))).toContain('<strong>-0.03%</strong>')

    const universe = renderRow(allianceGrowthRow({
      growthDays: 60,
      attributeMode: 'universe',
      attributeValue: '2',
    }))
    expect(universe).toContain('<strong>+2级</strong>')
    expect(universe).toContain('近60日 平均小世界增幅')

    const negativeSpinal = renderRow(allianceGrowthRow({
      attributeMode: 'spinal',
      attributeValue: '-1',
    }))
    expect(negativeSpinal).toContain('<strong>-1阶</strong>')
    expect(negativeSpinal).toContain('近30日 平均神脊增幅')
  })
})
