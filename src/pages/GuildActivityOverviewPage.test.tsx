import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { GuildOverviewActivity, GuildOverviewActivitySnapshot, GuildOverviewJob, GuildOverviewRecord } from '../localData/guildOverview'
import { GuildOverviewAccountDialog, GuildOverviewAccountForm, GuildOverviewActivities, GuildOverviewHeading, GuildOverviewLoadFailure, GuildOverviewSnapshotTables } from './GuildActivityOverviewPage'

describe('GuildOverviewHeading', () => {
  it('shows the server-provided guild name instead of identifiers', () => {
    const html = renderToStaticMarkup(<GuildOverviewHeading guildName="测试妖盟" />)
    expect(html).toContain('妖盟：测试妖盟')
    expect(html).not.toContain('跨服')
    expect(html).not.toContain('unionId')
  })
})

describe('GuildOverviewLoadFailure', () => {
  it('renders a blocking access error without exposing a cached account or snapshot', () => {
    const html = renderToStaticMarkup(<GuildOverviewLoadFailure message="当前账号无权访问该妖盟概览。" />)
    expect(html).toContain('role="alert"')
    expect(html).toContain('当前账号无权访问该妖盟概览。')
    expect(html).not.toContain('快照')
    expect(html).not.toContain('账号备注')
  })
})

describe('GuildOverviewAccountDialog', () => {
  it('renders an accessible dialog shell with a named heading and close control', () => {
    const html = renderToStaticMarkup(
      <GuildOverviewAccountDialog title="共用账号池配置" onClose={() => undefined}>
        <p>评级与采集共用的账号池</p>
      </GuildOverviewAccountDialog>,
    )

    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('aria-labelledby="guild-overview-account-dialog-title"')
    expect(html).toContain('<h2 id="guild-overview-account-dialog-title">共用账号池配置</h2>')
    expect(html).toContain('aria-label="关闭账号配置窗口"')
    expect(html).toContain('评级与采集共用的账号池')
  })

  it('disables the close control while a save is in progress', () => {
    const html = renderToStaticMarkup(
      <GuildOverviewAccountDialog title="共用账号池配置" closeDisabled onClose={() => undefined}>
        <p>保存中</p>
      </GuildOverviewAccountDialog>,
    )

    expect(html).toContain('aria-label="关闭账号配置窗口" disabled=""')
  })

  it('renders only username and password inputs, with credential and action controls disabled while saving', () => {
    const html = renderToStaticMarkup(
      <GuildOverviewAccountDialog title="共用账号池配置" closeDisabled onClose={() => undefined}>
        <p>只需填写游戏账号和密码。默认使用当前妖盟、当前跨服配置，共用评级与采集账号池；保存不会自动登录，查询时会核对本盟。</p>
        <GuildOverviewAccountForm
          username=""
          password=""
          accountIsKnown={false}
          accountConfigured
          accountSaving
          queryBusy={false}
          onUsernameChange={() => undefined}
          onPasswordChange={() => undefined}
          onSubmit={() => undefined}
          onRemove={() => undefined}
        />
      </GuildOverviewAccountDialog>,
    )

    expect((html.match(/<input\b/g) || []).length).toBe(2)
    expect(html).toContain('<span>37 渠道游戏账号</span>')
    expect(html).toContain('<span>游戏密码</span>')
    expect(html).toContain('type="password"')
    expect(html).toContain('保存中…')
    expect(html).toContain('解除本盟关联')
    expect((html.match(/<input\b[^>]* disabled=""/g) || []).length).toBe(2)
    expect((html.match(/<button\b[^>]* disabled=""/g) || []).length).toBe(3)
    expect(html).toContain('只需填写游戏账号和密码。默认使用当前妖盟、当前跨服配置，共用评级与采集账号池；保存不会自动登录，查询时会核对本盟。')
    expect(html).not.toContain('完整游戏服编号')
    expect(html).not.toContain('账号备注')
  })
})

