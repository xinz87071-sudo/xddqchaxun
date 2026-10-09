const CROSS_MERGE_STAGES = [32, 16, 8, 4]

function isSid(value) {
  return Number.isSafeInteger(value) && value > 0
}

function mountainName(catalog, sid) {
  const name = String(catalog.names[sid - 1] || '').trim()
  if (!name) return `山头 ${sid}`
  return name.endsWith('山') ? name : `${name}山`
}

function emptySummary(tier) {
  return { tier, minSid: null, maxSid: null, mountainCount: 0, ranges: [] }
}

function buildSummary(tier, rows, catalog) {
  if (!isSid(catalog.minSid) || !isSid(catalog.maxSid) || catalog.minSid > catalog.maxSid) return emptySummary(tier)

  const ranges = []
  for (const row of rows) {
    // `size` and mountain bounds are the only merge-stage evidence. Never infer
    // a tier from the display label or a collection/server-ID span.
    if (row?.size !== tier || !isSid(row.minSid) || !isSid(row.maxSid) || row.minSid > row.maxSid) continue
    const minSid = Math.max(row.minSid, catalog.minSid)
    const maxSid = Math.min(row.maxSid, catalog.maxSid)
    if (minSid <= maxSid) ranges.push({ minSid, maxSid })
  }

  ranges.sort((left, right) => left.minSid - right.minSid || left.maxSid - right.maxSid)
  const merged = []
  for (const range of ranges) {
    const previous = merged[merged.length - 1]
    if (!previous || range.minSid > previous.maxSid + 1) {
      merged.push({ ...range })
    } else if (range.maxSid > previous.maxSid) {
      previous.maxSid = range.maxSid
    }
  }

  const summaryRanges = merged.map((range) => ({
    ...range,
    startName: mountainName(catalog, range.minSid),
    endName: mountainName(catalog, range.maxSid),
    mountainCount: range.maxSid - range.minSid + 1,
  }))
  return {
    tier,
    minSid: merged[0]?.minSid ?? null,
    maxSid: merged[merged.length - 1]?.maxSid ?? null,
    mountainCount: summaryRanges.reduce((sum, range) => sum + range.mountainCount, 0),
    ranges: summaryRanges,
  }
}

function buildCrossMergeStageSummaries(mergeRegions, catalog) {
  const rows = Array.isArray(mergeRegions) ? mergeRegions : []
  return CROSS_MERGE_STAGES.map((tier) => buildSummary(tier, rows, catalog))
}

function buildCrossMergeStageButtons(summaries, selectedTier, disabled = false) {
  const byTier = new Map((Array.isArray(summaries) ? summaries : []).map((summary) => [summary.tier, summary]))
  return CROSS_MERGE_STAGES.map((tier) => {
    const summary = byTier.get(tier) || emptySummary(tier)
    const hasRange = Number.isSafeInteger(summary.minSid) && Number.isSafeInteger(summary.maxSid)
      && summary.minSid > 0 && summary.maxSid >= summary.minSid
      && Array.isArray(summary.ranges) && summary.ranges.length > 0
    const firstRange = hasRange ? summary.ranges[0] : null
    const lastRange = hasRange ? summary.ranges[summary.ranges.length - 1] : null
    const namesText = firstRange && lastRange
      ? (summary.minSid === summary.maxSid
        ? firstRange.startName
        : `${firstRange.startName}—${lastRange.endName}`)
      : '暂无数据'
    const rangeText = hasRange ? `${summary.minSid}—${summary.maxSid}山头` : '暂无数据'
    return {
      tier,
      minSid: hasRange ? summary.minSid : null,
      maxSid: hasRange ? summary.maxSid : null,
      label: `${tier}合`,
      namesText,
      rangeText,
      disabled: Boolean(disabled || !hasRange),
      selected: selectedTier === tier,
      buttonClass: `cross-merge-shortcut${selectedTier === tier ? ' cross-merge-shortcut--selected' : ''}`,
      accessibilityLabel: hasRange
        ? `${tier}合，${rangeText}，${namesText}`
        : `${tier}合，暂无数据`,
    }
  })
}

module.exports = {
  buildCrossMergeStageButtons,
  buildCrossMergeStageSummaries,
  CROSS_MERGE_STAGES,
}
