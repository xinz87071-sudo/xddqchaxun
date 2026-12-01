import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ChartNoAxesCombined, ShieldPlus, Swords, TrendingUp } from 'lucide-react'
import { Link, useSearchParams } from '../router'
import { useAuth } from '../auth/AuthContext'
import { fetchGuildTrends } from '../localData/client'
import type { OwnGuildTrendResponse } from '../localData/types'
import { PowerText } from '../components/PowerText'
import { formatAttrPercent, formatNumber, formatPower } from '../utils/format'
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

function signedAttr(value: number | null | undefined) {
  if (value == null) return '—'
  return `${value > 0 ? '+' : ''}${formatAttrPercent(value)}`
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

function SummaryCard({ label, value, detail, tone = 'neutral' }: {
  label: string
  value: React.ReactNode
  detail?: React.ReactNode
  tone?: 'neutral' | 'up' | 'down' | 'buff' | 'reduction'
}) {
  return (
    <div className={`card guild-trend-card guild-trend-card--${tone}`}>
      <div className="card-body">
        <div className="card-title">{label}</div>
        <strong className="guild-trend-card__value">{value}</strong>
        {detail != null && <span className="guild-trend-card__detail">{detail}</span>}
      </div>
    </div>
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
  const adminTargetRequested = user?.role === 'admin' && Boolean(requestedRegionId && requestedUnionId)
  const view = readView(searchParams.get('view'))
  const [trend, setTrend] = useState<OwnGuildTrendResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [openDatePicker, setOpenDatePicker] = useState<'start' | 'end' | null>(null)
  const [powerSort, setPowerSort] = useState<TrendSort<PowerTrendSortKey>>(DEFAULT_TREND_SORT)
  const [powerDisplayMode, setPowerDisplayMode] = useState<PowerTrendDisplayMode>('percent')
  const [bonusSort, setBonusSort] = useState<TrendSort<BonusTrendSortKey>>(DEFAULT_TREND_SORT)
  const [powerLimit, setPowerLimit] = useState<MemberLimit>(null)
  const [bonusLimit, setBonusLimit] = useState<MemberLimit>(null)
  const requestedStartDate = searchParams.get('startDate')
  const requestedEndDate = searchParams.get('endDate')
  const requestedStart = requestedStartDate || ''
  const requestedEnd = requestedEndDate || ''
  const availableDates = view === 'bonus' ? (trend?.bonusAvailableDates || []) : (trend?.availableDates || [])
  const { startDate, endDate } = resolveTrendDateRange(
    availableDates,
    requestedStart,
    requestedEnd,
    trend?.startDate || '',
    trend?.endDate || '',
  )
  const hasSelectedRange = Boolean(startDate && endDate)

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
      startDate: hasSelectedRange ? startDate : undefined,
      endDate: hasSelectedRange ? endDate : undefined,
      regionId: adminTargetRequested ? requestedRegionId : undefined,
      unionId: adminTargetRequested ? requestedUnionId : undefined,
    })
      .then((next) => {
        if (cancelled) return
        setTrend(next)
        const nextAvailableDates = view === 'bonus' ? (next.bonusAvailableDates || []) : (next.availableDates || [])
        const nextRange = resolveTrendDateRange(
          nextAvailableDates,
          requestedStart,
          requestedEnd,
          next.startDate,
          next.endDate,
        )
        if (nextRange.startDate !== requestedStart || nextRange.endDate !== requestedEnd) {
          updateParams(nextRange)
        }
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
  }, [adminTargetRequested, endDate, hasSelectedRange, requestedEnd, requestedRegionId, requestedStart, requestedUnionId, startDate, updateParams, view])

  const powerRows = trend?.power.rows || []
  const bonusRows = trend?.bonus.rows || []
  const sortedPowerRows = sortPowerTrendRows(powerRows, powerSort)
  const sortedBonusRows = sortBonusTrendRows(bonusRows, bonusSort)
  const visiblePowerRows = powerLimit === null ? sortedPowerRows : sortedPowerRows.slice(0, powerLimit)
  const visibleBonusRows = bonusLimit === null ? sortedBonusRows : sortedBonusRows.slice(0, bonusLimit)
  const powerHasRangeHistory = Boolean(trend?.startDate && powerRows.length)
  const bonusHasSamples = Boolean(trend?.bonus.sampleCount)
  const activeRows = view === 'power' ? sortedPowerRows : sortedBonusRows
  const activeSampleCount = view === 'power' ? trend?.power.sampleCount || 0 : trend?.bonus.sampleCount || 0
  const noDataMessage = useMemo(() => {
    if (!trend?.memberCount) return '当前账号绑定的妖盟没有可用的在盟成员记录。'
    if (!trend.startDate || !trend.endDate) return '尚未采集到可用于范围汇总的成员历史。'
    return `“${trend.startDate} 至 ${trend.endDate}”没有可展示的成员历史。`
  }, [trend])
  const backGuildPath = adminTargetRequested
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

  function bonusHeader(key: BonusTrendSortKey, label: string) {
    const direction = bonusSort.key === key ? bonusSort.direction : null
    return (
      <TrendSortHeader
        label={label}
        numeric
        direction={direction}
        onClick={() => setBonusSort((current) => toggleTrendSort(current, key))}
      />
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
        {adminTargetRequested ? '返回妖盟详情' : '返回我的妖盟'}
      </Link>

      <section className="guild-trend-header">
        <div>
          <h1>妖盟趋势</h1>
          <p className="page-sub">
            {trend?.guildName || '我的妖盟'}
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
          增减提升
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
              <TrendSectionHeading id="guild-trend-bonus-title" title="增减提升" limit={bonusLimit} onLimitChange={setBonusLimit} />
              <div className="guild-trend-summary">
                <SummaryCard
                  label="有提升成员"
                  tone="up"
                  value={`${formatNumber(trend.bonus.improvedCount)} / ${formatNumber(trend.memberCount)}`}
                />
                <SummaryCard
                  label="全盟增伤提升"
                  tone={trend.bonus.damageBuffDeltaTotal < 0 ? 'down' : 'buff'}
                  value={signedAttr(trend.bonus.damageBuffDeltaTotal)}
                />
                <SummaryCard
                  label="全盟减伤提升"
                  tone={trend.bonus.damageReductionDeltaTotal < 0 ? 'down' : 'reduction'}
                  value={signedAttr(trend.bonus.damageReductionDeltaTotal)}
                />
                <SummaryCard
                  label="增减提升极值"
                  tone="neutral"
                  value={trend.bonus.highest?.name || '—'}
                />
              </div>
              {bonusRows.length ? (
                <div className="table-wrap guild-trend-table">
                  <table className="data">
                    <thead>
                      <tr>
                        <th className="num">#</th>
                        <th>成员</th>
                        {bonusHeader('currentDamageBuff', '当前增伤')}
                        {bonusHeader('currentDamageReduction', '当前减伤')}
                        {bonusHeader('damageBuffDelta', '增伤提升')}
                        {bonusHeader('damageReductionDelta', '减伤提升')}
                        {bonusHeader('bonusDelta', '增减和提升')}
                        {bonusHeader('currentStrongSpirit', '强灵')}
                        {bonusHeader('currentWeakSpirit', '弱灵')}
                        {bonusHeader('currentStrongHeal', '强疗')}
                        {bonusHeader('currentWeakHeal', '弱疗')}
                      </tr>
                    </thead>
                    <tbody>
                      {visibleBonusRows.map((row, index) => (
                        <tr key={`${row.name}-${index}`}>
                          <td className="num muted">{index + 1}</td>
                          <td><strong>{row.name || '未命名成员'}</strong></td>
                          <td className="num">{formatAttrPercent(row.currentDamageBuff)}</td>
                          <td className="num">{formatAttrPercent(row.currentDamageReduction)}</td>
                          <td className={`num ${deltaClass(row.damageBuffDelta, 'guild-trend-buff')}`}>{signedAttr(row.damageBuffDelta)}</td>
                          <td className={`num ${deltaClass(row.damageReductionDelta, 'guild-trend-reduction')}`}>{signedAttr(row.damageReductionDelta)}</td>
                          <td className={`num ${deltaClass(row.bonusDelta)}`}>{signedAttr(row.bonusDelta)}</td>
                          <td className="num">{formatAttrPercent(row.currentStrongSpirit)}</td>
                          <td className="num">{formatAttrPercent(row.currentWeakSpirit)}</td>
                          <td className="num">{formatAttrPercent(row.currentStrongHeal)}</td>
                          <td className="num">{formatAttrPercent(row.currentWeakHeal)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <TrendEmpty title="所选时间没有成员属性记录" detail="调整统计区间或完成成员属性采集后，这里会显示增伤和减伤的变化。" />}
              {!bonusHasSamples && bonusRows.length > 0 && (
                <p className="guild-trend-note"><ShieldPlus size={16} aria-hidden="true" /> 当前成员属性有记录，但本月每个字段尚不足两次有效采样，因此提升列显示为“—”。</p>
              )}
            </section>
          )}

          {activeRows.length > 0 && activeSampleCount === 0 && (
            <p className="guild-trend-note"><Swords size={16} aria-hidden="true" /> 本月已有成员记录，但尚不能形成完整的变化区间。</p>
          )}
        </>
      )}
    </main>
  )
}