describe('GuildOverviewSnapshotTables', () => {
  it('renders every schema-provided table and supports generic searchable columns', () => {
    const snapshot: GuildOverviewActivitySnapshot = {
      activity: 'rotating-event-A',
      regionId: 4,
      unionId: '3111222333',
      queriedAt: '2026-10-16T03:00:00Z',
      roundId: null,
      roundLabel: '',
      tables: [
        { id: 'self', title: '本盟', columns: ['排名', '成员'], rows: [[1, '玩家甲']] },
        { id: 'enemy', title: '对手', columns: ['排名', '成员'], rows: [[2, '玩家乙']] },
        { id: 'summary', title: '战况汇总', columns: ['指标', '差值'], rows: [['总积分', null]] },
        { id: 'tasks', title: '累计任务', columns: ['任务 ID', '进度'], rows: [['task-1', 50]] },
      ],
      warnings: [],
    }

    const html = renderToStaticMarkup(
      <GuildOverviewSnapshotTables snapshot={snapshot} filters={{}} onFilterChange={() => undefined} />,
    )

    expect((html.match(/<section class="guild-overview-table-card"/g) || []).length).toBe(4)
    expect(html).toContain('本盟')
    expect(html).toContain('对手')
    expect(html).toContain('战况汇总')
    expect(html).toContain('累计任务')
    expect(html).toContain('玩家甲')
    expect(html).toContain('玩家乙')
    expect(html).toContain('type="search"')
    expect(html).toContain('—')
    expect(html).not.toContain('guild-overview-table-count')
    expect(html).not.toContain('1 / 1 行')
    expect(html).not.toContain('导出本表')
  })

  it('renders whole-table export controls only when an export callback is supplied', () => {
    const snapshot: GuildOverviewActivitySnapshot = {
      activity: 'wanmeng',
      regionId: 4,
      unionId: '3111222333',
      queriedAt: '2026-10-16T03:00:00Z',
      roundId: null,
      roundLabel: '',
      tables: [
        { id: 'enemy', title: '对手', columns: ['排名'], rows: [[1], [2]] },
      ],
      warnings: [],
    }

    const html = renderToStaticMarkup(
      <GuildOverviewSnapshotTables
        snapshot={snapshot}
        filters={{ 'wanmeng:enemy': 'no-match' }}
        onFilterChange={() => undefined}
        onExportTable={() => undefined}
        exportingId="table:enemy"
      />,
    )

    expect(html).toContain('导出本表')
    expect(html).toContain('导出对手整表（不受搜索筛选影响）')
    expect(html).toContain('导出本表全部数据，不受搜索筛选影响')
    expect(html).toContain('type="search"')
    expect(html).toContain('disabled=""')
    expect(html).toContain('未找到匹配结果')
    expect(html).not.toContain('guild-overview-table-count')
    expect(html).not.toContain('0 / 2 行')
  })

  it('renders an empty result without assuming a fixed activity table count', () => {
    const html = renderToStaticMarkup(
      <GuildOverviewSnapshotTables
        snapshot={{
          activity: 'future-event-id',
          regionId: 1,
          unionId: '123456',
          queriedAt: '2026-10-16T03:00:00Z',
          roundId: null,
          roundLabel: '',
          tables: [],
          warnings: [],
        }}
        filters={{}}
        onFilterChange={() => undefined}
      />,
    )
    expect(html).toContain('暂无活动数据')
  })

  it('shows an empty-data message for an unfiltered empty table and a search message only after filtering', () => {
    const snapshot: GuildOverviewActivitySnapshot = {
      activity: 'yushu-temple',
      regionId: 4,
      unionId: '3111222333',
      queriedAt: '2026-10-16T03:00:00Z',
      roundId: null,
      roundLabel: '',
      tables: [{ id: 'empty', title: '空表', columns: ['成员', '积分'], rows: [] }],
      warnings: [],
    }

    const noSearch = renderToStaticMarkup(
      <GuildOverviewSnapshotTables snapshot={snapshot} filters={{}} onFilterChange={() => undefined} />,
    )
    expect(noSearch).toContain('暂无数据')
    expect(noSearch).not.toContain('未找到匹配结果')

    const withSearch = renderToStaticMarkup(
      <GuildOverviewSnapshotTables
        snapshot={snapshot}
        filters={{ 'yushu-temple:empty': '玩家甲' }}
        onFilterChange={() => undefined}
      />,
    )
    expect(withSearch).toContain('未找到匹配结果')
    expect(withSearch).not.toContain('暂无数据')
  })
})

