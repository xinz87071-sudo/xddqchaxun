import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ChartNoAxesCombined, SlidersHorizontal, Swords, TrendingUp } from 'lucide-react'
import { Link, useSearchParams } from '../router'
import { useAuth } from '../auth/AuthContext'
import { fetchGuildTrends, newPointsVisit } from '../localData/client'
import type { OwnGuildTrendResponse } from '../localData/types'
import { PowerText } from '../components/PowerText'
import { formatNumber, formatPower } from '../utils/format'
import {
  DEFAULT_TREND_SORT,
  powerDeltaSortKey,
  sortBonusTrendRows,
  sortPowerTrendRows,
  toggleTrendSort,
  type BonusTrendSortKey,
  type PowerTrendDisplayMode,
  type PowerTrendSortKey,
  type TrendSort,
  type TrendSortDirection,
  type TrendView,
} from './guildTrendSort'
import {
  resolveTrendDateRange,
} from './guildTrendDateRange'
import { AvailableTrendDatePicker } from './AvailableTrendDatePicker'
import { formatPowerTrendDelta, formatPowerTrendPercent } from './powerTrendDisplay'

import {
  ATTRIBUTE_TREND_BASE_COLUMNS,
  ATTRIBUTE_TREND_COLUMNS,
  ATTRIBUTE_TREND_EXTRA_GROUPS,
  formatAttributeTrendValue,
  isAttributeDelta,
  readAttributeTrendValue,
  type AttributeTrendColumnKey,
} from './attributeTrendColumns'
import { summarizeAttributeTrends } from './attributeTrendSummary'
import { useAttributeTrendPreferences } from './useAttributeTrendPreferences'
import './OwnGuildTrendPage.css'

function readView(value: string | null): TrendView {
  return value === 'bonus' ? 'bonus' : 'power'
}

function signedPower(value: string | null | undefined) {
  if (value == null) return '—'
  try {
    return BigInt(value) > 0n ? `+${formatPower(value)}` : formatPower(value)
  } catch {
    return formatPower(value)
  }
}

const MEMBER_LIMIT_OPTIONS = [
  { value: null, label: '全部' },
  { value: 5, label: '前五' },
  { value: 10, label: '前十' },
  { value: 20, label: '前二十' },
  { value: 30, label: '前三十' },
] as const

type MemberLimit = typeof MEMBER_LIMIT_OPTIONS[number]['value']

