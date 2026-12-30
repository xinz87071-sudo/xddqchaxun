export type PlannerIssueCode =
  | 'stale_snapshot' | 'scope_unresolved' | 'pool_incomplete'
  | 'roster_mismatch' | 'rating_missing' | 'rating_invalidated'
  | 'quota_unknown' | 'growth_unavailable' | 'rating_model_unavailable'
  | 'rule_profile_unverified' | 'snapshot_changed'

// The existing YYYY-MM key continues to mean the first day of that month.
export interface PlannerTarget { regionId: number; unionId: string; mergeMonth?: string; mergeDate?: string }
export type PlannerSiteLine = { size: number; today: string; next?: { date: string; power: string } }
export interface PlannerMerge {
  siteLine?: PlannerSiteLine
  month: string; date?: string; offset: number; size: number; local: string; peer: string
}

/** One merged leaderboard, not the sum of two old planes' grade counts. */
export function mergedRankLimits(supreme:number, population:number) {
  // Preserve the nine regular slots, but never fill to rank 13 beyond ten.
  const peakEnd = supreme + Math.min(10, Math.max(9, 13 - supreme))
  return [supreme, peakEnd, peakEnd + 15, peakEnd + 30].map(end => Math.min(end,population))
}
export function validMergeDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0,10) === value
}
export function plannerMergeFields(date: string) {
  return { mergeMonth: date.slice(0,7), ...(!date.endsWith('-01') ? {mergeDate:date} : {}) }
}
/** Index in the sequence of rating events, not elapsed calendar months. */
export function mergeSettlementOffset(day: string, month: string, date?: string) {
  if (!date) return mergeMonthOffset(day, month)
  if (!validMergeDate(date) || date <= day || month !== date.slice(0,7)) return 0
  const months = mergeMonthOffset(day, month)
  if (month !== day.slice(0,7) && !months) return 0
  return months + Number(!date.endsWith('-01'))
}
export interface PlannerSupremeEstimate {
  observed: number; low: number; middle: number; high: number
  lowerPower: string; power: string; upperPower: string
}
export function mergeMonthOffset(day: string, month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return 0
  const offset = (Number(month.slice(0,4)) - Number(day.slice(0,4))) * 12 + Number(month.slice(5)) - Number(day.slice(5,7))
  return offset >= 1 && offset <= 12 ? offset : 0
}
export interface PlannerIssue { code: PlannerIssueCode; message: string; count?: number }
export interface PlannerReadiness {
  merge?: PlannerMerge
  estimate?: PlannerSupremeEstimate
  status: 'ready' | 'blocked'
  dataState: 'ready' | 'blocked'
  asOfDay: string
  dataDay: string | null
  ratingMonth: string
  target: PlannerTarget
  snapshotVersion: string | null
  counts: {
    expectedGuilds: number | null
    excludedGuilds?: number
    completeGuilds: number
    activeMembers: number
    ratedMembers: number
    ownMembers: number
    missingMembers?: number
    reservedOwn?: number
    backfillPoints: number
    projectedPoints: number
    unprovenPoints: number
  }
  populationEvidence: 'known-catalog-only' | 'game-total-confirmed' | 'unresolved'
  models: { growth: 'unavailable' | 'validated'; rating: 'unavailable' | 'validated'; rules: 'unverified' | 'validated' }
  modelVersion?: string
  issues: PlannerIssue[]
}

export interface PlannerMember { id: string; name: string; power: string; rate: number; own: boolean; peer?: boolean }
/** Display metadata belongs to the verified roster, not the solver input. */
export interface PlannerRosterMember extends PlannerMember {
  unionId: string
  unionName: string
  regionLabel: string
  serverLabel: string
}
export interface PlannerRequest {
  snapshotVersion: string
  mode: 'counts' | 'named'
  counts: number[]
  namedIds: string[]
  protectedIds: string[]
  capacity: number
  currentQuota: number[] | null
  holdGrowthPercent: number
  budgetMs: number
  releaseByDate?: Record<string, number>
}
export interface PlannerTimeline {
  month: number; date: string; holds: string[]; powers: Record<string, string>
  /** Paid after this settlement's events; powers above are the rating snapshot. */
  reserveReleases?: Record<string, string>
  reserveBalance?: Record<string, string>
  quotaBefore: number[]; quotaAfter: number[]; countsBefore: number[] | null; countsAfter: number[] | null
  events: Array<{ type: 'retire' | 'arrival' | 'quota'; id?: string; label?: string; tier?: number; tiers?: number[]; from?: number; to?: number; count?: number }>
}
export interface PlannerAdvice {
  coverage?: { completeGuilds: number; expectedGuilds: number | null; excludedGuilds: number; missingMembers?: number; reservedOwn?: number }
  referenceCount: number
  personalCount: number
  nearCount: number
  near: Array<{ id: string; month: number; low: number; high: number }>
  prefixes: number[]
  populationConfirmed: boolean
  scenarios: Partial<Record<'faster' | 'personal' | 'slip', 'passed' | 'changed' | 'unsupported'>>
  limits: Array<{ id: string; month: number; date: string; startPower: string; plannedPower: string; cap: string; personalPower?: string }>
}
export interface PlannerDayCheck {
  day: string
  powers: Record<string, string>
  inGuild: string[]
  expected: number
}
export interface PlannerResult {
  merge?: PlannerMerge & { estimate?: PlannerSupremeEstimate; sitePower?: string; prefixes: number[] }
  postRatings?: Array<{ date:string; counts:number[]; totalPower:string
    reserveReleases:Record<string,string>; reserveBalance:Record<string,string> }>
  postLimited?: boolean
  advice?: PlannerAdvice
  target: PlannerTarget; targetMode: 'counts' | 'named'; hypotheticalTargets: boolean; quotaSource: 'site' | 'user'
  status: 'succeeded' | 'limited' | 'incomplete'
  complete: boolean; month: number | null; timeline: PlannerTimeline[]
  finalRoster: Array<{ id: string; name: string; power: string }>
  verification: Record<string, boolean> | null
  holderCount: number; holdPersonDays: number; runtimeMs: number; checked: number
  alternatives: Array<{ month: number; holderCount: number; choiceLabel: string; verification: Record<string, boolean>; timeline: PlannerTimeline[] }>
  optimality: { bestFound: boolean; globalOptimalityProven: false }
  snapshotVersion: string; asOfDay: string; modelVersion: string; ruleVersion: string
  assumptions: { personalGrowth?: boolean; holdGrowthPercentPer30Days: number; controlledGrowthIsUserScenario: true } & (
    { unusedGrowthIsAutomaticReserve: false; reserveRecoveryPercent?: never } |
    { unusedGrowthIsAutomaticReserve: true; reserveRecoveryPercent: 90 }
  )
  reason: string | null
}
export type PlannerJobStatus = 'running' | 'succeeded' | 'blocked' | 'limited' | 'incomplete' | 'cancelled' | 'failed'
export interface PlannerJob {
  /** Queued jobs stay 'running' so older clients keep polling. First in line is 1. */
  queuePosition?: number
  tracking?: PlannerDayCheck
  saveFailed?: boolean
  id: string; status: PlannerJobStatus; target: PlannerTarget; createdAt: string; completedAt?: string
  issues?: PlannerIssue[]; error?: string; result?: PlannerResult
}
