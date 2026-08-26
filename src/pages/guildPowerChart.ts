import type { PowerHistoryRow } from '../api/types'
import { formatDate } from '../utils/format'

const POWER_PER_TRILLION = 1_000_000_000_000

export interface GuildPowerChartPoint {
  t: string
  power: number
  raw: string
  members: number
}

export interface GuildPowerComparisonChartPoint {
  t: string
  primaryPower: number | null
  primaryRaw: string | null
  primaryMembers: number | null
  comparisonPower: number | null
  comparisonRaw: string | null
  comparisonMembers: number | null
}

export function buildGuildPowerChartData(history: PowerHistoryRow[]): GuildPowerChartPoint[] {
  const latestByDate = new Map<string, PowerHistoryRow>()
  for (const row of history) {
    const date = formatDate(row.recorded_at)
    const previous = latestByDate.get(date)
    if (!previous || previous.recorded_at.localeCompare(row.recorded_at) < 0) {
      latestByDate.set(date, row)
    }
  }

  return [...latestByDate.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([, row]) => ({
      t: formatDate(row.recorded_at),
      power: Number(row.total_power) / POWER_PER_TRILLION,
      raw: row.total_power,
      members: row.member_count,
    }))
    .filter((point) => Number.isFinite(point.power))
}

export function mergeGuildPowerChartData(
  primary: GuildPowerChartPoint[],
  comparison: GuildPowerChartPoint[],
): GuildPowerComparisonChartPoint[] {
  const byDate = new Map<string, GuildPowerComparisonChartPoint>()

  for (const point of primary) {
    const merged = byDate.get(point.t) ?? {
      t: point.t,
      primaryPower: null,
      primaryRaw: null,
      primaryMembers: null,
      comparisonPower: null,
      comparisonRaw: null,
      comparisonMembers: null,
    }
    merged.primaryPower = point.power
    merged.primaryRaw = point.raw
    merged.primaryMembers = point.members
    byDate.set(point.t, merged)
  }

  for (const point of comparison) {
    const merged = byDate.get(point.t) ?? {
      t: point.t,
      primaryPower: null,
      primaryRaw: null,
      primaryMembers: null,
      comparisonPower: null,
      comparisonRaw: null,
      comparisonMembers: null,
    }
    merged.comparisonPower = point.power
    merged.comparisonRaw = point.raw
    merged.comparisonMembers = point.members
    byDate.set(point.t, merged)
  }

  return [...byDate.values()].sort((left, right) => left.t.localeCompare(right.t))
}

export function formatGuildPowerAxis(value: number): string {
  return `${Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}万亿`
}
