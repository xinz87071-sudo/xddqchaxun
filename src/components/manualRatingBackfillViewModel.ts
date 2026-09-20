import type {
  ManualRatingBackfillJob,
  ManualRatingBackfillStatus,
  ManualRatingMissingRange,
} from '../localData/types'

export function formatManualRatingRanges(ranges: readonly ManualRatingMissingRange[]) {
  if (!ranges.length) return '无'
  return ranges.map((range) => (
    range.minSid === range.maxSid
      ? `${range.minSid} 山头`
      : `${range.minSid}–${range.maxSid} 山头`
  )).join('、')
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
