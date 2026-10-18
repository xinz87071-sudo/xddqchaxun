import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { GuildOverviewActivitySnapshot, GuildOverviewRecordInput, GuildOverviewRecordActivity, GuildOverviewRecordSummary } from '../localData/guildOverview'
import {
  GuildOverviewRecordChips,
  GuildOverviewRecordFormFields,
  GuildOverviewRecordsListStatus,
  GuildOverviewRecordsPanel,
} from './GuildOverviewRecordsPanel'

function renderPanel(activity: GuildOverviewRecordActivity, latestSnapshot: GuildOverviewActivitySnapshot | null = null) {
  return renderToStaticMarkup(
    <GuildOverviewRecordsPanel
      regionId={1}
      unionId="123456"
      activity={activity}
      queryBusy={false}
      latestSnapshot={latestSnapshot}
      reloadToken={0}
      onSelectionChange={() => undefined}
      onAccessRevoked={() => undefined}
    />,
  )
}

function renderRecordFormFields(activity: GuildOverviewRecordActivity, formInput: GuildOverviewRecordInput) {
  return renderToStaticMarkup(
    <GuildOverviewRecordFormFields
      activity={activity}
      formInput={formInput}
      operationBusy={false}
      onChangeField={() => undefined}
    />,
  )
}

function recordSummary(overrides: Partial<GuildOverviewRecordSummary> = {}): GuildOverviewRecordSummary {
  return {
    id: 'record-1',
    activity: 'wanmeng',
    label: '第 1 轮',
    startDate: '2026-10-18',
    endDate: '2026-10-20',
    seasonName: '秋季赛',
    seasonStartDate: '2026-10-01',
    seasonEndDate: '2026-10-31',
    createdAt: '2026-10-18T02:00:00.000Z',
    updatedAt: '2026-10-18T02:00:00.000Z',
    queriedAt: '2026-10-21T02:00:00.000Z',
    legacy: false,
    ...overrides,
  }
}

function renderRecordChips({
  records,
  selectedRecordId = null,
  detailLoading = false,
  disabled = false,
}: {
  records: GuildOverviewRecordSummary[]
  selectedRecordId?: string | null
  detailLoading?: boolean
  disabled?: boolean
}) {
  return renderToStaticMarkup(
    <GuildOverviewRecordChips
      records={records}
      selectedRecordId={selectedRecordId}
      detailLoading={detailLoading}
      disabled={disabled}
      onSelect={() => undefined}
    />,
  )
}

