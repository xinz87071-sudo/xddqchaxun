export interface TrendDateRange {
  startDate: string
  endDate: string
}

function isIsoDay(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0100-01-01') return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function resolveTrendDateRange(
  requestedStartDate: string | null,
  requestedEndDate: string | null,
): TrendDateRange | null {
  if (isIsoDay(requestedStartDate) && isIsoDay(requestedEndDate) && requestedStartDate <= requestedEndDate) {
    return { startDate: requestedStartDate, endDate: requestedEndDate }
  }
  return null
}

export function getTrendStartDateOptions(availableDates: readonly string[], endDate: string) {
  return availableDates.filter((date) => date < endDate)
}

export function getTrendEndDateOptions(availableDates: readonly string[], startDate: string) {
  return availableDates.filter((date) => date > startDate)
}
