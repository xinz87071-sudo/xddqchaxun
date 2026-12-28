import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { expect, it, vi } from 'vitest'
import type { PlannerReadiness, PlannerTarget } from '../shared/alliancePlanner.ts'
import type { GuildAccessUser } from './guildAccess.ts'
import { isMiniAllowedLocalDataPath } from './miniDataPaths.ts'
import { createAlliancePlannerRouteHandler } from './alliancePlannerRoutes.ts'
import { createPlannerJobs } from './alliancePlannerJobs.ts'
import { PlannerProcessError } from './plannerJsonProcess.ts'

const member: GuildAccessUser = { role: 'member', region_id: 101, union_id: 'test-a' }
const admin: GuildAccessUser = { ...member, role: 'admin' }
const base = '/local-data/alliance-planner/readiness'
function fixture(jobs?: ReturnType<typeof createPlannerJobs>) {
  const inspect = vi.fn(async (_target: PlannerTarget, _signal?: AbortSignal): Promise<PlannerReadiness> => { throw Object.assign(new Error('private-path'), { code: 'planner_unavailable' }) })
  const sendJson = vi.fn(), audit = vi.fn(), allowRead = vi.fn(() => true)
  const allowProgress = vi.fn(() => true)
  const handler = createAlliancePlannerRouteHandler({ inspect, sendJson, audit, allowRead, allowProgress, jobs,
    resolveTarget: async (user, url) => {
      const requestedRegionId = String(url.searchParams.get('regionId') ?? '').trim()
      const requestedUnionId = String(url.searchParams.get('unionId') ?? '').trim()
      let regionId: number, unionId: string
      if (requestedRegionId || requestedUnionId) {
        if (!/^[1-9][0-9]*$/.test(requestedRegionId) || !/^[A-Za-z0-9._~-]{1,128}$/.test(requestedUnionId)) {
          throw Object.assign(new Error('private'), { code: 'invalid_guild_target' })
        }
        regionId = Number(requestedRegionId); unionId = requestedUnionId
      } else {
        regionId = Number(user.region_id); unionId = String(user.union_id ?? '').trim()
        if (!Number.isSafeInteger(regionId) || regionId <= 0 || !/^[A-Za-z0-9._~-]{1,128}$/.test(unionId)) {
          throw Object.assign(new Error('private'), { code: 'guild_target_required' })
        }
      }
      return { regionId, unionId }
    } })
  const request = async (method = 'GET', user: (GuildAccessUser & {id?:number}) | null = admin, pathname = base) => {
    const req = Object.assign(new EventEmitter(), { method }) as IncomingMessage
    const res = Object.assign(new EventEmitter(), { writableEnded: false, destroyed: false, setHeader: vi.fn() }) as unknown as ServerResponse
    const handled = await handler({ req, res, user, url: new URL('http://127.0.0.1' + pathname) })
    return { handled, status: sendJson.mock.calls.at(-1)?.[1], body: sendJson.mock.calls.at(-1)?.[2], req, res }
  }
  return { request, inspect, sendJson, audit, allowRead, allowProgress, handler }
}
it('authorizes members and administrators before touching planner data', async () => {
  const f = fixture()
  expect((await f.request('GET', null)).status).toBe(401)
  expect((await f.request('GET', { ...member, role:'user' }, base + '?regionId=102&unionId=foreign')).status).toBe(403)
  expect(f.inspect).not.toHaveBeenCalled()
  expect((await f.request('GET', admin)).status).toBe(503)
  expect(f.inspect.mock.calls[0][0]).toEqual({ regionId: 101, unionId: 'test-a' })
  await f.request('GET', member, base + '?regionId=102&unionId=other')
  expect(f.inspect.mock.calls[1][0]).toEqual({ regionId: 102, unionId: 'other' })
  expect((await f.request('GET', { ...admin, region_id: 0, union_id: '' })).status).toBe(403)
  expect(f.sendJson.mock.calls.at(-1)?.[2]).toEqual({ error: 'guild_target_required' })
})
it('audits only a public error code for a failed asynchronous job', async () => {
  const jobs = createPlannerJobs({
    prepare: async () => { throw new PlannerProcessError('planner_invalid_result') },
    run: async () => { throw new Error('must not run') },
  })
  const job = jobs.start(1, {regionId:101,unionId:'test-a'}, {
    mode:'counts', counts:[0,0,0,0,1], currentQuota:null, protectedIds:[], namedIds:[],
    capacity:65, snapshotVersion:'a'.repeat(64), holdGrowthPercent:1.5, budgetMs:5000,
  })
  await vi.waitFor(() => expect(jobs.get(1,job.id)?.status).toBe('failed'))
  const f = fixture(jobs)
  await f.request('GET', { ...admin, id:1 }, '/local-data/alliance-planner/jobs/' + job.id)
  expect(f.allowProgress).toHaveBeenCalledWith(expect.anything(),expect.anything(),1)
  expect(f.allowRead).not.toHaveBeenCalled()
  expect(f.audit.mock.calls.at(-1)?.[2]).toEqual({action:'GET',regionId:101,unionId:'test-a',
    status:'failed',code:'planner_invalid_result'})
  await jobs.close()
})
it('reserves its namespace and never turns jobs into a proxy', async () => {
  const f = fixture()
  expect((await f.request('POST')).status).toBe(405)
  expect((await f.request('POST', admin, '/local-data/alliance-planner/jobs')).status).toBe(404)
  expect((await f.request('GET', admin, '/local-data/alliance-planner')).status).toBe(404)
  expect((await f.request('GET', admin, base + '?dbPath=private')).status).toBe(400)
  expect(f.inspect).not.toHaveBeenCalled()
})
it('maps safe service failures and limits expensive reads', async () => {
  const f = fixture()
  expect((await f.request()).status).toBe(503)
  expect(JSON.stringify(f.sendJson.mock.calls)).not.toContain('private-path')
  f.inspect.mockRejectedValueOnce(Object.assign(new Error('private'), { code: 'planner_busy' }))
  expect((await f.request()).status).toBe(409)
  f.allowRead.mockReturnValue(false)
  expect((await f.request()).handled).toBe(true)
  expect(f.inspect).toHaveBeenCalledTimes(2)
})
it('passes an administrator-selected explicit target but never trusts readiness inputs', async () => {
  const f = fixture()
  await f.request('GET', admin, base + '?regionId=102&unionId=other')
  expect(f.inspect.mock.calls[0][0]).toEqual({ regionId: 102, unionId: 'other' })
  expect((await f.request('GET', admin, base + '?regionId=102')).status).toBe(400)
  expect((await f.request('GET', admin, base + '?regionId=101&unionId=bad%20id')).status).toBe(400)
})
it('forwards one explicit merge month, never a client-supplied peer, threshold or duplicate month', async () => {
  const f = fixture()
  const url = base + '?regionId=101&unionId=test-a&mergeMonth='
  await f.request('GET', admin, url+'2027-01')
  expect(f.inspect.mock.calls[0][0]).toEqual({regionId:101,unionId:'test-a',mergeMonth:'2027-01'})
  for (const value of ['2027-13','2027-01&mergeMonth=2027-02','2027-01&peer=102','2027-01&estimate=100']) {
    expect((await f.request('GET', admin, url+value)).status).toBe(400)
  }
  expect(f.inspect).toHaveBeenCalledTimes(1)
})
it('accepts exact merge dates, normalizes month starts and rejects ambiguous or invalid dates', async () => {
  const f = fixture()
  const url = base + '?regionId=101&unionId=test-a&mergeDate='
  await f.request('GET',admin,url+'2027-01-16')
  expect(f.inspect.mock.calls[0][0]).toEqual({regionId:101,unionId:'test-a',mergeMonth:'2027-01',mergeDate:'2027-01-16'})
  await f.request('GET',admin,url+'2027-01-01')
  expect(f.inspect.mock.calls[1][0]).toEqual({regionId:101,unionId:'test-a',mergeMonth:'2027-01'})
  for (const value of ['2027-02-29','2027-01-00','2027-01-16&mergeMonth=2027-01','2027-01-16&mergeDate=2027-01-17']) {
    expect((await f.request('GET',admin,url+value)).status).toBe(400)
  }
})
it('allows mini readiness reads but not changes', () => {
  expect(isMiniAllowedLocalDataPath(base, 'GET')).toBe(true)
  expect(isMiniAllowedLocalDataPath(base, 'POST')).toBe(false)
})
it('aborts a live disconnected request and removes listeners', async () => {
  const f = fixture()
  let started!: () => void
  const active = new Promise<void>(resolve => { started = resolve })
  f.inspect.mockImplementation((_target, signal) => new Promise((_resolve, reject) => {
    signal!.addEventListener('abort', () => reject(Object.assign(new Error('private'), { code: 'planner_cancelled' })), { once: true })
    started()
  }))
  const req = Object.assign(new EventEmitter(), { method: 'GET' }) as IncomingMessage
  const res = Object.assign(new EventEmitter(), { writableEnded: false, destroyed: false }) as unknown as ServerResponse
  const task = f.handler({ req, res, user: admin, url: new URL('http://127.0.0.1' + base) })
  await active
  res.emit('close')
  await task
  expect(f.sendJson).not.toHaveBeenCalled()
  expect(res.listenerCount('close')).toBe(0)
  expect(req.listenerCount('aborted')).toBe(0)
})
it('rejects all non-member reads and writes before rate limits, target resolution or planner work', async () => {
  const f = fixture()
  for (const [method, route] of [['GET', '/saved'], ['GET', '/readiness'], ['GET', '/members'], ['POST', '/jobs'], ['GET', '/jobs/00000000-0000-0000-0000-000000000000'], ['DELETE', '/jobs/00000000-0000-0000-0000-000000000000']]) {
    const response = await f.request(method, { ...member, role:'user' }, '/local-data/alliance-planner' + route)
    expect(response.status).toBe(403)
    expect(response.body).toEqual({ error: 'membership_required' })
  }
  expect(f.inspect).not.toHaveBeenCalled()
  expect(f.allowRead).not.toHaveBeenCalled()
  expect(f.audit).not.toHaveBeenCalled()
})
