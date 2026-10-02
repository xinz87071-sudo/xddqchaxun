import { existsSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import type { CrossProjectionBuild } from './crossProjectionEngine.ts'
import type { CrossProjectionPaths } from './crossProjectionVersion.ts'

export function runCrossProjectionWorker(paths: CrossProjectionPaths, signal?: AbortSignal): Promise<CrossProjectionBuild> {
  const bundled = new URL('./crossProjectionWorker.mjs', import.meta.url)
  const source = new URL('./crossProjectionWorker.ts', import.meta.url)
  const url = existsSync(bundled) ? bundled : source
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('cross_projection_closed')); return }
    const worker = new Worker(url, {
      workerData: paths,
      execArgv: url.pathname.endsWith('.ts') ? ['--experimental-strip-types'] : [],
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
    })
    let settled = false
    const done = (error?: Error, value?: CrossProjectionBuild) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
      // Do not allow the next cache build to start until this worker has
      // actually exited (including its SQLite/file handles on Windows).
      void worker.terminate().then(() => {
        if (error) reject(error)
        else resolve(value!)
      }, () => reject(new Error('cross_projection_worker_failed')))
    }
    const abort = () => done(new Error('cross_projection_closed'))
    const timeout = setTimeout(() => done(new Error('cross_projection_timeout')), 60_000)
    timeout.unref()
    signal?.addEventListener('abort', abort, { once: true })
    worker.once('message', (message: { ok: boolean; result?: CrossProjectionBuild }) => {
      if (message.ok && message.result) done(undefined, message.result)
      else done(new Error('cross_projection_build_failed'))
    })
    worker.once('error', () => done(new Error('cross_projection_worker_failed')))
    worker.once('exit', () => { if (!settled) done(new Error('cross_projection_worker_exited')) })
  })
}
