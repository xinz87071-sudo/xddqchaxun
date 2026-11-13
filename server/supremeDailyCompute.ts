import type { GuildSupremeLinesData } from '../shared/supremeLines.ts'
import type { SupremeTierSnapshot, SupremeTierRegion } from './supremeTierState.ts'
import type { SupremeDailyClaim } from './supremeDailyStore.ts'
import { decodeSupremeSegmentLines } from './supremeSegmentLinesService.ts'
import { supremeShanghaiDay } from './supremeDailyLinesService.ts'

interface DailyStore {
  claim: (day: string, now: Date) => SupremeDailyClaim
  publish: (day: string, token: string, now: Date, rows: Array<{ scope: SupremeTierRegion; payload: GuildSupremeLinesData }>) => boolean
  fail: (day: string, token: string) => void
}

export async function runSupremeDailyCompute(options: {
  store: DailyStore
  now: () => Date
  snapshot: () => Promise<SupremeTierSnapshot>
  calculate: (snapshot: SupremeTierSnapshot, now: Date) => Promise<unknown>
}) {
  const started = options.now()
  const day = supremeShanghaiDay(started)
  const claim = options.store.claim(day, started)
  if (claim.status !== 'claimed') return { status: claim.status, day }
  let published = false
  try {
    const snapshot = await options.snapshot()
    if (!snapshot.regions.length || new Set(snapshot.regions.map(r => r.id)).size !== snapshot.regions.length) {
      throw new Error('daily_scope_invalid')
    }
    const output = await options.calculate(snapshot, started) as { byScope?: Record<string, unknown> }
    const rows = snapshot.regions.map(scope => {
      const value = output?.byScope?.[String(scope.id)]
      if (!value) throw new Error('daily_batch_incomplete')
      return { scope, payload: decodeSupremeSegmentLines(value, scope, started) }
    })
    const numericScopes = rows.filter(r => r.payload.today.power !== null && r.payload.nextMonth.power !== null).length
    if (!numericScopes) throw new Error('daily_no_estimates')
    const finished = options.now()
    if (supremeShanghaiDay(finished) !== day) throw new Error('daily_day_changed')
    published = options.store.publish(day, claim.token, finished, rows)
    if (!published) throw new Error('daily_publish_rejected')
    return { status: 'published', day, scopeCount: rows.length, numericScopes }
  } finally {
    if (!published) options.store.fail(day, claim.token)
  }
}
