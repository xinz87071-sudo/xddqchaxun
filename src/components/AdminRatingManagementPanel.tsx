import { useCallback, useEffect, useReducer, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowUpRight, RefreshCw, Search } from 'lucide-react'
import { fetchAdminRatingManagement } from '../localData/client'
import {
  type AdminRatingManagement,
  type RatingManagementUnion,
} from '../localData/ratingManagement'
import { formatDate, formatNumber } from '../utils/format'
import { AdminSupremeDailyRecalculation } from './AdminSupremeDailyRecalculation'
import {
  buildAdminRatingManagementView,
  initialAdminRatingDistributionState,
  isDistributionRegionHidden,
  memberRatingRatio,
  reduceAdminRatingDistributionState,
  distributionStateFor,
  regionStatusExplanation,
  regionStatusLabel,
  type AdminRatingManagementRegionView,
} from './AdminRatingManagementPanel.model'
import './AdminRatingManagementPanel.css'

export interface AdminRatingManagementPanelProps {
  onOpenAccounts?: () => void
  onOpenCollection?: () => void
}

export interface AdminRatingManagementViewProps extends AdminRatingManagementPanelProps {
  data: AdminRatingManagement
  showAll?: boolean
  selectedRegionKey?: string | null
  hideComplete?: boolean
  hidePartial?: boolean
  expandedRegionKeys?: ReadonlySet<string>
  searchValue?: string
  visibleLimit?: number
  refreshing?: boolean
  refreshError?: string | null
  supremeRecalculation?: ReactNode
  onRefresh?: () => void
  onToggleAll?: () => void
  onSelectRegion?: (regionKey: string) => void
  onHideCompleteChange?: (hidden: boolean) => void
  onHidePartialChange?: (hidden: boolean) => void
  onToggleExpanded?: (regionKey: string) => void
  onSearchChange?: (query: string) => void
  onShowMore?: () => void
}

