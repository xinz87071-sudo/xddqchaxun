import type { MemberHistoryRow } from '../api/types'
import { formatDate } from '../utils/format'

export const MEMBER_HISTORY_RANGES = [7, 15, 30, 45, 60, 90, 180, 365] as const

export interface MemberChartPoint {
  date: string
  label: string
  level: number
  power: number
  levelMarker: number
  rawPower: string
  recordedAt: string
}

function nicePowerStep(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 0.01
  const exponent = 10 ** Math.floor(Math.log10(value))
  const fraction = value / exponent
  const niceFraction = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10
  return niceFraction * exponent
}

export function buildPowerAxisDomain(points: Array<{ power: number }>): [number, number] {
  const values = points.map((point) => point.power).filter(Number.isFinite)
  if (!values.length) return [0, 1]

  const min = Math.min(...values)
  const max = Math.max(...values)
  const minimumStep = max >= 100 ? 1 : max >= 10 ? 0.2 : max >= 1 ? 0.05 : 0.01
  const step = nicePowerStep(Math.max((max - min) / 3, minimumStep))
  const lower = Math.max(0, Math.floor(min / step) * step - step)
  const upper = Math.ceil(max / step) * step + step
  const precision = Math.max(0, Math.ceil(-Math.log10(step)) + 1)

  return [Number(lower.toFixed(precision)), Number(upper.toFixed(precision))]
}

export function positionLevelMarkers(
  points: MemberChartPoint[],
  domain: [number, number],
): MemberChartPoint[] {
  const markerOffset = Math.max(0, domain[1] - domain[0]) / 120
  return points.map((point) => ({
    ...point,
    levelMarker: point.power + markerOffset,
  }))
}

export function buildMemberChartData(rows: MemberHistoryRow[]): MemberChartPoint[] {
  const latestByDate = new Map<string, MemberHistoryRow>()
  for (const row of rows) {
    const date = formatDate(row.recorded_at)
    const previous = latestByDate.get(date)
    if (!previous || previous.recorded_at.localeCompare(row.recorded_at) < 0) {
      latestByDate.set(date, row)
    }
  }

  return [...latestByDate.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([date, row]) => {
      const power = Number(row.power) / 1_000_000_000_000
      return {
        date,
        label: date.slice(5),
        level: Number(row.role_level),
        power,
        levelMarker: power,
        rawPower: row.power,
        recordedAt: row.recorded_at,
      }
    })
}
