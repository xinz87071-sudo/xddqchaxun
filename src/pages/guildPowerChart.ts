import type { PowerHistoryRow } from '../api/types'
import { formatDate } from '../utils/format'

const POWER_PER_TRILLION = 1_000_000_000_000

export interface GuildPowerChartPoint {
  t: string
  power: number
  raw: string
  members: number
}

export function buildGuildPowerChartData(history: PowerHistoryRow[]): GuildPowerChartPoint[] {
  return [...history]
    .sort((left, right) => left.recorded_at.localeCompare(right.recorded_at))
    .map((row) => ({
      t: formatDate(row.recorded_at),
      power: Number(row.total_power) / POWER_PER_TRILLION,
      raw: row.total_power,
      members: row.member_count,
    }))
    .filter((point) => Number.isFinite(point.power))
}

export function formatGuildPowerAxis(value: number): string {
  return `${Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}万亿`
}
