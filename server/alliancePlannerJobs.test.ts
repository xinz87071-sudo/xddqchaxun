import { expect, it, vi } from 'vitest'
import { createPlannerJobs, parsePlannerRequest } from './alliancePlannerJobs.ts'
import { PlannerProcessError } from './plannerJsonProcess.ts'
import type { PlannerReadiness, PlannerResult } from '../shared/alliancePlanner.ts'

const target = { regionId: 101, unionId: 'synthetic-a' }
const input = () => ({ snapshotVersion: 'a'.repeat(64), mode: 'counts', counts: [0,0,0,0,1],
  namedIds: [], protectedIds: [], capacity: 65, currentQuota: [1,1,1,1] })
const readiness = (ready = false) => ({ status: ready ? 'ready' : 'blocked', issues: ready ? [] : [
  { code: 'growth_unavailable', message: '合成模型未启用' }], target } as PlannerReadiness)
const result = { status: 'succeeded', complete: true } as PlannerResult
function holdWork() {
  let resolve!: () => void
  const promise = new Promise<void>(release => { resolve = release })
  return {promise,resolve}
}

it('defaults hold to 1.5 and rejects hidden models, wrong grades and oversized counts', () => {
  expect(parsePlannerRequest(input()).holdGrowthPercent).toBe(1.5)
  expect(parsePlannerRequest(input()).budgetMs).toBe(5000)
  for (const change of [{ ready: true }, { specialGrowth: [] }, { counts: [true,0,0,0,1] },
    { counts: [0,0,0,0,201] }, { holdGrowthPercent: NaN }, { capacity: 0 }, { budgetMs: 10001 }]) {
    expect(() => parsePlannerRequest({ ...input(), ...change })).toThrow()
  }
})

it('accepts a date-keyed release percentage including zero, not arbitrary policies',()=>{
  const releaseByDate={'2027-01-01':0,'2027-01-15':50,'2027-02-01':100}
  expect(parsePlannerRequest({...input(),releaseByDate}).releaseByDate).toEqual(releaseByDate)
  for (const rule of [null,[],{'2027-02-29':50},{'2027-01-01':-1},{'2027-01-01':101},
    {'2027-01-01':'50'},{'2027-01-01':0.5}]) {
    expect(()=>parsePlannerRequest({...input(),releaseByDate:rule})).toThrow()
  }
})

it('does not coerce array-shaped modes into valid mode strings', () => {
  for (const mode of [['counts'], ['named']]) {
    expect(() => parsePlannerRequest({ ...input(), mode })).toThrow()
  }
})

it('blocks before spawning when readiness is incomplete', async () => {
  const run = vi.fn(async () => result)
  const jobs = createPlannerJobs({ prepare: async () => ({ readiness: readiness() }), run })
  const job = jobs.start(1, target, parsePlannerRequest(input()))
  await vi.waitFor(() => expect(jobs.get(1,job.id)?.status).toBe('blocked'))
  expect(run).not.toHaveBeenCalled()
  await jobs.close()
})

it('isolates users, reattaches duplicate submissions and never shares another owner’s job', async () => {
  const gate = holdWork()
  const prepare = vi.fn(async () => { await gate.promise; return { readiness: readiness(true), input: {} } })
  const jobs = createPlannerJobs({ prepare, run: async () => result })
  const job = jobs.start(1,target,parsePlannerRequest(input()))
  expect(jobs.get(2,job.id)).toBeNull()
  expect(() => jobs.cancel(2,job.id)).toThrow()
  expect(jobs.start(1,target,parsePlannerRequest(input())).id).toBe(job.id)
  expect(() => jobs.start(1,target,parsePlannerRequest({...input(),capacity:66}))).toThrow('planner_user_busy')
  const other = jobs.start(2,target,parsePlannerRequest(input()))
  expect(other.id).not.toBe(job.id)
  await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2))
  gate.resolve()
  await vi.waitFor(() => expect(jobs.get(1,job.id)?.status).toBe('succeeded'))
  expect(jobs.get(1,job.id)?.result).toEqual(result)
  expect(jobs.get(2,other.id)?.status).toBe('succeeded')
  await jobs.close()
})

it('starts eight planners, reports FIFO positions, and never runs cancelled waiting jobs', async () => {
  const gate = holdWork()
  const prepare = vi.fn(async () => { await gate.promise; return {readiness:readiness(true),input:{}} })
  const jobs = createPlannerJobs({prepare,run:async()=>result})
  const start = (owner:number) => jobs.start(owner,target,parsePlannerRequest(input()))
  const batch = Array.from({length:11},(_,i)=>start(i+1))
  await vi.waitFor(()=>expect(prepare).toHaveBeenCalledTimes(8))
  expect(batch.map(j=>j.queuePosition).slice(7)).toEqual([undefined,1,2,3])
  expect(start(10)).toEqual(batch[9])
  expect(jobs.cancel(9,batch[8].id)).toMatchObject({status:'cancelled'})
  expect(jobs.get(10,batch[9].id)?.queuePosition).toBe(1)
  gate.resolve()
  await vi.waitFor(()=>expect(jobs.get(11,batch[10].id)?.status).toBe('succeeded'))
  expect(jobs.get(10,batch[9].id)).not.toHaveProperty('queuePosition')
  expect(prepare).toHaveBeenCalledTimes(10)
  await jobs.close()
})

