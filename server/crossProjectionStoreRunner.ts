import { existsSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import type { CrossProjectionSnapshot } from './crossProjectionEngine.ts'
import type { CrossProjectionPaths } from './crossProjectionVersion.ts'
import type { CrossProjectionPublication, StoredCrossProjection } from './crossProjectionStore.ts'

export type CrossProjectionStoreTask =
  | { operation: 'display'; file: string }
  | { operation: 'snapshot'; file: string; generationId: string }
  | { operation: 'publish'; file: string; paths: CrossProjectionPaths; publication: CrossProjectionPublication }

export function runCrossProjectionStore(task: CrossProjectionStoreTask & { operation: 'display' }, signal?: AbortSignal): Promise<StoredCrossProjection | null>
export function runCrossProjectionStore(task: CrossProjectionStoreTask & { operation: 'snapshot' }, signal?: AbortSignal): Promise<CrossProjectionSnapshot | null>
export function runCrossProjectionStore(task: CrossProjectionStoreTask & { operation: 'publish' }, signal?: AbortSignal): Promise<string | null>
export function runCrossProjectionStore(task: CrossProjectionStoreTask, signal?: AbortSignal): Promise<unknown> {
  const bundled = new URL('./crossProjectionStoreWorker.mjs', import.meta.url)
  const source = new URL('./crossProjectionStoreWorker.ts', import.meta.url)
  const url = existsSync(bundled) ? bundled : source
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('cross_projection_closed')); return }
    const worker = new Worker(url, {
      workerData: task, execArgv: url.pathname.endsWith('.ts') ? ['--experimental-strip-types'] : [],
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
    })
    let settled = false
    const done = (error?: Error, value?: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
      void worker.terminate().then(() => error ? reject(error) : resolve(value), () => reject(new Error('cross_projection_store_failed')))
    }
    const abort = () => done(new Error('cross_projection_closed'))
    const timeout = setTimeout(() => done(new Error('cross_projection_store_timeout')), 60_000)
    timeout.unref()
    signal?.addEventListener('abort', abort, { once: true })
    worker.once('message', (message: { ok: boolean; result?: unknown }) => (
      message.ok ? done(undefined, message.result) : done(new Error('cross_projection_store_failed'))
    ))
    worker.once('error', () => done(new Error('cross_projection_store_failed')))
    worker.once('exit', () => { if (!settled) done(new Error('cross_projection_store_exited')) })
  })
}
