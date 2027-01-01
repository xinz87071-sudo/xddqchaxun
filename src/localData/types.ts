import type {
  DepartedMember,
  GuildDetail,
  JoinedMember,
  Member,
  MemberChanges,
  PowerHistoryRow,
  SupremePrediction,
} from '../api/types.ts'
import type { RealmFilterKey } from '../utils/realm.ts'
import type { ExtraAttributeKey } from './attributeCatalog.ts'

export type ManualGuildRating = 0 | 1 | 2 | 3 | 4

export interface OwnGuildTrendPowerRow {
  name: string
  minPower: string | null
  maxPower: string | null
  powerDelta: string | null
  powerDeltaPercent: number | null
  minLevel: number | null
  maxLevel: number | null
  levelDelta: number | null
}

export type GuildTrendAttribute =
  | 'damage_buff' | 'damage_reduction'
  | 'strong_spirit' | 'weak_spirit' | 'strong_heal' | 'weak_heal'
  | 'parry' | 'reduce_parry' | 'breaking_armor' | 'reduce_breaking_armor'
  | ExtraAttributeKey

export interface OwnGuildTrendBonusRow {
  name: string
  attributes?: Partial<Record<GuildTrendAttribute, { current: string | null; delta: string | null }>>
  currentDamageBuff: number | null
  currentDamageReduction: number | null
  currentStrongSpirit: number | null
  currentWeakSpirit: number | null
  currentStrongHeal: number | null
  currentWeakHeal: number | null
  damageBuffDelta: number | null
  damageReductionDelta: number | null
  bonusDelta: number | null
}

export interface OwnGuildTrendResponse {
  month: string
  months: string[]
  availableDates: string[]
  bonusAvailableDates: string[]
  startDate: string
  endDate: string
  guildName: string
  memberCount: number
  power: {
    sampleCount: number
    improvedCount: number
    totalDelta: string
    overallDeltaPercent: number | null
    highest: { name: string; powerDelta: string | null; powerDeltaPercent: number | null } | null
    lowest: { name: string; powerDelta: string | null; powerDeltaPercent: number | null } | null
    rows: OwnGuildTrendPowerRow[]
  }
  bonus: {
    sampleCount: number
    improvedCount: number
    damageBuffDeltaTotal: number
    damageReductionDeltaTotal: number
    highest: { name: string; bonusDelta: number | null } | null
    lowest: { name: string; bonusDelta: number | null } | null
    rows: OwnGuildTrendBonusRow[]
  }
}

export interface LocalRawMember {
  idx_in_response?: number
  name?: string
  playerId?: number | string
  serverId?: number | string
  server_text?: string
  fight_raw?: string
  fightValue?: string
  fight_value?: number | string
  realmsId?: number | string
  position?: number | string
  rate?: number | string | null
  rank_by_fight?: number
}

export interface LocalUnionMembersOutput {
  createdAt?: string
  serverId?: number | string
  unionId?: number | string
  slogan?: string
  memberCount?: number
  members?: LocalRawMember[]
}

export interface LocalAttrResult {
  ok?: boolean
  member?: LocalRawMember
  selectedRaw?: Record<string, string | number | null | undefined>
  universe_level?: number | string | null
  universe_puzzle_level?: number | string | null
  divine_spinal_level?: number | string | null
}

export interface LocalMemberAttrsOutput {
  createdAt?: string
  memberCount?: number
  okCount?: number
  results?: LocalAttrResult[]
}

export interface LocalGuildData {
  guild: GuildDetail
  members: Member[]
  departed: DepartedMember[]
  /** Latest observed join per player in the last 30 days; absent on legacy payloads. */
  joined?: JoinedMember[]
  changes: MemberChanges
  history: PowerHistoryRow[]
  supreme: SupremePrediction | null
  access?: {
    premium: boolean
    pointsRead?: boolean
    ownGuild: boolean
    canConfigureRatingAccount: boolean
    canExportMembers: boolean
    /** True only when the server authorizes this user to open this guild's activity overview. */
    canOpenOverview?: boolean
    exportOptions: LocalExportOption[]
  }
  manualRatingManagement?: {
    assignments: Record<string, ManualGuildRating>
  }
  meta: {
    source: 'local-outputs'
    createdAt: string
    unionCreatedAt?: string
    attrsCreatedAt?: string
    unionId?: string
    serverId?: number | null
    slogan?: string
    ratingConfigured?: boolean
    ratingAccountReady?: boolean
  }
}

export interface LocalExportOption {
  scope: 'self' | 'current' | 'next'
  label: string
  size: number | null
}

export interface RegionRow {
  id: number
  name: string
  display_name?: string
  bid?: number
  eid?: number
  sort_order?: number
  min_sid?: number
  max_sid?: number
  size?: number
  band_label?: string
  alliance_count?: number | string | null
}

export type MergeTier = 1 | 4 | 8 | 16 | 32

export type MergeBandLabel = '不合区' | '4合区' | '8合区' | '16合区' | '32合区'

/** Current display grouping; source rows and persisted history keep their original IDs. */
export interface CurrentRegionDefinition {
  id: number
  sourceRegionIds: number[]
  /** Missing bounds completed only in the published projection, never source/state. */
  exportBoundarySource?: 'member_span' | 'reference_range'
  /** Derived reference cross-region numbering; not a game server range. */
  exportNumbering?: {
    sequenceKey: string
    start: number
    end: number
    unitSize: MergeTier
  }
  /** Derived coordinates in the complete mountain/server index; raw IDs stay unchanged. */
  exportServerSequence?: {
    sequenceKey: string
    prefix: string
    origin: number
    start: number
    end: number
  }
  /** Stable union identities observed in this actual cross-server range. */
  unionIds?: string[]
  /** Optional canonical server sequence metadata for fixed-range exports. */
  sequenceKey?: string
  sequenceBaseServerId?: number
  name: string
  displayName: string
  sortOrder: number
  bid: number | null
  eid: number | null
  minSid: number | null
  maxSid: number | null
  size: MergeTier
  bandLabel: MergeBandLabel
}

