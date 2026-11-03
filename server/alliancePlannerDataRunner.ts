import type { PlannerIssue, PlannerIssueCode, PlannerReadiness } from '../shared/alliancePlanner.ts'
import type { PlannerScopeEnvelope } from './alliancePlannerScope.ts'
import { PlannerProcessError, runPlannerJsonProcess } from './plannerJsonProcess.ts'

export interface PlannerDataAudit {
  schemaVersion: 1
  dataDay: string | null
  snapshotVersion: string
  dataState: 'ready' | 'blocked'
  counts: PlannerReadiness['counts']
  issues: PlannerIssue[]
}
const issueCodes: PlannerIssueCode[] = ['stale_snapshot', 'scope_unresolved', 'pool_incomplete', 'roster_mismatch',
  'rating_missing', 'rating_invalidated', 'quota_unknown', 'snapshot_changed']
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PlannerProcessError('planner_invalid_result')
  return value as Record<string, unknown>
}
function parseResult(raw: unknown): PlannerDataAudit {
  const envelope = object(raw), data = object(envelope.value), counts = object(data.counts)
  const number = (key: string) => {
    const value = counts[key]
    if (!Number.isSafeInteger(value) || Number(value) < 0) throw new PlannerProcessError('planner_invalid_result')
    return Number(value)
  }
  if (envelope.type !== 'result' || data.schemaVersion !== 1
      || !['ready', 'blocked'].includes(String(data.dataState))
      || (data.dataDay !== null && (typeof data.dataDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.dataDay)))
      || typeof data.snapshotVersion !== 'string' || !/^[a-f0-9]{64}$/.test(data.snapshotVersion)
      || !Array.isArray(data.issues) || data.issues.length > 20) throw new PlannerProcessError('planner_invalid_result')
  const issues = data.issues.map((item): PlannerIssue => {
    const issue = object(item)
    if (!issueCodes.includes(issue.code as PlannerIssueCode) || typeof issue.message !== 'string'
        || issue.message.length > 200 || (issue.count !== undefined && (!Number.isSafeInteger(issue.count) || Number(issue.count) < 0))) {
      throw new PlannerProcessError('planner_invalid_result')
    }
    return { code: issue.code as PlannerIssueCode, message: issue.message, ...(issue.count !== undefined ? { count: Number(issue.count) } : {}) }
  })
  const result: PlannerDataAudit = { schemaVersion: 1, dataDay: data.dataDay as string | null,
    snapshotVersion: data.snapshotVersion, dataState: data.dataState as 'ready' | 'blocked',
    counts: { expectedGuilds: counts.expectedGuilds === null ? null : number('expectedGuilds'),
      completeGuilds: number('completeGuilds'), activeMembers: number('activeMembers'), ratedMembers: number('ratedMembers'),
      ownMembers: number('ownMembers'), backfillPoints: number('backfillPoints'), projectedPoints: number('projectedPoints'), unprovenPoints: number('unprovenPoints') }, issues }
  if ((result.dataState === 'ready' && (issues.length > 0 || result.counts.expectedGuilds === null || result.dataDay === null))
      || (result.dataState === 'blocked' && issues.length === 0)
      || result.counts.ratedMembers > result.counts.activeMembers || result.counts.ownMembers > result.counts.activeMembers
      || (result.counts.expectedGuilds !== null && result.counts.completeGuilds > result.counts.expectedGuilds)) {
    throw new PlannerProcessError('planner_invalid_result')
  }
  return result
}

export function createPlannerDataRunner(config: { python: string; scriptPath: string; dbPath: string; evidenceRoot: string; cwd: string }) {
  return { async audit(scope: PlannerScopeEnvelope, signal?: AbortSignal): Promise<PlannerDataAudit> {
    let raw: unknown
    try {
      raw = await runPlannerJsonProcess(config.python,
        ['-B', config.scriptPath, 'scope-audit', '--db', config.dbPath, '--evidence-root', config.evidenceRoot],
        { schemaVersion: 1, operation: 'scope-audit', scope },
        { cwd: config.cwd, signal, timeoutMs: 30_000, maxInputBytes: 65536, maxOutputBytes: 2097152 })
    } catch (error) {
      if (error instanceof PlannerProcessError && ['planner_cancelled', 'planner_timeout', 'planner_input_limit', 'planner_output_limit'].includes(error.code)) throw error
      throw new PlannerProcessError('planner_unavailable')
    }
    return parseResult(raw)
  } }
}
