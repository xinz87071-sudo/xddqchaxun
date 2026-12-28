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

it('defaults hold to 1.5 and rejects hidden models, wrong grades and oversized counts', () => {
  expect(parsePlannerRequest(input()).holdGrowthPercent).toBe(1.5)
  expect(parsePlannerRequest(input()).budgetMs).toBe(5000)
  for (const change of [{ ready: true }, { specialGrowth: [] }, { counts: [true,0,0,0,1] },
    { counts: [0,0,0,0,201] }, { holdGrowthPercent: NaN }, { capacity: 0 }, { budgetMs: 10001 }]) {
    expect(() => parsePlannerRequest({ ...input(), ...change })).toThrow()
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

it('owns jobs by session user and reserves global capacity during preparation', async () => {
  let resolve!: (value: { readiness: PlannerReadiness; input: unknown }) => void
  const jobs = createPlannerJobs({ prepare: () => new Promise(r => { resolve = r }), run: async () => result })
  const job = jobs.start(1,target,parsePlannerRequest(input()))
  expect(jobs.get(2,job.id)).toBeNull()
  expect(() => jobs.cancel(2,job.id)).toThrow()
  expect(() => jobs.start(1,target,parsePlannerRequest(input()))).toThrow()
  expect(() => jobs.start(2,target,parsePlannerRequest(input()))).toThrow()
  await vi.waitFor(() => expect(resolve).toBeDefined())
  resolve({ readiness: readiness(true), input: {} })
  await vi.waitFor(() => expect(jobs.get(1,job.id)?.status).toBe('succeeded'))
  expect(jobs.get(1,job.id)?.result).toEqual(result)
  await jobs.close()
})

it('cancellation aborts the worker and does not release capacity before cleanup', async () => {
  let release!: () => void
  let signal!: AbortSignal
  const jobs = createPlannerJobs({ prepare: async () => ({ readiness: readiness(true), input: {} }),
    run: async (_input, s) => { signal=s; await new Promise<void>(r => { release=r }); throw Error('private-path') } })
  const job=jobs.start(1,target,parsePlannerRequest(input()))
  await vi.waitFor(() => expect(signal).toBeDefined())
  jobs.cancel(1,job.id)
  expect(signal.aborted).toBe(true)
  expect(jobs.get(1,job.id)?.status).toBe('cancelled')
  expect(() => jobs.start(2,target,parsePlannerRequest(input()))).toThrow()
  release(); await jobs.close()
  expect(JSON.stringify(jobs.get(1,job.id))).not.toContain('private-path')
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
