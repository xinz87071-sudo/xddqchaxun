import { describe, expect, it } from 'vitest'
import {
  guildOverviewRecordMaxDate,
  isGuildOverviewRecordWithinFutureLimit,
} from './guildOverviewRecords.ts'

describe('guild overview activity record date limit', () => {
  it('uses Beijing calendar day boundaries rather than UTC midnight', () => {
    expect(guildOverviewRecordMaxDate(Date.parse('2026-02-28T15:59:59.999Z'))).toBe('2026-03-07')
    expect(guildOverviewRecordMaxDate(Date.parse('2026-02-28T16:00:00.000Z'))).toBe('2026-03-08')
  })

  it('accepts the inclusive seventh day and rejects the eighth day', () => {
    const now = Date.parse('2026-10-16T04:00:00.000Z') // Beijing 2026-10-16
    expect(guildOverviewRecordMaxDate(now)).toBe('2026-10-23')
    expect(isGuildOverviewRecordWithinFutureLimit({ startDate: '2026-10-16', endDate: '2026-10-23' }, now)).toBe(true)
    expect(isGuildOverviewRecordWithinFutureLimit({ startDate: '2026-10-16', endDate: '2026-10-24' }, now)).toBe(false)
  })

  it('rolls across month and year boundaries and includes leap day when applicable', () => {
    expect(guildOverviewRecordMaxDate(Date.parse('2026-01-24T16:00:00.000Z'))).toBe('2026-02-01')
    expect(guildOverviewRecordMaxDate(Date.parse('2026-12-28T16:00:00.000Z'))).toBe('2027-01-05')
    expect(guildOverviewRecordMaxDate(Date.parse('2024-02-21T16:00:00.000Z'))).toBe('2024-02-29')
    expect(guildOverviewRecordMaxDate(Date.parse('2025-02-21T16:00:00.000Z'))).toBe('2025-03-01')
  })

  it('allows historical activity dates and ignores a longer 万盟 season range', () => {
    const now = Date.parse('2026-10-16T04:00:00.000Z')
    expect(isGuildOverviewRecordWithinFutureLimit({ startDate: '2020-01-01', endDate: '2020-01-03' }, now)).toBe(true)
    expect(isGuildOverviewRecordWithinFutureLimit({
      startDate: '2026-10-16',
      endDate: '2026-10-23',
      seasonStartDate: '2026-10-01',
      seasonEndDate: '2030-12-31',
    }, now)).toBe(true)
    expect(isGuildOverviewRecordWithinFutureLimit({
      startDate: '2026-10-16',
      endDate: '2026-10-24',
      seasonStartDate: '2026-10-01',
      seasonEndDate: '2030-12-31',
    }, now)).toBe(false)
  })
})
