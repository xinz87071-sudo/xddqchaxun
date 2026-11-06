import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it } from 'vitest'
import { createAlliancePlannerRouteHandler } from './alliancePlannerRoutes.ts'
import { createPlannerJobs } from './alliancePlannerJobs.ts'
import { resolveGuildTrendTarget } from './guildAccess.ts'
import type { PlannerReadiness } from '../shared/alliancePlanner.ts'

it('serves bounded owned jobs and blocks untrusted readiness, foreign targets and oversized bodies', async () => {
  const target = { regionId: 101, unionId: 'synthetic-a' }
  const report = { status: 'blocked', issues: [{ code: 'growth_unavailable', message: '未启用' }] } as PlannerReadiness
  let runs = 0
  const jobs = createPlannerJobs({ prepare: async () => ({ readiness: report }), run: async () => { runs++; throw Error('must not run') } })
  const handler = createAlliancePlannerRouteHandler({ inspect: async () => report, jobs,
    members: async () => ({ readiness: report, members: [], currentQuota: null }),
    sendJson: (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)) },
    allowRead: () => true, allowStart: () => true, audit: () => undefined,
    resolveTarget: async (user, url) => {
      const r = resolveGuildTrendTarget(user, { regionId: url.searchParams.get('regionId') ?? undefined, unionId: url.searchParams.get('unionId') ?? undefined })
      if (!r.ok) throw Object.assign(Error(), { code: r.error })
      return { regionId: r.regionId, unionId: r.unionId }
    },
  })
  const server = createServer((req, res) => { void handler({ req, res, url: new URL(req.url!, 'http://localhost'),
    user: { id: Number(req.headers['x-user'] ?? 1), role: req.headers['x-role'] === 'member' ? 'member' : 'admin', region_id: 101, union_id: req.headers['x-binding'] as string ?? target.unionId } }) })
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/local-data/alliance-planner`
  const input = { snapshotVersion: 'a'.repeat(64), mode: 'counts', counts: [0,0,0,0,1], namedIds: [], protectedIds: [], capacity: 65, currentQuota: null }
  const start = (body: unknown, suffix = '') => fetch(base + '/jobs' + suffix, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  try {
    expect((await start({ ...input, ready: true })).status).toBe(400)
    expect((await fetch(base + '/jobs?regionId=102&unionId=foreign', { method: 'POST', headers: { 'x-role': 'member', 'Content-Type': 'application/json' }, body: JSON.stringify(input) })).status).toBe(403)
    expect((await start({ data: 'x'.repeat(65536) })).status).toBe(413)
    const response = await start(input)
    expect(response.status).toBe(202)
    const job = await response.json() as { id: string }
    expect((await fetch(base + '/jobs/' + job.id, { headers: { 'x-user': '2', 'x-role': 'member' } })).status).toBe(403)
    expect((await fetch(base + '/jobs/' + job.id, { headers: { 'x-user': '2' } })).status).toBe(200)
    expect((await fetch(base + '/jobs/' + job.id, { headers: { 'x-binding': 'new-binding' } })).status).toBe(404)
    const read = await fetch(base + '/jobs/' + job.id)
    expect((await read.json() as { status: string }).status).toBe('blocked')
    expect((await fetch(base + '/jobs/' + job.id, { method: 'DELETE', headers: { 'x-user': '2' } })).status).toBe(404)
    expect((await fetch(base + '/members?quota=1,2,3,4')).status).toBe(200)
    expect((await fetch(base + '/members?quota=1,2,3')).status).toBe(400)
    expect(runs).toBe(0)
  } finally { await jobs.close(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())) }
})