export interface RegionMergeEvidence {
  minimumSize: MergeTier
  unionId: string
  homeServerId: number
  observedServerCount: number
  observedAt: string
  /** Explicit correction marker from a trusted migration/source audit. */
  correctionRequired?: boolean
}

/** Public shape of one current member/server observation used by inference. */
export interface RegionMemberEvidenceRow {
  regionId: number
  unionId: string
  serverId: number
  lastSeenAt: string
}

/** A direct, canonical observation of a real cross-server range. */
export interface RegionMergeObservedEvidence {
  sourceRegionId: number
  unionId: string
  homeServerId: number
  observedServerCount: number
  observedAt: string
}

/**
 * Persisted facts about one real range.  Unlike RegionMergeEvidence, this is
 * keyed by the real server sequence and bid/eid rather than a maintained
 * source-region id.  Reverse propagation must never be written here.
 */
export interface RegionMergeObservedRegion {
  sequenceKey: string
  bid: number
  eid: number
  size: MergeTier
  /** Set only when current member rows confirm the exact canonical span. */
  boundaryEvidence?: 'member_span'
  name: string
  displayName: string
  sortOrder: number
  minSid: number | null
  maxSid: number | null
  sourceRegionIds: number[]
  unionIds: string[]
  observations: RegionMergeObservedEvidence[]
}

/** Durable invalidation of a known bad source-level inference. */
export interface RegionMergeInvalidation {
  sourceRegionId: number
  unionId?: string
  reason: string
  invalidatedAt: string
  replacementKey?: string
}

export const REGION_MERGE_STATE_VERSION = 2 as const

export interface RegionMergeState {
  version: typeof REGION_MERGE_STATE_VERSION
  updatedAt: string
  regions: Record<string, RegionMergeEvidence>
  /** Optional v2 extension; absent in legacy state files. */
  observedRegions?: Record<string, RegionMergeObservedRegion>
  /** Optional v2 extension for explicit correction of bad persisted evidence. */
  invalidatedEvidence?: Record<string, RegionMergeInvalidation>
}

export interface RegionMergeDiagnostics {
  sourceRegionCount: number
  currentRegionCount: number
  tierCounts: Record<MergeTier, number>
  guildEvidenceAccepted: number
  guildsRejectedBySourceRange: number
  serverIdsRejectedByWidth: number
  remoteServerIdsExcluded: number
  directlyRaisedRegions: number
  propagatedRaisedRegions: number
  mergeBoundariesRejected: number
}

export interface CurrentRegionCatalog {
  regions: CurrentRegionDefinition[]
  currentBySourceId: Map<number, CurrentRegionDefinition>
  /** Present when stable union-aware observations are available. */
  currentByUnionId?: Map<string, CurrentRegionDefinition>
  state: RegionMergeState
  diagnostics: RegionMergeDiagnostics
}

export interface LocalCrossTopUnion {
  union_rank?: number
  union_name?: string
  unionId?: number | string
  serverId?: number | string
  server_text?: string
  union_fight_raw?: string
  union_fight_value?: number | string
  union_fight_text?: string
  amount?: number
  leaderName?: string
  cross?: boolean
  parent_alliance?: string
  parent_color?: string
  queried_at?: string
  stale?: boolean
  gradeList?: LocalGuildGrade[]
}

/** 游戏妖盟榜返回的一个评级档位，limit 是游戏系统下发的名额。 */
export interface LocalGuildGrade {
  rate?: number | string
  current?: number | string
  limit?: number | string
}

export interface FullUnionPoolResult {
  status?: 'success' | 'unavailable' | 'failed'
  union_id?: number | string
  server_id?: number | string
  alliance_name?: string
  total_power?: number | string
  total_power_raw?: string
  total_power_text?: string
  member_count?: number | string
  leader_name?: string
  cross?: boolean
  source_region_id?: number | string
  source_region_label?: string
  parent_alliance?: string
  parent_color?: string
  queried_at?: string
  stale?: boolean
  grade_list?: LocalGuildGrade[]
  error?: string
}

export interface FullUnionPoolArtifact {
  status?: string
  startedAt?: string
  completedAt?: string
  total?: number
  success?: number
  unavailable?: number
  failed?: number
  stale?: number
  results?: FullUnionPoolResult[]
}

export interface ReferenceUnionRegion {
  id?: number | string
  size?: number | string
  bandLabel?: string
  label?: string
  min_sid?: number | string
  max_sid?: number | string
  alliances?: Array<{
    union_id?: number | string
  }>
}

export interface ReferenceMountain {
  sid?: number | string
  name?: string
  bid?: number | string
  eid?: number | string
  serverCount?: number | string
  /** Exact labels in physical ID order, excluding any missing slots. */
  sourceNames?: string[]
  missingServerIds?: number[]
  /** Special listings with IDs but no ordinal in the regular server sequence. */
  unnumbered?: boolean
}

/** A confirmed physical server slice without an ordinary mountain SID. */
export interface SpecialLinkedRange {
  kind: 'special-linked'
  name: string
  bid: number
  eid: number
  serverCount: number
  positionAfterSid: number
  positionBeforeSid: number
  sourceNames: string[]
  note?: string
}

export interface ReferenceUnionIndex {
  capturedAt?: string
  regionCount?: number
  unionCount?: number
  mountainCount?: number
  mountainMaxSid?: number
  mountains?: ReferenceMountain[]
  specialLinkedRanges?: SpecialLinkedRange[]
  regions?: ReferenceUnionRegion[]
}

export type MountainReference = Pick<ReferenceUnionIndex, 'mountains' | 'specialLinkedRanges'>

export interface LocalCrossUnionDetail {
  union?: LocalCrossTopUnion
  memberCount?: number
  okCount?: number
  memberResults?: LocalAttrResult[]
}

export interface LocalCrossTopOutput {
  createdAt?: string
  wsAddress?: string
  crossServers?: Array<number | string>
  crossServerCount?: number
  unionCount?: number
  myUnionRank?: number
  topN?: number
  topUnions?: LocalCrossTopUnion[]
  unions?: LocalCrossUnionDetail[]
  flatRows?: unknown[]
  memberCount?: number
  okCount?: number
}

