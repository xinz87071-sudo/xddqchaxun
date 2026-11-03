import type { IncomingMessage, ServerResponse } from 'node:http'
import type { PlannerReadiness, PlannerTarget } from '../shared/alliancePlanner.ts'
import type { GuildAccessUser } from './guildAccess.ts'

const errorStatus: Record<string, number> = { admin_required: 403, invalid_guild_target: 400, guild_target_required: 403,
  guild_not_found: 404, own_guild_required: 403, planner_busy: 409, planner_closed: 503,
  planner_cancelled: 409, planner_unavailable: 503, planner_invalid_input: 400 }
export function createAlliancePlannerRouteHandler(options: {
  inspect(target: PlannerTarget, signal?: AbortSignal): Promise<PlannerReadiness>
  resolveTarget(user: GuildAccessUser, url: URL): Promise<PlannerTarget>
  sendJson(res: ServerResponse, status: number, value: unknown): void
  allowRead(req: IncomingMessage, res: ServerResponse): boolean
  audit(req: IncomingMessage, user: GuildAccessUser, detail: Record<string, unknown>): void
}) {
  return async ({ req, res, url, user }: { req: IncomingMessage; res: ServerResponse; url: URL; user: GuildAccessUser | null }): Promise<boolean> => {
    const root = '/local-data/alliance-planner'
    if (url.pathname !== root && !url.pathname.startsWith(root + '/')) return false
    const send = (status: number, error: string) => { options.sendJson(res, status, { error }); return true }
    if (!user) return send(401, 'authentication_required')
    if (user.role !== 'admin' && user.role !== 'member') return send(403, 'membership_required')
    if (url.pathname !== root + '/readiness') return send(404, 'planner_route_not_found')
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return send(405, 'method_not_allowed') }
    const keys = [...url.searchParams.keys()]
    if (keys.some(key => !['regionId', 'unionId'].includes(key)) || keys.length !== new Set(keys).size) return send(400, 'planner_invalid_input')
    if (!options.allowRead(req, res)) return true
    const controller = new AbortController()
    let disconnected = false
    const abort = () => { disconnected = true; controller.abort() }
    const closed = () => { if (!res.writableEnded) abort() }
    req.once('aborted', abort)
    res.once('close', closed)
    try {
      if (req.aborted || res.destroyed) { abort(); return true }
      const target = await options.resolveTarget(user, url)
      if (disconnected) return true
      const result = await options.inspect(target, controller.signal)
      if (!disconnected && !res.destroyed) {
        options.audit(req, user, { regionId: target.regionId, unionId: target.unionId,
          status: result.status, issues: result.issues.map(i => i.code), snapshotVersion: result.snapshotVersion })
        options.sendJson(res, 200, result)
      }
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        && Object.hasOwn(errorStatus, error.code) ? error.code : 'planner_unavailable'
      if (!disconnected && !res.destroyed) {
        options.audit(req, user, { status: 'failed', code })
        options.sendJson(res, errorStatus[code], { error: code })
      }
    } finally {
      req.removeListener('aborted', abort)
      res.removeListener('close', closed)
    }
    return true
  }
}
