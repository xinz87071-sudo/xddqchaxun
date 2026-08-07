import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { GuildPowerChartPoint } from '../pages/guildPowerChart'
import { formatGuildPowerAxis } from '../pages/guildPowerChart'
import { buildPowerAxisDomain } from './memberDetailData'
import { formatPower } from '../utils/format'

export function GuildPowerHistoryChart({ data }: { data: GuildPowerChartPoint[] }) {
  if (!data.length) return <div className="empty">暂无历史</div>

  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart
        data={data}
        margin={{ top: 12, right: 12, bottom: 0, left: 0 }}
        accessibilityLayer={false}
      >
        <defs>
          <linearGradient id="pwr" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#6c8cff" stopOpacity={0.45} />
            <stop offset="100%" stopColor="#6c8cff" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
        <XAxis dataKey="t" stroke="var(--fg-tertiary)" fontSize={11} minTickGap={24} />
        <YAxis
          stroke="var(--fg-tertiary)"
          fontSize={11}
          axisLine={false}
          tickLine={false}
          domain={buildPowerAxisDomain(data)}
          tickCount={5}
          allowDataOverflow
          tickFormatter={(value) => formatGuildPowerAxis(Number(value))}
          width={82}
        />
        <Tooltip
          contentStyle={{
            background: 'var(--bg-s2)',
            border: '1px solid var(--border)',
            borderRadius: 8,
          }}
          formatter={(value, _name, item) => {
            const raw = (item?.payload as { raw?: string })?.raw
            return [formatPower(raw ?? String(value)), '总战力']
          }}
        />
        <Area
          type="monotone"
          dataKey="power"
          stroke="#6c8cff"
          fill="url(#pwr)"
          strokeWidth={2}
        />
      </AreaChart>
    </ResponsiveContainer>
  )
}
