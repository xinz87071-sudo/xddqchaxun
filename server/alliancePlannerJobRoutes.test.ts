import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it } from 'vitest'
import { createAlliancePlannerRouteHandler } from './alliancePlannerRoutes.ts'
import { createPlannerJobs } from './alliancePlannerJobs.ts'
import type { PlannerReadiness } from '../shared/alliancePlanner.ts'

it('serves bounded owned jobs and blocks untrusted readiness, foreign jobs and oversized bodies', async () => {
  const target = { regionId: 101, unionId: 'synthetic-a' }
  const report = { status: 'blocked', issues: [{ code: 'growth_unavailable', message: '未启用' }] } as PlannerReadiness
  let runs = 0
  const jobs = createPlannerJobs({ prepare: async () => ({ readiness: report }), run: async () => { runs++; throw Error('must not run') } })
  const handler = createAlliancePlannerRouteHandler({ inspect: async () => report, jobs,
    members: async () => ({ readiness: report, members: [], currentQuota: null }),
    sendJson: (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)) },
    allowRead: () => true, allowStart: () => true, audit: () => undefined,
    resolveTarget: async (user, url) => ({
      regionId:Number(url.searchParams.get('regionId') ?? user.region_id), unionId:url.searchParams.get('unionId') ?? user.union_id,
    }),
  })
  const server = createServer((req, res) => { void handler({ req, res, url: new URL(req.url!, 'http://localhost'),
    user: { id: Number(req.headers['x-user'] ?? 1), role: req.headers['x-role'] === 'member' ? 'member' : 'admin', region_id: 101, union_id: req.headers['x-binding'] as string ?? target.unionId } }) })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/local-data/alliance-planner`
  const input = { snapshotVersion: 'a'.repeat(64), mode: 'counts', counts: [0,0,0,0,1], namedIds: [], protectedIds: [], capacity: 65, currentQuota: null }
  const start = (body: unknown, suffix = '') => fetch(base + '/jobs' + suffix, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  try {
    expect((await start({ ...input, ready: true })).status).toBe(400)
    expect((await start({ data: 'x'.repeat(65536) })).status).toBe(413)
    const response = await fetch(base + '/jobs', {method:'POST',headers:{'x-role':'member','Content-Type':'application/json'},body:JSON.stringify(input)})
    expect(response.status).toBe(202)
    const job = await response.json() as { id: string }
    for (const method of ['GET','DELETE']) {
      expect((await fetch(base + '/jobs/' + job.id, { method, headers: { 'x-user': '2', 'x-role': 'member' } })).status).toBe(404)
    }
    expect((await fetch(base + '/jobs/' + job.id, { headers: { 'x-user': '2' } })).status).toBe(200)
    expect((await fetch(base + '/jobs/' + job.id, { headers: { 'x-binding': 'new-binding' } })).status).toBe(404)
    const read = await fetch(base + '/jobs/' + job.id, {headers:{'x-role':'member'}})
    expect((await read.json() as { status: string }).status).toBe('blocked')
    expect((await fetch(base + '/jobs/' + job.id, { method: 'DELETE', headers: { 'x-user': '2' } })).status).toBe(404)
    expect((await fetch(base + '/members?quota=1,2,3,4')).status).toBe(200)
    expect((await fetch(base + '/members?quota=1,2,3')).status).toBe(400)
    expect(runs).toBe(0)
  } finally { await jobs.close(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())) }
})
