import { randomUUID } from 'node:crypto'
import type { PlannerJob, PlannerReadiness, PlannerRequest, PlannerResult, PlannerTarget } from '../shared/alliancePlanner.ts'
import { PlannerProcessError } from './plannerJsonProcess.ts'
import type { PlannerSource } from './alliancePlannerSaved.ts'

const invalid = () => { throw new PlannerProcessError('planner_invalid_input') }
const safeFailures = new Set(['planner_snapshot_changed','planner_invalid_input','planner_invalid_result',
  'planner_input_limit','planner_output_limit','planner_timeout'])

export function plannerFailureCode(code: unknown): string {
  return typeof code === 'string' && safeFailures.has(code) ? code : 'planner_unavailable'
}

export function parsePlannerRequest(raw: unknown): PlannerRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid()
  const p = raw as Record<string, unknown>
  const keys = ['snapshotVersion','mode','counts','namedIds','protectedIds','capacity','currentQuota','holdGrowthPercent','budgetMs']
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
  const hold = p.holdGrowthPercent ?? 1.5, budget = p.budgetMs ?? 5000
  if (typeof hold !== 'number' || !Number.isFinite(hold) || hold<0 || hold>100
      || !Number.isSafeInteger(budget) || Number(budget)<100 || Number(budget)>10000) return invalid()
  return { snapshotVersion:p.snapshotVersion, mode:p.mode as PlannerRequest['mode'],counts:[...counts],
    namedIds:[...namedIds],protectedIds:[...(p.protectedIds as string[])],capacity:Number(p.capacity),
    currentQuota:p.currentQuota === null ? null : [...p.currentQuota as number[]],holdGrowthPercent:hold,budgetMs:Number(budget) }
}

export function createPlannerJobs(deps: {
  prepare(target: PlannerTarget, request: PlannerRequest, signal: AbortSignal): Promise<{ readiness: PlannerReadiness; input?: unknown; sources?: PlannerSource[] }>
  save?(owner: number, job: PlannerJob, sources?: PlannerSource[]): void
  run(input: unknown, signal: AbortSignal): Promise<PlannerResult>
}) {
  const jobs = new Map<string,{ owner: number; job: PlannerJob }>()
  let active: { id: string; controller: AbortController; pending: Promise<void> } | null = null
  const release = (id: string) => { if (active?.id === id) active = null }
  let closed = false
  const copy = (job: PlannerJob) => structuredClone(job)
  const prune = () => {
    for (const [id,entry] of jobs) if (active?.id !== id && (Date.now()-Date.parse(entry.job.createdAt)>3600000 || jobs.size>=64)) jobs.delete(id)
  }
  return {
    start(owner: number, target: PlannerTarget, request: PlannerRequest): PlannerJob {
      if (closed) throw new PlannerProcessError('planner_closed')
      if (!Number.isSafeInteger(owner) || owner<1) throw new PlannerProcessError('authentication_required')
      if (active) throw new PlannerProcessError('planner_busy')
      prune()
      const job: PlannerJob = { id:randomUUID(),status:'running',target:{...target},createdAt:new Date().toISOString() }
      jobs.set(job.id,{owner,job})
      const controller = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => { timedOut=true; controller.abort() },30000)
      timer.unref()
      const pending = Promise.resolve().then(async () => {
        try {
          const prepared = await deps.prepare(target,request,controller.signal)
          if (controller.signal.aborted) throw new PlannerProcessError('planner_cancelled')
          if (prepared.readiness.status !== 'ready' || prepared.input === undefined) {
            job.status='blocked'; job.issues=prepared.readiness.issues
          } else {
            const result = await deps.run(prepared.input,controller.signal)
            if (controller.signal.aborted) throw new PlannerProcessError('planner_cancelled')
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
        } catch (error) {
          if (job.status !== 'cancelled') {
            job.status='failed'
            job.error=timedOut ? 'planner_timeout' : plannerFailureCode(error instanceof PlannerProcessError ? error.code : undefined)
          }
        } finally {
          clearTimeout(timer); job.completedAt ??= new Date().toISOString()
          release(job.id)
        }
      })
      active={id:job.id,controller,pending}
      return copy(job)
    },
    get(owner: number,id: string,admin=false): PlannerJob | null {
      prune(); const entry=jobs.get(id)
      return entry && (entry.owner===owner || admin) ? copy(entry.job) : null
    },
    cancel(owner: number,id: string): PlannerJob {
      const entry=jobs.get(id)
      if (!entry || entry.owner!==owner) throw new PlannerProcessError('planner_job_not_found')
      if (entry.job.status==='running') {
        entry.job.status='cancelled'; entry.job.completedAt=new Date().toISOString()
        if (active?.id===id) active.controller.abort()
      }
      return copy(entry.job)
    },
    async close() {
      closed=true
      if (active) {
        const entry=jobs.get(active.id)
        if (entry?.job.status==='running') entry.job.status='cancelled'
        active.controller.abort(); await active.pending
      }
    },
  }
}