describe('GuildOverviewActivities', () => {
  it('keeps the snapshot badge, query and export/search controls without English or removed guidance', () => {
    const activity: GuildOverviewActivity = {
      id: 'yushu-temple',
      name: '玉树神坛',
      description: '玉树神坛发放记录、领取记录与发放领取对照',
    }
    const snapshot: GuildOverviewActivitySnapshot = {
      activity: activity.id,
      regionId: 4,
      unionId: '3111222333',
      queriedAt: '2026-10-16T03:00:00Z',
      roundId: null,
      roundLabel: '',
      tables: [
        { id: 'distribution', title: '发放记录', columns: ['排名', '成员'], rows: [[1, '玩家甲']] },
      ],
      warnings: ['部分成员没有发放记录'],
    }

    const html = renderToStaticMarkup(
      <GuildOverviewActivities
        activities={[activity]}
        activeActivity={activity}
        activeSnapshot={snapshot}
        activeJob={null}
        enabled
        accountIsKnown
        queryBusy={false}
        accountSaving={false}
        querySubmitting={false}
        queryError={null}
        exportError={null}
        filters={{}}
        exportingId={null}
        onActivitySelect={() => undefined}
        onQuery={() => undefined}
        onExportActivity={() => undefined}
        onFilterChange={() => undefined}
      />,
    )

    expect(html).toContain('快照：')
    expect(html).toContain('使用账号查询')
    expect(html).toContain('导出当前活动表格')
    expect(html).toContain('导出发放记录整表（不受搜索筛选影响）')
    expect(html).toContain('搜索发放记录表格')
    expect(html).toContain('部分成员没有发放记录')
    expect(html).not.toContain(activity.description)
    expect(html).not.toContain('当前显示上次查询快照，不代表实时状态')
    expect(html).not.toContain('查询时间：')
    expect(html).not.toContain('轮次未提供')
    expect(html).not.toContain('guild-overview-old-snapshot')
    expect(html).not.toContain('guild-overview-table-count')
    expect(html).not.toMatch(/GUILD ACTIVITY|ROTATION ACTIVITIES|Excel/)
    expect(html).not.toContain('切换活动只读取该活动已缓存的快照')
  })
})

