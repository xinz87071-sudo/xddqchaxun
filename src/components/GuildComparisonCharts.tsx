import { GitCompareArrows } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { Member } from '../api/types'
import { formatNumber, formatPower, rateLabel } from '../utils/format'
import {
  buildGuildDistributionSeries,
  formatDistributionPercent,
  type GuildDistributionPoint,
} from './guildComparisonData'

interface GuildChartSeries {
  name: string
  members: Member[]
}

interface GuildComparisonChartsProps {
  primary: GuildChartSeries
  comparison: GuildChartSeries | null
  actionLabel: string
  actionDisabled?: boolean
  status?: string | null
  error?: string | null
  onAction?: () => void
  days: number
  onDaysChange: (days: number) => void
  history: ReactNode
  historyLoading?: boolean
  historyError?: string | null
  exportTools?: ReactNode
}

interface DistributionTooltipProps {
  active?: boolean
  payload?: Array<{ payload?: GuildDistributionPoint }>
  mode: 'power' | 'bonus'
}

const PRIMARY_COLOR = '#43b992'
const COMPARISON_COLOR = '#e1a11a'
const PRIMARY_BORDER = '#176a56'
const COMPARISON_BORDER = '#8a5a00'
const MEMBER_RANK_LIMITS = [
  { value: null, label: '全部' },
  { value: 5, label: '前五' },
  { value: 10, label: '前十' },
  { value: 20, label: '前二十' },
  { value: 30, label: '前三十' },
] as const

interface CompactScatterPointProps {
  cx?: number
  cy?: number
  fill?: string
  stroke?: string
  strokeWidth?: number | string
  isActive?: boolean
}

function CompactScatterPoint({
  cx,
  cy,
  fill,
  stroke,
  strokeWidth,
  isActive = false,
}: CompactScatterPointProps) {
  if (cx == null || cy == null) return null
  const radius = isActive ? 4 : 3
  return (
    <circle
      cx={cx}
      cy={cy}
      r={radius}
      fill={fill}
      stroke={stroke}
      strokeWidth={isActive ? 1.2 : strokeWidth}
    />
  )
}

function numericPowerLabel(value: number | string) {
  const numberValue = Number(value)
  return Number.isFinite(numberValue) ? formatPower(BigInt(Math.round(numberValue)).toString()) : '—'
}

