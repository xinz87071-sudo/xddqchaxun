import type { IncomingMessage, ServerResponse } from 'node:http'
import { plannerMergeFields, validMergeDate } from '../shared/alliancePlanner.ts'
import type { PlannerJob, PlannerRosterMember, PlannerReadiness, PlannerTarget } from '../shared/alliancePlanner.ts'
import { hasPremiumAccess } from '../src/auth/access.ts'
import type { GuildAccessUser } from './guildAccess.ts'
import { createPlannerJobs, parsePlannerRequest, plannerFailureCode } from './alliancePlannerJobs.ts'
import { PlannerProcessError } from './plannerJsonProcess.ts'

const errorStatus: Record<string, number> = { admin_required: 403, invalid_guild_target: 400,
  guild_target_required: 403, guild_not_found: 404, own_guild_required: 403, planner_busy: 409, planner_closed: 503, planner_job_not_found: 404,
  planner_user_busy: 409, planner_cancelled: 409, planner_unavailable: 503, planner_invalid_input: 400, planner_input_limit: 413, planner_timeout: 408 }

/** This reader owns and removes all listeners, including disconnect and timeout. */
async function readBody(req: IncomingMessage): Promise<unknown> {
  if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] ?? ''))) throw new PlannerProcessError('planner_invalid_input')
  if (Number(req.headers['content-length'] ?? 0) > 65536) throw new PlannerProcessError('planner_input_limit')
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []; let size = 0
    const cleanup = () => { clearTimeout(timer); req.removeListener('data', data); req.removeListener('end', end); req.removeListener('aborted', aborted); req.removeListener('error', aborted) }
    const fail = (code: string) => { cleanup(); reject(new PlannerProcessError(code)); req.resume() }
    const data = (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); size += bytes.length
      if (size > 65536) fail('planner_input_limit'); else chunks.push(bytes)
    }
    const end = () => { cleanup(); try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch { reject(new PlannerProcessError('planner_invalid_input')) } }
    const aborted = () => fail('planner_cancelled')
    const timer = setTimeout(() => fail('planner_timeout'), 10000); timer.unref()
    req.on('data', data); req.once('end', end); req.once('aborted', aborted); req.once('error', aborted)
    if (req.aborted || req.destroyed) aborted()
  })
}

