import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SupremeDailyRecalculationState } from '../shared/supremeDailyRecalculation.ts'
import { supremeShanghaiDay } from './supremeDailyLinesService.ts'
import type { createSupremeDailyStore } from './supremeDailyStore.ts'

// The model process has a 25-minute budget; bound stale manual leases too.
const MANUAL_LEASE_MS = 35 * 60_000
const directory = path.dirname(fileURLToPath(import.meta.url))

export function createSupremeDailyRecalculation(options: {
  enabled: boolean
  projectRoot: string
  store: Pick<ReturnType<typeof createSupremeDailyStore>,
    'claimRecalculation' | 'recalculationStatus' | 'failRecalculation'>
}) {
  return {
    status(): SupremeDailyRecalculationState {
      const now = new Date()
      const day = supremeShanghaiDay(now)
      if (!options.enabled) return { enabled: false, day, status: 'idle', startedAt: null, finishedAt: null }
      return { enabled: true, ...options.store.recalculationStatus(day, now) }
    },

    start(): SupremeDailyRecalculationState {
      const now = new Date()
      const day = supremeShanghaiDay(now)
      const bundled = path.join(directory, 'supremeDailyJob.mjs')
      const source = path.join(directory, 'supremeDailyJob.ts')
      const args = existsSync(bundled) ? [bundled]
        : existsSync(source) ? ['--experimental-strip-types', source] : null
      if (!args) throw new Error('supreme_daily_worker_missing')

      const claim = options.store.claimRecalculation(day, now, MANUAL_LEASE_MS)
      if (claim.status === 'busy') return { enabled: true, ...options.store.recalculationStatus(day, now) }

      const releaseIfUnfinished = () => {
        try { options.store.failRecalculation(day, claim.token, new Date()) }
        catch { console.error('[supreme-daily] could not release manual recalculation lease') }
      }
      try {
        const child = spawn(process.execPath, [...args, '--recalculate', day, claim.token, now.toISOString()], {
          cwd: options.projectRoot,
          stdio: ['ignore', 'ignore', 'inherit'],
          windowsHide: true,
        })
        child.once('error', () => console.error('[supreme-daily] manual recalculation worker failed to start'))
        // A successful publish closes its own lease. Also cover startup errors
        // and unexpected exits that never reach the worker's finally block.
        child.once('close', releaseIfUnfinished)
      } catch (error) {
        releaseIfUnfinished()
        throw error
      }
      return { enabled: true, day, status: 'running', startedAt: now.toISOString(), finishedAt: null }
    },
  }
}
