import type {
  GuildOverviewActivity,
  GuildOverviewJobResponse,
  GuildOverviewRecord,
  GuildOverviewRecordInput,
  GuildOverviewRecordSummary,
  GuildOverviewState,
  GuildOverviewActivityId,
  GuildOverviewActivitySnapshot,
  GuildOverviewJob,
} from '../localData/guildOverview'
import {
  OVERVIEW_RECORD_ACTIVITIES,
  beijingCalendarDate,
  isOverviewRecordCurrent,
} from '../../shared/guildOverviewRecords'
import { isValidGuildOverviewRecordDate } from './guildOverviewRecordCalendar'

export interface GuildOverviewTarget {
  regionId: number
  unionId: string
  guildName?: string
}

export interface GuildOverviewPageData {
  targetKey: string
  overview: GuildOverviewState
}

export function guildOverviewTargetKey(target: GuildOverviewTarget): string {
  return `${target.regionId}:${target.unionId}`
}

export function guildOverviewRecordScopeKey(target: GuildOverviewTarget, activity: string): string {
  return `${guildOverviewTargetKey(target)}:${activity}`
}

/** Keep the two server-backed activity descriptions, while always exposing all four record calendars. */
export function getGuildOverviewVisibleActivities(serverActivities: GuildOverviewActivity[]): GuildOverviewActivity[] {
  const byId = new Map(serverActivities.map((activity) => [activity.id, activity]))
  const known = OVERVIEW_RECORD_ACTIVITIES.map((entry) => byId.get(entry.id) ?? {
    id: entry.id,
    name: entry.name,
    description: entry.querySupported ? '手动维护活动期次和日期。' : '仅开放日历记录，不支持游戏查询。',
  })
  return [...known, ...serverActivities.filter((activity) => !OVERVIEW_RECORD_ACTIVITIES.some((entry) => entry.id === activity.id))]
}

export function isGuildOverviewRecordQueryable(
  record: Pick<GuildOverviewRecordSummary, 'activity' | 'legacy' | 'startDate' | 'endDate'> | null,
  date = beijingCalendarDate(),
): boolean {
  const activity = OVERVIEW_RECORD_ACTIVITIES.find((candidate) => candidate.id === record?.activity)
  return Boolean(activity?.querySupported && record && isOverviewRecordCurrent(record, date))
}

export function getGuildOverviewRecordQueryBlockedReason(
  record: Pick<GuildOverviewRecordSummary, 'activity' | 'legacy' | 'startDate' | 'endDate'> | null,
  date = beijingCalendarDate(),
): string | null {
  if (!record) return '请先选择一个已手动设置日期的活动档案。'
  const activity = OVERVIEW_RECORD_ACTIVITIES.find((candidate) => candidate.id === record.activity)
  if (!activity) return '该活动目前没有可用的档案查询能力。'
  if (!activity.querySupported) return '北冥、天魔目前仅开放日期记录，不支持游戏查询。'
  if (record.legacy || !record.startDate || !record.endDate) return '该旧快照档案的期次和日期尚未确认，请先编辑并补齐开始、结束日期。'
  if (record.startDate > record.endDate) return '档案日期范围无效，请编辑档案重新设置。'
  if (date < record.startDate || date > record.endDate) return `今日（北京时间 ${date}）不在档案日期范围内，不能查询。`
  return null
}

export function isValidGuildOverviewRecordInput(input: GuildOverviewRecordInput): boolean {
  if (!OVERVIEW_RECORD_ACTIVITIES.some((activity) => activity.id === input.activity)) return false
  if (!input.label.trim() || input.label.trim().length > 80
    || !isValidGuildOverviewRecordDate(input.startDate) || !isValidGuildOverviewRecordDate(input.endDate)) return false
  if (input.startDate > input.endDate) return false
  if (input.activity === 'wanmeng') {
    return Boolean(
      input.seasonName?.trim()
      && input.seasonName.trim().length <= 80
      && input.seasonStartDate
      && input.seasonEndDate
      && isValidGuildOverviewRecordDate(input.seasonStartDate)
      && isValidGuildOverviewRecordDate(input.seasonEndDate)
      && input.seasonStartDate <= input.seasonEndDate
      && input.startDate >= input.seasonStartDate
      && input.endDate <= input.seasonEndDate,
    )
  }
  return input.seasonName === null && input.seasonStartDate === null && input.seasonEndDate === null
}

