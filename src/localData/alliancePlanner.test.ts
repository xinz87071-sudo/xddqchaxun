import { afterEach, expect, it, vi } from 'vitest'
import { cancelPlannerJob, readPlannerJob, readPlannerMembers, readSavedPlannerJob, startPlannerJob } from './alliancePlanner'
import type { PlannerRequest } from '../../shared/alliancePlanner'

afterEach(() => vi.unstubAllGlobals())

it('uses same-origin credentials, no-store and an abortable members request', async () => {
  const data = { readiness: { status: 'blocked' }, members: [], currentQuota: null }
  const fetcher = vi.fn(async () => Response.json(data))
  vi.stubGlobal('fetch', fetcher)
  const abort = new AbortController()
  await expect(readPlannerMembers({ regionId: 101, unionId: 'test & a' }, [1,2,3,4], abort.signal)).resolves.toEqual(data)
  const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
  expect(url).toBe('/local-data/alliance-planner/members?regionId=101&unionId=test+%26+a&quota=1%2C2%2C3%2C4')
  expect(init).toMatchObject({ credentials: 'include', cache: 'no-store', headers: { Accept: 'application/json' } })
  expect(init.signal?.aborted).toBe(false)
  abort.abort()
  expect(init.signal?.aborted).toBe(true)
})

it('starts a job using only the provided public contract and JSON POST', async () => {
  const input: PlannerRequest = { snapshotVersion: 'a'.repeat(64), mode: 'counts', counts: [0,0,0,0,1],
    namedIds: [], protectedIds: [], capacity: 65, currentQuota: null, holdGrowthPercent: 1.5, budgetMs: 5000 }
  const fetcher = vi.fn(async () => Response.json({ id: 'job-a', status: 'running' }))
  vi.stubGlobal('fetch', fetcher)
  await startPlannerJob(input)
  expect(fetcher.mock.calls[0]).toEqual(['/local-data/alliance-planner/jobs', expect.objectContaining({
    method: 'POST', body: JSON.stringify(input), headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
  })])
})

it('encodes job IDs and uses DELETE only for explicit cancellation', async () => {
  const fetcher = vi.fn(async () => Response.json({ status: 'cancelled' }))
  vi.stubGlobal('fetch', fetcher)
  await readPlannerJob('job/a')
  await cancelPlannerJob('job/a')
  expect(fetcher.mock.calls).toEqual([
    ['/local-data/alliance-planner/jobs/job%2Fa', expect.not.objectContaining({ method: 'DELETE' })],
    ['/local-data/alliance-planner/jobs/job%2Fa', expect.objectContaining({ method: 'DELETE' })],
  ])
})

it.each([
  [undefined,'mergeMonth=2027-02'],
  ['2027-02-13','mergeDate=2027-02-13'],
])('sends a single date or legacy month through preflight, restore, start, poll and cancel: %s', async (mergeDate,expected) => {
  const fetcher = vi.fn(async (_url:string) => Response.json({job:null}))
  vi.stubGlobal('fetch', fetcher)
  const target = {regionId:101,unionId:'test-a',mergeMonth:'2027-02',mergeDate}
  await readPlannerMembers(target)
  await readSavedPlannerJob(target)
  await startPlannerJob({mode:'named',counts:[0,0,0,0,0],namedIds:['member_'+'a'.repeat(32)],protectedIds:[],
    snapshotVersion:'a'.repeat(64),holdGrowthPercent:1.5,capacity:65,currentQuota:null},target)
  await readPlannerJob('job-a',target)
  await cancelPlannerJob('job-a',target)
  expect(fetcher.mock.calls.map(([url])=>url.split('?')[1])).toEqual(
    Array(5).fill('regionId=101&unionId=test-a&'+expected))
})

it('retries a timed-out future roster once, retaining month and quota, never a planning POST', async () => {
  const timeout = () => Response.json({error:'planner_timeout'}, {status:408})
  const fetcher = vi.fn().mockResolvedValueOnce(timeout()).mockResolvedValueOnce(Response.json({members:[]}))
    .mockImplementation(async () => timeout())
  vi.stubGlobal('fetch',fetcher)
  const target = {regionId:407,unionId:'test',mergeMonth:'2027-01'}
  const retry = vi.fn()
  await expect(readPlannerMembers(target,[1,2,3,4],undefined,retry)).resolves.toEqual({members:[]})
  expect(retry).toHaveBeenCalledTimes(1)
  expect(fetcher.mock.calls[0][0]).toEqual(fetcher.mock.calls[1][0])
  await expect(readPlannerMembers(target)).rejects.toThrow('成员预检超时')
  expect(fetcher).toHaveBeenCalledTimes(4)
  await expect(readPlannerMembers()).rejects.toThrow('成员预检超时')
  expect(fetcher).toHaveBeenCalledTimes(5)
  await expect(startPlannerJob({mode:'named',counts:[0,0,0,0,0],namedIds:['member_'+'a'.repeat(32)],protectedIds:[],
    snapshotVersion:'a'.repeat(64),holdGrowthPercent:1.5,capacity:65,currentQuota:null},target)).rejects.toThrow('任务超时')
  expect(fetcher).toHaveBeenCalledTimes(6)
})

it('does not retry a cancelled or blocked roster', async () => {
  const controller = new AbortController()
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({error:'planner_busy'},{status:409}))
    .mockImplementationOnce(async () => { controller.abort(); throw new DOMException('timeout','TimeoutError') })
  vi.stubGlobal('fetch',fetcher)
  const target = {regionId:407,unionId:'test',mergeMonth:'2027-01'}
  await expect(readPlannerMembers(target)).rejects.toThrow('已有预检')
  await expect(readPlannerMembers(target,undefined,controller.signal)).rejects.toMatchObject({name:'TimeoutError'})
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it('maps public errors and does not echo unknown internal error values', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ error: 'planner_snapshot_changed' }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ error: 'private/server/path' }, { status: 500 }))
  vi.stubGlobal('fetch', fetcher)
  await expect(readPlannerMembers()).rejects.toThrow('数据或模型已更新，请重新预检')
  await expect(readPlannerMembers()).rejects.toThrow('请求失败，请稍后重试')
})
