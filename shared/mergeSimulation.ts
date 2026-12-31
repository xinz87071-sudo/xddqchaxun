/** Powers remain decimal strings; combat attributes are tenths of a percent. */
export const simulationAttributes = ['damageBuff', 'damageReduction', 'strongHeal', 'weakHeal'] as const
export type SimulationAttribute = typeof simulationAttributes[number]
export type SimulationCandidate = {
  id: string; name: string; power: string; unionId: string; serverLabel: string
}
/** Highest custom line that still qualifies a rank for peak, elite and free respectively.
 * null means the rank qualifies even with no supreme players. */
export type SimulationBands = [string | null, string | null, string | null]
export type SimulationValues = Partial<Record<SimulationAttribute, number | null>> & {
  rate: number | null; mergedRate: number | null
  lineBands?: { first: SimulationBands; last?: SimulationBands }
}
export type SimulationAnalysis = {
  values: Record<string, SimulationValues>
  /** A paid selection gets per-member grades and team averages, not a bulk attribute export. */
  averages?: ReturnType<typeof simulationAverages>
  forecast: boolean
  allowCustomLine?: boolean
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

/** Input is in 万亿. Preserve exact integer power at the inclusive cutoff. */
export function parseSimulationLine(input: string) {
  const parts = /^(\d{1,8})(?:\.(\d{0,2}))?$/.exec(input.trim())
  if (!parts) return undefined
  const power = BigInt(parts[1] + (parts[2] ?? '').padEnd(12, '0'))
  return power > 0n ? String(power) : undefined
}

export function simulationRate(value: SimulationValues | undefined, power: string, merged: boolean, customLine?: string) {
  if (!merged) return value?.rate ?? null
  if (!customLine) return value?.mergedRate ?? null
  if (value?.rate == null || !value.lineBands) return null
  const line = BigInt(customLine)
  if (BigInt(power) >= line) return 4
  const grade = (bands: SimulationBands) => bands.filter(limit => limit === null || BigInt(limit) >= line).length
  const {first, last} = value.lineBands
  const rate = grade(first)
  return last && grade(last) !== rate ? null : rate
}
