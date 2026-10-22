import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn, type SpawnOptions } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { IncomingMessage } from 'node:http'
import { ManualCaptchaBroker } from './manualCaptchaBroker.ts'
import { isManualGameLoginTask, MANUAL_GAME_LOGIN_HEADER } from '../shared/manualGameLogin.ts'

export interface GameLoginActor { id: number; role: string }

/** Request identity is inherited by asynchronous launches, never by unrelated jobs. */
const actors = new AsyncLocalStorage<GameLoginActor>()
export const manualCaptchaBroker = new ManualCaptchaBroker()

export function withGameLoginActor<T>(actor: GameLoginActor | null, operation: () => T): T {
  return actor && (actor.role === 'admin' || actor.role === 'member')
    ? actors.run({ id: actor.id, role: actor.role }, operation)
    : actors.exit(operation)
}

/** Automatic/background work must not inherit an interactive parent's capability. */
export function withoutManualGameLogin<T>(operation: () => T): T {
  return actors.exit(operation)
}

export function manualCaptchaWaitBudgetMs(): number {
  return actors.getStore() ? 180_000 : 0
}

/** No marker (including old API callers) means the original off/protocol path. */
export async function withGameLoginRequest<T>(
  req: Pick<IncomingMessage, 'method' | 'url' | 'headers'>,
  actor: GameLoginActor | null,
  operation: () => T,
): Promise<Awaited<T>> {
  const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
  const manual = isManualGameLoginTask(req.method, pathname, req.headers[MANUAL_GAME_LOGIN_HEADER.toLowerCase()])
  if (!manual || !actor || (actor.role !== 'admin' && actor.role !== 'member')) {
    return await withoutManualGameLogin(operation)
  }
  await manualCaptchaBroker.start()
  return await withGameLoginActor(actor, operation)
}

const SOURCES: Record<string, string> = {
  'login_gateway.py': '刷新登录 JSON',
  'collect_guild_overview.py': '妖盟活动查询',
  'collect_jiuyou_admin_groups.py': '九幽采集',
  'collect_jiuyou_all_groups.py': '九幽批量采集',
  'collect_guixu_admin.py': '归墟采集',
  'daily_update_cross_regions.py': '跨服与评级更新',
  'collect_full_union_pool.py': '全服妖盟采集',
  'collect_full_member_pool.py': '全服成员采集',
  'collect_manual_rating_account.py': '手动补评级',
  'collect_manual_rating_backfill.py': '批量补评级',
  'collect_rating_account.py': '评级账号采集',
}

/** Preserve spawn's stdio overloads. No command, credentials or full args enter broker status. */
export const spawnWithManualCaptcha = ((command: string, args: readonly string[], options: SpawnOptions = {}) => {
  const actor = actors.getStore()
  const environment = { ...(options.env ?? process.env) }
  // Do not inherit another child/server instance's private capability.
  delete environment.XDDQ_MANUAL_CAPTCHA_URL
  delete environment.XDDQ_MANUAL_CAPTCHA_TOKEN
  let session: ReturnType<ManualCaptchaBroker['createSession']> | undefined
  const script = args.find(value => value.endsWith('.py'))
  const scriptSource = SOURCES[path.basename(script ?? '')]
  // Read-only database/export/MuMu helpers do not perform channel authentication.
  if (actor && scriptSource) {
    const source = scriptSource
    const jobIndex = args.indexOf('--job-id')
    const candidate = jobIndex >= 0 ? args[jobIndex + 1] : ''
    const jobId = candidate && /^[A-Za-z0-9_-]{1,128}$/.test(candidate) ? candidate : randomUUID()
    session = manualCaptchaBroker.createSession({ ownerUserId: actor.id, source, jobId })
    Object.assign(environment, session.environment)
  }
  try {
    const child = spawn(command, args, { ...options, env: environment })
    child.once('error', () => session?.close())
    child.once('exit', () => session?.close())
    child.once('close', () => session?.close())
    return child
  } catch (error) {
    session?.close()
    throw error
  }
}) as typeof spawn