/** A late detail response may only refresh the record the user is still viewing. */
export function mergeGuildOverviewRecordDetail(
  current: GuildOverviewRecord | null,
  selectedRecordId: string | null,
  refreshed: GuildOverviewRecord,
): GuildOverviewRecord | null {
  if (!selectedRecordId || selectedRecordId !== refreshed.id) return current
  return refreshed
}

export function getGuildOverviewSelectedRecord(
  record: GuildOverviewRecord | null,
  selectedRecordId: string | null,
  selectedScopeKey: string | null,
  expectedScopeKey: string,
): GuildOverviewRecord | null {
  if (!selectedRecordId || selectedScopeKey !== expectedScopeKey || record?.id !== selectedRecordId) return null
  return record
}

/** Hide same-activity job status when the user is viewing a different manual archive. */
export function getGuildOverviewDisplayedJob(
  job: GuildOverviewJob | null,
  activityId: string | null,
  selectedRecordId: string | null,
  legacyLatestMode = false,
): GuildOverviewJob | null {
  if (!job || job.activity !== activityId) return null
  if (!OVERVIEW_RECORD_ACTIVITIES.some((activity) => activity.id === activityId)) return job
  if (selectedRecordId) return job.recordId === selectedRecordId ? job : null
  return legacyLatestMode && !job.recordId ? job : null
}

export function getGuildOverviewSnapshot(
  overview: GuildOverviewState,
  activity: GuildOverviewActivityId,
): GuildOverviewActivitySnapshot | null {
  return overview.snapshots[activity] ?? null
}

export function shouldClearGuildOverviewOnAccessError(status?: number, code?: string): boolean {
  return status === 401 || status === 403 || code === 'guild_overview_disabled' || code === 'guild_disabled'
}

export function applyGuildOverviewAccessError(
  current: GuildOverviewPageData | null,
  status?: number,
  code?: string,
): GuildOverviewPageData | null {
  return shouldClearGuildOverviewOnAccessError(status, code) ? null : current
}

/** A terminal job's delayed full refresh must not roll back a newer query or account change. */
export function mergeGuildOverviewRefresh(
  current: GuildOverviewPageData | null,
  expectedTarget: GuildOverviewTarget,
  expectedJobId: string,
  refreshed: GuildOverviewState,
): GuildOverviewPageData | null {
  const targetKey = guildOverviewTargetKey(expectedTarget)
  if (!current || current.targetKey !== targetKey || current.overview.job?.id !== expectedJobId) return current
  return { targetKey, overview: refreshed }
}

/**
 * Merge one poll response only into the page state for the target that issued
 * the poll. A returned snapshot is additionally checked against its target
 * and activity before it can replace an activity cache entry.
 */
export function mergeGuildOverviewJobResponse(
  current: GuildOverviewPageData | null,
  expectedTarget: GuildOverviewTarget,
  response: GuildOverviewJobResponse,
): GuildOverviewPageData | null {
  const targetKey = guildOverviewTargetKey(expectedTarget)
  if (!current || current.targetKey !== targetKey) return current
  if (current.overview.job && current.overview.job.id !== response.job.id) return current

  const snapshot = response.snapshot
  const canonicalTarget = {
    regionId: current.overview.target?.regionId ?? expectedTarget.regionId,
    unionId: current.overview.target?.unionId ?? expectedTarget.unionId,
  }
  const snapshotMatches = snapshot
    && snapshot.regionId === canonicalTarget.regionId
    && snapshot.unionId === canonicalTarget.unionId
    && snapshot.activity === response.job.activity

  return {
    ...current,
    overview: {
      ...current.overview,
      job: response.job,
      snapshots: snapshotMatches
        ? { ...current.overview.snapshots, [response.job.activity]: snapshot }
        : current.overview.snapshots,
    },
  }
}