export interface LocalCrossSnapshot {
  regionId?: number
  region?: RegionRow
  output: LocalCrossTopOutput
}

export interface LocalCrossAllianceRankingRow {
  id: number
  unionId: string
  name: string
  regionId: number
  regionName: string
  serverId: number | null
  serverText: string
  rank: number | null
  totalPower: string
  memberCount: number
  leaderName: string
  createdAt: string
}

export type LocalRankingBoard =
  | 'alliance_power'
  | 'alliance_avg_bonus'
  | 'alliance_avg_bonus_growth'
  | 'alliance_avg_level'
  | 'leader_power'
  | 'leader_bonus'

export type LocalRankingSort = 'sum' | 'buff' | 'reduction'
export type LocalRankingDirection = 'asc' | 'desc'

export interface RankingAttributeValues {
  attributeMode?: import('./rankingAttributes.ts').RankingAttributeMode
  attributeFirst?: number | string
  attributeSecond?: number | string
  attributeSum?: number | string
  attributeValue?: number | string
}

interface LocalRankingBaseRow {
  regionId: number
  regionName: string
  unionId: string
  allianceName: string
  memberCount: number
  /** Members contributing to an average after missing-data and trim filters. */
  sampleCount?: number
  recordedAt: string
  allianceTag: { name: string; color: string } | null
}

export interface LocalRankingAllianceTagOption {
  key: string
  name: string
  color: string
  count: number
  minSid: number | null
  maxSid: number | null
}

export interface LocalAlliancePowerRankingRow extends LocalRankingBaseRow {
  board: 'alliance_power'
  totalPower: string
  leaderName: string
}

export interface LocalAllianceBonusRankingRow extends LocalRankingBaseRow, RankingAttributeValues {
  board: 'alliance_avg_bonus'
  avgBonusSum?: number | string
  avgDamageBuff?: number | string
  avgDamageReduction?: number | string
}

export interface LocalAllianceGrowthRankingRow extends LocalRankingBaseRow, RankingAttributeValues {
  board: 'alliance_avg_bonus_growth'
  growthDays: number
  attributeMode?: import('./rankingAttributes.ts').RankingAttributeMode
}

export interface LocalAllianceLevelRankingRow extends LocalRankingBaseRow {
  board: 'alliance_avg_level'
  avgLevel: number
  maxLevel: number
}

export interface LocalLeaderPowerRankingRow extends LocalRankingBaseRow {
  board: 'leader_power'
  playerId: string
  playerName: string
  roleLevel: number
  power: string
}

export interface LocalLeaderBonusRankingRow extends LocalRankingBaseRow, RankingAttributeValues {
  board: 'leader_bonus'
  playerId: string
  playerName: string
  roleLevel: number
  power: string
  damageBuff?: number | string
  damageReduction?: number | string
  bonusSum?: number | string
}

export type LocalRankingRow =
  | LocalAlliancePowerRankingRow
  | LocalAllianceBonusRankingRow
  | LocalAllianceGrowthRankingRow
  | LocalAllianceLevelRankingRow
  | LocalLeaderPowerRankingRow
  | LocalLeaderBonusRankingRow

export interface LocalRankingsResponse {
  attributeMode?: import('./rankingAttributes.ts').RankingAttributeMode
  direction?: LocalRankingDirection
  growthDays?: number
  board: LocalRankingBoard
  rows: LocalRankingRow[]
  limited: boolean
  limit: number
  sort: LocalRankingSort
  trim: number
  allianceTags: LocalRankingAllianceTagOption[]
  selectedAllianceTag: string
  selectedAllianceTags?: string[]
  selectedRealm: RealmFilterKey
  /** Full published mountain/server directory; older cached fixtures may omit it. */
  mountains?: {
    minSid: number
    maxSid: number
    names: string[]
  }
  /** Canonicalized range actually applied by the backend for premium requests. */
  selectedMountainRange?: {
    minSid: number
    maxSid: number
  }
}

export interface LocalCrossAllianceMember {
  id: number
  name: string
  serverId: number | null
  serverText: string
  roleLevel: number
  position: number | string | null
  rate: number | string | null
  power: string
  damageBuff: number
  damageReduction: number
  strongHeal: number
  weakHeal: number
  strongSpirit: number
  weakSpirit: number
  parry?: string | number | null
  reduceParry?: string | number | null
  breakingArmor?: string | number | null
  reduceBreakingArmor?: string | number | null
  universeLevel: number | null
  universePuzzleLevel: number | null
  divineSpinalLevel: number | null
  extraAttributes?: Record<string, string>
}

export type CrossCoverageStatus = 'covered' | 'missing'

export interface CrossCoverageRow {
  id: number
  name: string
  displayName: string
  bid: number | null
  eid: number | null
  sortOrder: number
  status: CrossCoverageStatus
  coveredServerCount: number
  totalServerCount: number
  latestAt?: string
  topUnionCount: number
  configuredTopN: number
  collectedTopN: number
  unionSummaries: CrossCoverageUnionSummary[]
  memberCount: number
  accountCount: number
}

export interface CrossCoverageUnionSummary {
  rank: number | null
  unionId: string
  name: string
  serverId: number | null
  serverText: string
  totalPower: string
  totalPowerText: string
  memberCount: number
  leaderName: string
}

export interface CrossCoverage {
  summary: {
    total: number
    covered: number
    missing: number
  }
  rows: CrossCoverageRow[]
  coveredRegionIds: number[]
  missingRegionIds: number[]
}

export interface LocalStatus {
  ok: boolean
  guild: {
    id: number
    name: string
    memberCount: number
    totalPower: string
    lastUpdated: string
  }
  crossTop: {
    createdAt: string | null
    crossServerCount: number
    unionCount: number
    topN: number
    memberCount: number
  }
  coverage: CrossCoverage['summary']
  catalog: {
    allianceCount: number
    memberCount: number
    lastUpdated: string
  }
  accountCount: number
}

