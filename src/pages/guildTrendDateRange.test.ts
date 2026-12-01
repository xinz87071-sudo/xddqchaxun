import { describe, expect, it } from 'vitest'
import {
  getTrendEndDateOptions,
  getTrendStartDateOptions,
  resolveTrendDateRange,
} from './guildTrendDateRange'

describe('guild trend date range', () => {
  const availableDates = ['2026-08-01', '2026-08-15', '2026-08-28']

  it('leaves missing, incomplete or invalid URL dates for the server default', () => {
    expect(resolveTrendDateRange(null, null)).toBeNull()
    expect(resolveTrendDateRange('2026-08-01', null)).toBeNull()
    expect(resolveTrendDateRange('2026-02-30', '2026-03-15')).toBeNull()
    expect(resolveTrendDateRange('2026-08-15', '2026-08-01')).toBeNull()
  })

  it('keeps valid inclusive URL bounds independently of collection dates', () => {
    expect(resolveTrendDateRange('2026-08-02', '2026-08-15')).toEqual({
      startDate: '2026-08-02',
      endDate: '2026-08-15',
    })
    expect(resolveTrendDateRange('2026-08-01', '2026-08-01')).toEqual({
      startDate: '2026-08-01',
      endDate: '2026-08-01',
    })
  })

  it('offers only collected dates that keep the two endpoints distinct', () => {
    expect(getTrendStartDateOptions(availableDates, '2026-08-28')).toEqual(['2026-08-01', '2026-08-15'])
    expect(getTrendEndDateOptions(availableDates, '2026-08-01')).toEqual(['2026-08-15', '2026-08-28'])
  })
})
