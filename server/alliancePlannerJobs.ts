import { validMergeDate } from '../shared/alliancePlanner.ts'
import { randomUUID } from 'node:crypto'
import type { PlannerJob, PlannerReadiness, PlannerRequest, PlannerResult, PlannerTarget } from '../shared/alliancePlanner.ts'
import { PlannerProcessError } from './plannerJsonProcess.ts'
import { createPlannerQueue, type PlannerTicket } from './alliancePlannerQueue.ts'
import type { PlannerSource } from './alliancePlannerSaved.ts'

const invalid = () => { throw new PlannerProcessError('planner_invalid_input') }
const safeFailures = new Set(['planner_snapshot_changed','planner_invalid_input','planner_invalid_result',
  'planner_input_limit','planner_output_limit','planner_timeout','planner_busy'])

export function plannerFailureCode(code: unknown): string {
  return typeof code === 'string' && safeFailures.has(code) ? code : 'planner_unavailable'
}

export function parsePlannerRequest(raw: unknown): PlannerRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid()
  const p = raw as Record<string, unknown>
  const keys = ['snapshotVersion','mode','counts','namedIds','protectedIds','capacity','currentQuota','holdGrowthPercent','budgetMs','releaseByDate']
  if (Object.keys(p).some(key => !keys.includes(key))) return invalid()
  const ints = (value: unknown, count: number) => Array.isArray(value) && value.length === count
    && value.every(x => Number.isSafeInteger(x) && x >= 0 && x <= 200)
  const ids = (value: unknown) => Array.isArray(value) && value.length <= 200 && new Set(value).size === value.length
    && value.every(x => typeof x === 'string' && /^member_[A-Za-z0-9_-]{32}$/.test(x))
  if (typeof p.snapshotVersion !== 'string' || !/^[a-f0-9]{64}$/.test(p.snapshotVersion)
      || typeof p.mode !== 'string' || !['counts','named'].includes(p.mode) || !ints(p.counts,5)
      || !ids(p.namedIds) || !ids(p.protectedIds) || !Number.isSafeInteger(p.capacity) || Number(p.capacity)<1 || Number(p.capacity)>200
      || (p.currentQuota !== null && !ints(p.currentQuota,4))) return invalid()
  const counts = p.counts as number[], namedIds = p.namedIds as string[]
  const total = counts.reduce((a,b) => a+b,0)
  if ((p.mode === 'counts' && (total<1 || total>200 || namedIds.length))
      || (p.mode === 'named' && (total!==0 || !namedIds.length))) return invalid()
  const releases = p.releaseByDate
  if (releases !== undefined && (!releases || typeof releases !== 'object' || Array.isArray(releases)
      || Object.keys(releases).length > 38 || Object.entries(releases).some(([day, percent]) =>
        !validMergeDate(day) || !Number.isInteger(percent) || percent < 0 || percent > 100))) return invalid()
  const hold = p.holdGrowthPercent ?? 1.5, budget = p.budgetMs ?? 5000
  if (typeof hold !== 'number' || !Number.isFinite(hold) || hold<0 || hold>100
      || !Number.isSafeInteger(budget) || Number(budget)<100 || Number(budget)>10000) return invalid()
  return { snapshotVersion:p.snapshotVersion, mode:p.mode as PlannerRequest['mode'],counts:[...counts],
    ...(releases ? {releaseByDate:{...releases as Record<string,number>}} : {}),
    namedIds:[...namedIds],protectedIds:[...(p.protectedIds as string[])],capacity:Number(p.capacity),
    currentQuota:p.currentQuota === null ? null : [...p.currentQuota as number[]],holdGrowthPercent:hold,budgetMs:Number(budget) }
}