export type LocalSearchScope = 'all' | 'alliances' | 'members' | 'regions'

export interface LocalSearchAlliance {
  regionId: number
  regionName: string
  unionId: string
  serverId: number | null
  name: string
  rank: number | null
  totalPower: string
  memberCount: number
  leaderName: string
  recordedAt: string
}

export interface LocalSearchMember {
  regionId: number
  regionName: string
  unionId: string
  playerId: string
  serverId: number | null
  serverLabel?: string
  name: string
  unionName: string
  power: string
  roleLevel: number
  position: string
  rate: string
  recordedAt: string
  damageBuff: string
  damageReduction: string
  strongHeal: string
  weakHeal: string
  strongSpirit: string
  weakSpirit: string
  parry?: string | null
  reduceParry?: string | null
  breakingArmor?: string | null
  reduceBreakingArmor?: string | null
  universeLevel: number | null
  universePuzzleLevel: number | null
  divineSpinalLevel: number | null
  attributesUpdatedAt: string
  extraAttributes?: Record<string, string>
}

export interface LocalSearchRegion {
  id: number
  name: string
  displayName: string
  bid: number | null
  eid: number | null
  recordedAt: string
}

export interface LocalSearchResponse {
  q: string
  scope: LocalSearchScope
  alliances: LocalSearchAlliance[]
  members: LocalSearchMember[]
  regions: LocalSearchRegion[]
  memberTotal?: number
  offset?: number
  limit?: number
}

export type LocalSearchChunk =
  | { type: 'meta'; q: string; scope: LocalSearchScope; offset: number; limit: number }
  | { type: 'alliances'; rows: LocalSearchAlliance[] }
  | { type: 'members'; rows: LocalSearchMember[] }
  | { type: 'regions'; rows: LocalSearchRegion[] }
  | { type: 'member-total'; total: number }
  | { type: 'done' }
  | { type: 'error'; message: string }

export interface ManualRatingScope {
  minSid: number
  maxSid: number
  updatedAt: string
}

export interface StoredCrossAccount {
  id: string
  groupName?: string
  label: string
  crossServerName?: string
  regionId?: number | null
  serverId?: number | null
  playerId?: number | null
  serverRange?: string
  serverStart?: number | null
  serverEnd?: number | null
  topN?: number | null
  ratingAccount?: boolean
  /** Most recent submission through a guild member's rating-account form. */
  playerSubmittedAt?: string | null
  /** Per-account game login provider; absent means legacy. Unknown stored values fail closed in the backend. */
  loginMethod?: 'legacy' | 'ni'
  /** Legacy persisted field; eligibility no longer depends on it and public responses omit it. */
  ratingReviewStatus?: 'pending' | 'approved'
  loginMaterialPath?: string
  token?: string
  tokenStatus?: 'pending' | 'valid' | 'expired' | 'error'
  lastVerifiedAt?: string | null
  /** Capturing HTTP material and authenticating WSS are separate events. */
  loginMaterialCapturedAt?: string | null
  loginDiagnostics?: import('./loginDiagnostics.js').LoginDiagnostics
  lastCollectedAt?: string | null
  lastError?: string | null
  note?: string
  manualRatingScope?: ManualRatingScope | null
  createdAt: string
  updatedAt?: string
}

export interface SafeCrossAccount extends Omit<StoredCrossAccount, 'token' | 'loginMaterialPath' | 'ratingReviewStatus'> {
  hasToken: boolean
  hasLoginMaterial: boolean
  loginMaterialFileExists?: boolean
  canUseExistingLoginJson?: boolean
  homeMountainSid?: number | null
  homeMountainName?: string | null
}

export interface PrivateCrossCredential {
  accountId: string
  regionId: number
  crossServerName: string
  serverRange: string
  account: string
  password: string
  deviceProfileId: string
  topN: number
  loginMaterialPath: string
  playerId: string
  tokenStatus: string
  lastVerifiedAt: string
  note: string
}

export interface CollectionJob {
  /** Reported by the running implementation, not the configured default. */
  loginProvider?: 'legacy' | 'authorized_resume' | 'ni'
  /** NI login only: true when the saved channel authorization was resumed without password login. */
  sessionResumed?: boolean
  schemaVersion?: 2
  source?: 'pool' | 'mumu'
  state?: 'running' | 'succeeded' | 'failed' | 'needs_selection'
  errorCode?: string
  serverCandidates?: number[]
  login?: { phase?: string; status?: string; code?: number; substage?: string }
  server?: { selection: 'known' | 'discovered' | 'required' | 'none'; serverId: number | null; candidates: number[] }
  material?: { materialPathPresent: boolean; playerIdMasked: string | null }
  id: string
  type?: 'rating-account-update' | string
  accountId: string
  regionId: number
  status: 'running' | 'success' | 'failed'
  createdAt: string
  finishedAt: string | null
  message: string
  loginDiagnostics?: import('./loginDiagnostics.js').LoginDiagnostics
  requiresAdminAttention?: boolean
  requestedMinSid?: number
  requestedMaxSid?: number
  targetUnionTotal?: number
  targetUnionCompleted?: number
  targetUnionSuccess?: number
  targetUnionFailed?: number
  persistedMemberRatingCount?: number
  completeMissingMountainRanges?: ManualRatingMissingRange[]
  noTargetMountainRanges?: ManualRatingMissingRange[]
  progress?: {
    phase: string
    current: number
    total: number
    percent: number
    message: string
  }
}

export interface RatingUpdateResultRow {
  accountId: string
  regionId: number
  crossServerName?: string
  status: 'success' | 'failed' | 'skipped'
  message: string
  startedAt?: string
  finishedAt?: string
}

export type BulkUpdateMode = 'all-existing' | 'only-pending-today'
export type FullMemberUpdateMode = BulkUpdateMode | 'only-pending-levels'

export interface BulkUpdateStartOptions {
  concurrency?: number
  onlyPendingToday?: boolean
}

export interface AdminDailyUpdateMetric {
  updated: number
  total: number
  remaining: number
  percent: number
  lastUpdatedAt: string | null
}

