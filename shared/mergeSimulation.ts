/** Powers remain decimal strings; combat attributes are tenths of a percent. */
export const simulationAttributes = ['damageBuff', 'damageReduction', 'strongHeal', 'weakHeal'] as const
export type SimulationAttribute = typeof simulationAttributes[number]
export type SimulationCandidate = {
  id: string; name: string; power: string; unionId: string; serverLabel: string
}
export type SimulationValues = Partial<Record<SimulationAttribute, number | null>> & {
  rate: number | null; mergedRate: number | null
}
export type SimulationAnalysis = {
  values: Record<string, SimulationValues>
  /** A paid selection gets per-member grades and team averages, not a bulk attribute export. */
  averages?: ReturnType<typeof simulationAverages>
  forecast: boolean
  missingMembers?: number
  supremeLine?: string
}
export type SimulationRoster = {
  version: string; day: string; members: SimulationCandidate[]; analysis?: SimulationAnalysis
}
export const simulationLimit = 200

export function simulationAverages(values: (SimulationValues | undefined)[]) {
  return simulationAttributes.map(key => {
    const samples = values.flatMap(row => row?.[key] == null ? [] : [row[key]])
    const mean = samples.length ? samples.reduce((sum, n) => sum + n, 0) / (samples.length * 10) : null
    return { key, count: samples.length, mean }
  })
}
