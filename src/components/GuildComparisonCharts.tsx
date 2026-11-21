import { GitCompareArrows } from 'lucide-react'
import { useMemo, useState } from 'react'
import {
  CartesianGrid,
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
  onAction: () => void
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

export function GuildComparisonCharts({
  primary,
  comparison,
  actionLabel,
  actionDisabled = false,
  status,
  error,
  onAction,
}: GuildComparisonChartsProps) {
  const [memberRankLimit, setMemberRankLimit] = useState<number | null>(null)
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

  return (
    <section className="section guild-section guild-distribution-section" aria-labelledby="guild-distribution-title">
      <div className="toolbar guild-section__header guild-distribution-header">
        <div className="guild-distribution-heading">
          <h2 id="guild-distribution-title">成员分布</h2>
          <div className="tabs guild-member-rank-filter" role="group" aria-label="按战力排名筛选成员">
            {MEMBER_RANK_LIMITS.map(({ value, label }) => (
              <button
                key={label}
                type="button"
                className={memberRankLimit === value ? 'tab active' : 'tab'}
                aria-pressed={memberRankLimit === value}
                onClick={() => setMemberRankLimit(value)}
              >
                {label}
              </button>
            ))}
          </div>
          {comparison ? <p>对比中：{comparison.name}</p> : null}
        </div>
        <div className="spacer" />
        <button
          type="button"
          className="btn btn-ghost btn-sm guild-compare-action"
          disabled={actionDisabled}
          onClick={onAction}
        >
          <GitCompareArrows size={16} aria-hidden="true" />
          {actionLabel}
        </button>
      </div>
      {status ? <p className="guild-compare-status" aria-live="polite">{status}</p> : null}
      {error ? <p className="guild-compare-status error" role="alert">{error}</p> : null}

      <article className="guild-distribution-card">
        <h3>成员战力分布</h3>
        <div className="guild-distribution-chart" aria-label="成员战力分布散点图">
          {primaryPower.length ? (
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
        <SeriesLegend primary={primary} comparison={comparison} />
      </article>

      <article className="guild-distribution-card">
        <h3>成员增减伤分布</h3>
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
        <SeriesLegend primary={primary} comparison={comparison} />
      </article>
    </section>
  )
}
