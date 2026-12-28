import { createHash } from 'node:crypto'
import type { PlannerIssue, PlannerIssueCode, PlannerReadiness, PlannerTarget, PlannerMember, PlannerRosterMember, PlannerMerge } from '../shared/alliancePlanner.ts'
import { previousPlannerDay, type PlannerGuildLabels, type PlannerScopeEnvelope } from './alliancePlannerScope.ts'
import { mergeSettlementOffset } from '../shared/alliancePlanner.ts'
import type { PlannerDataAudit, PlannerRawMember, PlannerRawSnapshot, PlannerSnapshotRead } from './alliancePlannerDataRunner.ts'
import { PlannerProcessError } from './plannerJsonProcess.ts'
import { createPlannerQueue, type PlannerTicket } from './alliancePlannerQueue.ts'

export interface PlannerLoaded {
  sources?: Array<{ id: string; regionId: number; unionId: string }>
  readiness: PlannerReadiness
  roster?: Array<Omit<PlannerRosterMember, 'serverLabel'> & { serverId: number }>
  snapshot?: Omit<PlannerRawSnapshot, 'members'> & { members: PlannerMember[]; quotaSource: 'site' | 'user'; merge?: PlannerMerge }
  bundle?: Record<string, unknown>
}
export interface PlannerReadinessService {
  inspect(target: PlannerTarget, signal?: AbortSignal): Promise<PlannerReadiness>
  loadRoster(target: PlannerTarget, signal?: AbortSignal, currentQuota?: number[]): Promise<PlannerLoaded>
  load(target: PlannerTarget, signal?: AbortSignal, currentQuota?: number[]): Promise<PlannerLoaded>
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

/** Effective rating prefixes are the current scope's cumulative real grade counts. */
export function plannerRatingPrefixes(members: Array<{ rate: number }>): [number, number, number, number] {
  const counts = [0, 0, 0, 0]
  for (const member of members) {
    if (Number.isInteger(member.rate) && member.rate >= 1 && member.rate <= 4) counts[4 - member.rate] += 1
  }
  return [counts[0], counts[0] + counts[1], counts[0] + counts[1] + counts[2],
    counts[0] + counts[1] + counts[2] + counts[3]]
}
export function plannerShanghaiDay(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date)
  const part = (key: string) => parts.find(p => p.type === key)!.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

export function createPlannerReadinessService(deps: {
  resolveScope(target: PlannerTarget, asOfDay: string): Promise<PlannerScopeEnvelope & { guildLabels?: PlannerGuildLabels; excludedGuilds?: number; merge?: PlannerMerge }>
  audit(scope: PlannerScopeEnvelope, signal?: AbortSignal): Promise<PlannerDataAudit>
  currentDay(): string
  readSourceVersion(asOfDay: string): Promise<string>
  models?(scope: PlannerScopeEnvelope, day: string): Promise<{ bundle: Record<string, unknown>; sha256: string } | null>
  snapshot?(scope: PlannerScopeEnvelope, signal?: AbortSignal): Promise<PlannerSnapshotRead>
  publicId?(member: PlannerRawMember): string
}, concurrency = 16): PlannerReadinessService {
  let closed = false
  type Purpose = 'job' | 'roster' | 'audit'
  type Flight = { ticket: PlannerTicket<PlannerLoaded>; subscribers: number }
  const queue = createPlannerQueue(concurrency, true)
  const rosters = new Map<string,Flight>()
  // At most one verified, public-ID roster; jobs and audits never use it.
  let recent: { key: string; expires: number; value: PlannerLoaded } | undefined
  async function load(target: PlannerTarget, signal?: AbortSignal, currentQuota?: number[], purpose: Purpose = 'job'): Promise<PlannerLoaded> {
    if (closed) throw new PlannerProcessError('planner_closed')
    if (!Number.isSafeInteger(target.regionId) || target.regionId <= 0 || typeof target.unionId !== 'string'
        || !target.unionId.trim() || target.unionId.length > 128 || target.unionId !== target.unionId.trim()
        || [...target.unionId].some(char => char.charCodeAt(0) < 32)) throw new PlannerProcessError('planner_invalid_input')
    if (currentQuota !== undefined && (!Array.isArray(currentQuota) || currentQuota.length !== 4
        || !currentQuota.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 200))) throw new PlannerProcessError('planner_invalid_input')
    if (signal?.aborted) throw new PlannerProcessError('planner_cancelled')
    const submit = () => queue.submit(active => execute(target,active,currentQuota,purpose))
    if (purpose !== 'roster') {
      const ticket = submit()
      signal?.addEventListener('abort',ticket.cancel,{once:true})
      try { return await ticket.promise }
      finally { signal?.removeEventListener('abort',ticket.cancel) }
    }
    // Only already-authorized, public-ID views are shared. Never share a job snapshot.
    const key = JSON.stringify([deps.currentDay(),target.regionId,target.unionId,target.mergeMonth,target.mergeDate,currentQuota])
    const flight = rosters.get(key) ?? {ticket:submit(),subscribers:0}
    rosters.set(key,flight)
    flight.subscribers++
    return new Promise<PlannerLoaded>((resolve,reject) => {
      let done = false
      function finish() {
        if (done) return
        done = true
        signal?.removeEventListener('abort',abort)
        if (--flight.subscribers === 0 && rosters.get(key) === flight) rosters.delete(key)
      }
      function abort() {
        finish()
        if (flight.subscribers === 0) flight.ticket.cancel()
        reject(new PlannerProcessError('planner_cancelled'))
      }
      signal?.addEventListener('abort',abort,{once:true})
      flight.ticket.promise.then(value=>{finish();resolve(value)},error=>{finish();reject(error)})
    })
  }
  async function execute(target:PlannerTarget, active:AbortSignal, currentQuota:number[] | undefined, purpose:Purpose):Promise<PlannerLoaded> {
    const ensureActive = () => active.throwIfAborted()
    // Shared catalog/file reads own no planner child. Stop waiting on abort;
    // the audit is different: its Promise must settle only after child close.
    const read = <T>(operation: Promise<T>) => new Promise<T>((resolve, reject) => {
      const cancelled = () => reject(active.reason)
      active.addEventListener('abort', cancelled, { once: true })
      if (active.aborted) cancelled()
      operation.then(resolve, reject).finally(() => active.removeEventListener('abort', cancelled))
    })
    try {
      ensureActive()
      const asOfDay = deps.currentDay()
      const before = await read(deps.readSourceVersion(asOfDay))
      ensureActive()
      // Keep presentation labels out of the strict Python scope and snapshot hash.
      const { guildLabels, excludedGuilds = 0, merge, ...scope } = await read(deps.resolveScope(target, asOfDay))
      ensureActive()
      if (scope.target.regionId !== target.regionId || scope.target.unionId !== target.unionId
          || (scope.asOfDay !== asOfDay && scope.asOfDay !== previousPlannerDay(asOfDay))
          || scope.ratingMonth !== asOfDay.slice(0, 7)) {
        throw new PlannerProcessError('planner_unavailable')
      }
      if (currentQuota !== undefined) scope.currentQuota = [...currentQuota] as [number, number, number, number]
      const rosterKey = purpose === 'roster' ? JSON.stringify([asOfDay, before, scope, target, merge, currentQuota, excludedGuilds, [...(guildLabels ?? [])]]) : undefined
      if (recent && recent.expires <= Date.now()) recent = undefined
      if (recent && recent.key === rosterKey && deps.models) {
        const cached = recent
        const currentModel = await read(deps.models(scope, asOfDay))
        if (currentModel && currentModel.sha256 === cached.value.readiness.modelVersion
            && before === await read(deps.readSourceVersion(asOfDay)) && deps.currentDay() === asOfDay) {
          ensureActive()
          return cached.value
        }
        if (recent === cached) recent = undefined
      }
      const includeSnapshot = purpose !== 'audit'
      const loaded = includeSnapshot && deps.snapshot ? await deps.snapshot(scope, active) : null
      const data = loaded?.audit ?? await deps.audit(scope, active)
      ensureActive()
      const model = deps.models ? await read(deps.models(scope, asOfDay)) : null
      ensureActive()
      const after = await read(deps.readSourceVersion(asOfDay))
      ensureActive()
      const dataCodes = new Set([...scope.issues, ...data.issues].map(i => i.code))
      if (target.mergeMonth !== merge?.month || target.mergeDate !== merge?.date ||
          (merge && (!merge.offset || merge.offset !== mergeSettlementOffset(asOfDay,merge.month,merge.date)))) dataCodes.add('scope_unresolved')
      if (merge && loaded?.snapshot) {
        const both = new Set<boolean>()
        for (const member of loaded.snapshot.members) {
          const label = guildLabels?.get(member.unionId)
          if (!label?.bounds || member.serverId < label.bounds[0] || member.serverId > label.bounds[1]
              || (label.peer && member.own)) dataCodes.add('roster_mismatch')
          both.add(Boolean(label?.peer))
        }
        if (both.size !== 2) dataCodes.add('pool_incomplete')
        if (merge.size === 64 && !loaded.snapshot.estimate) dataCodes.add('rating_model_unavailable')
      }
      if (before !== after || deps.currentDay() !== asOfDay) dataCodes.add('snapshot_changed')
      if (data.dataState === 'ready' && data.dataDay !== scope.asOfDay) dataCodes.add('stale_snapshot')
      const c = data.counts
      const readiness: PlannerReadiness = { status: model && dataCodes.size === 0 ? 'ready' : 'blocked', dataState: data.dataState === 'ready' && dataCodes.size === 0 ? 'ready' : 'blocked',
        asOfDay, dataDay: data.dataDay, ratingMonth: scope.ratingMonth,
        target: { ...target }, ...(merge ? {merge} : {}),
        snapshotVersion: before === after && !dataCodes.has('snapshot_changed') ? createHash('sha256').update(JSON.stringify([asOfDay, before, data.snapshotVersion, scope.scopeKey, model?.sha256 ?? null, merge ?? 1])).digest('hex') : null,
        counts: { expectedGuilds: c.expectedGuilds, completeGuilds: c.completeGuilds, excludedGuilds, activeMembers: c.activeMembers,
          ...(c.missingMembers ? {missingMembers:c.missingMembers,reservedOwn:c.reservedOwn ?? 0} : {}),
          ratedMembers: c.ratedMembers, ownMembers: c.ownMembers, backfillPoints: c.backfillPoints,
          projectedPoints: c.projectedPoints, unprovenPoints: c.unprovenPoints },
        populationEvidence: scope.populationEvidence,
        models: model ? { growth: 'validated', rating: 'validated', rules: 'validated' } : { growth: 'unavailable', rating: 'unavailable', rules: 'unverified' },
        ...(model ? { modelVersion: model.sha256 } : {}),
        issues: [...new Set([...dataCodes, ...(model ? [] : modelCodes)])].map(code => {
          if (target.mergeMonth && code === 'scope_unresolved') return {code,message:'请核对合区日期和位面范围。'}
          if (merge?.size === 64 && model && code === 'rating_model_unavailable') return {code,message:'共享区域实采样本不足，暂不能估算 64 合区至尊线。'}
          return publicIssue(code)
        }) }
      // Model readiness must never override a failed data/rating check,
      // including an inconsistent reader returning a partial snapshot.
      if (!includeSnapshot || !loaded?.snapshot || !readiness.snapshotVersion || readiness.dataState !== 'ready') return { readiness }
      if (!deps.publicId) throw new PlannerProcessError('planner_unavailable')
      if (merge && loaded.snapshot.estimate) readiness.estimate = loaded.snapshot.estimate
      const members = loaded.snapshot.members.map(m => ({ id: deps.publicId!(m), name: m.name, power: m.power, rate: m.rate, own: m.own,
        ...(merge && guildLabels?.get(m.unionId)?.peer ? {peer:true} : {}) }))
      if (members.some(m => !/^member_[A-Za-z0-9_-]{32}$/.test(m.id)) || new Set(members.map(m => m.id)).size !== members.length) throw new PlannerProcessError('planner_unavailable')
      const roster = loaded.snapshot.members.map(({ unionId, serverId }, index) => {
        const guild = guildLabels?.get(unionId)
        return { ...members[index], unionId, serverId, unionName: guild?.unionName ?? `妖盟 ${unionId}`,
          regionLabel: guild?.regionLabel ?? `${target.regionId} 区` }
      })
      let bundle = model?.bundle
      if (bundle && bundle.rating && typeof bundle.rating === 'object' && !Array.isArray(bundle.rating)) {
        // A global model carries the growth curve; the grade-rank prefixes
        // are the scope's own verified cumulative monthly ratings.
        bundle = { ...bundle, rating: { ...(bundle.rating as Record<string, unknown>),
          prefixes: plannerRatingPrefixes(loaded.snapshot.members) } }
      }
      const inputMembers = members.map((m, i) => {
        const growthBps = loaded.snapshot!.members[i].growthBps
        return growthBps == null ? m : { ...m, growthBps }
      })
      // Data day remains visible on readiness. Never schedule admissions or growth in the past.
      const value: PlannerLoaded = { readiness, roster, snapshot: { ...loaded.snapshot, asOfDay, snapshotVersion: readiness.snapshotVersion,
        members: inputMembers, ...(merge ? {merge} : {}), quotaSource: currentQuota === undefined ? 'site' : 'user' } }
      if (rosterKey && readiness.status === 'ready') {
        recent = { key: rosterKey, expires: Date.now() + 30_000, value }
      }
      return purpose === 'job' && bundle ? { ...value, bundle,
        sources: loaded.snapshot.members.map((m,i) => ({id:members[i].id,regionId:m.regionId,unionId:m.unionId})) } : value
    } catch (error) {
      ensureActive()
      if (error instanceof PlannerProcessError && ['planner_cancelled', 'planner_timeout'].includes(error.code)) throw error
      throw new PlannerProcessError('planner_unavailable')
    }
  }
  return {
    inspect: async (target, signal) => (await load(target, signal, undefined, 'audit')).readiness,
    loadRoster: (target, signal, quota) => load(target, signal, quota, 'roster'),
    load,
    async close() {
      closed = true
      recent = undefined
      rosters.clear()
      await queue.close()
    },
  }
}
