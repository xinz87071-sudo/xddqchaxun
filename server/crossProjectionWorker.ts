import { parentPort, workerData } from 'node:worker_threads'
import { buildCrossProjection } from './crossProjectionEngine.ts'
import type { CrossProjectionPaths } from './crossProjectionVersion.ts'

try {
  const result = await buildCrossProjection(workerData as CrossProjectionPaths)
  parentPort?.postMessage({ ok: true, result })
} catch {
  // Do not send source data, paths, SQL or private environment in diagnostics.
  parentPort?.postMessage({ ok: false, code: 'cross_projection_build_failed' })
}
