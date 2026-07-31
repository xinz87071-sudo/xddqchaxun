import type {
  GuildDetail,
  Member,
  MemberChanges,
  PowerHistoryRow,
  SupremePrediction,
} from '../api/types.ts'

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
  departed: []
  changes: MemberChanges
  history: PowerHistoryRow[]
  supreme: SupremePrediction
  meta: {
    source: 'local-outputs'
    createdAt: string
    unionCreatedAt?: string
    attrsCreatedAt?: string
    unionId?: string
    serverId?: number | null
    slogan?: string
  }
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
  accountCount: number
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
  accountId: string
  regionId: number
  status: 'running' | 'success' | 'failed'
  createdAt: string
  finishedAt: string | null
  message: string
  progress?: {
    phase: string
    current: number
    total: number
    percent: number
    message: string
  }
}

export interface DailyUpdateResultRow {
  accountId: string
  regionId: number
  crossServerName?: string
  status: 'success' | 'failed' | 'skipped'
  message: string
  startedAt?: string
  finishedAt?: string
}

export type DailyUpdateMode = 'all-existing' | 'only-pending-today'

export interface DailyUpdateStartOptions {
  onlyPendingToday?: boolean
}

export interface DailyUpdateJob {
  id: string
  type: 'daily-update'
  mode?: DailyUpdateMode
  status: 'running' | 'success' | 'failed'
  createdAt: string
  finishedAt: string | null
  message: string
  total: number
  success: number
  failed: number
  skipped: number
  results: DailyUpdateResultRow[]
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
