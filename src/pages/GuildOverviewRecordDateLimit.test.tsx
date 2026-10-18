import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GuildOverviewRecordActivity, GuildOverviewRecordInput } from '../localData/guildOverview'
import { GuildOverviewRecordFormFields } from './GuildOverviewRecordsPanel'

vi.mock('./GuildOverviewRecordDatePicker', () => ({
  GuildOverviewRecordDatePicker: ({ label, maxDate }: { label: string; maxDate?: string }) => (
    <span data-picker={label} data-max-date={maxDate ?? ''} />
  ),
}))

afterEach(() => vi.useRealTimers())

function renderFields(activity: GuildOverviewRecordActivity) {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-17T16:00:00Z')) // Beijing October 18, not UTC October 17.
  const input: GuildOverviewRecordInput = {
    activity, label: '', startDate: '', endDate: '',
    seasonName: activity === 'wanmeng' ? '' : null,
    seasonStartDate: activity === 'wanmeng' ? '' : null,
    seasonEndDate: activity === 'wanmeng' ? '' : null,
  }
  return renderToStaticMarkup(
    <GuildOverviewRecordFormFields activity={activity} formInput={input} operationBusy={false} onChangeField={() => undefined} />,
  )
}

describe('activity date limit wiring', () => {
  it.each(['weiyang', 'beiming', 'tianmo'] as const)('limits both %s activity date pickers to Beijing today plus seven days', activity => {
    const html = renderFields(activity)
    expect(html).toContain('data-picker="活动开始日期" data-max-date="2026-10-25"')
    expect(html).toContain('data-picker="活动结束日期" data-max-date="2026-10-25"')
  })

  it('limits Wanmeng round dates without limiting the full season calendar', () => {
    const html = renderFields('wanmeng')
    expect(html).toContain('data-picker="本轮开始日期" data-max-date="2026-10-25"')
    expect(html).toContain('data-picker="本轮结束日期" data-max-date="2026-10-25"')
    expect(html).toContain('data-picker="赛季开始日期" data-max-date=""')
    expect(html).toContain('data-picker="赛季结束日期" data-max-date=""')
  })
})
