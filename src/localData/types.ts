import type {
  DepartedMember,
  GuildDetail,
  Member,
  MemberChanges,
  PowerHistoryRow,
  SupremePrediction,
} from '../api/types.ts'
import type { RealmFilterKey } from '../utils/realm.ts'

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
  changes: MemberChanges
  history: PowerHistoryRow[]
  supreme: SupremePrediction | null
  access?: {
    premium: boolean
    ownGuild: boolean
    canConfigureRatingAccount: boolean
    canExportMembers: boolean
    exportOptions: LocalExportOption[]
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
}

export interface ReferenceUnionIndex {
  capturedAt?: string
  regionCount?: number
  unionCount?: number
  regions?: ReferenceUnionRegion[]
}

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
  | 'alliance_avg_level'
  | 'leader_power'
  | 'leader_bonus'

export type LocalRankingSort = 'sum' | 'buff' | 'reduction'

interface LocalRankingBaseRow {
  regionId: number
  regionName: string
  unionId: string
  allianceName: string
  memberCount: number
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

export interface LocalAllianceBonusRankingRow extends LocalRankingBaseRow {
  board: 'alliance_avg_bonus'
  avgBonusSum: number
  avgDamageBuff: number
  avgDamageReduction: number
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

export interface LocalLeaderBonusRankingRow extends LocalRankingBaseRow {
  board: 'leader_bonus'
  playerId: string
  playerName: string
  roleLevel: number
  power: string
  damageBuff: number
  damageReduction: number
  bonusSum: number
}

export type LocalRankingRow =
  | LocalAlliancePowerRankingRow
  | LocalAllianceBonusRankingRow
  | LocalAllianceLevelRankingRow
  | LocalLeaderPowerRankingRow
  | LocalLeaderBonusRankingRow

export interface LocalRankingsResponse {
  board: LocalRankingBoard
  rows: LocalRankingRow[]
  limited: boolean
  limit: number
  sort: LocalRankingSort
  trim: number
  allianceTags: LocalRankingAllianceTagOption[]
  selectedAllianceTag: string
  selectedRealm: RealmFilterKey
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
  attributesUpdatedAt: string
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
}

export interface StoredCrossAccount {
  id: string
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
  loginMaterialPath?: string
  token?: string
  tokenStatus?: 'pending' | 'valid' | 'expired' | 'error'
  lastVerifiedAt?: string | null
  lastCollectedAt?: string | null
  lastError?: string | null
  note?: string
  createdAt: string
  updatedAt?: string
}

export interface SafeCrossAccount extends Omit<StoredCrossAccount, 'token'> {
  hasToken: boolean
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
  id: string
  type?: 'rating-account-update' | string
  accountId: string
  regionId: number
  status: 'running' | 'success' | 'failed'
  createdAt: string
  finishedAt: string | null
  message: string
  requiresAdminAttention?: boolean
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

export interface BulkUpdateStartOptions {
  onlyPendingToday?: boolean
}

export interface AdminDailyUpdateMetric {
  updated: number
  total: number
  remaining: number
  percent: number
  lastUpdatedAt: string | null
}

export interface AdminDailyUpdateStatus {
  day: string
  generatedAt: string
  alliances: AdminDailyUpdateMetric
  members: AdminDailyUpdateMetric
}

export type RatingUpdateMode = 'all-rating' | 'only-pending-month'

export interface RatingUpdateStartOptions {
  onlyPendingMonth?: boolean
}

export interface RatingUpdateJob {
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

export interface FullUnionUpdateJob {
  id: string
  type: 'full-union-update'
  mode?: BulkUpdateMode
  status: 'running' | 'success' | 'failed'
  createdAt: string
  finishedAt: string | null
  message: string
  total: number
  completed: number
  success: number
  unavailable: number
  failed: number
  stale: number
}

export interface FullMemberUpdateJob {
  id: string
  type: 'full-member-update'
  mode?: BulkUpdateMode
  status: 'running' | 'success' | 'failed'
  phase: 'sessions' | 'members' | 'attributes' | 'complete' | 'failed'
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
  artifact?: string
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
}