it('keeps live work through pruning, bounds the queue and closes without starting the backlog', async () => {
  const run=vi.fn(async (_input:unknown,signal:AbortSignal)=>{
    await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}))
    return result
  })
  const jobs=createPlannerJobs({prepare:async()=>({readiness:readiness(true),input:{}}),run},1)
  const start=(owner:number)=>jobs.start(owner,target,parsePlannerRequest(input()))
  const first=start(1)
  await vi.waitFor(()=>expect(run).toHaveBeenCalledOnce())
  const waiting=Array.from({length:64},(_,i)=>start(i+2))
  expect(()=>start(66)).toThrow('planner_busy')
  expect(start(65).queuePosition).toBe(64)
  expect(jobs.get(1,first.id)?.status).toBe('running')
  await jobs.close()
  expect(run).toHaveBeenCalledOnce()
  expect(jobs.get(65,waiting.at(-1)!.id)?.status).toBe('cancelled')
  expect(()=>start(66)).toThrow('planner_closed')
})

it('cancellation aborts the worker and does not release capacity before cleanup', async () => {
  let release!: () => void
  let signal!: AbortSignal
  const jobs = createPlannerJobs({ prepare: async () => ({ readiness: readiness(true), input: {} }),
    run: async (_input, s) => { signal=s; await new Promise<void>(r => { release=r }); throw Error('private-path') } },1)
  const job=jobs.start(1,target,parsePlannerRequest(input()))
  await vi.waitFor(() => expect(signal).toBeDefined())
  jobs.cancel(1,job.id)
  expect(signal.aborted).toBe(true)
  expect(jobs.get(1,job.id)?.status).toBe('cancelled')
  expect(jobs.start(2,target,parsePlannerRequest(input())).queuePosition).toBe(1)
  release(); await jobs.close()
  expect(JSON.stringify(jobs.get(1,job.id))).not.toContain('private-path')
})

it('starts the 30s job deadline after admission, not at submission',async()=>{
  vi.useFakeTimers()
  const jobs=createPlannerJobs({prepare:async()=>({readiness:readiness(true),input:{}}),
    run:async(_input,signal)=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))},1)
  try {
    const a=jobs.start(1,target,parsePlannerRequest(input()))
    const b=jobs.start(2,target,parsePlannerRequest(input()))
    await vi.advanceTimersByTimeAsync(30_100)
    expect(jobs.get(1,a.id)).toMatchObject({status:'failed',error:'planner_timeout'})
    expect(jobs.get(2,b.id)?.status).toBe('running')
    expect(jobs.get(2,b.id)?.queuePosition).toBeUndefined()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(jobs.get(2,b.id)).toMatchObject({status:'failed',error:'planner_timeout'})
  } finally {await jobs.close();vi.useRealTimers()}
})

it('keeps the verified result available and marks a failed durable save', async () => {
  const save = vi.fn(() => { throw new Error('disk full') })
  const jobs = createPlannerJobs({prepare:async () => ({readiness:readiness(true),input:{}}), run:async () => result, save})
  const job = jobs.start(1,target,parsePlannerRequest(input()))
  await vi.waitFor(() => expect(jobs.get(1,job.id)).toMatchObject({status:'succeeded',result,saveFailed:true}))
  expect(save).toHaveBeenCalledOnce()
  await jobs.close()
})

it.each(['planner_invalid_result','planner_timeout','planner_output_limit','private-path'])('keeps only safe worker error codes: %s', async code => {
  const jobs = createPlannerJobs({prepare:async () => ({readiness:readiness(true),input:{}}),
    run:async () => { throw new PlannerProcessError(code) }})
  const job = jobs.start(1,target,parsePlannerRequest(input()))
  await vi.waitFor(() => expect(jobs.get(1,job.id)).toMatchObject({
    status:'failed', error:code === 'private-path' ? 'planner_unavailable' : code,
  }))
  await jobs.close()
})

it('cleans up on hard timeout and masks internal failures', async () => {
  vi.useFakeTimers()
  const jobs = createPlannerJobs({ prepare: async () => ({ readiness: readiness(true), input: {} }),
    run: async (_input, signal) => new Promise((_r, reject) => signal.addEventListener('abort', () => reject(Error('private')))) })
  const job=jobs.start(1,target,parsePlannerRequest(input()))
  await vi.advanceTimersByTimeAsync(30001)
  expect(jobs.get(1,job.id)?.status).toBe('failed')
  expect(jobs.get(1,job.id)?.error).toBe('planner_timeout')
  await jobs.close(); vi.useRealTimers()
})

it('releases occupancy even when preparation throws synchronously', async () => {
  const jobs = createPlannerJobs({ prepare: () => { throw Error('private') }, run: async () => result })
  const job = jobs.start(1,target,parsePlannerRequest(input()))
  await vi.waitFor(() => expect(jobs.get(1,job.id)?.status).toBe('failed'))
  expect(() => jobs.start(1,target,parsePlannerRequest(input()))).not.toThrow()
  await jobs.close()
})
