import {
  buildAdminRatingManagementView,
  initialAdminRatingDistributionState,
  reduceAdminRatingDistributionState,
} from './AdminRatingManagementPanel.model'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type {
  AdminRatingManagement,
  RatingManagementRegion,
} from '../localData/ratingManagement'
import {
  AdminRatingManagementView,
} from './AdminRatingManagementPanel'

function makeRegion(overrides: Partial<RatingManagementRegion> & Pick<RatingManagementRegion, 'key' | 'name' | 'state'>): RatingManagementRegion {
  return {
    regionId: 1,
    minSid: 129,
    maxSid: 160,
    startMountainName: '蓬莱山',
    endMountainName: '昆仑山',
    serverStart: 101,
    serverEnd: 132,
    size: 32,
    totalUnions: 2,
    missingUnions: 1,
    unknownUnions: 0,
    totalMembers: 20,
    ratedMembers: 12,
    missingMembers: 8,
    candidateAccountCount: 2,
    suggestedAccountCount: 1,
    unions: [
      {
        unionId: 'private-union-id-should-not-render',
        name: '玄天盟',
        totalMembers: 20,
        ratedMembers: 12,
        missingMembers: 8,
        rosterKnown: true,
        lastRatedAt: null,
      },
    ],
    ...overrides,
  }
}

function fixture(overrides: Partial<AdminRatingManagement> = {}): AdminRatingManagement {
  const regions = [
    makeRegion({ key: 'r-complete', name: '青云跨区', state: 'complete', missingMembers: 0, missingUnions: 0, ratedMembers: 20 }),
    makeRegion({ key: 'r-partial', name: '蓬莱跨区', state: 'partial' }),
    makeRegion({ key: 'r-missing', name: '昆仑跨区', state: 'missing', ratedMembers: 0, missingMembers: 10 }),
    makeRegion({ key: 'r-unknown', name: '待核查跨区', state: 'unknown', missingMembers: 0, missingUnions: 0, unknownUnions: 1, unions: [
      {
        unionId: 'unavailable-union-id',
        name: '待核查盟',
        totalMembers: 0,
        ratedMembers: 0,
        missingMembers: 0,
        rosterKnown: false,
        lastRatedAt: null,
      },
    ] }),
    makeRegion({ key: 'r-no-targets', name: '暂无目标跨区', state: 'no_targets', totalUnions: 0, missingUnions: 0, unknownUnions: 0, totalMembers: 0, ratedMembers: 0, missingMembers: 0, candidateAccountCount: 0, suggestedAccountCount: null, unions: [] }),
  ]
  return {
    ratingMonth: '2026-10',
    generatedAt: '2026-10-07T02:00:00+08:00',
    dataAvailable: true,
    message: null,
    summary: {
      totalRegions: regions.length,
      missingRegions: 1,
      completeRegions: 1,
      unknownRegions: 1,
      unmappedUnions: 0,
      totalUnions: 8,
      totalMembers: 40,
      ratedMembers: 22,
      missingMembers: 18,
      estimatedAccounts: 2,
      candidateAccounts: 4,
      unassignedRegions: 1,
    },
    regions,
    ...overrides,
  }
}

