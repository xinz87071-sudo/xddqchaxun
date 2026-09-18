import type { MemberHistoryRow } from '../api/types'
import { formatDate } from '../utils/format'

export const MEMBER_HISTORY_RANGES = [7, 15, 30, 45, 60, 90, 180, 365] as const

export interface MemberChartPoint {
  date: string
  label: string
  level: number
  power: number
  rawPower: string
  damageBuff: number | null
  damageReduction: number | null
  recordedAt: string
}

export interface MemberBonusMetricComparison {
  startValue: number | null
  endValue: number | null
  delta: number | null
  relativePercent: number | null
}

export interface MemberBonusComparison {
  start: MemberChartPoint
  end: MemberChartPoint
  damageBuff: MemberBonusMetricComparison
  damageReduction: MemberBonusMetricComparison
}

export interface MemberBonusSelection {
  startIndex: number | null
  endIndex: number | null
}

function parseMemberBonusPercent(value: MemberHistoryRow['damage_buff']): number | null {
  if (value == null) return null
  const text = String(value).replace(/,/g, '').trim()
  if (!text) return null
  const raw = Number(text)
  if (!Number.isFinite(raw) || raw < 0) return null
  return raw / 10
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

export function buildLevelAxisDomain(
  points: MemberChartPoint[],
  powerDomain: [number, number],
): [number, number] {
  const levels = points.map((point) => point.level).filter(Number.isFinite)
  if (!levels.length) return [0, 1]

  const minLevel = Math.min(...levels)
  const maxLevel = Math.max(...levels)
  const powerSpan = Math.max(Number.EPSILON, powerDomain[1] - powerDomain[0])
  const shortestBarRatio = Math.min(
    ...points.map((point) => Math.max(0, (point.power - powerDomain[0]) / powerSpan)),
  )

  // Keep the complete level series below the shortest bar top so dots render
  // inside the columns while the right-hand axis still reports real levels.
  const upperRatio = Math.min(0.68, Math.max(0.24, shortestBarRatio - 0.07))
  const lowerRatio = Math.max(0.08, upperRatio - 0.16)
  const levelRange = maxLevel - minLevel

  if (levelRange === 0) {
    const axisSpan = Math.max(4, Math.ceil(Math.abs(minLevel) * 0.002))
    const targetRatio = (lowerRatio + upperRatio) / 2
    const lower = minLevel - axisSpan * targetRatio
    return [Number(lower.toFixed(2)), Number((lower + axisSpan).toFixed(2))]
  }

  const axisSpan = levelRange / Math.max(0.08, upperRatio - lowerRatio)
  const lower = minLevel - axisSpan * lowerRatio
  return [Number(lower.toFixed(2)), Number((lower + axisSpan).toFixed(2))]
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
        rawPower: row.power,
        damageBuff: parseMemberBonusPercent(row.damage_buff),
        damageReduction: parseMemberBonusPercent(row.damage_reduction),
        recordedAt: row.recorded_at,
      }
    })
}

export function buildMemberBonusChartData(rows: MemberHistoryRow[]): MemberChartPoint[] {
  return buildMemberChartData(rows).filter(
    (point) => point.damageBuff !== null || point.damageReduction !== null,
  )
}

function buildBonusMetricComparison(startValue: number | null, endValue: number | null): MemberBonusMetricComparison {
  if (startValue == null || endValue == null || !Number.isFinite(startValue) || !Number.isFinite(endValue)) {
    return { startValue: startValue ?? null, endValue: endValue ?? null, delta: null, relativePercent: null }
  }

  const delta = endValue - startValue
  return {
    startValue,
    endValue,
    delta,
    relativePercent: startValue === 0 ? null : (delta / startValue) * 100,
  }
}

export function buildMemberBonusComparison(start: MemberChartPoint, end: MemberChartPoint): MemberBonusComparison {
  return {
    start,
    end,
    damageBuff: buildBonusMetricComparison(start.damageBuff, end.damageBuff),
    damageReduction: buildBonusMetricComparison(start.damageReduction, end.damageReduction),
  }
}

export function nextMemberBonusSelection(
  selection: MemberBonusSelection,
  index: number,
): MemberBonusSelection {
  if (!Number.isInteger(index) || index < 0) return selection
  if (selection.startIndex == null || selection.endIndex != null) {
    return { startIndex: index, endIndex: null }
  }
  if (index <= selection.startIndex) return selection
  return { startIndex: selection.startIndex, endIndex: index }
}