function TrendSectionHeading({ id, title, limit, onLimitChange }: {
  id: string
  title: string
  limit: MemberLimit
  onLimitChange: (limit: MemberLimit) => void
}) {
  return (
    <div className="section-heading guild-trend-section-heading">
      <h2 id={id}>{title}</h2>
      <div className="tabs guild-member-rank-filter" role="group" aria-label="按当前排序筛选成员">
        {MEMBER_LIMIT_OPTIONS.map(({ value, label }) => (
          <button
            key={label}
            type="button"
            className={limit === value ? 'tab active' : 'tab'}
            aria-pressed={limit === value}
            onClick={() => onLimitChange(value)}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}

function deltaClass(value: string | number | null, positive = 'guild-trend-positive') {
  const sign = typeof value === 'string' ? (value.startsWith('-') ? -1 : value !== '0' ? 1 : 0) : value ?? 0
  return sign < 0 ? 'guild-trend-negative' : sign > 0 ? positive : ''
}

function SummaryCard({ label, value, detail, hint, tone = 'neutral' }: {
  label: string
  value: React.ReactNode
  detail?: React.ReactNode
  hint?: string
  tone?: 'neutral' | 'up' | 'down' | 'buff' | 'reduction'
}) {
  return (
    <div className={`card guild-trend-card guild-trend-card--${tone}`}>
      <div className="card-body">
        <div className="card-title" title={hint}>{label}</div>
        <strong className="guild-trend-card__value">{value}</strong>
        {detail != null && <span className="guild-trend-card__detail">{detail}</span>}
      </div>
    </div>
  )
}

function AttributeLeader({ label, highest }: { label: string; highest: { name: string; delta: string } | null }) {
  return (
    <span className="guild-trend-attribute-leader">
      <span>{label} {formatAttributeTrendValue(highest?.delta ?? null, true, true)}</span>
      {highest && <span className="guild-trend-attribute-leader__name" title={highest.name}>{` · ${highest.name}`}</span>}
    </span>
  )
}

function TrendEmpty({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="empty guild-trend-empty">
      <strong>{title}</strong>
      <span>{detail}</span>
    </div>
  )
}

function TrendSortHeader({
  label,
  numeric = false,
  direction,
  onClick,
}: {
  label: string
  numeric?: boolean
  direction: TrendSortDirection
  onClick: () => void
}) {
  const active = direction != null
  const directionLabel = direction === 'asc' ? '升序' : direction === 'desc' ? '降序' : '默认'
  return (
    <th
      className={`${numeric ? 'num ' : ''}${active ? 'sorted' : ''}`}
      aria-sort={active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        className="member-sort-button"
        onClick={onClick}
        aria-label={`按${label}排序，当前${directionLabel}`}
      >
        <span>{label}</span>
        <span aria-hidden="true" className="member-sort-indicator">{direction === 'asc' ? '↑' : direction === 'desc' ? '↓' : '↕'}</span>
      </button>
    </th>
  )
}

function PowerDeltaTrendHeader({
  displayMode,
  direction,
  onDisplayModeChange,
  onSort,
}: {
  displayMode: PowerTrendDisplayMode
  direction: TrendSortDirection
  onDisplayModeChange: (mode: PowerTrendDisplayMode) => void
  onSort: () => void
}) {
  const active = direction != null
  const directionLabel = direction === 'asc' ? '升序' : direction === 'desc' ? '降序' : '默认'
  return (
    <th
      className={`num ${active ? 'sorted' : ''}`}
      aria-sort={active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <div className="guild-trend-power-header">
        <div className="guild-trend-power-mode" role="group" aria-label="战力提升显示优先级">
          <button
            type="button"
            className={displayMode === 'percent' ? 'active' : ''}
            aria-pressed={displayMode === 'percent'}
            onClick={() => onDisplayModeChange('percent')}
          >
            百分比优先
          </button>
          <button
            type="button"
            className={displayMode === 'power' ? 'active' : ''}
            aria-pressed={displayMode === 'power'}
            onClick={() => onDisplayModeChange('power')}
          >
            战力优先
          </button>
        </div>
        <button
          type="button"
          className="member-sort-button guild-trend-power-header__sort"
          onClick={onSort}
          aria-label={`按战力提升排序，当前${directionLabel}`}
        >
          <span>战力提升</span>
          <span aria-hidden="true" className="member-sort-indicator">{direction === 'asc' ? '↑' : direction === 'desc' ? '↓' : '↕'}</span>
        </button>
      </div>
    </th>
  )
}

export function OwnGuildTrendPage() {
  const { user } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedRegionId = searchParams.get('regionId') || ''
  const requestedUnionId = searchParams.get('unionId') || ''
  const targetRequested = Boolean(requestedRegionId && requestedUnionId)
  const adminTargetRequested = user?.role === 'admin' && targetRequested
  const targetKey = `${user?.id}:${user?.role}:${user?.region_id}:${user?.union_id}:${requestedRegionId}:${requestedUnionId}`
  const [result, setResult] = useState<{ targetKey: string; trend: OwnGuildTrendResponse } | null>(null)
  const trend = result?.targetKey === targetKey ? result.trend : null
  const [pointsVisit] = useState(newPointsVisit)
  const pointsAccess = user?.role === 'user' && user.personalPointsAvailable === true
  const view = readView(searchParams.get('view'))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [openDatePicker, setOpenDatePicker] = useState<'start' | 'end' | null>(null)
  const [powerSort, setPowerSort] = useState<TrendSort<PowerTrendSortKey>>(DEFAULT_TREND_SORT)
  const [powerDisplayMode, setPowerDisplayMode] = useState<PowerTrendDisplayMode>('percent')
  const [selectedBonusSort, setBonusSort] = useState<TrendSort<BonusTrendSortKey>>(DEFAULT_TREND_SORT)
  const [powerLimit, setPowerLimit] = useState<MemberLimit>(null)
  const [bonusLimit, setBonusLimit] = useState<MemberLimit>(null)
  const { columns: shownAttributes, status: attributePreferenceStatus, toggle, retry } =
    useAttributeTrendPreferences(user?.id, view === 'bonus')
  const requestedRange = resolveTrendDateRange(
    searchParams.get('startDate'),
    searchParams.get('endDate'),
  )
  const requestedStart = requestedRange?.startDate
  const requestedEnd = requestedRange?.endDate
  const requestView = !requestedRange && view === 'bonus' ? 'bonus' : undefined
  const startDate = requestedStart ?? trend?.startDate ?? ''
  const endDate = requestedEnd ?? trend?.endDate ?? ''
  const availableDates = view === 'bonus' ? (trend?.bonusAvailableDates || []) : (trend?.availableDates || [])

  const updateParams = useCallback((next: { startDate?: string; endDate?: string; view?: TrendView }) => {
    setSearchParams((current) => {
      const params = new URLSearchParams(current)
      if (next.startDate !== undefined) {
        if (next.startDate) params.set('startDate', next.startDate)
        else params.delete('startDate')
      }
      if (next.endDate !== undefined) {
        if (next.endDate) params.set('endDate', next.endDate)
        else params.delete('endDate')
      }
      if (next.view !== undefined) {
        if (next.view === 'power') params.delete('view')
        else params.set('view', next.view)
      }
      return params
    }, { replace: true })
  }, [setSearchParams])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchGuildTrends({
      ...(requestView ? { view: requestView } : {}),
      startDate: requestedStart,
      endDate: requestedEnd,
      regionId: targetRequested ? requestedRegionId : undefined,
      unionId: targetRequested ? requestedUnionId : undefined,
      ...(pointsAccess ? { visit: pointsVisit } : {}),
    })
      .then((next) => {
        if (cancelled) return
        setResult({ targetKey, trend: next })
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : '趋势数据加载失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [requestView, requestedEnd, requestedRegionId, requestedStart, requestedUnionId, targetKey, targetRequested, pointsAccess, pointsVisit])

  const powerRows = trend?.power.rows || []
  const bonusRows = trend?.bonus.rows || []
  const attributeSummary = useMemo(() => summarizeAttributeTrends(trend?.bonus.rows ?? []), [trend])
  const sortedPowerRows = sortPowerTrendRows(powerRows, powerSort)
  const visibleAttributeColumns = ATTRIBUTE_TREND_COLUMNS.filter((column) => shownAttributes.has(column.key))
  const bonusSort = visibleAttributeColumns.some(column => column.key === selectedBonusSort.key)
    ? selectedBonusSort : DEFAULT_TREND_SORT
  const sortedBonusRows = sortBonusTrendRows(bonusRows, bonusSort)
  const visiblePowerRows = powerLimit === null ? sortedPowerRows : sortedPowerRows.slice(0, powerLimit)
  const visibleBonusRows = bonusLimit === null ? sortedBonusRows : sortedBonusRows.slice(0, bonusLimit)
  const powerHasRangeHistory = Boolean(trend?.startDate && powerRows.length)
  const noDataMessage = useMemo(() => {
    if (!trend?.memberCount) return '该妖盟没有可用的在盟成员记录。'
    if (!trend.startDate || !trend.endDate) return '尚未采集到可用于范围汇总的成员历史。'
    return `“${trend.startDate} 至 ${trend.endDate}”没有可展示的成员历史。`
  }, [trend])
  const backGuildPath = targetRequested
    ? `/guild/cross/${encodeURIComponent(requestedRegionId)}/${encodeURIComponent(requestedUnionId)}`
    : '/guild/self'

  function powerHeader(key: PowerTrendSortKey, label: string, numeric = false) {
    const direction = powerSort.key === key ? powerSort.direction : null
    return (
      <TrendSortHeader
        label={label}
        numeric={numeric}
        direction={direction}
        onClick={() => setPowerSort((current) => toggleTrendSort(current, key))}
      />
    )
  }

  function toggleAttribute(key: AttributeTrendColumnKey) {
    if (shownAttributes.has(key)) {
      setBonusSort((current) => current.key === key ? DEFAULT_TREND_SORT : current)
    }
    toggle(key)
  }

  function attributeOption({ key, label }: { key: AttributeTrendColumnKey; label: string }) {
    return (
      <label key={key}>
        <input
          type="checkbox"
          aria-label={label}
          checked={shownAttributes.has(key)}
          disabled={attributePreferenceStatus === 'loading' || attributePreferenceStatus === 'load-error'}
          onChange={() => toggleAttribute(key)}
        />
        <span>{label}</span>
      </label>
    )
  }

  function powerDeltaHeader() {
    const key = powerDeltaSortKey(powerDisplayMode)
    const direction = powerSort.key === key ? powerSort.direction : null
    return (
      <PowerDeltaTrendHeader
        displayMode={powerDisplayMode}
        direction={direction}
        onDisplayModeChange={(nextMode) => {
          setPowerDisplayMode(nextMode)
          setPowerSort((current) => {
            if (current.key !== 'powerDelta' && current.key !== 'powerDeltaPercent') return current
            return { key: powerDeltaSortKey(nextMode), direction: current.direction }
          })
        }}
        onSort={() => setPowerSort((current) => toggleTrendSort(current, key))}
      />
    )
  }

  return (
    <main className="main-guild guild-trend-page">
      <Link to={backGuildPath} className="back-link guild-trend-back">
        <ArrowLeft size={16} aria-hidden="true" />
        {targetRequested ? '返回妖盟详情' : '返回我的妖盟'}
      </Link>

      <section className="guild-trend-header">
        <div>
          <h1>妖盟趋势</h1>
          <p className="page-sub">
            {trend?.guildName || (targetRequested ? '跨区妖盟' : '我的妖盟')}
            {trend?.memberCount ? ` · 在盟 ${formatNumber(trend.memberCount)} 人` : ''}
            {adminTargetRequested ? ' · 管理员查看' : ''}
          </p>
        </div>
        <div className="guild-trend-header__controls">
          <div className="guild-trend-range" aria-label="统计区间">
            <span>统计区间</span>
            <div className="guild-trend-range__inputs">
              <AvailableTrendDatePicker
                label="开始日期"
                value={startDate}
                otherDate={endDate}
                endpoint="start"
                availableDates={availableDates}
                disabled={loading}
                open={openDatePicker === 'start'}
                onOpenChange={(open) => setOpenDatePicker(open ? 'start' : null)}
                onChange={(nextStartDate) => updateParams({ startDate: nextStartDate, endDate })}
              />
              <span className="guild-trend-range__separator" aria-hidden="true">至</span>
              <AvailableTrendDatePicker
                label="结束日期"
                value={endDate}
                otherDate={startDate}
                endpoint="end"
                availableDates={availableDates}
                disabled={loading}
                open={openDatePicker === 'end'}
                alignEnd
                onOpenChange={(open) => setOpenDatePicker(open ? 'end' : null)}
                onChange={(nextEndDate) => updateParams({ startDate, endDate: nextEndDate })}
              />
            </div>
          </div>
          {view === 'bonus' && (
            <details className="guild-trend-attribute-picker">
              <summary className="guild-trend-calendar__trigger">
                <SlidersHorizontal size={15} aria-hidden="true" />
                <span>显示属性</span>
                <span className="muted">{visibleAttributeColumns.length} 项</span>
              </summary>
              <div className="guild-trend-attribute-picker__options" role="group" aria-label="显示属性">
                <strong className="guild-trend-attribute-group__title">基础属性</strong>
                {ATTRIBUTE_TREND_BASE_COLUMNS.map(attributeOption)}
                {ATTRIBUTE_TREND_EXTRA_GROUPS.map((group) => (
                  <Fragment key={group.id}>
                    <strong className="guild-trend-attribute-group__title">{group.name}</strong>
                    {group.columns.map(attributeOption)}
                  </Fragment>
                ))}
                {attributePreferenceStatus === 'loading' && (
                  <small className="guild-trend-attribute-picker__status muted" role="status">正在读取设置…</small>
                )}
                {(attributePreferenceStatus === 'load-error' || attributePreferenceStatus === 'save-error') && (
                  <div className="guild-trend-attribute-picker__status" role="status">
                    {attributePreferenceStatus === 'load-error' ? '设置读取失败' : '设置保存失败'}
                    <button type="button" className="btn btn-ghost btn-sm" onClick={retry}>重试</button>
                  </div>
                )}
              </div>
            </details>
          )}
        </div>
      </section>

      <nav className="guild-trend-tabs" aria-label="妖盟趋势视图">
        <button
          type="button"
          className={view === 'power' ? 'active' : ''}
          aria-current={view === 'power' ? 'page' : undefined}
          onClick={() => updateParams({ view: 'power' })}
        >
          <TrendingUp size={17} aria-hidden="true" />
          战力提升
        </button>
        <button
          type="button"
          className={view === 'bonus' ? 'active' : ''}
          aria-current={view === 'bonus' ? 'page' : undefined}
          onClick={() => updateParams({ view: 'bonus' })}
        >
          <ChartNoAxesCombined size={17} aria-hidden="true" />
          属性提升
        </button>
      </nav>

      {loading && <div className="empty" aria-busy="true">趋势数据加载中…</div>}
      {!loading && error && <TrendEmpty title="趋势数据暂不可用" detail={error} />}
      {!loading && !error && !trend && <TrendEmpty title="暂无趋势数据" detail="请稍后重试。" />}
      {!loading && !error && trend && !trend.startDate && <TrendEmpty title="暂无成员历史" detail={noDataMessage} />}

      {!loading && !error && trend?.startDate && (
        <>
          {view === 'power' ? (
            <section className="guild-trend-section" aria-labelledby="guild-trend-power-title">
              <TrendSectionHeading id="guild-trend-power-title" title="战力提升" limit={powerLimit} onLimitChange={setPowerLimit} />
              <div className="guild-trend-summary">
                <SummaryCard
                  label="有提升成员"
                  tone="up"
                  value={`${formatNumber(trend.power.improvedCount)} / ${formatNumber(trend.memberCount)}`}
                />
                <SummaryCard
                  label="总提升战力"
                  tone={trend.power.totalDelta.startsWith('-') ? 'down' : 'up'}
                  value={signedPower(trend.power.totalDelta)}
                  detail={`妖盟整体提升 ${formatPowerTrendPercent(trend.power.overallDeltaPercent) || '—'}`}
                />
                <SummaryCard
                  label="提升最高"
                  tone="up"
                  value={trend.power.highest?.name || '—'}
                  detail={trend.power.highest ? `${signedPower(trend.power.highest.powerDelta)}${trend.power.highest.powerDeltaPercent != null ? ` (${trend.power.highest.powerDeltaPercent}%)` : ''}` : '暂无提升样本'}
                />
                <SummaryCard
                  label="提升最低"
                  tone="down"
                  value={trend.power.lowest?.name || '—'}
                  detail={trend.power.lowest ? `${signedPower(trend.power.lowest.powerDelta)}${trend.power.lowest.powerDeltaPercent != null ? ` (${trend.power.lowest.powerDeltaPercent}%)` : ''}` : '暂无提升样本'}
                />
              </div>
              {powerHasRangeHistory ? (
                <div className="table-wrap guild-trend-table">
                  <table className="data">
                    <thead>
                      <tr>
                        <th className="num">#</th>
                        <th>成员</th>
                        {powerHeader('maxPower', '最高战力', true)}
                        {powerHeader('minPower', '最低战力', true)}
                        {powerDeltaHeader()}
                        {powerHeader('maxLevel', '最高等级', true)}
                        {powerHeader('minLevel', '最低等级', true)}
                        {powerHeader('levelDelta', '等级提升', true)}
                      </tr>
                    </thead>
                    <tbody>
                      {visiblePowerRows.map((row, index) => {
                        const powerDelta = formatPowerTrendDelta(row.powerDelta, row.powerDeltaPercent, powerDisplayMode)
                        return (
                          <tr key={`${row.name}-${index}`}>
                            <td className="num muted">{index + 1}</td>
                            <td><strong>{row.name || '未命名成员'}</strong></td>
                            <td className="num"><PowerText value={row.maxPower} /></td>
                            <td className="num muted"><PowerText value={row.minPower} /></td>
                            <td className={`num ${deltaClass(row.powerDelta)}`}>
                              {powerDelta.primary}
                              {powerDelta.secondary && <small> {powerDelta.secondary}</small>}
                            </td>
                            <td className="num">{formatNumber(row.maxLevel)}</td>
                            <td className="num muted">{formatNumber(row.minLevel)}</td>
                            <td className={`num ${row.levelDelta && row.levelDelta > 0 ? 'guild-trend-positive' : ''}`}>
                              {row.levelDelta == null ? '—' : `${row.levelDelta > 0 ? '+' : ''}${formatNumber(row.levelDelta)}`}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              ) : <TrendEmpty title="所选时间没有战力样本" detail="调整统计区间或完成成员采集后，这里会显示当前在盟成员的变化。" />}
            </section>
          ) : (
            <section className="guild-trend-section" aria-labelledby="guild-trend-bonus-title">
              <TrendSectionHeading id="guild-trend-bonus-title" title="属性提升" limit={bonusLimit} onLimitChange={setBonusLimit} />
              <div className="guild-trend-summary">
                <SummaryCard
                  label="有提升"
                  tone="up"
                  value={`${formatNumber(attributeSummary.improvedCount)} / ${formatNumber(trend.memberCount)} 人`}
                  hint="增伤或减伤至少一项提升的在盟成员 / 全部在盟成员"
                />
                <SummaryCard
                  label="人均增伤提升"
                  tone="buff"
                  value={attributeSummary.buff.average}
                  hint="按在所选区间内和开始前均有有效增伤记录的在盟成员计算，0 计入，缺数据不计"
                />
                <SummaryCard
                  label="人均减伤提升"
                  tone="reduction"
                  value={attributeSummary.reduction.average}
                  hint="按在所选区间内和开始前均有有效减伤记录的在盟成员计算，0 计入，缺数据不计"
                />
                <SummaryCard
                  label="个人最高"
                  value={(
                    <span className="guild-trend-attribute-leaders">
                      <AttributeLeader label="增伤" highest={attributeSummary.buff.highest} />
                      <AttributeLeader label="减伤" highest={attributeSummary.reduction.highest} />
                    </span>
                  )}
                  hint="分别显示增伤、减伤提升最高的成员；没有正向提升则显示 —"
                />
              </div>
              {bonusRows.length ? (
                <div className="table-wrap guild-trend-table">
                  <table className="data">
                    <thead>
                      <tr>
                        <th className="num">#</th>
                        <th>成员</th>
                        {visibleAttributeColumns.map(({ key, label }) => (
                          <TrendSortHeader
                            key={key}
                            label={label}
                            numeric
                            direction={bonusSort.key === key ? bonusSort.direction : null}
                            onClick={() => setBonusSort((current) => toggleTrendSort(current, key))}
                          />
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {visibleBonusRows.map((row, index) => (
                        <tr key={`${row.name}-${index}`}>
                          <td className="num muted">{index + 1}</td>
                          <td><strong>{row.name || '未命名成员'}</strong></td>
                          {visibleAttributeColumns.map(({ key, percent, tone }) => {
                            const value = readAttributeTrendValue(row, key)
                            const delta = isAttributeDelta(key)
                            const positive = delta && value != null && value !== '0'
                            return (
                              <td className={`num ${positive ? tone ?? 'guild-trend-positive' : ''}`} key={key}>
                                {formatAttributeTrendValue(value, percent, delta)}
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <TrendEmpty title="所选时间没有成员属性记录" detail="调整统计区间或完成成员属性采集后，这里会显示成员属性的变化。" />}
              {bonusRows.length > 0 && visibleAttributeColumns.some(({ key }) => isAttributeDelta(key)) && (
                <p className="guild-trend-note">每项属性用所选区间内最高值减去区间开始前的历史最高值。两边各有至少一条有效记录即可计算；未创新高显示 0，任一边没有有效记录显示 —。</p>
              )}
            </section>
          )}

          {view === 'power' && powerRows.length > 0 && trend.power.sampleCount === 0 && (
            <p className="guild-trend-note"><Swords size={16} aria-hidden="true" /> 本月已有成员记录，但尚不能形成完整的变化区间。</p>
          )}
        </>
      )}
    </main>
  )
}