/** Stateless view component, exported for deterministic SSR/render fixtures. */
export function AdminRatingManagementView({
  data,
  showAll = false,
  selectedRegionKey = null,
  hideComplete = false,
  hidePartial = false,
  expandedRegionKeys = new Set<string>(),
  searchValue = '',
  visibleLimit = 30,
  refreshing = false,
  refreshError = null,
  supremeRecalculation,
  onRefresh,
  onToggleAll,
  onSelectRegion,
  onHideCompleteChange,
  onHidePartialChange,
  onToggleExpanded,
  onSearchChange,
  onShowMore,
  onOpenAccounts,
  onOpenCollection,
}: AdminRatingManagementViewProps) {
  const allRegions = data.dataAvailable ? data.regions : []
  const selectedRegionIsHidden = selectedRegionKey
    ? allRegions.some((region) => region.key === selectedRegionKey && isDistributionRegionHidden(distributionStateFor(region), { hideComplete, hidePartial }))
    : false
  const effectiveSelectedRegionKey = selectedRegionIsHidden ? null : selectedRegionKey
  const view = buildAdminRatingManagementView(data, {
    showAll,
    selectedRegionKey: effectiveSelectedRegionKey,
    query: searchValue,
    limit: visibleLimit,
    hideComplete,
    hidePartial,
  })
  const currentRegion = effectiveSelectedRegionKey
    ? allRegions.find((region) => region.key === effectiveSelectedRegionKey)
    : null
  const showingAll = showAll && !effectiveSelectedRegionKey

  return (
    <section className="section arm-panel" aria-labelledby="arm-title">
      <header className="arm-header">
        <div className="arm-heading">
          <span className="arm-eyebrow">当月成员评级</span>
          <h2 id="arm-title">{view.ratingMonth || '当前月份'}评级覆盖</h2>
          {view.generatedAt && <p className="arm-updated">统计更新于 {formatDate(view.generatedAt, true)}</p>}
          <p className="arm-updated">同服转盟且能核对到当月有效评级的成员计入已评级。合区升档后，原评级不再计入，需重新采集。</p>
          <p className="arm-updated">评级补全须同时具备当月有效成员评级与四档名额上限；只缺名额也会列入待补。</p>
        </div>
        <div className="arm-header-actions">
          {supremeRecalculation}
          {onOpenAccounts && (
            <button className="arm-action arm-action--quiet" type="button" onClick={onOpenAccounts}>
              配置账号 <ArrowUpRight size={15} aria-hidden="true" />
            </button>
          )}
          {onOpenCollection && (
            <button className="arm-action arm-action--quiet" type="button" onClick={onOpenCollection}>
              去补采 <ArrowUpRight size={15} aria-hidden="true" />
            </button>
          )}
          {onRefresh && (
            <button
              className="arm-action arm-action--refresh"
              type="button"
              disabled={refreshing}
              onClick={onRefresh}
            >
              <RefreshCw size={15} aria-hidden="true" className={refreshing ? 'arm-spinning' : undefined} />
              {refreshing ? '刷新中…' : '刷新'}
            </button>
          )}
        </div>
      </header>

      {refreshError && <p className="arm-refresh-error" role="alert">{refreshError}</p>}

      <div className="arm-metrics" aria-live="polite">
        <MetricCard label="实际缺评级人数" value={view.missingMemberCount == null ? '—' : formatNumber(view.missingMemberCount)} tone="red" />
        <MetricCard label="缺名额妖盟" value={view.missingQuotaGuildCount == null ? '—' : formatNumber(view.missingQuotaGuildCount)} tone="amber" />
        <MetricCard label="名额待核查" value={view.unknownQuotaGuildCount == null ? '—' : formatNumber(view.unknownQuotaGuildCount)} tone="slate" />
        <MetricCard label="缺失跨区" value={view.missingRegionCount == null ? '—' : formatNumber(view.missingRegionCount)} tone="amber" />
        <MetricCard label="建议准备账号" value={view.estimatedAccountCount == null ? '—' : `约 ${formatNumber(view.estimatedAccountCount)} 个`} tone="blue" />
        <MetricCard label="待配置范围" value={view.unassignedRegionCount == null ? '—' : formatNumber(view.unassignedRegionCount)} tone="slate" />
      </div>
      <p className="arm-note">缺失跨区各按 1 个账号估算，待核查范围暂不计入；候选账号尚需验证权限。</p>

      {!view.available ? (
        <div className="arm-unavailable" role="status">
          <strong>当月评级数据暂不可用</strong>
          <span>暂不能判断缺失范围，请稍后刷新。</span>
        </div>
      ) : (
        <>
          <section className="arm-distribution-section" aria-labelledby="arm-distribution-title">
            <div className="arm-section-heading">
              <div>
                <h3 id="arm-distribution-title">跨区范围分布</h3>
                <p>选择一个跨区，只查看对应山头范围。</p>
              </div>
              <div className="arm-legend" aria-label="覆盖状态说明">
                <span><i className="arm-legend-dot is-complete" />已齐</span>
                <span><i className="arm-legend-dot is-partial" />部分缺失</span>
                <span><i className="arm-legend-dot is-missing" />无评级</span>
                <span><i className="arm-legend-dot is-unknown" />待核查</span>
                <span><i className="arm-legend-dot is-no-targets" />无目标</span>
              </div>
            </div>
            <div className="arm-distribution-filters" role="group" aria-label="跨区范围分布筛选">
              <label className="arm-distribution-filter">
                <input
                  type="checkbox"
                  checked={hideComplete}
                  onChange={(event) => onHideCompleteChange?.(event.target.checked)}
                />
                <span>隐藏已齐</span>
              </label>
              <label className="arm-distribution-filter">
                <input
                  type="checkbox"
                  checked={hidePartial}
                  onChange={(event) => onHidePartialChange?.(event.target.checked)}
                />
                <span>隐藏部分缺失</span>
              </label>
              <span className="arm-distribution-count" role="status">
                显示 {formatNumber(view.distributionRegions.length)} / {formatNumber(allRegions.length)} 个跨区
              </span>
            </div>
            <div className="arm-distribution" role="group" aria-label="跨区评级覆盖分布">
              {view.distributionRegions.length ? view.distributionRegions.map((region) => {
                const ratio = memberRatingRatio(region)
                const selected = effectiveSelectedRegionKey === region.key
                const fillStyle = ratio == null ? undefined : ({ '--arm-fill': `${Math.round(ratio * 100)}%` } as CSSProperties)
                return (
                  <button
                    className={`arm-region-tile is-${distributionStateFor(region).replace('_', '-')}${selected ? ' is-selected' : ''}`}
                    type="button"
                    key={region.key}
                      title={`${region.name} · ${regionStatusLabel(region)} · ${regionStatusExplanation(region)}`}
                      aria-label={`${region.name}，${regionStatusLabel(region)}，${regionStatusExplanation(region)}`}
                    aria-pressed={selected}
                    aria-controls="arm-region-list"
                    style={fillStyle}
                    onClick={() => onSelectRegion?.(region.key)}
                  >
                    <span className="arm-region-tile__name">{region.name}</span>
                    <span className="arm-region-tile__bar" aria-hidden="true" />
                    <span className="arm-region-tile__status">{regionStatusLabel(region)}</span>
                  </button>
                )
              }) : (
                <p className="arm-distribution-empty" role="status">当前筛选下没有可显示的跨区。</p>
              )}
            </div>
          </section>

          <section className="arm-list-section" aria-labelledby="arm-list-title">
            <div className="arm-section-heading arm-list-heading">
              <div>
                <h3 id="arm-list-title">
                  {currentRegion ? `${currentRegion.name}范围` : showingAll ? '全部跨区' : '缺失与待核查范围'}
                </h3>
                <p>{view.totalFilteredRegionCount > view.regions.length
                  ? `显示 ${formatNumber(view.regions.length)} / ${formatNumber(view.totalFilteredRegionCount)} 个跨区`
                  : `显示 ${formatNumber(view.regions.length)} 个跨区`}</p>
              </div>
              <div className="arm-list-controls">
                {effectiveSelectedRegionKey && (
                  <button className="arm-text-button" type="button" onClick={() => onSelectRegion?.(effectiveSelectedRegionKey)}>
                    清除跨区筛选
                  </button>
                )}
                <button className="arm-text-button" type="button" onClick={onToggleAll} aria-pressed={showAll}>
                  {showAll ? '只看缺失 / 待核查' : '显示全部跨区'}
                </button>
              </div>
            </div>

            <div className="arm-list-tools">
              <label className="arm-search">
                <Search size={15} aria-hidden="true" />
                <span className="arm-sr-only">搜索跨区名、山头名或范围编号</span>
                <input
                  type="search"
                  value={searchValue}
                  placeholder="搜山头名、山头号或服号"
                  onChange={(event) => onSearchChange?.(event.target.value)}
                />
              </label>
              {searchValue && <span className="arm-search-hint">只在当前显示范围内筛选</span>}
            </div>

            {view.regions.length ? (
              <div id="arm-region-list" className="arm-region-list">
                {view.regions.map((region) => (
                  <RegionRow
                    key={region.key}
                    region={region}
                    expanded={expandedRegionKeys.has(region.key)}
                    onToggleExpanded={() => onToggleExpanded?.(region.key)}
                  />
                ))}
              </div>
            ) : (
              <div id="arm-region-list" className="arm-empty" role="status">
                {searchValue.trim()
                  ? '没有符合搜索条件的跨区或山头范围。'
                  : selectedRegionKey
                    ? '所选跨区暂不可用，请重新选择。'
                    : '当前没有缺失或待核查范围。'}
              </div>
            )}
            {view.hasMore && (
              <button className="arm-show-more" type="button" onClick={onShowMore}>
                再显示 30 个跨区
              </button>
            )}
          </section>
        </>
      )}
    </section>
  )
}

