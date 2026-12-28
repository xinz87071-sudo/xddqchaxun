import { simulationAverages, type SimulationAnalysis, type SimulationCandidate } from '../../shared/mergeSimulation'
import { comparePower } from '../utils/format'
import type { OwnedCrossRegion } from '../localData/ownedCrossRegions'

export type MergePreview = { label: string; sides: [OwnedCrossRegion, OwnedCrossRegion] }

// Use the complete, already permission-filtered response, never the search results.
export function mergePreviews(rows: OwnedCrossRegion[]) {
  const pairs = new Map<number, MergePreview>()
  const byId = new Map(rows.map(r => [r.id,r]))
  const counts = new Map<number,number>()
  for (const row of rows) {
    if (!row.nextRegionId || pairs.has(row.id) || !row.size) continue
    const other = byId.get(row.nextRegionId)
    if (!other || other===row || other.nextRegionId !== row.id || other.size !== row.size) continue
    const number = (counts.get(row.size) ?? 0) + 1
    counts.set(row.size,number)
    const pair: MergePreview = { label: row.size * 2 + '合预览 · ' + String(number).padStart(2,'0'), sides:[row,other] }
    pairs.set(row.id,pair)
    pairs.set(other.id,pair)
  }
  return pairs
}

export function mergeBoard(pair: MergePreview) {
  const sorted = pair.sides.flatMap((r,i) => r.alliances.map(g => ({guild:g,side:i})))
    .sort((a,b) => comparePower(b.guild.totalPower,a.guild.totalPower) || a.guild.unionId.localeCompare(b.guild.unionId))
  const seen = new Set<string>()
  return sorted.filter(({guild}) => {
    if (seen.has(guild.unionId)) return false
    seen.add(guild.unionId)
    return true
  })
}

export function simulationPlayers(pair: MergePreview, members: SimulationCandidate[]) {
  const guilds = new Map(mergeBoard(pair).map(row => [row.guild.unionId, row]))
  const seen = new Set<string>()
  return members.flatMap(m => {
    const row = guilds.get(m.unionId)
    if (!row || seen.has(m.id)) return []
    seen.add(m.id)
    return [{ ...m, side:row.side, unionName:row.guild.name }]
  }).sort((a,b) => comparePower(b.power,a.power) || a.id.localeCompare(b.id))
}

export function simulationSummary(members: SimulationCandidate[], analysis?: SimulationAnalysis, merged = false) {
  const total = members.reduce((sum, m) => sum + BigInt(m.power), 0n)
  const values = members.map(m => analysis?.values[m.id])
  const grades = [0,0,0,0,0]
  let unknown = 0
  for (const value of values) {
    const rate = merged ? value?.mergedRate : value?.rate
    if (rate == null) unknown++
    else grades[rate]++
  }
  const averages = analysis?.averages ?? simulationAverages(values)
  return { total:String(total), average:members.length ? String(total / BigInt(members.length)) : null, grades, unknown, averages }
}
