export type PlannerIssueCode =
  | 'stale_snapshot' | 'scope_unresolved' | 'pool_incomplete'
  | 'roster_mismatch' | 'rating_missing' | 'rating_invalidated'
  | 'quota_unknown' | 'growth_unavailable' | 'rating_model_unavailable'
  | 'rule_profile_unverified' | 'snapshot_changed'

export interface PlannerTarget { regionId: number; unionId: string }
export interface PlannerIssue { code: PlannerIssueCode; message: string; count?: number }
export interface PlannerReadiness {
  status: 'ready' | 'blocked'
  dataState: 'ready' | 'blocked'
  asOfDay: string
  dataDay: string | null
  ratingMonth: string
  target: PlannerTarget
  snapshotVersion: string | null
  counts: {
    expectedGuilds: number | null
    completeGuilds: number
    activeMembers: number
    ratedMembers: number
    ownMembers: number
    backfillPoints: number
    projectedPoints: number
    unprovenPoints: number
  }
  populationEvidence: 'known-catalog-only' | 'game-total-confirmed' | 'unresolved'
  models: { growth: 'unavailable'; rating: 'unavailable'; rules: 'unverified' }
  issues: PlannerIssue[]
}