export function AdminRatingManagementPanel({ onOpenAccounts, onOpenCollection }: AdminRatingManagementPanelProps) {
  const [data, setData] = useState<AdminRatingManagement | null>(null)
  const [initialLoading, setInitialLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [distributionState, dispatchDistribution] = useReducer(reduceAdminRatingDistributionState, initialAdminRatingDistributionState)
  const { hideComplete, hidePartial, selectedRegionKey } = distributionState
  const [expandedRegionKeys, setExpandedRegionKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [searchValue, setSearchValue] = useState('')
  const [visibleLimit, setVisibleLimit] = useState(30)

  const load = useCallback(async (initial = false) => {
    if (initial) setInitialLoading(true)
    else setRefreshing(true)
    setRefreshError(null)
    try {
      setData(await fetchAdminRatingManagement(!initial))
    } catch {
      setRefreshError('刷新评级概览失败，请稍后重试。')
    } finally {
      if (initial) setInitialLoading(false)
      else setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    void fetchAdminRatingManagement()
      .then((result) => {
        if (active) setData(result)
      })
      .catch(() => {
        if (active) setRefreshError('读取评级概览失败，请稍后重试。')
      })
      .finally(() => {
        if (active) setInitialLoading(false)
      })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!data || !selectedRegionKey) return
    const selectedRegion = data.regions.find((region) => region.key === selectedRegionKey)
    if (selectedRegion && isDistributionRegionHidden(distributionStateFor(selectedRegion), { hideComplete, hidePartial })) {
      dispatchDistribution({ type: 'clear-selection' })
    }
  }, [data, hideComplete, hidePartial, selectedRegionKey])

  function selectRegion(regionKey: string) {
    dispatchDistribution({ type: 'select-region', regionKey })
    setVisibleLimit(30)
  }

  function toggleAll() {
    dispatchDistribution({ type: 'clear-selection' })
    setShowAll((current) => !current)
    setVisibleLimit(30)
  }

  function toggleExpanded(regionKey: string) {
    setExpandedRegionKeys((current) => {
      const next = new Set(current)
      if (next.has(regionKey)) next.delete(regionKey)
      else next.add(regionKey)
      return next
    })
  }

  if (initialLoading && !data) {
    return (
      <section className="section arm-panel" aria-labelledby="arm-title" aria-busy="true">
        <div className="arm-header">
          <div className="arm-heading">
            <span className="arm-eyebrow">当月成员评级</span>
            <h2 id="arm-title">评级覆盖</h2>
          </div>
        </div>
        <p className="arm-loading" role="status">正在读取当月评级…</p>
      </section>
    )
  }

  if (!data) {
    return (
      <section className="section arm-panel" aria-labelledby="arm-title">
        <div className="arm-header">
          <div className="arm-heading">
            <span className="arm-eyebrow">当月成员评级</span>
            <h2 id="arm-title">评级覆盖</h2>
          </div>
          <div className="arm-header-actions">
            <AdminSupremeDailyRecalculation />
            <button className="arm-action arm-action--refresh" type="button" disabled={refreshing} onClick={() => void load()}>
              <RefreshCw size={15} aria-hidden="true" />刷新
            </button>
          </div>
        </div>
        <div className="arm-unavailable" role="alert">
          <strong>评级概览暂时无法读取</strong>
          <span>{refreshError || '请稍后重试。'}</span>
        </div>
      </section>
    )
  }

  return (
    <AdminRatingManagementView
      data={data}
      showAll={showAll}
      selectedRegionKey={selectedRegionKey}
      hideComplete={hideComplete}
      hidePartial={hidePartial}
      expandedRegionKeys={expandedRegionKeys}
      searchValue={searchValue}
      visibleLimit={visibleLimit}
      refreshing={refreshing}
      refreshError={refreshError}
      supremeRecalculation={<AdminSupremeDailyRecalculation />}
      onRefresh={() => void load()}
      onToggleAll={toggleAll}
      onSelectRegion={selectRegion}
      onHideCompleteChange={(hidden) => dispatchDistribution({ type: 'set-hide-complete', hidden, regions: data.regions })}
      onHidePartialChange={(hidden) => dispatchDistribution({ type: 'set-hide-partial', hidden, regions: data.regions })}
      onToggleExpanded={toggleExpanded}
      onSearchChange={(query) => {
        setSearchValue(query)
        setVisibleLimit(30)
      }}
      onShowMore={() => setVisibleLimit((current) => current + 30)}
      onOpenAccounts={onOpenAccounts}
      onOpenCollection={onOpenCollection}
    />
  )
}

function MetricCard({ label, value, tone }: { label: string; value: string; tone: 'red' | 'amber' | 'blue' | 'slate' }) {
  return (
    <article className={`arm-metric is-${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </article>
  )
}

function RegionRow({
  region,
  expanded,
  onToggleExpanded,
}: {
  region: AdminRatingManagementRegionView
  expanded: boolean
  onToggleExpanded: () => void
}) {
  const incompleteUnions = region.needsAttention ? region.unions.filter(isIncompleteUnion) : []
  const hasUnknownUnions = incompleteUnions.some((union) => !union.rosterKnown || union.quotaStatus === 'unknown')
  const hasMissingUnions = incompleteUnions.some((union) => union.quotaStatus === 'missing' || (union.rosterKnown && union.missingMembers > 0))
  const unionListLabel = hasUnknownUnions && hasMissingUnions
    ? '查看缺失 / 待核查妖盟'
    : hasUnknownUnions || region.state === 'unknown'
      ? '查看待核查妖盟'
      : '查看缺失妖盟'
  const ratio = region.ratedRatio == null ? null : Math.round(region.ratedRatio * 100)
  const progressState = region.state === 'unknown' && ratio != null ? ratio === 100 ? 'complete' : 'partial' : region.state

  return (
    <article className={`arm-region-row is-${distributionStateFor(region).replace('_', '-')}`}>
      <div className="arm-region-row__top">
        <div className="arm-region-row__identity">
          <h4>{region.name}</h4>
          <p className="arm-range-names">{region.mountainNameRange}</p>
          <p className="arm-range-detail">{region.mountainSidRange}<span aria-hidden="true"> · </span>{region.serverRangeLabel}</p>
        </div>
        <span className={`arm-state-badge is-${distributionStateFor(region).replace('_', '-')}`}>{region.statusLabel}</span>
      </div>

      <div className="arm-region-row__progress" aria-label={`${region.name}评级进度`}>
        {ratio == null ? (
          <div className="arm-progress-track is-unknown" role="img" aria-label={region.statusExplanation}>
            <span className="arm-progress-fill" />
          </div>
        ) : (
          <div className={`arm-progress-track is-${progressState.replace('_', '-')}`} role="img" aria-label={`${region.ratedMembers} / ${region.totalMembers} 人已评级`}>
            <span className="arm-progress-fill" style={{ width: `${region.state === 'missing' ? 100 : ratio}%` }} />
          </div>
        )}
        <div className="arm-progress-copy">
          {region.state === 'unknown' && ratio == null ? (
            <span>成员清单或当月评级待核查</span>
          ) : region.state === 'no_targets' ? (
            <span>暂无目标妖盟</span>
          ) : (
            <span>已评级 {formatNumber(region.ratedMembers)} / {formatNumber(region.totalMembers)} 人</span>
          )}
          {region.needsAttention && region.missingMembers > 0 && (
            <strong>{region.state === 'unknown' ? '已确认 ' : ''}{formatNumber(region.missingMembers)} 人 / {formatNumber(region.missingUnions)} 盟未齐</strong>
          )}
          {region.needsAttention && region.missingMembers === 0 && region.missingUnions > 0 && (
            <strong>{formatNumber(region.missingUnions)} 盟缺名额</strong>
          )}
        </div>
      </div>

      <div className="arm-region-row__bottom">
        <span className="arm-reason">{region.statusExplanation}</span>
        {region.state === 'partial' || region.state === 'missing' ? (
          <span className="arm-account-estimate">
            {region.suggestedAccountCount == null ? '建议账号数待估' : `建议约 ${formatNumber(region.suggestedAccountCount)} 个账号`}
            <span aria-hidden="true"> · </span>候选 {formatNumber(region.candidateAccountCount)} 个
          </span>
        ) : region.state === 'unknown' ? (
          <span className="arm-account-estimate">账号估算待核查</span>
        ) : null}
      </div>

      {incompleteUnions.length > 0 && (
        <div className="arm-unions">
          <button
            type="button"
            className="arm-unions-toggle"
            aria-expanded={expanded}
            onClick={onToggleExpanded}
          >
            {expanded ? '收起' : unionListLabel}
            <span>{formatNumber(incompleteUnions.length)}</span>
          </button>
          {expanded && (
            <ul className="arm-union-list">
              {incompleteUnions.map((union, index) => (
                <UnionRow key={`${region.key}:${index}`} union={union} />
              ))}
            </ul>
          )}
        </div>
      )}
    </article>
  )
}

function isIncompleteUnion(union: RatingManagementUnion) {
  return !union.rosterKnown || union.missingMembers > 0
    || (union.backfillReason != null && union.backfillReason !== 'complete')
}

function UnionRow({ union }: { union: RatingManagementUnion }) {
  return (
    <li className="arm-union-row">
      <span>{union.name || '未命名妖盟'}</span>
      <strong>
        {[
          !union.rosterKnown ? '成员评级待核查' : union.missingMembers > 0 ? `缺评级 ${formatNumber(union.missingMembers)} 人` : null,
          union.quotaStatus === 'missing' ? '缺妖盟名额上限'
            : union.quotaStatus === 'unknown' ? '名额待核查'
            : union.quotaStatus === 'complete' && union.quotaLimits ? `名额上限 ${union.quotaLimits.join(' / ')}` : null,
        ].filter(Boolean).join(' · ')}
      </strong>
    </li>
  )
}
