export type GuildOverviewRecordDateEndpoint = 'start' | 'end'

const DAY_MS = 24 * 60 * 60 * 1000
const MIN_YEAR = 1
const MAX_YEAR = 9999

function utcDate(year: number, monthIndex: number, day: number): Date {
  const date = new Date(0)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCFullYear(year, monthIndex, day)
  return date
}

function parseMonth(month: string): { year: number; monthIndex: number } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(month)
  if (!match) return null
  const year = Number(match[1])
  const monthIndex = Number(match[2]) - 1
  if (year < MIN_YEAR || year > MAX_YEAR || monthIndex < 0 || monthIndex > 11) return null
  return { year, monthIndex }
}

function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function formatGuildOverviewRecordMonth(month: string): string {
  const parsed = parseMonth(month)
  return parsed ? `${parsed.year}年${parsed.monthIndex + 1}月` : month
}

/** Monday-first month grid with the same fixed 42-cell shape as the trend calendar. */
export function listGuildOverviewRecordCalendarDays(month: string): string[] {
  const parsed = parseMonth(month)
  if (!parsed) return []
  const firstDay = utcDate(parsed.year, parsed.monthIndex, 1)
  const mondayOffset = (firstDay.getUTCDay() + 6) % 7
  const gridStart = firstDay.getTime() - mondayOffset * DAY_MS
  return Array.from({ length: 42 }, (_, index) => toIsoDate(new Date(gridStart + index * DAY_MS)))
}

export function shiftGuildOverviewRecordMonth(month: string, offset: number): string | null {
  const parsed = parseMonth(month)
  if (!parsed || !Number.isInteger(offset)) return null
  const absoluteMonth = parsed.year * 12 + parsed.monthIndex + offset
  const year = Math.floor(absoluteMonth / 12)
  const monthIndex = absoluteMonth % 12
  if (year < MIN_YEAR || year > MAX_YEAR) return null
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}`
}

export function isValidGuildOverviewRecordDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = utcDate(year, month - 1, day)
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/**
 * Dates are freely selectable unless an optional inclusive upper bound is supplied.
 * Range ordering remains inclusive and applies in addition to that upper bound.
 */
export function isSelectableGuildOverviewRecordDate(
  date: string,
  visibleMonth: string,
  otherDate: string,
  endpoint: GuildOverviewRecordDateEndpoint,
  maxDate?: string,
): boolean {
  if (!date.startsWith(`${visibleMonth}-`) || !isValidGuildOverviewRecordDate(date)) return false
  if (maxDate && isValidGuildOverviewRecordDate(maxDate) && date > maxDate) return false
  if (!otherDate || !isValidGuildOverviewRecordDate(otherDate)) return true
  return endpoint === 'start' ? date <= otherDate : date >= otherDate
}

export function getGuildOverviewRecordInitialMonth(value: string, today: string): string {
  if (isValidGuildOverviewRecordDate(value)) return value.slice(0, 7)
  return isValidGuildOverviewRecordDate(today) ? today.slice(0, 7) : '2026-01'
}
