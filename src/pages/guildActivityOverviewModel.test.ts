import { describe, expect, it } from 'vitest'
import type {
  GuildOverviewActivitySnapshot,
  GuildOverviewRecord,
  GuildOverviewJobResponse,
  GuildOverviewJob,
  GuildOverviewState,
} from '../localData/guildOverview'
import {
  applyGuildOverviewAccessError,
  getGuildOverviewRecordQueryBlockedReason,
  getGuildOverviewDisplayedJob,
  getGuildOverviewSelectedRecord,
  getGuildOverviewSnapshot,
  getGuildOverviewVisibleActivities,
  guildOverviewTargetKey,
  guildOverviewRecordScopeKey,
  isGuildOverviewRecordQueryable,
  isValidGuildOverviewRecordInput,
  mergeGuildOverviewRecordDetail,
  mergeGuildOverviewJobResponse,
  mergeGuildOverviewRefresh,
  shouldClearGuildOverviewOnAccessError,
} from './guildActivityOverviewModel'

function snapshot(activity: string, regionId: number, unionId: string, queriedAt: string): GuildOverviewActivitySnapshot {
  return {
    activity,
    regionId,
    unionId,
    queriedAt,
    roundId: null,
    roundLabel: '',
    tables: [],
    warnings: [],
  }
}

function overview(): GuildOverviewState {
  return {
    ok: true,
    enabled: true,
    account: { configured: true, serverId: 12345 },
    activities: [
      { id: 'rotation-A', name: '活动 A', description: '' },
      { id: 'rotation-B', name: '活动 B', description: '' },
    ],
    snapshots: {
      'rotation-A': snapshot('rotation-A', 12, '987654', '2026-10-10T00:00:00Z'),
      'rotation-B': snapshot('rotation-B', 12, '987654', '2026-10-11T00:00:00Z'),
    },
    job: null,
  }
}

function record(overrides: Partial<GuildOverviewRecord> = {}): GuildOverviewRecord {
  return {
    id: 'record-1',
    activity: 'wanmeng',
    label: '第 1 轮',
    startDate: '2026-10-18',
    endDate: '2026-10-18',
    seasonName: '秋季赛',
    seasonStartDate: '2026-10-01',
    seasonEndDate: '2026-10-31',
    createdAt: '',
    updatedAt: '',
    queriedAt: null,
    legacy: false,
    snapshot: null,
    ...overrides,
  }
}

