import { simulationAverages, simulationRate, type SimulationAnalysis, type SimulationCandidate } from '../../shared/mergeSimulation'
import { comparePower } from '../utils/format'
import type { MergePreview } from '../../shared/mergePreview'
export { mergePreviews, type MergePreview } from '../../shared/mergePreview'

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

export function simulationSummary(members: SimulationCandidate[], analysis?: SimulationAnalysis, merged = false, customLine?: string) {
  const total = members.reduce((sum, m) => sum + BigInt(m.power), 0n)
  const values = members.map(m => analysis?.values[m.id])
  const grades = [0,0,0,0,0]
  let unknown = 0
  for (const [index, value] of values.entries()) {
    const rate = simulationRate(value, members[index].power, merged, customLine)
    if (rate == null) unknown++
    else grades[rate]++
  }
  const averages = analysis?.averages ?? simulationAverages(values)
  return { total:String(total), average:members.length ? String(total / BigInt(members.length)) : null, grades, unknown, averages }
}
