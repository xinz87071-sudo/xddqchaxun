import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn, type SpawnOptions } from 'node:child_process'
import type { IncomingMessage } from 'node:http'
import { ManualCaptchaBroker } from './manualCaptchaBroker.ts'
import { MANUAL_JSON_CAPTCHA_HEADER, manualJsonCaptchaAccountId } from '../shared/manualGameLogin.ts'

export interface GameLoginActor { id: number; role: string }

/** Request identity is inherited by asynchronous launches, never by unrelated jobs. */
const actors = new AsyncLocalStorage<GameLoginActor & { manualAccountId?: string }>()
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
  // The solver may spend up to 180s, with up to another 60s for local
  // admission/queueing. Every task type uses the same automatic flow.
  return 240_000
}

/** Only the new, explicit single-account administrator action grants manual mode. */
export async function withGameLoginRequest<T>(
  req: Pick<IncomingMessage, 'method' | 'url' | 'headers'>,
  actor: GameLoginActor | null,
  operation: () => T,
): Promise<Awaited<T>> {
  const accountId = actor?.role === 'admin' && req.headers.authorization === undefined
    ? manualJsonCaptchaAccountId(req.method, req.url, req.headers[MANUAL_JSON_CAPTCHA_HEADER]) : null
  if (accountId && actor) {
    await manualCaptchaBroker.start()
    return await actors.run({ id: actor.id, role: actor.role, manualAccountId: accountId }, operation)
  }
  if (actor && (actor.role === 'admin' || actor.role === 'member')) {
    return await withGameLoginActor(actor, operation)
  }
  return await withoutManualGameLogin(operation)
}

/**
 * Preserve spawn's stdio overloads and child options while enforcing automatic
 * CAPTCHA by default. An explicitly opted-in, account-bound JSON refresh may
 * receive a fresh manual capability; no legacy/process capability is trusted.
 */
export const spawnWithManualCaptcha = ((command: string, args: readonly string[], options: SpawnOptions = {}) => {
  const environment = { ...(options.env ?? process.env) }
  environment.XDDQ_CAPTCHA_MODE = 'auto'
  delete environment.XDDQ_MANUAL_CAPTCHA_URL
  delete environment.XDDQ_MANUAL_CAPTCHA_TOKEN
  const actor = actors.getStore()
  const argument = (flag: string) => {
    const index = args.indexOf(flag)
    return index >= 0 && args.lastIndexOf(flag) === index ? args[index + 1] : undefined
  }
  const accountId = argument('--account-id')
  const jobId = argument('--job-id')
  const isGateway = args[0]?.replaceAll('\\', '/').split('/').at(-1) === 'login_gateway.py'
  if (!actor?.manualAccountId || actor.manualAccountId !== accountId || !jobId || !isGateway) {
    return spawn(command, args, { ...options, env: environment })
  }
  const session = manualCaptchaBroker.createSession({ ownerUserId: actor.id, source: '登录 JSON 刷新', jobId })
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    session.close()
  }
  try {
    const child = spawn(command, args, { ...options, env: {
      ...environment, ...session.environment, XDDQ_CAPTCHA_MODE: 'manual',
    } })
    child.once('exit', close)
    child.once('error', close)
    child.once('close', close)
    return child
  } catch (error) {
    close()
    throw error
  }
}) as typeof spawn

/** Generic aliases for new call sites; legacy names remain API-compatible. */
export const automaticCaptchaWaitBudgetMs = manualCaptchaWaitBudgetMs
export const spawnWithAutomaticCaptcha = spawnWithManualCaptcha
