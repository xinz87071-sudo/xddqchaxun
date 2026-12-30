import type { PlannerSiteLine } from '../shared/alliancePlanner.ts'
import type { GuildSupremeLinesData } from '../shared/supremeLines.ts'
import type { CurrentRegionCatalog } from '../src/localData/types.ts'
import { selectSupremeScope, type SupremeScope } from './supremeLinesService.ts'

/** Borrow the nearest existing target-tier segment in the same physical sequence.
 * Identical for both directions of the pair. Never borrow a lower tier for 64. */
export async function plannerSupremeLine(
  catalog: CurrentRegionCatalog, bounds: {bid:number; eid:number; sequenceKey:string}, size:number, day:string,
  read: (catalog:CurrentRegionCatalog, scope:SupremeScope) => Promise<GuildSupremeLinesData>,
): Promise<PlannerSiteLine | undefined> {
  if (![8,16,32].includes(size)) return
  // An indexed pair may use server-order:... rather than the model's
  // mountain sequence. Resolve the two endpoints in the prediction catalogue.
  const sequences = new Set<string>()
  for (const endpoint of [bounds.bid,bounds.eid]) {
    const matches = catalog.regions.filter(r => r.bid != null && r.eid != null && r.bid <= endpoint && endpoint <= r.eid)
    if (matches.length === 1 && matches[0].sequenceKey) sequences.add(matches[0].sequenceKey)
  }
  if (sequences.size > 1) return
  const sequence = [...sequences][0] ?? bounds.sequenceKey
  const distance = (s:SupremeScope) => Math.abs(s.bid + s.eid - bounds.bid - bounds.eid)
  const scopes = catalog.regions.flatMap(r => {
    const scope = r.size === size && r.sequenceKey === sequence ? selectSupremeScope(r) : null
    return scope ? [scope] : []
  }).sort((a,b) => distance(a)-distance(b) || a.bid-b.bid)
  const [year,month] = day.split('-').map(Number)
  const nextDay = new Date(Date.UTC(year,month,1)).toISOString().slice(0,10)
  const positive = (n:unknown): n is string => typeof n === 'string' && /^[1-9]\d{0,79}$/.test(n)
  // Avoid an unbounded series of reads if a daily generation is absent.
  for (const scope of scopes.slice(0,3)) {
    const row = await read(catalog,scope)
    if (row.scope?.mergeSize !== size || row.scope.id !== scope.id || row.asOfDay !== day
        || row.today.targetDate !== day || row.today.status !== 'estimated' || !positive(row.today.power)) continue
    const next = row.nextMonth
    return {size, today:row.today.power,
      ...(next.status === 'estimated' && next.targetDate === nextDay && positive(next.power)
        ? {next:{date:nextDay,power:next.power}} : {})}
  }
}
