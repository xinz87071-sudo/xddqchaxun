import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn, type SpawnOptions } from 'node:child_process'
import type { IncomingMessage } from 'node:http'
import { ManualCaptchaBroker } from './manualCaptchaBroker.ts'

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
  // The solver may spend up to 180s, with up to another 60s for local
  // admission/queueing. Every task type uses the same automatic flow.
  return 240_000
}

/** Compatibility wrapper: request metadata no longer selects CAPTCHA mode. */
export async function withGameLoginRequest<T>(
  _req: Pick<IncomingMessage, 'method' | 'url' | 'headers'>,
  actor: GameLoginActor | null,
  operation: () => T,
): Promise<Awaited<T>> {
  // Keep request/actor context behavior for existing callers, but request
  // headers and route metadata no longer select a manual CAPTCHA path.
  if (actor && (actor.role === 'admin' || actor.role === 'member')) {
    return await withGameLoginActor(actor, operation)
  }
  return await withoutManualGameLogin(operation)
}

/**
 * Preserve spawn's stdio overloads and child options while enforcing automatic
 * CAPTCHA for every Node-launched task. The legacy export name remains for
 * existing callers; manual broker capabilities are never passed to children.
 */
export const spawnWithManualCaptcha = ((command: string, args: readonly string[], options: SpawnOptions = {}) => {
  const environment = { ...(options.env ?? process.env) }
  environment.XDDQ_CAPTCHA_MODE = 'auto'
  delete environment.XDDQ_MANUAL_CAPTCHA_URL
  delete environment.XDDQ_MANUAL_CAPTCHA_TOKEN
  return spawn(command, args, { ...options, env: environment })
}) as typeof spawn

/** Generic aliases for new call sites; legacy names remain API-compatible. */
export const automaticCaptchaWaitBudgetMs = manualCaptchaWaitBudgetMs
export const spawnWithAutomaticCaptcha = spawnWithManualCaptcha
