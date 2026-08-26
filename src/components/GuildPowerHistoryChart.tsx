import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { TooltipPayloadEntry } from 'recharts'
import type {
  GuildPowerChartPoint,
  GuildPowerComparisonChartPoint,
} from '../pages/guildPowerChart'
import {
  formatGuildPowerAxis,
  mergeGuildPowerChartData,
} from '../pages/guildPowerChart'
import { buildPowerAxisDomain } from './memberDetailData'
import { formatPower } from '../utils/format'

export const PRIMARY_GUILD_POWER_COLOR = '#43b992'
export const COMPARISON_GUILD_POWER_COLOR = '#e1a11a'

export interface GuildPowerHistorySeries {
  name: string
  data: GuildPowerChartPoint[]
}

export interface GuildPowerHistoryChartProps {
  /** Existing single-series call shape. */
  data?: GuildPowerChartPoint[]
  /** The main guild series; when omitted, `data` is used for compatibility. */
  primary?: GuildPowerHistorySeries
  comparison?: GuildPowerHistorySeries | null
}

export type GuildPowerHistoryTooltipEntry = Pick<
  TooltipPayloadEntry,
  'dataKey' | 'name' | 'value' | 'color' | 'payload'
>

export interface GuildPowerHistoryTooltipProps {
  active?: boolean
  label?: string | number
  payload?: ReadonlyArray<GuildPowerHistoryTooltipEntry>
}

function getRawPower(entry: GuildPowerHistoryTooltipEntry): string | undefined {
  if (!entry.payload || typeof entry.payload !== 'object') return undefined
  const row = entry.payload as Record<string, unknown>
  const key = String(entry.dataKey ?? '')
  const rawKey = key === 'comparisonPower'
    ? 'comparisonRaw'
    : key === 'primaryPower'
      ? 'primaryRaw'
      : 'raw'
  const raw = row[rawKey]
  return typeof raw === 'string' || typeof raw === 'number' ? String(raw) : undefined
}

function formatTooltipPower(entry: GuildPowerHistoryTooltipEntry): string {
  const raw = getRawPower(entry)
  if (raw != null) return formatPower(raw)
  if (typeof entry.value === 'string' || typeof entry.value === 'number') {
    return formatPower(entry.value)
  }
  return '—'
}

export function GuildPowerHistoryTooltip({
  active,
  label,
  payload,
}: GuildPowerHistoryTooltipProps) {
  const entries = (payload ?? []).filter((entry) => entry.value != null)
  if (!active || !entries.length) return null

  return (
    <div className="guild-distribution-tooltip">
      {label != null ? <strong>{label}</strong> : null}
      {entries.map((entry, index) => {
        const name = entry.name == null ? '总战力' : String(entry.name)
        const key = `${name}-${String(entry.dataKey ?? 'power')}-${index}`
        return (
          <span key={key} style={entry.color ? { color: entry.color } : undefined}>
            {name}: {formatTooltipPower(entry)}
          </span>
        )
      })}
    </div>
  )
}

function resolveSeries({ data, primary, comparison }: GuildPowerHistoryChartProps) {
  return {
    primary: primary ?? (data ? { name: '总战力', data } : null),
    comparison: comparison ?? null,
  }
}

function toAxisPoints(
  primary: GuildPowerHistorySeries | null,
  comparison: GuildPowerHistorySeries | null,
): Array<{ power: number }> {
  return [
    ...(primary?.data ?? []),
    ...(comparison?.data ?? []),
  ]
}

function toChartData(
  primary: GuildPowerHistorySeries | null,
  comparison: GuildPowerHistorySeries | null,
): GuildPowerComparisonChartPoint[] {
  return mergeGuildPowerChartData(primary?.data ?? [], comparison?.data ?? [])
}

export function GuildPowerHistoryChart(props: GuildPowerHistoryChartProps) {
  const { primary, comparison } = resolveSeries(props)
  const primaryHasData = !!primary?.data.length
  const comparisonHasData = !!comparison?.data.length
  if (!primaryHasData && !comparisonHasData) return <div className="empty">暂无历史</div>

  const chartData = toChartData(primary, comparison)
  const axisData = toAxisPoints(primary, comparison)
  const primaryName = primary?.name ?? '总战力'

  return (
    <div className="guild-power-history-chart" style={{ height: '100%', minWidth: 0, width: '100%' }}>
      <div style={{ height: 'calc(100% - 2.9rem)', minWidth: 0, width: '100%' }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={chartData}
            margin={{ top: 12, right: 12, bottom: 0, left: 0 }}
            accessibilityLayer={false}
          >
            <defs>
              <linearGradient id="guild-power-primary-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={PRIMARY_GUILD_POWER_COLOR} stopOpacity={0.42} />
                <stop offset="100%" stopColor={PRIMARY_GUILD_POWER_COLOR} stopOpacity={0} />
              </linearGradient>
              <linearGradient id="guild-power-comparison-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={COMPARISON_GUILD_POWER_COLOR} stopOpacity={0.34} />
                <stop offset="100%" stopColor={COMPARISON_GUILD_POWER_COLOR} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
            <XAxis dataKey="t" stroke="var(--fg-tertiary)" fontSize={11} minTickGap={24} />
            <YAxis
              stroke="var(--fg-tertiary)"
              fontSize={11}
              axisLine={false}
              tickLine={false}
              domain={buildPowerAxisDomain(axisData)}
              tickCount={5}
              allowDataOverflow
              tickFormatter={(value) => formatGuildPowerAxis(Number(value))}
              width={82}
            />
            <Tooltip
              content={({ active, label, payload }) => (
                <GuildPowerHistoryTooltip active={active} label={label} payload={payload} />
              )}
              contentStyle={{
                background: 'var(--bg-s2)',
                border: '1px solid var(--border)',
                borderRadius: 8,
              }}
            />
            {primaryHasData ? (
              <Area
                type="monotone"
                dataKey="primaryPower"
                name={primaryName}
                stroke={PRIMARY_GUILD_POWER_COLOR}
                fill="url(#guild-power-primary-fill)"
                strokeWidth={2}
                connectNulls={false}
              />
            ) : null}
            {comparisonHasData ? (
              <Area
                type="monotone"
                dataKey="comparisonPower"
                name={comparison?.name ?? '对比妖盟'}
                stroke={COMPARISON_GUILD_POWER_COLOR}
                fill="url(#guild-power-comparison-fill)"
                strokeWidth={2}
                connectNulls={false}
              />
            ) : null}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="guild-distribution-legend" aria-label="图表图例">
        {primaryHasData ? (
          <span><i style={{ background: PRIMARY_GUILD_POWER_COLOR }} />{primaryName}</span>
        ) : null}
        {comparisonHasData ? (
          <span><i style={{ background: COMPARISON_GUILD_POWER_COLOR }} />{comparison?.name ?? '对比妖盟'}</span>
        ) : null}
      </div>
    </div>
  )
}
