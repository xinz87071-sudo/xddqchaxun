import type {
  GuildOverviewJobResponse,
  GuildOverviewState,
  GuildOverviewActivityId,
  GuildOverviewActivitySnapshot,
} from '../localData/guildOverview'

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
