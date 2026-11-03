import { createHash } from 'node:crypto'
import type { PlannerIssue, PlannerIssueCode, PlannerReadiness, PlannerTarget } from '../shared/alliancePlanner.ts'
import type { PlannerScopeEnvelope } from './alliancePlannerScope.ts'
import type { PlannerDataAudit } from './alliancePlannerDataRunner.ts'
import { PlannerProcessError } from './plannerJsonProcess.ts'

export interface PlannerReadinessService {
  inspect(target: PlannerTarget, signal?: AbortSignal): Promise<PlannerReadiness>
  close(): Promise<void>
}
const messages: Record<PlannerIssueCode, string> = {
  stale_snapshot: '所选范围缺少当天完整快照', scope_unresolved: '实际服范围尚无法唯一确认',
  pool_incomplete: '已知妖盟目录或成员列表尚不完整', roster_mismatch: '成员、战力或实测来源存在缺失或冲突',
  rating_missing: '缺少当月真实游戏评级', rating_invalidated: '部分评级已因合区失效',
  quota_unknown: '当前四档名额尚未确认', snapshot_changed: '读取期间数据版本发生变化，请稍后重试',
  growth_unavailable: '暂无已校验的本站成长模型', rating_model_unavailable: '暂无已校验的本站评级模型',
  rule_profile_unverified: '规划规则版本尚未核验',
}
const modelCodes: PlannerIssueCode[] = ['growth_unavailable', 'rating_model_unavailable', 'rule_profile_unverified']
function publicIssue(code: PlannerIssueCode): PlannerIssue { return { code, message: messages[code] } }
export function plannerShanghaiDay(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date)
  const part = (key: string) => parts.find(p => p.type === key)!.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

export function createPlannerReadinessService(deps: {
  resolveScope(target: PlannerTarget, asOfDay: string): Promise<PlannerScopeEnvelope>
  audit(scope: PlannerScopeEnvelope, signal?: AbortSignal): Promise<PlannerDataAudit>
  currentDay(): string
  readSourceVersion(): Promise<string>
}): PlannerReadinessService {
  let closed = false
  let controller: AbortController | null = null
  let pending: Promise<PlannerReadiness> | null = null
  return {
    inspect(target, signal) {
      if (closed) return Promise.reject(new PlannerProcessError('planner_closed'))
      if (pending) return Promise.reject(new PlannerProcessError('planner_busy'))
      if (!Number.isSafeInteger(target.regionId) || target.regionId <= 0 || typeof target.unionId !== 'string'
          || !target.unionId.trim() || target.unionId.length > 128 || target.unionId !== target.unionId.trim()
          || [...target.unionId].some(char => char.charCodeAt(0) < 32)) return Promise.reject(new PlannerProcessError('planner_invalid_input'))
      if (signal?.aborted) return Promise.reject(new PlannerProcessError('planner_cancelled'))
      const active = new AbortController()
      controller = active
      let timedOut = false
      const abort = () => active.abort()
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
      const timer = setTimeout(() => { timedOut = true; abort() }, 30_000)
      timer.unref()
      const ensureActive = () => {
        if (active.signal.aborted) throw new PlannerProcessError(timedOut ? 'planner_timeout' : 'planner_cancelled')
      }
      // Shared catalog/file reads own no planner child. Stop waiting on abort;
      // the audit is different: its Promise must settle only after child close.
      const read = <T>(operation: Promise<T>) => new Promise<T>((resolve, reject) => {
        const cancelled = () => reject(new PlannerProcessError(timedOut ? 'planner_timeout' : 'planner_cancelled'))
        active.signal.addEventListener('abort', cancelled, { once: true })
        if (active.signal.aborted) cancelled()
        operation.then(resolve, reject).finally(() => active.signal.removeEventListener('abort', cancelled))
      })
      const work = (async (): Promise<PlannerReadiness> => {
        try {
          ensureActive()
          const asOfDay = deps.currentDay()
          const before = await read(deps.readSourceVersion())
          ensureActive()
          const scope = await read(deps.resolveScope(target, asOfDay))
          ensureActive()
          if (scope.target.regionId !== target.regionId || scope.target.unionId !== target.unionId
              || scope.asOfDay !== asOfDay || scope.ratingMonth !== asOfDay.slice(0, 7)) {
            throw new PlannerProcessError('planner_unavailable')
          }
          const data = await deps.audit(scope, active.signal)
          ensureActive()
          const after = await read(deps.readSourceVersion())
          ensureActive()
          const dataCodes = new Set([...scope.issues, ...data.issues].map(i => i.code))
          if (before !== after) dataCodes.add('snapshot_changed')
          if (data.dataState === 'ready' && data.dataDay !== asOfDay) dataCodes.add('stale_snapshot')
          const c = data.counts
          return { status: 'blocked', dataState: data.dataState === 'ready' && dataCodes.size === 0 ? 'ready' : 'blocked',
            asOfDay, dataDay: data.dataDay, ratingMonth: scope.ratingMonth,
            target: { regionId: target.regionId, unionId: target.unionId },
            snapshotVersion: before === after && !dataCodes.has('snapshot_changed') ? createHash('sha256').update(JSON.stringify([before, data.snapshotVersion, scope.scopeKey, 1])).digest('hex') : null,
            counts: { expectedGuilds: c.expectedGuilds, completeGuilds: c.completeGuilds, activeMembers: c.activeMembers,
              ratedMembers: c.ratedMembers, ownMembers: c.ownMembers, backfillPoints: c.backfillPoints,
              projectedPoints: c.projectedPoints, unprovenPoints: c.unprovenPoints },
            populationEvidence: scope.populationEvidence,
            models: { growth: 'unavailable', rating: 'unavailable', rules: 'unverified' },
            issues: [...new Set([...dataCodes, ...modelCodes])].map(publicIssue) }
        } catch (error) {
          if (active.signal.aborted) ensureActive()
          if (error instanceof PlannerProcessError && ['planner_cancelled', 'planner_timeout'].includes(error.code)) throw error
          throw new PlannerProcessError('planner_unavailable')
        }
      })().finally(() => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        if (controller === active) { controller = null; pending = null }
      })
      pending = work
      return work
    },
    async close() {
      closed = true
      controller?.abort()
      await pending?.catch(() => undefined)
    },
  }
}