function DistributionTooltip({ active, payload, mode }: DistributionTooltipProps) {
  const point = payload?.[0]?.payload
  if (!active || !point) return null
  return (
    <div className="guild-distribution-tooltip">
      <strong>{point.name}</strong>
      <span>{point.guildName}</span>
      {mode === 'power' ? <span>排名 #{point.rank}</span> : null}
      <span>战力 {formatPower(point.powerRaw)}</span>
      <span>
        等级 {formatNumber(point.level)}
        {point.rate != null && point.rate !== '' ? ` · ${rateLabel(point.rate)}` : ''}
      </span>
      {mode === 'bonus' ? (
        <>
          <span>增伤 {formatDistributionPercent(point.damageBuff)}</span>
          <span>减伤 {formatDistributionPercent(point.damageReduction)}</span>
        </>
      ) : null}
    </div>
  )
}

function SeriesLegend({ primary, comparison }: {
  primary: GuildChartSeries
  comparison: GuildChartSeries | null
}) {
  return (
    <div className="guild-distribution-legend" aria-label="图表图例">
      <span><i style={{ background: PRIMARY_COLOR }} />{primary.name}</span>
      {comparison ? <span><i style={{ background: COMPARISON_COLOR }} />{comparison.name}</span> : null}
    </div>
  )
}

const CHART_MODES = [
  { id: 'history', label: '战力历史' },
  { id: 'power', label: '成员战力分布' },
  { id: 'bonus', label: '成员增减伤分布' },
] as const

type ChartMode = typeof CHART_MODES[number]['id']

export function GuildComparisonCharts({
  primary, comparison, actionLabel, actionDisabled, status, error, onAction,
  days, onDaysChange, history, historyLoading, historyError, exportTools,
}: GuildComparisonChartsProps) {
  const [selection, setSelection] = useState<ChartMode>('history')
  const [memberRankLimit, setMemberRankLimit] = useState<number | null>(null)
  const mode = onAction ? selection : 'history'
  const isHistory = mode === 'history'

  return (
    <section className="section guild-section guild-charts" aria-label="妖盟图表">
      <div className="guild-charts__header">
        {onAction ? (
          <div className="guild-charts__modes" role="group" aria-label="切换图表">
            {CHART_MODES.map(({ id, label }) => (
              <button key={id} type="button" aria-pressed={mode === id} onClick={() => setSelection(id)}>
                {label}
              </button>
            ))}
          </div>
        ) : <h2>战力历史</h2>}
        {(onAction || exportTools) && (
          <div className="guild-charts__actions">
            {onAction && (
              <button type="button" className="btn btn-ghost btn-sm guild-compare-action"
                disabled={actionDisabled} onClick={onAction}>
                <GitCompareArrows size={16} aria-hidden="true" />
                {actionLabel}
              </button>
            )}
            {exportTools}
          </div>
        )}
      </div>
      {status && <p className="guild-compare-status" aria-live="polite">{status}</p>}
      {error && <p className="guild-compare-status error" role="alert">{error}</p>}
      {isHistory && historyLoading && (
        <p className="guild-compare-status" aria-live="polite">正在刷新对比妖盟战力历史…</p>
      )}
      {isHistory && historyError && <p className="guild-compare-status error" role="alert">{historyError}</p>}
      <div className="card">
        <div className="guild-charts__filters">
          {isHistory ? (
            <div className="tabs" role="group" aria-label="历史天数">
              {[7, 15, 30, 60, 90].map(d => (
                <button key={d} type="button" className={days === d ? 'tab active' : 'tab'}
                  aria-pressed={days === d} onClick={() => onDaysChange(d)}>{d} 天</button>
              ))}
            </div>
          ) : (
            <div className="tabs" role="group" aria-label="按战力排名筛选成员">
              {MEMBER_RANK_LIMITS.map(({ value, label }) => (
                <button key={label} type="button" className={memberRankLimit === value ? 'tab active' : 'tab'}
                  aria-pressed={memberRankLimit === value} onClick={() => setMemberRankLimit(value)}>
                  {label}
                </button>
              ))}
            </div>
          )}
          {comparison && <span>对比中：{comparison.name}</span>}
        </div>
        <div className="chart-box">
          {mode === 'history' ? history : (
            <GuildDistributionChart primary={primary} comparison={comparison} mode={mode} memberRankLimit={memberRankLimit} />
          )}
        </div>
      </div>
    </section>
  )
}

type RankSeries = 'primary' | 'comparison'
type RankMode = 'power' | 'bonus'

interface PowerRankRow {
  rank: number
  primary?: GuildDistributionPoint
  comparison?: GuildDistributionPoint
}

const RANK_COLORS = {
  primary: { power: PRIMARY_COLOR, damageBuff: '#178b73', damageReduction: '#66caae' },
  comparison: { power: COMPARISON_COLOR, damageBuff: '#d78414', damageReduction: '#f2bb56' },
}

function RankTooltip({ active, payload, mode }: {
  active?: boolean
  payload?: Array<{ payload?: PowerRankRow }>
  mode: RankMode
}) {
  const row = payload?.[0]?.payload
  if (!active || !row) return null
  return (
    <div className="guild-distribution-tooltip">
      <strong>战力第 {row.rank} 名</strong>
      {[row.primary, row.comparison].map((point, index) => point && (
        <div key={index}>
          <strong style={{ color: index === 0 ? PRIMARY_COLOR : COMPARISON_COLOR }}>
            {point.guildName} · {point.name}
          </strong>
          <div>战力 {formatPower(point.powerRaw)} · LV {formatNumber(point.level)}
            {point.rate != null && point.rate !== '' ? ' · ' + rateLabel(point.rate) : ''}
          </div>
          {mode === 'bonus' && (
            <div>增伤 {formatDistributionPercent(point.damageBuff)} · 减伤 {formatDistributionPercent(point.damageReduction)}</div>
          )}
        </div>
      ))}
    </div>
  )
}

function RankedDistributionChart({ primary, comparison, mode }: {
  primary: GuildDistributionPoint[]
  comparison: GuildDistributionPoint[]
  mode: RankMode
}) {
  const [width, setWidth] = useState(0)
  const bonus = mode === 'bonus'
  // Use the original power ranks: a missing pair must not promote the next member.
  const atRank = (point?: GuildDistributionPoint) =>
    !bonus || (point && point.damageBuff > 0 && point.damageReduction > 0) ? point : undefined
  const rows: PowerRankRow[] = Array.from({ length: Math.max(primary.length, comparison.length) }, (_, index) => ({
    rank: index + 1,
    primary: atRank(primary[index]),
    comparison: atRank(comparison[index]),
  }))
  const series = (['primary', 'comparison'] as const).filter(key => rows.some(row => row[key]))
  const paired = series.length > 1
  const axisWidth = width < 520 ? 62 : 82
  const slot = (width - axisWidth - 16) / Math.max(rows.length, 1)
  const nameLength = Math.min(10, Math.floor((slot - 40) / 13))
  const showNames = !paired && nameLength >= 3
  const showValues = slot >= series.length * (bonus ? 114 : 78)
  const metrics = bonus ? (['damageBuff', 'damageReduction'] as const) : (['power'] as const)
  const bars = series.flatMap((key: RankSeries) => {
    const guild = key === 'primary' ? primary[0].guildName : comparison[0].guildName
    return metrics.map(metric => ({
      key: key + '.' + (metric === 'power' ? 'y' : metric),
      labelKey: key + '.' + (metric === 'power' ? 'powerRaw' : metric),
      name: metric === 'power' ? guild : (paired ? guild + ' · ' : '') + (metric === 'damageBuff' ? '增伤' : '减伤'),
      color: RANK_COLORS[key][metric],
    }))
  })
  function rankLabel(rank: number) {
    const row = rows[rank - 1]
    const name = row?.primary?.name ?? row?.comparison?.name
    if (!name || !showNames) return String(rank)
    const chars = Array.from(name)
    const display = chars.length > nameLength ? chars.slice(0, nameLength - 1).join('') + '…' : name
    return '#' + rank + ' ' + display
  }
  const label = (value: unknown) => value == null ? ''
    : bonus ? formatDistributionPercent(String(value)) : formatPower(String(value))
  return (
    <>
      <div className="guild-distribution-chart"
        aria-label={bonus ? '成员增减伤排名柱状图' : '成员战力排名柱状图'}
        style={bonus && paired ? { height: 'calc(100% - 3.9rem)' } : undefined}>
        {!bars.length ? <div className="empty">{bonus ? '暂无完整增减伤数据' : '暂无成员战力数据'}</div> : (
          <ResponsiveContainer width="100%" height="100%" onResize={nextWidth => setWidth(nextWidth)}>
            <BarChart data={rows} margin={{ top: showValues ? 25 : 12, right: 10, bottom: 2, left: 0 }}
              barCategoryGap={bars.length > 1 ? '10%' : '16%'}
              barGap={slot < bars.length * 8 ? 0 : slot >= 150 && bars.length === 2 ? 8 : 2}>
              <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 4" />
              <XAxis dataKey="rank" tickFormatter={rankLabel} interval={slot >= 25 ? 0 : 'preserveStartEnd'}
                tickLine={false} axisLine={{ stroke: 'var(--border)' }} tickMargin={8}
                stroke="var(--fg-secondary)" fontSize={12} />
              <YAxis domain={[0, 'auto']} tickCount={5} width={axisWidth}
                tickFormatter={bonus ? formatDistributionPercent : numericPowerLabel}
                tickLine={false} axisLine={false} stroke="var(--fg-tertiary)" fontSize={width < 520 ? 10 : 12} />
              <Tooltip cursor={{ fill: 'var(--border)', fillOpacity: 0.35 }} content={<RankTooltip mode={mode} />} />
              {bars.map(bar => (
                <Bar key={bar.key} dataKey={bar.key} name={bar.name} fill={bar.color}
                  radius={[4, 4, 0, 0]} maxBarSize={bars.length > 1 ? 52 : 68} isAnimationActive={false}>
                  {showValues && (
                    <LabelList dataKey={bar.labelKey} position="top" offset={6}
                      fill="var(--fg)" fontSize={12} fontWeight={500} formatter={label} />
                  )}
                </Bar>
              ))}
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
      {bars.length > 0 && (
        <div className="guild-distribution-legend" aria-label="图表图例"
          style={bonus && paired ? { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, max-content))', gap: '0.2rem 1rem' } : undefined}>
          {bars.map(bar => (
            <span key={bar.key} title={bar.name} style={{ minWidth: 0 }}>
              <i style={{ background: bar.color, flexShrink: 0 }} />
              <span style={{ display: 'block', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', minWidth: 0 }}>{bar.name}</span>
            </span>
          ))}
        </div>
      )}
    </>
  )
}

function GuildDistributionChart({ primary, comparison, memberRankLimit, mode }: {
  primary: GuildChartSeries
  comparison: GuildChartSeries | null
  memberRankLimit: number | null
  mode: 'power' | 'bonus'
}) {
  const primaryDistribution = useMemo(
    () => buildGuildDistributionSeries(primary.name, primary.members, memberRankLimit),
    [memberRankLimit, primary.members, primary.name],
  )
  const comparisonDistribution = useMemo(
    () => comparison
      ? buildGuildDistributionSeries(comparison.name, comparison.members, memberRankLimit)
      : null,
    [comparison, memberRankLimit],
  )
  const primaryPower = primaryDistribution.power
  const comparisonPower = comparisonDistribution?.power ?? []
  const primaryBonus = primaryDistribution.bonus
  const comparisonBonus = comparisonDistribution?.bonus ?? []

  if (memberRankLimit != null) {
    return <RankedDistributionChart primary={primaryPower} comparison={comparisonPower} mode={mode} />
  }

  return (
    <>
      {mode === 'power' ? (
        <div className="guild-distribution-chart" aria-label="成员战力分布散点图">
          {primaryPower.length || comparisonPower.length ? (
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 14, right: 18, bottom: 8, left: 16 }} accessibilityLayer={false}>
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 4" />
                <XAxis
                  type="number"
                  dataKey="x"
                  name="排名"
                  domain={[1, 'dataMax']}
                  allowDecimals={false}
                  tickCount={5}
                  stroke="var(--fg-tertiary)"
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                />
                <YAxis
                  type="number"
                  dataKey="y"
                  name="战力"
                  domain={['auto', 'auto']}
                  tickCount={5}
                  width={86}
                  stroke="var(--fg-tertiary)"
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                  tickFormatter={numericPowerLabel}
                />
                <Tooltip cursor={{ stroke: 'var(--fg-tertiary)', strokeDasharray: '3 3' }} content={<DistributionTooltip mode="power" />} />
                <Scatter
                  name={primary.name}
                  data={primaryPower}
                  fill={PRIMARY_COLOR}
                  stroke={PRIMARY_BORDER}
                  strokeWidth={0.9}
                  shape={CompactScatterPoint}
                  activeShape={CompactScatterPoint}
                />
                {comparisonPower.length ? (
                  <Scatter
                    name={comparison?.name}
                    data={comparisonPower}
                    fill={COMPARISON_COLOR}
                    stroke={COMPARISON_BORDER}
                    strokeWidth={0.9}
                    shape={CompactScatterPoint}
                    activeShape={CompactScatterPoint}
                  />
                ) : null}
              </ScatterChart>
            </ResponsiveContainer>
          ) : <div className="empty">暂无成员战力数据</div>}
        </div>
      ) : (
        <div className="guild-distribution-chart" aria-label="成员增减伤分布散点图">
          {primaryBonus.length || comparisonBonus.length ? (
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 14, right: 18, bottom: 8, left: 16 }} accessibilityLayer={false}>
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 4" />
                <XAxis
                  type="number"
                  dataKey="x"
                  name="增伤"
                  domain={[
                    (dataMin: number) => Math.max(0, Math.floor(dataMin * 0.92)),
                    (dataMax: number) => Math.ceil(dataMax * 1.04),
                  ]}
                  allowDataOverflow
                  tickCount={5}
                  stroke="var(--fg-tertiary)"
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                  tickFormatter={formatDistributionPercent}
                />
                <YAxis
                  type="number"
                  dataKey="y"
                  name="减伤"
                  domain={[
                    (dataMin: number) => Math.max(0, Math.floor(dataMin * 0.92)),
                    (dataMax: number) => Math.ceil(dataMax * 1.04),
                  ]}
                  allowDataOverflow
                  tickCount={5}
                  width={76}
                  stroke="var(--fg-tertiary)"
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                  tickFormatter={formatDistributionPercent}
                />
                <Tooltip cursor={{ stroke: 'var(--fg-tertiary)', strokeDasharray: '3 3' }} content={<DistributionTooltip mode="bonus" />} />
                <Scatter
                  name={primary.name}
                  data={primaryBonus}
                  fill={PRIMARY_COLOR}
                  stroke={PRIMARY_BORDER}
                  strokeWidth={0.9}
                  shape={CompactScatterPoint}
                  activeShape={CompactScatterPoint}
                />
                {comparisonBonus.length ? (
                  <Scatter
                    name={comparison?.name}
                    data={comparisonBonus}
                    fill={COMPARISON_COLOR}
                    stroke={COMPARISON_BORDER}
                    strokeWidth={0.9}
                    shape={CompactScatterPoint}
                    activeShape={CompactScatterPoint}
                  />
                ) : null}
              </ScatterChart>
            </ResponsiveContainer>
          ) : <div className="empty">暂无完整增减伤数据</div>}
        </div>
      )}
      <SeriesLegend primary={primary} comparison={comparison} />
    </>
  )
}