export type AdminDailyUpdateFailureScope = 'alliance-power' | 'member-data'

export interface AdminDailyUpdateFailure {
  scope: AdminDailyUpdateFailureScope
  regionId: number
  regionName: string
  unionId: string
  allianceName: string
  missingCount: number
  reason: string
  lastUpdatedAt: string | null
}

export interface AdminDailyUpdateStatus {
  day: string
  generatedAt: string
  alliances: AdminDailyUpdateMetric
  members: AdminDailyUpdateMetric
  ratings: AdminDailyUpdateMetric
  failures: AdminDailyUpdateFailure[]
}

export type RatingUpdateMode = 'all-rating' | 'only-pending-month'

export interface RatingUpdateStartOptions {
  concurrency?: number
  onlyPendingMonth?: boolean
}

export interface ActiveUpdateJobs {
  concurrencyLimits?: Record<'union' | 'member' | 'rating', number>
  concurrencyDefaults?: Record<'union' | 'member' | 'rating', number>
  jobs: Array<{
    jobId: string
    kind: 'union' | 'member'
    mode?: BulkUpdateMode
    status: 'running' | 'stopping'
    concurrency?: number
  }>
  ratingJob?: { jobId: string; mode: RatingUpdateMode; concurrency?: number } | null
}

export interface RatingUpdateJob {
  /** Worker count after the scheduler limits the request to the available work. */
  concurrency?: number
  id: string
  type: 'rating-monthly-update'
  mode?: RatingUpdateMode
  status: 'running' | 'success' | 'failed'
  createdAt: string
  finishedAt: string | null
  message: string
  total: number
  success: number
  failed: number
  skipped: number
  results: RatingUpdateResultRow[]
}

export interface ManualRatingMissingRange {
  minSid: number
  maxSid: number
}

export interface ManualRatingCoverageAccount {
  id: string
  label: string
  homeMountainSid: number | null
  homeMountainName: string | null
  manualRatingScope: ManualRatingScope
}

export interface ManualRatingCoverage {
  schemaVersion: 1
  requestedMinSid: number
  requestedMaxSid: number
  catalogMaxSid: number
  targetMountainTotal: number
  targetUnionTotal: number
  participatingAccountCount: number
  unconfiguredAccountCount: number
  accounts: ManualRatingCoverageAccount[]
  coveredRanges: ManualRatingMissingRange[]
  unassignedRanges: ManualRatingMissingRange[]
  noTargetRanges: ManualRatingMissingRange[]
  currentCompleteMissingRanges: ManualRatingMissingRange[]
  pendingBackfillRanges?: ManualRatingMissingRange[]
  /** False keeps current targets pending until combined rating and quota coverage can be checked. */
  backfillDataAvailable?: boolean
  currentNoTargetRanges: ManualRatingMissingRange[]
  uncheckedRanges: ManualRatingMissingRange[]
  lastCheckedAt: string | null
  ratingMonth: string
}

export interface ManualRatingBlockDefinition {
  block: number
  rankStart: number
  rankEnd: number
  serverStart: number
  serverEnd: number
  minSid: number
  maxSid: number
}

export interface ManualRatingBlockAccountPreview {
  id: string
  label: string
  homeMountainSid: number | null
  loginHealth?: 'passed' | 'unknown' | 'failed'
}

export interface ManualRatingBlockPreview extends ManualRatingBlockDefinition {
  targetUnionCount: number
  targetMountainCount: number
  candidateCount: number
  account: ManualRatingBlockAccountPreview | null
}

export type ManualRatingBlockStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'completed_with_failures'
  | 'failed'
  | 'skipped'

export type ManualRatingBlockBatchStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'completed_with_failures'
  | 'failed'

export interface ManualRatingBlockBatchBlock extends ManualRatingBlockDefinition {
  targetUnionCount: number
  targetMountainCount: number
  accountId: string | null
  accountLabel: string | null
  jobId: string | null
  status: ManualRatingBlockStatus
  message: string | null
  startedAt: string | null
  finishedAt: string | null
  phase: 'planning' | 'collecting' | 'persisting' | 'summarizing' | null
  targetUnionCompleted: number
  targetUnionSuccess: number
  attemptTotal: number
  attemptCompleted: number
  requestSentCount: number
  successWithoutRateCount: number
  serverRejectedCount: number
  suspectedRateLimitCount: number
  loginUnavailableCount: number
  persistedMemberRatingCount: number
  validMemberRatingCount: number
  stateUpdated: boolean
  backfillCounts: {
    complete: number
    rating_missing: number
    quota_missing: number
    both_missing: number
    unknown: number
  } | null
}

export interface ManualRatingBlockBatch {
  schemaVersion: 1
  batchId: string
  status: ManualRatingBlockBatchStatus
  concurrency: number
  createdAt: string
  updatedAt: string
  finishedAt: string | null
  blockCount: number
  completedBlockCount: number
  failedBlockCount: number
  skippedBlockCount: number
  blocks: ManualRatingBlockBatchBlock[]
}

export interface ManualRatingBlocksResponse {
  ok: true
  schemaVersion: 1
  blockCount: number
  totalServers: number
  catalogMaxSid: number
  concurrencyDefault: number
  concurrencyMax: number
  missingBlocks: number[]
  noTargetBlocks: number[]
  blocks: ManualRatingBlockPreview[]
  latestBatch: ManualRatingBlockBatch | null
}

export interface ManualRatingBackfillAttempt {
  attemptSequence: number
  accountId: string
  accountLabel: string
  homeMountainSid: number | null
  responsibilityMinSid?: number
  responsibilityMaxSid?: number
  targetSid?: number
  targetRegionId?: number
  targetUnionId: string
  requestId?: number
  responseId?: number
  queryMethod: string | null
  requestSent: boolean
  requestCount: number
  status: string
  errorCategory: string | null
  message: string
  memberCount: number
  validRateCount: number
  startedAt: string | null
  finishedAt: string | null
}

