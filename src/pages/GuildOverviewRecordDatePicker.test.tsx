import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { GuildOverviewRecordDatePicker, GuildOverviewRecordCalendarGrid } from './GuildOverviewRecordDatePicker'
import { GuildOverviewRecordsPanel } from './GuildOverviewRecordsPanel'

describe('manual record calendar and records panel rendering', () => {
  it('renders a 42-cell free-date calendar grid using the trend-calendar visual system', () => {
    const html = renderToStaticMarkup(
      <GuildOverviewRecordCalendarGrid
        month="2026-08"
        value="2026-08-01"
        otherDate="2026-08-01"
        endpoint="end"
        onChange={() => undefined}
      />,
    )
    expect((html.match(/class="guild-trend-calendar__day(?:\s|"|$)/g) || [])).toHaveLength(42)
    expect(html).toContain('aria-label="2026-08-01"')
    expect(html).toContain('2026-08-01（手动设置）')
    expect(html).toContain('class="guild-trend-calendar__day is-selected is-available"')
  })

  it('renders an inclusive max date as available and later dates disabled with a max-date title', () => {
    const html = renderToStaticMarkup(
      <GuildOverviewRecordCalendarGrid
        month="2026-10"
        value="2026-10-25"
        otherDate=""
        endpoint="start"
        maxDate="2026-10-25"
        onChange={() => undefined}
      />,
    )
    expect(html).toContain('aria-label="2026-10-25"')
    expect(html).toContain('title="2026-10-25（手动设置）"')
    expect(html).toContain('class="guild-trend-calendar__day is-selected is-available"')
    expect(html).toContain('aria-label="2026-10-26"')
    expect(html).toContain('title="最晚可选至 2026-10-25"')
    expect(html).toContain('disabled=""')
    expect(html).not.toContain('title="日期必须在另一端日期之前或同日之后"')
  })

  it('renders a calendar trigger instead of a native date input', () => {
    const html = renderToStaticMarkup(
      <GuildOverviewRecordDatePicker
        label="活动开始日期"
        value=""
        otherDate=""
        endpoint="start"
        onChange={() => undefined}
      />,
    )
    expect(html).toContain('class="guild-trend-calendar__trigger"')
    expect(html).toContain('选择活动开始日期')
    expect(html).not.toContain('type="date"')
  })

  it('shows the compact date toolbar and record-only activity messaging without a heading', () => {
    const html = renderToStaticMarkup(
      <GuildOverviewRecordsPanel
        regionId={4}
        unionId="3111222333"
        activity="tianmo"
        queryBusy={false}
        latestSnapshot={null}
        reloadToken={0}
        onSelectionChange={() => undefined}
        onAccessRevoked={() => undefined}
      />,
    )
    expect(html).toContain('aria-label="天魔记录"')
    expect(html).toContain('class="guild-overview-records__toolbar"')
    expect(html).toContain('role="group" aria-label="选择活动记录"')
    expect(html).toContain('<summary aria-label="管理活动记录">管理</summary>')
    expect(html).not.toContain('<h2>')
    expect(html).not.toContain('guild-overview-panel')
    expect(html).not.toContain('guild-overview-records__list')
    expect(html).not.toContain('guild-overview-record-row')
    expect(html).not.toContain('条记录')
    expect(html).not.toContain('活动档案与人工日历')
    expect(html).toContain('新建记录')
    expect(html).toContain('仅开放记录日期')
    expect(html).not.toContain('type="date"')
  })
})
