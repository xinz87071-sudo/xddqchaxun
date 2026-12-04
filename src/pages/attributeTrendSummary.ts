import type { OwnGuildTrendBonusRow } from '../localData/types'
import { compareAttributeTrendValues, formatAttributeTrendValue, readAttributeTrendValue } from './attributeTrendColumns'

type SummaryMetric = {
  sampleCount: number
  total: number
  highest: { name: string; delta: string } | null
}

function addSample(metric: SummaryMetric, name: string, raw: string | null): boolean {
  if (raw == null) return false
  const value = Number(raw)
  if (!Number.isFinite(value)) return false
  metric.sampleCount += 1
  metric.total += value
  if (value <= 0) return false
  if (!metric.highest || compareAttributeTrendValues(raw, metric.highest.delta) > 0) {
    metric.highest = { name, delta: raw }
  }
  return true
}

export function summarizeAttributeTrends(rows: readonly OwnGuildTrendBonusRow[]) {
  const createMetric = (): SummaryMetric => ({ sampleCount: 0, total: 0, highest: null })
  const buff = createMetric()
  const reduction = createMetric()
  let improvedCount = 0
  for (const row of rows) {
    const buffImproved = addSample(buff, row.name, readAttributeTrendValue(row, 'damage_buff.delta'))
    const reductionImproved = addSample(reduction, row.name, readAttributeTrendValue(row, 'damage_reduction.delta'))
    if (buffImproved || reductionImproved) improvedCount += 1
  }
  const finishMetric = ({ sampleCount, total, highest }: SummaryMetric) => ({
    // Attribute values are in tenths of a displayed percent. Round only the displayed average.
    average: formatAttributeTrendValue(sampleCount ? String(Math.round(total / sampleCount)) : null, true, true),
    highest,
  })
  return { improvedCount, buff: finishMetric(buff), reduction: finishMetric(reduction) }
}