export interface ManualRatingBackfillParticipatingAccount {
  accountId: string
  accountLabel: string
  homeMountainSid: number | null
  responsibilityMinSid?: number
  responsibilityMaxSid?: number
  targetUnionCount: number
  attemptCount: number
}

export type ManualRatingBackfillStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'completed_with_failures'
  | 'failed'

export interface ManualRatingBackfillJob {
  schemaVersion: 1
  type: 'manual-rating-backfill'
  jobId: string
  status: ManualRatingBackfillStatus
  phase: 'planning' | 'collecting' | 'persisting' | 'summarizing'
  createdAt: string | null
  updatedAt: string | null
  finishedAt: string | null
  message: string | null
  requestedMinSid: number
  requestedMaxSid: number
  targetSnapshotSha256: string
  targetMountainTotal: number
  targetUnionTotal: number
  targetUnionCompleted: number
  targetUnionSuccess: number
  targetUnionFailed: number
  /** Distinct guilds, not account attempts. Absent for jobs without a verified summary. */
  backfillCounts?: {
    complete: number
    rating_missing: number
    quota_missing: number
    both_missing: number
    unknown: number
  }
  attemptTotal: number
  attemptCompleted: number
  requestSentCount: number
  successWithoutRateCount: number
  serverRejectedCount: number
  suspectedRateLimitCount: number
  notExecutedAfterStopCount: number
  loginUnavailableCount: number
  validMemberRatingCount: number
  persistedMemberRatingCount: number
  completeMissingMountainRanges: ManualRatingMissingRange[]
  noTargetMountainRanges: ManualRatingMissingRange[]
  unassignedMountainRanges: ManualRatingMissingRange[]
  participatingAccountCount: number
  participatingAccounts: ManualRatingBackfillParticipatingAccount[]
  stateUpdated: boolean
  stateUpdateError: string | null
  attempts: ManualRatingBackfillAttempt[]
}

export type JiuyouHalf = 'upper' | 'lower' | 'final'
export type JiuyouTier = 'elite' | 'divine'

export interface JiuyouCapturedScope {
  zone: number
  half: JiuyouHalf
}

export interface JiuyouAllianceRow {
  seedRank: number
  unionId: string
  name: string
  leaderName: string
  power: string | null
  score: number | null
  overallRank: number | null
  /** 组内名次（最近一次结算的组内排名 1-12）。 */
  groupRank?: number | null
  /** 组内分数（最近一次结算的占地积分）。 */
  cityScore?: number | null
  finalRank?: number | null
  weeklyPoints?: number | null
}

export interface JiuyouFaction {
  label: string
  unionIds: string[]
  neutral: boolean
}

export interface JiuyouGroupCapture {
  gameType: number
  groupId: number
  groupLabel: string
  tier: JiuyouTier
  alliances: JiuyouAllianceRow[]
  factions?: JiuyouFaction[]
}

export interface JiuyouCapture {
  id: string
  accountId?: string
  /** Server-verified account-pool candidates that can read this capture's result. */
  settlementAccountIds?: string[]
  eventMonth: string
  weekIndex: number
  resultWeekIndex: number
  createdAt: string
  publishedAt: string | null
  reviewedAt: string | null
  status: 'pending_review' | 'confirmed'
  zone: number
  half: JiuyouHalf
  detectedZone: number
  detectedHalf: JiuyouHalf
  primaryGameType: number
  primaryGroupId: number
  hasSettledScores: boolean
  groups: JiuyouGroupCapture[]
}

export interface JiuyouCaptureList {
  rows: JiuyouCapture[]
  activeJobId: string | null
  defaultPeriod: {
    eventMonth: string
    weekIndex: number
  }
  /** Present when the list is scoped to a period; years/months are summary-only. */
  months?: string[]
  zones?: number[]
  /** Weekly all-block capture coverage derived from the newest month's open zones. */
  blockCapture?: {
    blockCount: number
    zoneCount: number
  }
  scope?: {
    eventMonth: string
    weekIndex: number | null
    zone: number | null
  }
  latestPeriod?: {
    eventMonth: string
    weekIndex: number
  } | null
}

/** Credentials and protocol identifiers are intentionally absent from this option. */
export interface JiuyouAccountOption {
  accountId: string
  label: string
  crossServerName: string
  regionId: number | null
  /** Maintained mountain/server order position; absent metadata remains unknown. */
  minSid?: number | null
  /** First game server ID in the configured range, without truncating seven-digit IDs. */
  serverStart?: number | null
  maskedAccount: string
  mountainName?: string | null
  ready: boolean
  lastVerifiedAt: string | null
  captureCount: number
  lastCaptureAt: string | null
}

export interface JiuyouScheduleConfig {
  /** Manual plan is the current UI mode; omitted by older saved configs. */
  scheduleMode?: 'manual' | 'legacy'
  enabled: boolean
  discoveryDay: number
  discoveryTime: string
  collectionWeekdays: number[]
  collectionTime: string
  collectionAt: string
  disabledAccounts: string[]
  primaryAccounts: Record<string, string>
  refreshLogin: boolean
}

export interface JiuyouScheduleAccount {
  /** Opaque change marker for role-specific feedback on the admin workbench. */
  roleRevision?: string
  serverRange?: string | null
  serverId?: number | null
  hasLoginMaterial?: boolean
  loginMaterialFileExists?: boolean
  loginMaterialCapturedAt?: string | null
  lastVerifiedAt?: string | null
  loginDiagnostics?: StoredCrossAccount['loginDiagnostics']
  accountId: string
  label?: string
  maskedAccount?: string
  mountainName?: string | null
  crossServerName?: string
  regionId?: number | null
  ready?: boolean
  scopeKey: string | null
  status: string
  disabled: boolean
  primaryScopes: string[]
}

export interface JiuyouScheduleView {
  lastRun?: JiuyouCaptureJob | null
  config: JiuyouScheduleConfig
  eventMonth: string
  scopes: string[]
  accounts: JiuyouScheduleAccount[]
}

