/** Current-month game ratings only; no latest-attempt or manual-rating fallback. */
export type RatingCoverageState = 'complete' | 'partial' | 'missing' | 'unknown' | 'no_targets'

/** Admin planning tolerance per cross-region; it does not supply ratings. */
export const RATING_COVERAGE_MISSING_TOLERANCE = 3
export type RatingQuotaStatus = 'complete' | 'missing' | 'unknown'
export type RatingBackfillReason = 'complete' | 'rating_missing' | 'quota_missing' | 'both_missing' | 'unknown'

export interface RatingManagementUnion {
  unionId: string
  name: string
  totalMembers: number
  ratedMembers: number
  missingMembers: number
  rosterKnown: boolean
  lastRatedAt: string | null
  quotaStatus?: RatingQuotaStatus
  quotaLimits?: number[] | null
  quotaObservedAt?: string | null
  backfillReason?: RatingBackfillReason
}

export interface RatingManagementRegion {
  key: string
  regionId: number | null
  name: string
  minSid: number | null
  maxSid: number | null
  startMountainName: string | null
  endMountainName: string | null
  serverStart: number | null
  serverEnd: number | null
  size: number | null
  state: RatingCoverageState
  totalUnions: number
  missingUnions: number
  unknownUnions: number
  totalMembers: number
  ratedMembers: number
  missingMembers: number
  /** Configured, currently usable candidates, not a proof of game-server access. */
  candidateAccountCount: number
  /** Conservative planning basis: one account per missing current cross-region. */
  suggestedAccountCount: number | null
  unions: RatingManagementUnion[]
}

export interface AdminRatingManagement {
  ratingMonth: string
  generatedAt: string
  dataAvailable: boolean
  message: string | null
  summary: {
    totalRegions: number
    missingRegions: number
    completeRegions: number
    unknownRegions: number
    unmappedUnions: number
    totalUnions: number
    totalMembers: number
    ratedMembers: number
    missingMembers: number
    estimatedAccounts: number
    candidateAccounts: number
    unassignedRegions: number
  }
  regions: RatingManagementRegion[]
}