export function createPlannerJobs(deps: {
  prepare(target: PlannerTarget, request: PlannerRequest, signal: AbortSignal): Promise<{ readiness: PlannerReadiness; input?: unknown; sources?: PlannerSource[] }>
  save?(owner: number, job: PlannerJob, sources?: PlannerSource[]): void
  run(input: unknown, signal: AbortSignal): Promise<PlannerResult>
}, concurrency = 8) {
  type Entry = { owner: number; job: PlannerJob; ticket?: PlannerTicket<void>; key?: string }
  const jobs = new Map<string,Entry>()
  const queue = createPlannerQueue(concurrency, false)
  let closed = false
  const copy = ({job,ticket}: Entry) => {
    const position = job.status === 'running' && ticket?.position()
    return structuredClone(position ? {...job,queuePosition:position} : job)
  }
  const prune = () => {
    const cutoff = Date.now() - 3_600_000
    const finished = [...jobs.values()].filter(e => !e.ticket)
    for (const [i,entry] of finished.entries()) {
      if (i < finished.length-64 || Date.parse(entry.job.completedAt!) < cutoff) jobs.delete(entry.job.id)
    }
  }
  function cancel(entry: Entry) {
    if (entry.job.status !== 'running') return
    entry.job.status='cancelled'
    entry.job.completedAt=new Date().toISOString()
    entry.ticket?.cancel()
  }
  return {
    start(owner: number, target: PlannerTarget, request: PlannerRequest): PlannerJob {
      if (closed) throw new PlannerProcessError('planner_closed')
      if (!Number.isSafeInteger(owner) || owner<1) throw new PlannerProcessError('authentication_required')
      prune()
      const key = JSON.stringify([target.regionId,target.unionId,target.mergeMonth,target.mergeDate,request])
      const existing = [...jobs.values()].find(entry=>entry.owner===owner && entry.job.status==='running')
      if (existing) {
        if (existing.key === key) return copy(existing)
        throw new PlannerProcessError('planner_user_busy')
      }
      const job: PlannerJob = { id:randomUUID(),status:'running',target:{...target},createdAt:new Date().toISOString() }
      const entry: Entry = {owner,job,key}
      const ticket = queue.submit(async signal => {
        const prepared = await deps.prepare(job.target,request,signal)
        signal.throwIfAborted()
        if (prepared.readiness.status !== 'ready' || prepared.input === undefined) {
          job.status='blocked'; job.issues=prepared.readiness.issues
        } else {
          const result = await deps.run(prepared.input,signal)
          signal.throwIfAborted()
          job.status=result.status; job.result=result
          if (result.advice) {
            const { completeGuilds, expectedGuilds, excludedGuilds = 0, missingMembers, reservedOwn } = prepared.readiness.counts
            result.advice.coverage = { completeGuilds, expectedGuilds, excludedGuilds,
              ...(missingMembers ? {missingMembers,reservedOwn} : {}) }
          }
          if (result.status === 'succeeded' && result.complete && deps.save) {
            job.completedAt = new Date().toISOString()
            try { deps.save(owner, job, prepared.sources) }
            catch { job.saveFailed = true }
          }
        }
      })
      entry.ticket = ticket
      jobs.set(job.id,entry)
      void ticket.promise.catch(error => {
        if (job.status !== 'cancelled') {
          job.status='failed'
          job.error=plannerFailureCode(error instanceof PlannerProcessError ? error.code : undefined)
        }
      }).finally(() => {
        job.completedAt ??= new Date().toISOString()
        delete entry.ticket
        delete entry.key
        prune()
      })
      return copy(entry)
    },
    get(owner: number,id: string,admin=false): PlannerJob | null {
      prune(); const entry=jobs.get(id)
      return entry && (entry.owner===owner || admin) ? copy(entry) : null
    },
    cancel(owner: number,id: string): PlannerJob {
      const entry=jobs.get(id)
      if (!entry || entry.owner!==owner) throw new PlannerProcessError('planner_job_not_found')
      cancel(entry)
      return copy(entry)
    },
    async close() {
      closed=true
      for (const entry of jobs.values()) cancel(entry)
      await queue.close()
    },
  }
}
