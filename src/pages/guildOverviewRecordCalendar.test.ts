import { describe, expect, it } from 'vitest'
import {
  formatGuildOverviewRecordMonth,
  getGuildOverviewRecordInitialMonth,
  isSelectableGuildOverviewRecordDate,
  isValidGuildOverviewRecordDate,
  listGuildOverviewRecordCalendarDays,
  shiftGuildOverviewRecordMonth,
} from './guildOverviewRecordCalendar'

describe('guild overview manual record calendar', () => {
  it('uses the same Monday-first 42 day grid for any calendar month', () => {
    const august = listGuildOverviewRecordCalendarDays('2026-08')
    expect(august).toHaveLength(42)
    expect(august[0]).toBe('2026-07-27')
    expect(august[5]).toBe('2026-08-01')
    expect(august[36]).toBe('2026-09-01')
    expect(formatGuildOverviewRecordMonth('2026-08')).toBe('2026年8月')
  })

  it('allows historical/future dates without collected data and allows inclusive same-day endpoints', () => {
    expect(isValidGuildOverviewRecordDate('2012-02-29')).toBe(true)
    expect(isValidGuildOverviewRecordDate('2035-12-31')).toBe(true)
    expect(isValidGuildOverviewRecordDate('2026-02-29')).toBe(false)
    expect(isSelectableGuildOverviewRecordDate('2026-10-18', '2026-10', '2026-10-18', 'start')).toBe(true)
    expect(isSelectableGuildOverviewRecordDate('2026-10-18', '2026-10', '2026-10-18', 'end')).toBe(true)
    expect(isSelectableGuildOverviewRecordDate('2026-10-17', '2026-10', '2026-10-18', 'end')).toBe(false)
    expect(isSelectableGuildOverviewRecordDate('2026-10-19', '2026-10', '2026-10-18', 'start')).toBe(false)
  })

  it('applies an optional inclusive maximum date without changing unbounded or range behavior', () => {
    expect(isSelectableGuildOverviewRecordDate('2026-10-25', '2026-10', '', 'start', '2026-10-25')).toBe(true)
    expect(isSelectableGuildOverviewRecordDate('2026-10-26', '2026-10', '', 'start', '2026-10-25')).toBe(false)
    expect(isSelectableGuildOverviewRecordDate('2035-12-31', '2035-12', '', 'end')).toBe(true)

    expect(isSelectableGuildOverviewRecordDate('2026-10-25', '2026-10', '2026-10-24', 'start', '2026-10-25')).toBe(false)
    expect(isSelectableGuildOverviewRecordDate('2026-10-23', '2026-10', '2026-10-24', 'end', '2026-10-25')).toBe(false)
    expect(isSelectableGuildOverviewRecordDate('2026-10-24', '2026-10', '2026-10-24', 'start', '2026-10-25')).toBe(true)
  })

  it('navigates freely across months, including old and future calendar months', () => {
    expect(shiftGuildOverviewRecordMonth('2026-01', -1)).toBe('2025-12')
    expect(shiftGuildOverviewRecordMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftGuildOverviewRecordMonth('0001-01', -1)).toBeNull()
    expect(shiftGuildOverviewRecordMonth('9999-12', 1)).toBeNull()
    expect(getGuildOverviewRecordInitialMonth('', '2026-10-18')).toBe('2026-10')
    expect(getGuildOverviewRecordInitialMonth('2035-12-31', '2026-10-18')).toBe('2035-12')
  })
})