describe('guild activity overview state isolation', () => {
  it('exposes the four manually managed calendars without fabricating server activity data', () => {
    const activities = getGuildOverviewVisibleActivities([
      { id: 'weiyang', name: '未央仙境', description: 'server description' },
      { id: 'wanmeng', name: '万盟争锋', description: 'server description' },
    ])
    expect(activities.map((activity) => activity.id)).toEqual(['weiyang', 'wanmeng', 'beiming', 'tianmo'])
    expect(activities.find((activity) => activity.id === 'beiming')).toMatchObject({
      name: '北冥', description: expect.stringContaining('不支持游戏查询'),
    })
  })

  it('permits queries only for a non-legacy supported record whose Beijing date is inside its inclusive range', () => {
    const active = record()
    expect(isGuildOverviewRecordQueryable(active, '2026-10-18')).toBe(true)
    expect(isGuildOverviewRecordQueryable(active, '2026-10-17')).toBe(false)
    expect(getGuildOverviewRecordQueryBlockedReason(active, '2026-10-19')).toContain('不在档案日期范围内')
    expect(isGuildOverviewRecordQueryable(record({ activity: 'beiming' }), '2026-10-18')).toBe(false)
    expect(getGuildOverviewRecordQueryBlockedReason(record({ activity: 'beiming' }), '2026-10-18'))
      .toContain('仅开放日期记录')
    expect(isGuildOverviewRecordQueryable(record({ legacy: true }), '2026-10-18')).toBe(false)
    expect(getGuildOverviewRecordQueryBlockedReason(record({ legacy: true }), '2026-10-18'))
      .toContain('日期尚未确认')
  })

  it('validates manual activity and season ranges without assuming recurrence or a fixed duration', () => {
    const input = {
      activity: 'wanmeng' as const,
      label: '第 1 轮',
      startDate: '2026-10-18',
      endDate: '2026-10-18',
      seasonName: '秋季赛',
      seasonStartDate: '2026-10-01',
      seasonEndDate: '2026-10-31',
    }
    expect(isValidGuildOverviewRecordInput(input)).toBe(true)
    expect(isValidGuildOverviewRecordInput({ ...input, startDate: '2026-09-30' })).toBe(false)
    expect(isValidGuildOverviewRecordInput({ ...input, seasonEndDate: '2026-10-17' })).toBe(false)
    expect(isValidGuildOverviewRecordInput({ ...input, label: 'x'.repeat(81) })).toBe(false)
  })

  it('does not let a late detail response replace the user-selected record or cross activity scopes', () => {
    const selected = record({ id: 'record-selected' })
    const lateOther = record({ id: 'record-old' })
    expect(mergeGuildOverviewRecordDetail(selected, 'record-selected', lateOther)).toBe(selected)
    expect(mergeGuildOverviewRecordDetail(null, 'record-selected', selected)).toBe(selected)
    const target = { regionId: 12, unionId: '987654' }
    const wanmengScope = guildOverviewRecordScopeKey(target, 'wanmeng')
    const weiyangScope = guildOverviewRecordScopeKey(target, 'weiyang')
    expect(getGuildOverviewSelectedRecord(selected, selected.id, wanmengScope, wanmengScope)).toBe(selected)
    expect(getGuildOverviewSelectedRecord(selected, selected.id, wanmengScope, weiyangScope)).toBeNull()
  })

  it('shows query job status only for the selected archive, except legacy jobs in latest-snapshot mode', () => {
    const job: GuildOverviewJob = {
      id: 'job-1', activity: 'weiyang', recordId: 'record-old', status: 'success',
      message: '', createdAt: '', updatedAt: '',
    }
    expect(getGuildOverviewDisplayedJob(job, 'weiyang', 'record-current')).toBeNull()
    expect(getGuildOverviewDisplayedJob({ ...job, recordId: 'record-current' }, 'weiyang', 'record-current')?.id)
      .toBe('job-1')
    expect(getGuildOverviewDisplayedJob({ ...job, recordId: undefined }, 'weiyang', null, true)?.id)
      .toBe('job-1')
    expect(getGuildOverviewDisplayedJob({ ...job, recordId: undefined }, 'weiyang', null, false)).toBeNull()
    expect(getGuildOverviewDisplayedJob(job, 'wanmeng', 'record-old')).toBeNull()
  })

  it('drops a delayed full refresh when a newer job starts or the account changes', async () => {
    const target = { regionId: 12, unionId: '987654' }
    const oldState = overview()
    oldState.job = { id: 'job-old', activity: 'rotation-A', status: 'success', message: '', createdAt: '', updatedAt: '' }
    const oldPage = { targetKey: '12:987654', overview: oldState }
    expect(mergeGuildOverviewRefresh(oldPage, target, 'job-old', oldState)?.overview).toBe(oldState)
    let resolve!: (state: GuildOverviewState) => void
    const delayed = new Promise<GuildOverviewState>(done => { resolve = done })
    const nextState = { ...oldState, job: { ...oldState.job, id: 'job-new', activity: 'rotation-B', status: 'running' as const } }
    const current = { ...oldPage, overview: nextState }
    const completion = delayed.then(state => mergeGuildOverviewRefresh(current, target, 'job-old', state))
    resolve(oldState)
    expect(await completion).toBe(current)
    const replacedAccount = { ...oldPage, overview: { ...oldState, job: null } }
    expect(mergeGuildOverviewRefresh(replacedAccount, target, 'job-old', oldState)).toBe(replacedAccount)
    expect(mergeGuildOverviewRefresh(oldPage, { regionId: 13, unionId: '987654' }, 'job-old', oldState)).toBe(oldPage)
  })
  it('matches alias-requested guilds against the canonical target returned by the API', () => {
    const state = overview()
    state.target = { regionId: 88, unionId: '987654' }
    const current = { targetKey: '12:987654', overview: state }
    const aliasPoll: GuildOverviewJobResponse = {
      ok: true,
      job: {
        id: 'job-alias', activity: 'rotation-A', status: 'success', message: '',
        createdAt: '', updatedAt: '',
      },
      snapshot: snapshot('rotation-A', 88, '987654', '2026-10-12T00:00:00Z'),
    }

    const merged = mergeGuildOverviewJobResponse(current, { regionId: 12, unionId: '987654' }, aliasPoll)
    expect(merged?.targetKey).toBe('12:987654')
    expect(merged?.overview.snapshots['rotation-A']?.regionId).toBe(88)
  })

  it('clears cached overview state on revoked access but not transient service failures', () => {
    const pageData = { targetKey: '12:987654', overview: overview() }
    expect(shouldClearGuildOverviewOnAccessError(401)).toBe(true)
    expect(shouldClearGuildOverviewOnAccessError(403)).toBe(true)
    expect(shouldClearGuildOverviewOnAccessError(409, 'guild_disabled')).toBe(true)
    expect(shouldClearGuildOverviewOnAccessError(503, 'guild_overview_unavailable')).toBe(false)
    expect(shouldClearGuildOverviewOnAccessError(503, 'storage_failure')).toBe(false)
    expect(applyGuildOverviewAccessError(pageData, 403)).toBeNull()
    expect(applyGuildOverviewAccessError(pageData, 503, 'storage_failure')).toBe(pageData)
  })

  it('uses each activity cache independently when the user switches activities', () => {
    const state = overview()
    const first = getGuildOverviewSnapshot(state, 'rotation-A')
    const second = getGuildOverviewSnapshot(state, 'rotation-B')

    expect(first?.queriedAt).toBe('2026-10-10T00:00:00Z')
    expect(second?.queriedAt).toBe('2026-10-11T00:00:00Z')
    expect(first).not.toBe(second)
    expect(guildOverviewTargetKey({ regionId: 12, unionId: '987654' })).toBe('12:987654')
  })

  it('merges a poll snapshot only into the queried activity for the current target', () => {
    const state = overview()
    const current = { targetKey: '12:987654', overview: state }
    const priorOtherActivity = state.snapshots['rotation-B']
    const jobResponse: GuildOverviewJobResponse = {
      ok: true,
      job: {
        id: 'job-1',
        activity: 'rotation-A',
        status: 'success',
        message: 'done',
        createdAt: '2026-10-12T00:00:00Z',
        updatedAt: '2026-10-12T00:01:00Z',
      },
      snapshot: snapshot('rotation-A', 12, '987654', '2026-10-12T00:01:00Z'),
    }

    const merged = mergeGuildOverviewJobResponse(current, { regionId: 12, unionId: '987654' }, jobResponse)
    expect(merged?.overview.snapshots['rotation-A']?.queriedAt).toBe('2026-10-12T00:01:00Z')
    expect(merged?.overview.snapshots['rotation-B']).toBe(priorOtherActivity)
    expect(merged?.overview.job?.id).toBe('job-1')
  })

  it('drops late poll results for another guild and rejects mismatched activity snapshots', () => {
    const current = { targetKey: '12:987654', overview: overview() }
    const resultForAnotherGuild: GuildOverviewJobResponse = {
      ok: true,
      job: {
        id: 'job-other', activity: 'rotation-A', status: 'success', message: '',
        createdAt: '', updatedAt: '',
      },
      snapshot: snapshot('rotation-A', 13, '999999', '2026-10-12T00:00:00Z'),
    }
    const wrongActivity: GuildOverviewJobResponse = {
      ...resultForAnotherGuild,
      job: { ...resultForAnotherGuild.job, activity: 'rotation-A' },
      snapshot: snapshot('rotation-B', 12, '987654', '2026-10-12T00:00:00Z'),
    }

    expect(mergeGuildOverviewJobResponse(current, { regionId: 13, unionId: '999999' }, resultForAnotherGuild)).toBe(current)
    const merged = mergeGuildOverviewJobResponse(current, { regionId: 12, unionId: '987654' }, wrongActivity)
    expect(merged?.overview.snapshots).toBe(current.overview.snapshots)
    expect(merged?.overview.snapshots['rotation-B']?.queriedAt).toBe('2026-10-11T00:00:00Z')
  })

  it('ignores a late response from an older job after another job became current', () => {
    const state = overview()
    state.job = {
      id: 'job-current', activity: 'rotation-B', status: 'running', message: '',
      createdAt: '', updatedAt: '',
    }
    const current = { targetKey: '12:987654', overview: state }
    const late: GuildOverviewJobResponse = {
      ok: true,
      job: {
        id: 'job-old', activity: 'rotation-A', status: 'success', message: '',
        createdAt: '', updatedAt: '',
      },
      snapshot: snapshot('rotation-A', 12, '987654', '2026-10-12T00:00:00Z'),
    }

    expect(mergeGuildOverviewJobResponse(current, { regionId: 12, unionId: '987654' }, late)).toBe(current)
  })
})