describe('selected activity record display', () => {
  const activity: GuildOverviewActivity = { id: 'weiyang', name: '未央仙境', description: '' }
  const emptyRecord: GuildOverviewRecord = {
    id: 'record-empty', activity: 'weiyang', label: '第 2 期', startDate: '2026-10-18', endDate: '2026-10-18',
    seasonName: null, seasonStartDate: null, seasonEndDate: null, createdAt: '', updatedAt: '', queriedAt: null,
    legacy: false, snapshot: null,
  }

  it('keeps an explicitly selected empty archive empty and disables query/export until its date is current', () => {
    const html = renderToStaticMarkup(
      <GuildOverviewActivities
        activities={[activity]}
        activeActivity={activity}
        activeSnapshot={null}
        activeRecord={emptyRecord}
        canExportSnapshot={false}
        queryAllowed={false}
        queryDisabledMessage="今日不在档案日期范围内，不能查询。"
        activeJob={null}
        enabled
        accountIsKnown
        queryBusy={false}
        accountSaving={false}
        querySubmitting={false}
        queryError={null}
        exportError={null}
        filters={{}}
        exportingId={null}
        onActivitySelect={() => undefined}
        onQuery={() => undefined}
        onExportActivity={() => undefined}
        onFilterChange={() => undefined}
      />,
    )
    expect(html).not.toContain('当前档案：')
    expect(html).not.toContain('当前展示档案：')
    expect(html).toContain('暂无活动数据')
    expect(html).toContain('今日不在档案日期范围内，不能查询。')
    expect(html).not.toContain('导出本表')
    expect(html).toMatch(/使用账号查询<\/button>/)
    const queryButton = html.slice(html.indexOf('class="btn guild-overview-query-button"'), html.indexOf('</button>', html.indexOf('class="btn guild-overview-query-button"')))
    expect(queryButton).toContain('disabled=""')
  })

  it('does not attribute another archive query result to the selected empty archive', () => {
    const previousArchiveJob: GuildOverviewJob = {
      id: 'job-old', activity: 'weiyang', recordId: 'record-old', status: 'success',
      message: '', createdAt: '', updatedAt: '',
    }
    const html = renderToStaticMarkup(
      <GuildOverviewActivities
        activities={[activity]}
        activeActivity={activity}
        activeSnapshot={null}
        activeRecord={emptyRecord}
        activeJob={previousArchiveJob}
        enabled
        accountIsKnown
        queryBusy={false}
        accountSaving={false}
        querySubmitting={false}
        queryError={null}
        exportError={null}
        filters={{}}
        exportingId={null}
        onActivitySelect={() => undefined}
        onQuery={() => undefined}
        onExportActivity={() => undefined}
        onFilterChange={() => undefined}
      />,
    )

    expect(html).toContain('暂无活动数据')
    expect(html).not.toContain('最近一次查询已完成')
    expect(html).not.toContain('guild-overview-job-status')
  })

  it('shows a matching archive query and permits an unassigned legacy job only in latest mode', () => {
    const selectedArchiveJob: GuildOverviewJob = {
      id: 'job-current', activity: 'weiyang', recordId: emptyRecord.id, status: 'success',
      message: '', createdAt: '', updatedAt: '',
    }
    const matchingHtml = renderToStaticMarkup(
      <GuildOverviewActivities
        activities={[activity]} activeActivity={activity} activeSnapshot={null} activeRecord={emptyRecord}
        activeJob={selectedArchiveJob} enabled accountIsKnown queryBusy={false} accountSaving={false}
        querySubmitting={false} queryError={null} exportError={null} filters={{}} exportingId={null}
        onActivitySelect={() => undefined} onQuery={() => undefined} onExportActivity={() => undefined}
        onFilterChange={() => undefined}
      />,
    )
    expect(matchingHtml).toContain('最近一次查询已完成。')

    const legacyJob = { ...selectedArchiveJob, id: 'legacy-job', recordId: undefined }
    const legacyHtml = renderToStaticMarkup(
      <GuildOverviewActivities
        activities={[activity]} activeActivity={activity} activeSnapshot={null} activeRecord={null}
        activeJob={legacyJob} legacyLatestMode enabled accountIsKnown queryBusy={false} accountSaving={false}
        querySubmitting={false} queryError={null} exportError={null} filters={{}} exportingId={null}
        onActivitySelect={() => undefined} onQuery={() => undefined} onExportActivity={() => undefined}
        onFilterChange={() => undefined}
      />,
    )
    expect(legacyHtml).toContain('请选择活动记录')
    expect(legacyHtml).toContain('最近一次查询已完成。')
    const noLegacyModeHtml = renderToStaticMarkup(
      <GuildOverviewActivities
        activities={[activity]} activeActivity={activity} activeSnapshot={null} activeRecord={null}
        activeJob={legacyJob} enabled accountIsKnown queryBusy={false} accountSaving={false}
        querySubmitting={false} queryError={null} exportError={null} filters={{}} exportingId={null}
        onActivitySelect={() => undefined} onQuery={() => undefined} onExportActivity={() => undefined}
        onFilterChange={() => undefined}
      />,
    )
    expect(noLegacyModeHtml).not.toContain('最近一次查询已完成。')
  })
})
