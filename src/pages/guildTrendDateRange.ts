export interface TrendDateRange {
  startDate: string
  endDate: string
}

function isUsableRange(availableDates: readonly string[], startDate: string, endDate: string) {
  return startDate < endDate && availableDates.includes(startDate) && availableDates.includes(endDate)
}

export function resolveTrendDateRange(
  availableDates: readonly string[],
  requestedStartDate: string,
  requestedEndDate: string,
  defaultStartDate: string,
  defaultEndDate: string,
): TrendDateRange {
  if (isUsableRange(availableDates, requestedStartDate, requestedEndDate)) {
    return { startDate: requestedStartDate, endDate: requestedEndDate }
  }
  if (isUsableRange(availableDates, defaultStartDate, defaultEndDate)) {
    return { startDate: defaultStartDate, endDate: defaultEndDate }
  }
  if (availableDates.length >= 2) {
    return { startDate: availableDates[0], endDate: availableDates.at(-1)! }
  }
  return { startDate: '', endDate: '' }
}

export function getTrendStartDateOptions(availableDates: readonly string[], endDate: string) {
  return availableDates.filter((date) => date < endDate)
}

export function getTrendEndDateOptions(availableDates: readonly string[], startDate: string) {
  return availableDates.filter((date) => date > startDate)
}
