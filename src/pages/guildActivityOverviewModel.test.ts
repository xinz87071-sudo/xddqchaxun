import { describe, expect, it } from 'vitest'
import type {
  GuildOverviewActivitySnapshot,
  GuildOverviewJobResponse,
  GuildOverviewState,
} from '../localData/guildOverview'
import {
  applyGuildOverviewAccessError,
  getGuildOverviewSnapshot,
  guildOverviewTargetKey,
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

describe('guild activity overview state isolation', () => {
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