describe('AdminRatingManagementPanel view model', () => {
  it('preserves known member progress when only the cap evidence needs checking', () => {
    const data = fixture({ regions: [makeRegion({ key: 'cap-unknown', name: '名额待核查跨区', state: 'unknown',
      totalMembers: 10, ratedMembers: 10, missingMembers: 0, unknownUnions: 1, missingUnions: 0,
      unions: [{ unionId: 'fixture-unknown', name: '待核查名额盟', rosterKnown: true,
        totalMembers: 10, ratedMembers: 10, missingMembers: 0, lastRatedAt: '2026-10-07T01:00:00Z',
        quotaStatus: 'unknown', quotaLimits: null, quotaObservedAt: null, backfillReason: 'unknown' }],
    })] })
    expect(buildAdminRatingManagementView(data).regions[0].ratedRatio).toBe(1)
    const html = renderToStaticMarkup(<AdminRatingManagementView data={data} />)
    expect(html).toContain('已评级 10 / 10 人')
    expect(html).not.toContain('成员清单或当月评级待核查')
  })

  it('shows quota-only gaps as pending even when member coverage was complete', () => {
    const data = fixture({ regions: [makeRegion({ key: 'caps', name: '名额跨区', state: 'complete',
      missingMembers: 0, unions: [{ unionId: 'fixture-caps', name: '缺额盟', rosterKnown: true,
        totalMembers: 10, ratedMembers: 10, missingMembers: 0, lastRatedAt: '2026-10-07T01:00:00Z',
        quotaStatus: 'missing', quotaLimits: null, quotaObservedAt: null, backfillReason: 'quota_missing' }],
    })] })
    const view = buildAdminRatingManagementView(data, { hideComplete: true })
    expect(view.missingQuotaGuildCount).toBe(1)
    expect(view.regions.map(region => region.key)).toEqual(['caps'])
    expect(view.distributionRegions.map(region => region.key)).toEqual(['caps'])
    expect(view.regions[0].statusLabel).toBe('待补全')
    const html = renderToStaticMarkup(<AdminRatingManagementView data={data} />)
    expect(html).toContain('缺名额妖盟')
    expect(html).toContain('待补全')
    expect(html).not.toContain('及以下按已齐处理')
  })

  it('defaults to partial, missing and unknown regions without treating no-targets as missing or complete', () => {
    const view = buildAdminRatingManagementView(fixture())

    expect(view.regions.map((region) => region.key)).toEqual(['r-partial', 'r-missing', 'r-unknown'])
    expect(view.missingRegionCount).toBe(1)
    expect(view.missingMemberCount).toBe(18)
    expect(view.estimatedAccountCount).toBe(2)
    expect(view.unassignedRegionCount).toBe(1)
  })

  it('preserves backend order when showing all regions and supports one-region filtering', () => {
    const all = buildAdminRatingManagementView(fixture(), { showAll: true })
    const selected = buildAdminRatingManagementView(fixture(), { selectedRegionKey: 'r-no-targets' })

    expect(all.regions.map((region) => region.key)).toEqual([
      'r-complete', 'r-partial', 'r-missing', 'r-unknown', 'r-no-targets',
    ])
    expect(all.distributionRegions.map((region) => region.key)).toEqual([
      'r-complete', 'r-partial', 'r-missing', 'r-unknown', 'r-no-targets',
    ])
    expect(selected.regions.map((region) => region.key)).toEqual(['r-no-targets'])
    expect(selected.missingRegionCount).toBe(1)
  })

  it('filters only complete and partial distribution tiles independently without changing summaries or order', () => {
    const data = fixture()
    const hideComplete = buildAdminRatingManagementView(data, { hideComplete: true })
    const hidePartial = buildAdminRatingManagementView(data, { hidePartial: true })
    const hideBoth = buildAdminRatingManagementView(data, { hideComplete: true, hidePartial: true })

    expect(hideComplete.distributionRegions.map((region) => region.state)).toEqual(['partial', 'missing', 'unknown', 'no_targets'])
    expect(hidePartial.distributionRegions.map((region) => region.state)).toEqual(['complete', 'missing', 'unknown', 'no_targets'])
    expect(hideBoth.distributionRegions.map((region) => region.state)).toEqual(['missing', 'unknown', 'no_targets'])
    expect(hideBoth.distributionRegions.map((region) => region.key)).toEqual(['r-missing', 'r-unknown', 'r-no-targets'])
    expect(hideBoth.regions.map((region) => region.key)).toEqual(['r-partial', 'r-missing', 'r-unknown'])
    expect(hideBoth.missingMemberCount).toBe(data.summary.missingMembers)
    expect(hideBoth.missingRegionCount).toBe(data.summary.missingRegions)
  })

  it('deselects a tile as it becomes hidden and preserves a selection that remains visible', () => {
    const regions = fixture().regions
    const selectedComplete = { ...initialAdminRatingDistributionState, selectedRegionKey: 'r-complete' }
    const completeHidden = reduceAdminRatingDistributionState(selectedComplete, {
      type: 'set-hide-complete',
      hidden: true,
      regions,
    })
    const selectedPartial = { ...initialAdminRatingDistributionState, selectedRegionKey: 'r-partial' }
    const completeHiddenWithPartialSelection = reduceAdminRatingDistributionState(selectedPartial, {
      type: 'set-hide-complete',
      hidden: true,
      regions,
    })
    const partialHidden = reduceAdminRatingDistributionState(completeHiddenWithPartialSelection, {
      type: 'set-hide-partial',
      hidden: true,
      regions,
    })

    expect(completeHidden).toEqual({ hideComplete: true, hidePartial: false, selectedRegionKey: null })
    expect(completeHiddenWithPartialSelection).toEqual({ hideComplete: true, hidePartial: false, selectedRegionKey: 'r-partial' })
    expect(partialHidden).toEqual({ hideComplete: true, hidePartial: true, selectedRegionKey: null })
  })

  it('searches region names and Sid ranges locally and limits large lists to 30 rows', () => {
    const regions = Array.from({ length: 35 }, (_, index) => makeRegion({
      key: `range-${index}`,
      name: `跨区${index}`,
      state: 'complete',
      minSid: index + 1,
      maxSid: index + 1,
      startMountainName: `山头${index + 1}`,
      endMountainName: `山头${index + 1}`,
      totalMembers: 1,
      ratedMembers: 1,
      missingMembers: 0,
      missingUnions: 0,
    }))
    const data = fixture({
      regions,
      summary: { ...fixture().summary, totalRegions: regions.length, missingRegions: 0 },
    })
    const limited = buildAdminRatingManagementView(data, { showAll: true })
    const searched = buildAdminRatingManagementView(data, { showAll: true, query: '31' })

    expect(limited.regions).toHaveLength(30)
    expect(limited.totalFilteredRegionCount).toBe(35)
    expect(limited.hasMore).toBe(true)
    // A plain number finds its containing mountain range, not substrings in names/服号.
    expect(searched.regions.map((region) => region.key)).toEqual(['range-30'])
    expect(searched.hasMore).toBe(false)
  })

  it('finds interior mountain and server numbers without matching every 31-prefixed server', () => {
    const data = fixture({ regions: [
      makeRegion({ key: 'wide', name: '跨区', state: 'missing', minSid: 10, maxSid: 20, serverStart: 310001, serverEnd: 310032 }),
      makeRegion({ key: 'next', name: '另一跨区', state: 'missing', minSid: 21, maxSid: 22, serverStart: 310033, serverEnd: 310064 }),
    ] })
    expect(buildAdminRatingManagementView(data, { query: '15' }).regions.map((row) => row.key)).toEqual(['wide'])
    expect(buildAdminRatingManagementView(data, { query: '310016' }).regions.map((row) => row.key)).toEqual(['wide'])
    expect(buildAdminRatingManagementView(data, { query: '3' }).regions).toEqual([])
  })

  it('does not infer zero missing or complete coverage while the database is unavailable', () => {
    const unavailable = fixture({
      dataAvailable: false,
      message: 'internal database diagnostic should not render',
      summary: {
        totalRegions: 0,
        missingRegions: 0,
        completeRegions: 0,
        unknownRegions: 0,
        unmappedUnions: 0,
        totalUnions: 0,
        totalMembers: 0,
        ratedMembers: 0,
        missingMembers: 0,
        estimatedAccounts: 0,
        candidateAccounts: 0,
        unassignedRegions: 0,
      },
    })
    const view = buildAdminRatingManagementView(unavailable, { showAll: true })
    const html = renderToStaticMarkup(<AdminRatingManagementView data={unavailable} showAll />)

    expect(view.available).toBe(false)
    expect(view.missingMemberCount).toBeNull()
    expect(view.missingRegionCount).toBeNull()
    expect(view.estimatedAccountCount).toBeNull()
    expect(view.unassignedRegionCount).toBeNull()
    expect(view.distributionRegions).toEqual([])
    expect(view.regions).toEqual([])
    expect(html).toContain('当月评级数据暂不可用')
    expect(html).toContain('—')
    expect(html).not.toContain('跨区范围分布')
    expect(html).not.toContain('arm-distribution-filter')
    expect(html).not.toContain('internal database diagnostic')
    expect(html).not.toContain('私有')
  })
})

