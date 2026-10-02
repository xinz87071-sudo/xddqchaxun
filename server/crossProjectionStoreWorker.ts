import { parentPort, workerData } from 'node:worker_threads'
import { readStoredCrossProjection, readStoredCrossProjectionSnapshot, publishStoredCrossProjection } from './crossProjectionStore.ts'
import { readCrossProjectionVersion } from './crossProjectionVersion.ts'
import type { CrossProjectionStoreTask } from './crossProjectionStoreRunner.ts'

try {
  const task = workerData as CrossProjectionStoreTask
  const result = task.operation === 'display' ? readStoredCrossProjection(task.file)
    : task.operation === 'snapshot' ? readStoredCrossProjectionSnapshot(task.file, task.generationId)
    : await publishStoredCrossProjection(task.file, task.publication, async () => (
        (await readCrossProjectionVersion(task.paths)).topologyKey === task.publication.version.topologyKey
      ))
  parentPort?.postMessage({ ok: true, result })
} catch {
  parentPort?.postMessage({ ok: false, code: 'cross_projection_store_failed' })
}