describe('GuildOverviewRecordsPanel', () => {
  it('renders a compact toolbar with a collapsed management entry instead of the old heading and list', () => {
    const html = renderPanel('wanmeng')

    expect(html).toContain('<section class="guild-overview-records" aria-label="万盟争锋记录">')
    expect(html).toContain('class="guild-overview-records__toolbar"')
    expect(html).toContain('class="guild-overview-records__chips" role="group" aria-label="选择活动记录"')
    expect(html).toContain('<details class="guild-overview-records__manage">')
    expect(html).toContain('<summary aria-label="管理活动记录">管理</summary>')
    expect(html).toContain('class="guild-overview-records__menu"')
    expect(html).not.toContain('guild-overview-panel')
    expect(html).not.toContain('<h2>')
    expect(html).not.toContain('条记录')
    expect(html).not.toContain('guild-overview-records__list')
    expect(html).not.toContain('guild-overview-record-row')
    expect(html).toContain('新建记录')
    expect(html).toContain('disabled=""') // No record is selected: edit is never directed at the first record.
    expect(html).not.toContain('查看档案')
    expect(html).not.toContain('编辑日期</button></div></article>')
    expect(html).not.toContain('万盟争锋档案')
  })

  it('shows only a formatted start-date chip while keeping record metadata out of its visible text', () => {
    const html = renderRecordChips({ records: [recordSummary()] })

    expect(html).toContain('role="group" aria-label="选择活动记录"')
    expect(html).toContain('<button type="button" class="guild-overview-record-chip" aria-pressed="false" aria-label="2026年10月18日，秋季赛 · 第 1 轮" title="2026年10月18日，秋季赛 · 第 1 轮">2026年10月18日</button>')
    const visibleLabels = [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/g)].map((match) => match[1])
    expect(visibleLabels).toEqual(['2026年10月18日'])
    expect(html).not.toContain('2026-10-20')
    expect(html).not.toContain('2026-10-21')
  })

  it('keeps different records with the same start date as separate id-keyed chips', () => {
    const first = recordSummary({ id: 'round-1', label: '第 1 轮' })
    const second = recordSummary({ id: 'round-2', label: '第 2 轮' })
    const html = renderRecordChips({ records: [first, second] })

    expect((html.match(/class="guild-overview-record-chip/g) || [])).toHaveLength(2)
    expect((html.match(/>2026年10月18日<\/button>/g) || [])).toHaveLength(2)
    expect(html).toContain('aria-label="2026年10月18日，秋季赛 · 第 1 轮"')
    expect(html).toContain('aria-label="2026年10月18日，秋季赛 · 第 2 轮"')
  })

  it('uses a truthful fallback when the start date is missing or malformed', () => {
    const html = renderRecordChips({ records: [
      recordSummary({ id: 'legacy-null', startDate: null }),
      recordSummary({ id: 'legacy-empty', startDate: '' }),
      recordSummary({ id: 'bad-date', startDate: 'not-a-date' }),
      recordSummary({ id: 'impossible-date', startDate: '2026-02-31' }),
    ] })

    expect((html.match(/>日期待设置<\/button>/g) || [])).toHaveLength(4)
    expect(html).not.toContain('活动开始日期')
  })

  it('marks the selected chip and disables only the selected chip while its detail is loading', () => {
    const html = renderRecordChips({
      records: [recordSummary({ id: 'selected' }), recordSummary({ id: 'other', startDate: '2026-10-19' })],
      selectedRecordId: 'selected',
      detailLoading: true,
    })

    expect(html).toContain('class="guild-overview-record-chip is-active" aria-pressed="true"')
    expect(html).toContain('aria-busy="true"')
    expect((html.match(/disabled=""/g) || [])).toHaveLength(1)
    expect(html).toContain('class="guild-overview-record-chip" aria-pressed="false"')
  })

  it('disables all date chips while a management operation is busy', () => {
    const html = renderRecordChips({ records: [recordSummary(), recordSummary({ id: 'other' })], disabled: true })
    expect((html.match(/disabled=""/g) || [])).toHaveLength(2)
  })

  it('keeps snapshot import inside the collapsed manager and omits the former explanation copy', () => {
    const latestSnapshot: GuildOverviewActivitySnapshot = {
      activity: 'wanmeng',
      regionId: 1,
      unionId: '123456',
      queriedAt: '2026-10-18T00:00:00.000Z',
      roundId: null,
      roundLabel: '第 1 轮',
      tables: [],
      warnings: [],
    }
    const html = renderPanel('wanmeng', latestSnapshot)

    expect(html).not.toContain('日期为人工设置的北京时间日历日期，含开始日和结束日；允许首尾同日。没有数据的日期也可选择。')
    expect(html).not.toContain('“保存现有快照”只拷贝这份已有结果，不会重新查询游戏；是否可保存以现有查询日期落在目标档案人工日期范围内为准。')
    expect(html).toContain('保存现有快照')
    expect(html).not.toContain('<details class="guild-overview-records__manage" open="">')
    expect(html).toContain('disabled="" title="只拷贝当前已有快照，不会发起游戏查询；查询日必须位于本档案日期范围内。"')
  })

  it('renders Wanmeng season fields before round name and round dates', () => {
    const formInput: GuildOverviewRecordInput = {
      activity: 'wanmeng',
      label: '',
      startDate: '',
      endDate: '',
      seasonName: '',
      seasonStartDate: '',
      seasonEndDate: '',
    }
    const html = renderRecordFormFields('wanmeng', formInput)
    const fieldLabels = [
      '<span>赛季名称</span>',
      '<span>赛季开始日期（北京时间）</span>',
      '<span>赛季结束日期（北京时间）</span>',
      '<span>轮次名称</span>',
      '<span>本轮开始日期（北京时间）</span>',
      '<span>本轮结束日期（北京时间）</span>',
    ]
    const positions = fieldLabels.map((label) => html.indexOf(label))

    expect(positions.every((position) => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((left, right) => left - right))
    expect(html).toContain('aria-label="本轮开始日期"')
    expect(html).toContain('aria-label="本轮结束日期"')
    expect(html).not.toContain('日期为人工设置的北京时间日历日期')
  })

  it('does not render season fields for Weiyang', () => {
    const formInput: GuildOverviewRecordInput = {
      activity: 'weiyang',
      label: '',
      startDate: '',
      endDate: '',
      seasonName: null,
      seasonStartDate: null,
      seasonEndDate: null,
    }
    const html = renderRecordFormFields('weiyang', formInput)

    expect(html).not.toContain('赛季名称')
    expect(html).not.toContain('赛季开始日期')
    expect(html).not.toContain('赛季结束日期')
    expect(html).toContain('期次名称')
    expect(html).toContain('活动开始日期（北京时间）')
    expect(html).toContain('活动结束日期（北京时间）')
  })

  it('uses a short empty label and does not show it after the list request fails', () => {
    const empty = renderToStaticMarkup(
      <GuildOverviewRecordsListStatus loading={false} hasRecords={false} loadFailed={false} />,
    )
    expect(empty).toContain('暂无活动记录')
    expect(empty).not.toContain('手工')
    expect(empty).not.toContain('未采集档案')

    const failed = renderToStaticMarkup(
      <GuildOverviewRecordsListStatus loading={false} hasRecords={false} loadFailed />,
    )
    expect(failed).toBe('')
  })
})
