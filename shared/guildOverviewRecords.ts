/** Manual activity calendar. Dates are inclusive Beijing calendar dates, never inferred from recurrence. */
export const OVERVIEW_RECORD_ACTIVITIES = [
  { id: 'weiyang', name: '未央仙境', querySupported: true },
  { id: 'wanmeng', name: '万盟争锋', querySupported: true },
  { id: 'beiming', name: '北冥', querySupported: false },
  { id: 'tianmo', name: '天魔', querySupported: false },
] as const

export type OverviewRecordActivity = typeof OVERVIEW_RECORD_ACTIVITIES[number]['id']

export interface OverviewRecordInput {
  activity: OverviewRecordActivity
  /** Period label for short events; round label for 万盟. */
  label: string
  startDate: string
  endDate: string
  /** 万盟 uses season -> round; other activities leave these null. */
  seasonName: string | null
  seasonStartDate: string | null
  seasonEndDate: string | null
}

export interface OverviewRecordSummary extends Omit<OverviewRecordInput, 'startDate' | 'endDate'> {
  id: string
  startDate: string | null
  endDate: string | null
  createdAt: string
  updatedAt: string
  queriedAt: string | null
  /** Preserved old snapshot whose calendar has not been manually confirmed. */
  legacy: boolean
}

export interface OverviewRecord<TSnapshot> extends OverviewRecordSummary {
  snapshot: TSnapshot | null
}

export function beijingCalendarDate(millis = Date.now()): string {
  return new Date(millis + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/** Latest inclusive Beijing calendar date accepted for a newly saved activity record. */
export function guildOverviewRecordMaxDate(millis = Date.now()): string {
  const today = beijingCalendarDate(millis)
  const [year, month, day] = today.split('-').map(Number)
  const maxDate = new Date(0)
  maxDate.setUTCFullYear(year, month - 1, day + 7)
  maxDate.setUTCHours(0, 0, 0, 0)
  return maxDate.toISOString().slice(0, 10)
}

/**
 * Check only the activity/round date range. Callers keep calendar-shape validation
 * separate and season-level 万盟 dates intentionally do not participate.
 */
export function isGuildOverviewRecordWithinFutureLimit(
  record: Pick<OverviewRecordInput, 'startDate' | 'endDate'>,
  millis = Date.now(),
): boolean {
  const maxDate = guildOverviewRecordMaxDate(millis)
  return record.startDate <= maxDate && record.endDate <= maxDate
}

export function isOverviewRecordCurrent(record: Pick<OverviewRecordSummary, 'legacy' | 'startDate' | 'endDate'>, date = beijingCalendarDate()): boolean {
  return !record.legacy && Boolean(record.startDate && record.endDate && record.startDate <= date && date <= record.endDate)
}
