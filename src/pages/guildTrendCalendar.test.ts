import { describe, expect, it } from 'vitest'
import {
  getTrendCalendarMonths,
  isSelectableTrendDate,
  listTrendCalendarDays,
} from './guildTrendCalendar'

describe('guild trend calendar', () => {
  const availableDates = ['2026-07-31', '2026-08-01', '2026-08-02', '2026-09-01']

  it('renders a complete Monday-first month grid around the selected month', () => {
    const days = listTrendCalendarDays('2026-08')

    expect(days).toHaveLength(42)
    expect(days[0]).toBe('2026-07-27')
    expect(days[6]).toBe('2026-08-02')
    expect(days.at(-1)).toBe('2026-09-06')
  })

  it('only treats recorded dates on the correct side of the other endpoint as selectable', () => {
    expect(isSelectableTrendDate('2026-08-01', availableDates, '2026-08-02', 'start')).toBe(true)
    expect(isSelectableTrendDate('2026-08-02', availableDates, '2026-08-02', 'start')).toBe(false)
    expect(isSelectableTrendDate('2026-08-03', availableDates, '2026-08-02', 'start')).toBe(false)
    expect(isSelectableTrendDate('2026-08-02', availableDates, '2026-08-01', 'end')).toBe(true)
    expect(isSelectableTrendDate('2026-08-01', availableDates, '2026-08-01', 'end')).toBe(false)
  })

  it('limits calendar navigation to months that contain selectable recorded dates', () => {
    expect(getTrendCalendarMonths(availableDates, '2026-08-02', 'start')).toEqual(['2026-07', '2026-08'])
    expect(getTrendCalendarMonths(availableDates, '2026-08-01', 'end')).toEqual(['2026-08', '2026-09'])
  })
})