/** Public Jiuyou data. It must not grow storage/protocol identifiers. */
export interface JiuyouPublicAllianceRow {
  seedRank: number
  name: string
  leaderName: string
  power: string | null
  score: number | null
  overallRank: number | null
  finalRank?: number
  weeklyPoints?: number
  monthlyPoints?: number
  monthlyRank?: number
  qualificationZone?: boolean
  qualified?: boolean
  factionLabel?: string
  factionNeutral?: boolean
  guildPath?: string
}

export interface JiuyouPublicFaction {
  label: string
  allianceCount: number
  neutral: boolean
}

export interface JiuyouPublicGroup {
  key: string
  label: string
  tier: JiuyouTier
  alliances: JiuyouPublicAllianceRow[]
  factions?: JiuyouPublicFaction[]
  settled?: boolean
  resultAvailable?: boolean
}

export interface JiuyouMonthlyAlliance {
  name: string
  leaderName: string
  power: string | null
  monthlyPoints: number
  monthlyRank: number
  qualificationZone: boolean
  qualified: boolean
  latestFinalRank?: number
  latestWeekIndex: number
  guildPath?: string
}

export interface JiuyouMonthlyBoard {
  eventMonth: string
  rows: Array<{
    zone: number
    half: JiuyouHalf
    tier: JiuyouTier
    alliances: JiuyouMonthlyAlliance[]
  }>
}

export interface JiuyouZonePowerAlliance {
  rank: number
  name: string
  power: string | null
  tier: JiuyouTier
  groupLabel: string
  half: JiuyouHalf
  guildPath?: string
}

export interface JiuyouZoneMountainRange {
  minSid: number
  maxSid: number
  startName: string
  endName: string
}

export interface JiuyouZonePowerBoard {
  zone: number
  availableZones?: number[]
  eventMonth: string
  weekIndex: number
  mountainRange: JiuyouZoneMountainRange | null
  rows: JiuyouZonePowerAlliance[]
}

export interface JiuyouPublicCapture {
  eventMonth: string
  weekIndex: number
  publishedAt: string
  zone: number
  half: JiuyouHalf
  groups: JiuyouPublicGroup[]
}

export interface JiuyouPublicNavigation {
  eventMonth: string
  weekIndex: number
  periods: Array<{
    eventMonth: string
    weeks: number[]
    finalWeeks?: number[]
  }>
  rows: Array<{
    zone: number
    half: JiuyouHalf
    groups: Array<Pick<JiuyouPublicGroup, 'key' | 'label' | 'tier'>>
  }>
}

export interface JiuyouPublicPageData {
  zonePower?: JiuyouZonePowerBoard | null
  forecast?: import('../features/jiuyouPrediction/predict.ts').JiuyouPublicForecast | null
  capture: JiuyouPublicCapture | null
  navigation: JiuyouPublicNavigation
  monthly: JiuyouMonthlyBoard
}

export interface JiuyouDiscussionScope {
  eventMonth: string
  weekIndex: number
  zone: number
  half: JiuyouHalf
  groupLabel: string
}

export interface JiuyouDiscussionReply {
  id: number
  floor: number
  authorName: string
  body: string
  createdAt: string
  deleted: boolean
  canDelete: boolean
  replies: JiuyouDiscussionReply[]
}

export interface JiuyouDiscussionTopic {
  id: number
  title: string
  body: string
  authorName: string
  createdAt: string
  deleted: boolean
  isAuthor: boolean
  replyCount: number
  likeCount: number
  liked: boolean
  canDelete: boolean
  replies: JiuyouDiscussionReply[]
}

export interface JiuyouDiscussionPage {
  scope: JiuyouDiscussionScope
  topics: JiuyouDiscussionTopic[]
}

export interface JiuyouPredictionOption {
  label: string
  voteCount: number
  selected: boolean
}

export interface JiuyouPredictionPage {
  scope: JiuyouDiscussionScope
  closesAt: string
  open: boolean
  selectedFactionLabel: string | null
  factions: JiuyouPredictionOption[]
}

export interface JiuyouDiscussionAdminEntry extends JiuyouDiscussionScope {
  id: number
  kind: 'topic' | 'reply'
  topicId: number
  title: string | null
  body: string
  authorName: string
  createdAt: string
  deleted: boolean
  deletedAt: string | null
}

export interface JiuyouCaptureJob {
  scopeMode?: boolean
  blockMode?: boolean
  finalBlockMode?: boolean
  id: string
  type: 'jiuyou-group-capture' | 'jiuyou-all-group-capture' | 'jiuyou-local-export' | 'jiuyou-settlement'
  status: 'queued' | 'running' | 'success' | 'duplicate' | 'failed'
  failureCode?: string
  failureStage?: 'session' | 'group' | 'rank_snapshot' | 'member_power' | 'settlement' | 'finalize'
  failureType?: string
  /** Present on single-account recovery results; batch telemetry lives per account below. */
  sessionRefreshAttempted?: boolean
  sessionRefreshRecovered?: boolean
  originalWSFailureReason?: 'login_no_response' | 'session_expired'
  createdAt: string
  finishedAt: string | null
  message: string
  progress: number
  captureId?: string
  duplicateCaptureId?: string
  /** Captured groups; for all-account batches this is the unique group total. */
  groupCount?: number
  hasSettledScores?: boolean
  partial?: boolean
  missingPowerCount?: number
  missingRankCount?: number
  /** Ordinary collector power coverage fields; absent on older saved jobs. */
  warningCount?: number
  powerCollectedCount?: number
  powerMissingCount?: number
  exportFileName?: string
  collectionWarnings?: Array<{
    phase: 'rank_snapshot' | 'member_power' | 'group_point_history'
    code: string
  }>
  scoreUpdateCount?: number
  settledGroupCount?: number
  /** Authoritative settlement coverage; absent on jobs from older servers. */
  settlementState?: 'settled' | 'partial' | 'unsettled'
  fullySettledGroupCount?: number
  partialSettlementGroupCount?: number
  pendingSettlementGroupCount?: number
  /** Bounded safe identifiers only; UI maps codes to local copy instead of rendering them. */
  settlementWarnings?: Array<{
    code: JiuyouSettlementWarningCode
    groupId: number
    gameType: number
  }>
  updated?: boolean
  updatedCount?: number
  requiresAdminAttention?: boolean
  accountTotal?: number
  accountCompleted?: number
  accountSuccess?: number
  accountFailed?: number
  accountSkipped?: number
  concurrency?: number
  intervalSeconds?: number
  activeAccountCount?: number
  capturedScopes?: JiuyouCapturedScope[]
  /** Number of unique groups newly added to the store by this batch. */
  addedGroupCount?: number
  /** Number of repeated groups deduplicated across accounts. */
  duplicateGroupCount?: number
  accounts?: Array<{
    scopeKey?: string
    progress?: number
    exportRelativePath?: string
    exportFileName?: string
    index: number
    /** Public cross-server display label only; never a credential/account name. */
    label: string
    status: 'queued' | 'running' | 'success' | 'duplicate' | 'failed' | 'skipped'
    groupCount?: number
    capturedScopes?: JiuyouCapturedScope[]
    partial?: boolean
    powerCollectedCount?: number
    powerMissingCount?: number
    missingRankCount?: number
    warningCount?: number
    updatedCount?: number
    settlementState?: 'settled' | 'partial' | 'unsettled'
    message?: string
    failureCode?: string
    /** Safe recovery telemetry; absent on older jobs and never includes session material. */
    sessionRefreshAttempted?: boolean
    sessionRefreshRecovered?: boolean
    originalWSFailureReason?: 'login_no_response' | 'session_expired'
  }>
}

