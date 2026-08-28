export type TrendCalendarEndpoint = 'start' | 'end'

const DAY_MS = 24 * 60 * 60 * 1000

function parseMonth(month: string) {
  const match = /^(\d{4})-(\d{2})$/.exec(month)
  if (!match) return null
  const year = Number(match[1])
  const monthIndex = Number(match[2]) - 1
  if (monthIndex < 0 || monthIndex > 11) return null
  return { year, monthIndex }
}

function toIsoDate(date: Date) {
  return date.toISOString().slice(0, 10)
}

export function formatTrendCalendarMonth(month: string) {
  const parsed = parseMonth(month)
  return parsed ? `${parsed.year}年${parsed.monthIndex + 1}月` : month
}

export function listTrendCalendarDays(month: string) {
  const parsed = parseMonth(month)
  if (!parsed) return []
  const firstDay = new Date(Date.UTC(parsed.year, parsed.monthIndex, 1))
  const mondayOffset = (firstDay.getUTCDay() + 6) % 7
  const gridStart = firstDay.getTime() - mondayOffset * DAY_MS
  return Array.from({ length: 42 }, (_, index) => toIsoDate(new Date(gridStart + index * DAY_MS)))
}

export function isSelectableTrendDate(
  date: string,
  availableDates: readonly string[],
  otherDate: string,
  endpoint: TrendCalendarEndpoint,
) {
  if (!availableDates.includes(date)) return false
  return endpoint === 'start' ? date < otherDate : date > otherDate
}

export function getTrendCalendarMonths(
  availableDates: readonly string[],
  otherDate: string,
  endpoint: TrendCalendarEndpoint,
) {
  return [...new Set(
    availableDates
      .filter((date) => isSelectableTrendDate(date, availableDates, otherDate, endpoint))
      .map((date) => date.slice(0, 7)),
  )].sort()
}
