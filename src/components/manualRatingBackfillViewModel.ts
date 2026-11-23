import type {
  ManualRatingBackfillJob,
  ManualRatingBackfillStatus,
  ManualRatingMissingRange,
} from '../localData/types'

export function formatManualRatingRanges(ranges: readonly ManualRatingMissingRange[]) {
  if (!ranges.length) return '无'
  const compact = ranges.map((range) => (
    range.minSid === range.maxSid
      ? `${range.minSid}`
      : `${range.minSid}–${range.maxSid}`
  )).join('、')
  return `${compact} 山头`
}

/** Merge display ranges so a no-target gap does not visually split one pending span. */
export function mergeManualRatingRanges(...groups: readonly (readonly ManualRatingMissingRange[])[]) {
  const values = groups.flat()
    .filter((range) => Number.isSafeInteger(range.minSid) && Number.isSafeInteger(range.maxSid) && range.minSid <= range.maxSid)
    .sort((left, right) => left.minSid - right.minSid || left.maxSid - right.maxSid)
  const merged: ManualRatingMissingRange[] = []
  for (const range of values) {
    const last = merged.at(-1)
    if (last && range.minSid <= last.maxSid + 1) last.maxSid = Math.max(last.maxSid, range.maxSid)
    else merged.push({ ...range })
  }
  return merged
}

export function mergeManualRatingRangesAcrossNoTargetGaps(
  incompleteRanges: readonly ManualRatingMissingRange[],
  noTargetRanges: readonly ManualRatingMissingRange[],
) {
  const incomplete = mergeManualRatingRanges(incompleteRanges)
  const gaps = mergeManualRatingRanges(noTargetRanges)
  const merged: ManualRatingMissingRange[] = []
  let gapIndex = 0
  for (const range of incomplete) {
    const last = merged.at(-1)
    if (last) {
      const gapStart = last.maxSid + 1
      const gapEnd = range.minSid - 1
      while (gapIndex < gaps.length && gaps[gapIndex].maxSid < gapStart) gapIndex += 1
      const gap = gaps[gapIndex]
      if (gap && gap.minSid <= gapStart && gap.maxSid >= gapEnd) {
        last.maxSid = range.maxSid
        continue
      }
    }
    merged.push(range)
  }
  return merged
}

export function isManualRatingJobActive(status: ManualRatingBackfillStatus) {
  return status === 'pending' || status === 'running'
}

export function buildManualRatingAccountDiagnostics(job: ManualRatingBackfillJob) {
  return job.participatingAccounts.map((account) => {
    const attempts = job.attempts.filter((attempt) => attempt.accountId === account.accountId)
    return {
      accountLabel: account.accountLabel,
      homeMountainSid: account.homeMountainSid,
      responsibilityMinSid: account.responsibilityMinSid,
      responsibilityMaxSid: account.responsibilityMaxSid,
      successCount: attempts.filter((attempt) => attempt.status === 'success').length,
      failedCount: attempts.filter((attempt) => attempt.status !== 'success').length,
      errorCategories: [...new Set(attempts.flatMap((attempt) => (
        attempt.status !== 'success' && attempt.errorCategory ? [attempt.errorCategory] : []
      )))].sort(),
    }
  })
}
