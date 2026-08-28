import { describe, expect, it } from 'vitest'
import {
  getTrendEndDateOptions,
  getTrendStartDateOptions,
  resolveTrendDateRange,
} from './guildTrendDateRange'

describe('guild trend date range', () => {
  const availableDates = ['2026-08-01', '2026-08-15', '2026-08-28']

  it('uses the server-provided current-month default when the URL has no valid pair', () => {
    expect(resolveTrendDateRange(availableDates, '', '', '2026-08-01', '2026-08-28')).toEqual({
      startDate: '2026-08-01',
      endDate: '2026-08-28',
    })
  })

  it('keeps a URL range only when both endpoints are collected dates', () => {
    expect(resolveTrendDateRange(availableDates, '2026-08-01', '2026-08-15', '2026-08-01', '2026-08-28')).toEqual({
      startDate: '2026-08-01',
      endDate: '2026-08-15',
    })
    expect(resolveTrendDateRange(availableDates, '2026-08-02', '2026-08-15', '2026-08-01', '2026-08-28')).toEqual({
      startDate: '2026-08-01',
      endDate: '2026-08-28',
    })
  })

  it('offers only collected dates that keep the two endpoints distinct', () => {
    expect(getTrendStartDateOptions(availableDates, '2026-08-28')).toEqual(['2026-08-01', '2026-08-15'])
    expect(getTrendEndDateOptions(availableDates, '2026-08-01')).toEqual(['2026-08-15', '2026-08-28'])
  })
})