export function createAlliancePlannerRouteHandler(options: {
  inspect(target: PlannerTarget, signal?: AbortSignal): Promise<PlannerReadiness>
  members?(target: PlannerTarget, signal?: AbortSignal, quota?: number[]): Promise<{ readiness: PlannerReadiness; members: PlannerRosterMember[]; currentQuota: number[] | null }>
  jobs?: ReturnType<typeof createPlannerJobs>
  saved?(owner: number, target?: PlannerTarget): PlannerJob | null
  resolveTarget(user: GuildAccessUser, url: URL): Promise<PlannerTarget>
  sendJson(res: ServerResponse, status: number, value: unknown): void
  allowRead(req: IncomingMessage, res: ServerResponse): boolean
  allowProgress?(req: IncomingMessage, res: ServerResponse, owner: number): boolean
  allowStart?(req: IncomingMessage, res: ServerResponse): boolean
  audit(req: IncomingMessage, user: GuildAccessUser, detail: Record<string, unknown>): void
}) {
  return async ({ req, res, url, user }: { req: IncomingMessage; res: ServerResponse; url: URL; user: (GuildAccessUser & { id?: number }) | null }): Promise<boolean> => {
    const root = '/local-data/alliance-planner'
    if (url.pathname !== root && !url.pathname.startsWith(root + '/')) return false
    const send = (status: number, error: string) => { options.sendJson(res, status, { error }); return true }
    if (!user) return send(401, 'authentication_required')
    if (!hasPremiumAccess(user.role)) return send(403, 'membership_required')
    const readiness = url.pathname === root + '/readiness'
    const members = url.pathname === root + '/members' && Boolean(options.members)
    const start = url.pathname === root + '/jobs' && Boolean(options.jobs)
    const saved = url.pathname === root + '/saved' && Boolean(options.saved)
    const match = url.pathname.match(/^\/local-data\/alliance-planner\/jobs\/([a-f0-9-]{36})$/)
    const jobId = options.jobs && match ? match[1] : null
    if (!readiness && !members && !start && !jobId && !saved) return send(404, 'planner_route_not_found')
    const methods = start ? ['POST'] : jobId ? ['GET','DELETE'] : ['GET']
    if (!methods.includes(req.method ?? '')) { res.setHeader('Allow', methods.join(', ')); return send(405, 'method_not_allowed') }
    const keys = [...url.searchParams.keys()]
    if (keys.some(key => !['regionId', 'unionId', 'mergeMonth', 'mergeDate', ...(members ? ['quota'] : [])].includes(key)) || keys.length !== new Set(keys).size) return send(400, 'planner_invalid_input')
    const mergeMonth = url.searchParams.get('mergeMonth')
    const mergeDate = url.searchParams.get('mergeDate')
    if ((mergeDate !== null && (mergeMonth !== null || !validMergeDate(mergeDate)))
      || (mergeMonth !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(mergeMonth))
      || ((mergeDate || mergeMonth) && (!keys.includes('regionId') || !keys.includes('unionId')))) return send(400, 'planner_invalid_input')
    const resolve = async (): Promise<PlannerTarget> => ({
      ...await options.resolveTarget(user, url), ...(mergeDate ? plannerMergeFields(mergeDate) : mergeMonth ? {mergeMonth} : {}),
    })
    let quota: number[] | undefined
    if (members && url.searchParams.has('quota')) {
      const value = url.searchParams.get('quota')!
      if (!/^(0|[1-9][0-9]{0,2})(,(0|[1-9][0-9]{0,2})){3}$/.test(value)) return send(400, 'planner_invalid_input')
      quota = value.split(',').map(Number)
      if (quota.some(n => n > 200)) return send(400, 'planner_invalid_input')
    }
    if (jobId && req.method === 'GET' && options.allowProgress && user.id) {
      if (!options.allowProgress(req,res,user.id)) return true
    } else {
      const allow = req.method === 'GET' ? options.allowRead : options.allowStart ?? options.allowRead
      if (!allow(req, res)) return true
    }
    const controller = new AbortController()
    let disconnected = false
    const abort = () => { disconnected = true; controller.abort() }
    const closed = () => { if (!res.writableEnded) abort() }
    req.once('aborted', abort); res.once('close', closed)
    try {
      if (req.aborted || res.destroyed) { abort(); return true }
      if (saved) {
        if (!Number.isSafeInteger(user.id) || user.id! < 1) return send(401, 'authentication_required')
        const explicit = keys.length ? await resolve() : undefined
        const job = options.saved!(user.id!, explicit)
        if (job) {
          const targetUrl = new URL(url)
          targetUrl.searchParams.set('regionId', String(job.target.regionId))
          targetUrl.searchParams.set('unionId', job.target.unionId)
          const allowed = explicit ?? await options.resolveTarget(user, targetUrl)
          if (allowed.regionId !== job.target.regionId || allowed.unionId !== job.target.unionId || allowed.mergeMonth !== job.target.mergeMonth || allowed.mergeDate !== job.target.mergeDate) return send(404, 'planner_job_not_found')
        }
        if (!disconnected && !res.destroyed) {
          res.setHeader('Cache-Control','private, no-store')
          options.audit(req,user,{action:'saved',status:job ? 'found' : 'empty'})
          options.sendJson(res,200,{job})
        }
        return true
      }
      const target = await resolve()
      if (disconnected) return true
      let result: unknown, status = 200
      if (start || jobId) {
        if (!Number.isSafeInteger(user.id) || user.id! < 1) return send(401, 'authentication_required')
        if (start) {
          const body = await readBody(req)
          if (disconnected || res.destroyed) return true
          const input = parsePlannerRequest(body)
          if (target.mergeMonth && input.mode !== 'named') return send(400, 'planner_invalid_input')
          result = options.jobs!.start(user.id!, target, input); status = 202
        } else {
          const job = options.jobs!.get(user.id!, jobId!, user.role === 'admin')
          if (!job || job.target.regionId !== target.regionId || job.target.unionId !== target.unionId || job.target.mergeMonth !== target.mergeMonth || job.target.mergeDate !== target.mergeDate) return send(404, 'planner_job_not_found')
          result = req.method === 'DELETE' ? options.jobs!.cancel(user.id!, jobId!) : job
        }
      } else result = members ? await options.members!(target, controller.signal, quota) : await options.inspect(target, controller.signal)
      if (!disconnected && !res.destroyed) {
        const report = result as { status?: string; error?: string; issues?: Array<{ code: string }>; snapshotVersion?: string }
        options.audit(req, user, { action: readiness ? 'readiness' : members ? 'members' : req.method,
          regionId: target.regionId, unionId: target.unionId, status: report.status ?? 'read',
          ...(jobId && report.status === 'failed' ? {code:plannerFailureCode(report.error)} : {}),
          issues: report.issues?.map(i => i.code), snapshotVersion: report.snapshotVersion })
        options.sendJson(res, status, result)
      }
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        && Object.hasOwn(errorStatus, error.code) ? error.code : 'planner_unavailable'
      if (!disconnected && !res.destroyed) {
        options.audit(req, user, { status: 'failed', code }); options.sendJson(res, errorStatus[code], { error: code })
      }
    } finally { req.removeListener('aborted', abort); res.removeListener('close', closed) }
    return true
  }
}