export type JiuyouSettlementWarningCode =
  | 'partial_final_rank'
  | 'final_rank_missing'
  | 'invalid_final_rank'
  | 'missing_baseline'
  | 'identity_conflict'
  | 'incomplete_result_data'
  | 'no_valid_score_delta'

/**
 * Safe, non-secret account-pool selection telemetry returned while a bulk job
 * validates candidate sessions. The nested job field is optional and may be
 * partial when reading jobs written by an older server.
 */
export type PoolValidationEstimateBasis = 'observed_ready_rate' | 'warming_up' | 'finished'
export type PoolValidationSelectionState = 'selecting' | 'ready' | 'exhausted'
export type PoolValidationAutomaticRefreshPause =
  | 'recovery_budget_busy'
  | 'recovery_budget_state_unavailable'
  | 'recovery_budget_daily_limit'
  | 'recovery_budget_account_fallback_used'
  | 'recovery_budget_fallback_circuit_open'
  | 'recovery_budget_blocked'
  | 'recovery_budget_account_blocked'

export interface PoolValidationProgress {
  target: number
  checked: number
  accepted: number
  /** Refresh decision count; may include budget-denied decisions. */
  refreshAttempted: number
  rejected: number
  lastAccountId: string | null
  lastResult: string | null
  bootstrapCandidates: number
  automaticRefreshPause: PoolValidationAutomaticRefreshPause | null
  candidateTotal: number
  validationActive: number
  validationPending: number
  refreshQueued: number
  refreshInFlight: boolean
  refreshCompleted: number
  elapsedSeconds: number
  estimatedRemainingSeconds: number | null
  estimateBasis: PoolValidationEstimateBasis
  selectionState: PoolValidationSelectionState
}

export type CompatiblePoolValidationProgress = Partial<PoolValidationProgress>

interface PoolPreparation {
  /** Actual slots available, not the requested limit or a live worker count. */
  poolSize?: number
  preparation?: { completed: number; total: number }
}

export interface FullUnionUpdateJob extends PoolPreparation {
  id: string
  type: 'full-union-update'
  mode?: BulkUpdateMode
  status: 'running' | 'stopping' | 'stopped' | 'success' | 'failed'
  stopRequested?: boolean
  forced?: boolean
  exitCode?: number | null
  createdAt: string
  finishedAt: string | null
  message: string
  total: number
  completed: number
  success: number
  unavailable: number
  failed: number
  stale: number
  /** Absent on older jobs/servers; newer snapshots are safe telemetry only. */
  validation?: CompatiblePoolValidationProgress | null
}

export interface FullMemberUpdateJob extends PoolPreparation {
  id: string
  type: 'full-member-update'
  mode?: FullMemberUpdateMode
  status: 'running' | 'stopping' | 'stopped' | 'success' | 'failed'
  phase: 'sessions' | 'members' | 'attributes' | 'complete' | 'failed' | 'stopped'
  stopRequested?: boolean
  forced?: boolean
  exitCode?: number | null
  createdAt: string
  finishedAt: string | null
  message: string
  unionTotal: number
  unionCompleted: number
  unionSuccess: number
  unionFailed: number
  memberTotal: number
  memberCompleted: number
  attributeSuccess: number
  attributeFailed: number
  levelObservation?: {
    detailResponseSuccess: number
    detailResponseFailed: number
    field20Present: number
    field24ListPresent: number
    spinalMappingHit: number
    field24ListWithoutSpinalMapping: number
    universeReturned: number
    universeMissing: number
    divineSpinalReturned: number
    divineSpinalMissing: number
  }
  participatingAccountCount?: number
  participatingAccounts?: Array<{
    slot: number
    accountId: string
    regionId: number
    sessionSource: 'existing' | 'refreshed'
    assignedUnionCount: number
    completedUnionCount: number
    successfulUnionCount: number
    failedUnionCount: number
    persistedUnionCount: number
    persistedMemberCount: number
  }>
  persistedUnionCount?: number
  persistedMemberCount?: number
  artifact?: string
  /** Absent on older jobs/servers; newer snapshots are safe telemetry only. */
  validation?: CompatiblePoolValidationProgress | null
}

export interface LoginCollectInput {
  regionId: number
  crossServerName: string
  serverRange: string
  serverStart: number | null
  serverEnd: number | null
  account: string
  password: string
  accountId?: string
  topN?: number | null
  serverId?: number
}

export interface AdminCrossRegionOption {
  id: number
  name: string
  bid: number
  eid: number
  serverRange: string
  mountainRange: string
  mountainMinSid: number | null
  mountainMaxSid: number | null
  sortOrder: number
}