describe('AdminRatingManagementView', () => {
  it('keeps actual member counts but hides a tolerated cross-region from the action list', () => {
    const data = fixture({
      regions: [makeRegion({
        key: 'r-tolerated',
        name: '容差跨区',
        state: 'complete',
        totalMembers: 195,
        ratedMembers: 192,
        missingMembers: 3,
        suggestedAccountCount: 0,
      })],
    })
    expect(buildAdminRatingManagementView(data).regions).toEqual([])
    const html = renderToStaticMarkup(<AdminRatingManagementView data={data} showAll />)
    expect(html).toContain('容差跨区 · 已齐')
    expect(html).toContain('已评级 192 / 195 人')
    expect(html).toContain('实际缺 3 人，按容差计为已齐')
    expect(html).not.toContain('查看缺失妖盟')
    expect(html).not.toContain('建议约')
  })

  it('shows month, mountain names and SID/server range, short reason, and suggested/candidate accounts', () => {
    const html = renderToStaticMarkup(
      <AdminRatingManagementView
        data={fixture()}
        onOpenAccounts={() => undefined}
        onOpenCollection={() => undefined}
        onRefresh={() => undefined}
        onSelectRegion={() => undefined}
        onToggleAll={() => undefined}
      />,
    )

    expect(html).toContain('2026-10评级覆盖')
    expect(html).toContain('蓬莱山—昆仑山')
    expect(html).toContain('第129–160山头')
    expect(html).toContain('区服 101–132')
    expect(html).toContain('本月仍有成员缺失评级')
    expect(html).toContain('建议约 1 个账号')
    expect(html).toContain('候选 2 个')
    expect(html).toContain('配置账号')
    expect(html).toContain('去补采')
    expect(html).not.toContain('private-union-id-should-not-render')
    expect(html).not.toContain('lastRatedAt')
  })

  it('uses separate colors/statuses for complete, partial, missing and unknown states', () => {
    const html = renderToStaticMarkup(
      <AdminRatingManagementView data={fixture()} showAll />,
    )

    expect(html).toContain('is-complete')
    expect(html).toContain('is-partial')
    expect(html).toContain('is-missing')
    expect(html).toContain('is-unknown')
    expect(html).toContain('is-no-targets')
    expect(html).toContain('待核查')
    expect(html).toContain('无目标')
    expect(html).toContain('暂无目标跨区')
    expect(html).toContain('当前范围暂无目标妖盟')
  })

  it('starts with independent accessible unchecked filters and displays all distribution tiles', () => {
    const html = renderToStaticMarkup(<AdminRatingManagementView data={fixture()} />)

    expect(html).toContain('<label class="arm-distribution-filter"><input type="checkbox"/><span>隐藏已齐</span></label>')
    expect(html).toContain('<label class="arm-distribution-filter"><input type="checkbox"/><span>隐藏部分缺失</span></label>')
    expect(html).toContain('显示 5 / 5 个跨区')
    expect(html.match(/class="arm-region-tile /g)).toHaveLength(5)
    expect(html).toContain('青云跨区 · 已齐')
    expect(html).toContain('蓬莱跨区 · 部分缺失')
  })

  it('shows accurate tile count, filters only the requested statuses, and leaves hidden selections inactive', () => {
    const html = renderToStaticMarkup(
      <AdminRatingManagementView
        data={fixture()}
        selectedRegionKey="r-complete"
        hideComplete
        hidePartial
      />,
    )

    expect(html).toContain('<label class="arm-distribution-filter"><input type="checkbox" checked=""/><span>隐藏已齐</span></label>')
    expect(html).toContain('<label class="arm-distribution-filter"><input type="checkbox" checked=""/><span>隐藏部分缺失</span></label>')
    expect(html).toContain('显示 3 / 5 个跨区')
    expect(html).toContain('昆仑跨区，无评级，本月暂无有效评级')
    expect(html).toContain('待核查跨区，待核查，当月覆盖尚待核查')
    expect(html).toContain('暂无目标跨区，无目标，当前范围暂无目标妖盟')
    expect(html).not.toContain('青云跨区，已齐，本月评级已齐')
    expect(html).not.toContain('蓬莱跨区，部分缺失，本月仍有成员缺失评级')
    expect(html).not.toContain('arm-region-tile is-complete is-selected')
    expect(html).not.toContain('<h4>青云跨区</h4>')
  })

  it('shows a concise empty state when filters hide every distribution tile', () => {
    const data = fixture({ regions: [
      makeRegion({ key: 'only-complete', name: '已齐跨区', state: 'complete' }),
      makeRegion({ key: 'only-partial', name: '部分缺失跨区', state: 'partial' }),
    ] })
    const html = renderToStaticMarkup(
      <AdminRatingManagementView data={data} hideComplete hidePartial />,
    )

    expect(html).toContain('显示 0 / 2 个跨区')
    expect(html).toContain('arm-distribution-empty')
    expect(html).toContain('当前筛选下没有可显示的跨区。')
    expect(html).not.toContain('arm-region-tile is-complete')
    expect(html).not.toContain('arm-region-tile is-partial')
  })

  it('expands only missing or unknown guild names without exposing their identifiers', () => {
    const collapsedHtml = renderToStaticMarkup(
      <AdminRatingManagementView
        data={fixture()}
        selectedRegionKey="r-partial"
        expandedRegionKeys={new Set()}
      />,
    )
    const expandedHtml = renderToStaticMarkup(
      <AdminRatingManagementView
        data={fixture()}
        selectedRegionKey="r-partial"
        expandedRegionKeys={new Set(['r-partial'])}
      />,
    )

    expect(collapsedHtml).toContain('查看缺失妖盟')
    expect(collapsedHtml).not.toContain('玄天盟')
    expect(expandedHtml).toContain('玄天盟')
    expect(expandedHtml).toContain('缺评级 8 人')
    expect(expandedHtml).not.toContain('private-union-id-should-not-render')
    expect(expandedHtml).not.toContain('<h4>昆仑跨区</h4>')
  })

  it('shows only current-month data without a historical month selector', () => {
    const html = renderToStaticMarkup(<AdminRatingManagementView data={fixture()} />)

    expect(html).toContain('当月成员评级')
    expect(html).toContain('同服转盟且能核对到当月有效评级的成员计入已评级')
    expect(html).not.toContain('<select')
    expect(html).not.toContain('上月')
    expect(html).not.toContain('历史月份')
  })
})
