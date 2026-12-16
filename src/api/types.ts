export type UserRole = 'user' | 'member' | 'admin'

export interface LoginUser {
  id: number
  username: string
  role?: UserRole
  alliance_id: number
  alliance_name: string
  role_name: string
  region_id?: number
  region_name?: string
  union_id?: string
}

export interface PersonalPointsStatus {
  adEnabled?: boolean
  day: string
  base: number
  spent: number
  adClaims: number
  adLimit: number
  adReward: number
  unlimited: boolean
  remaining: number
}

export interface MeUser {
  personalPointsAvailable?: boolean
  id: number
  username: string
  role?: UserRole
  role_name: string
  role_id: string
  alliance_id: number
  alliance_name: string
  region_id: number
  union_id: string
  total_power: string
  region_name: string
  parent_alliance: string
  flagship_active: boolean
  flagship_expires_at: string | null
  personal_membership?: {
    active: boolean
    expires_at: string
    region_id: number
    union_id: string
    alliance_name: string
    region_name: string
  } | null
}

export type PersonalMembershipGuildKey = { regionId: number; unionId: string }
export type PersonalMembershipGuild = PersonalMembershipGuildKey & { allianceName: string; regionName: string }

export interface AdminPersonalMembershipDetails {
  userId: number
  candidates: Array<PersonalMembershipGuild & { current: boolean; lastSeenAt: string; departedAt: string | null }>
  defaultGuild: PersonalMembershipGuildKey | null
  membership: (PersonalMembershipGuild & { active: boolean; expiresAt: string }) | null
}

export type RenewAdminPersonalMembershipInput = {
  kind: 'week' | 'month' | 'custom-days'
  days?: number
  guild?: PersonalMembershipGuildKey
}

export interface MiniBindingStatus {
  bound: boolean
  miniBoundAt: string | null
  unboundAt: string | null
  rebindAvailableAt: string | null
  siteUsername: string | null
}

export interface MiniBindingCode {
  code: string
  expiresAt: string
}

export interface RegistrationRegion {
  id: number
  name: string
  allianceCount: number
  sortOrder: number
}

export interface RegistrationAlliance {
  allianceId: number
  allianceName: string
  regionId: number
  regionName: string
  unionId: string
  totalPower?: string
  memberCount?: number
}

export interface RegistrationDiscoveryJob {
  id: string
  unionId: string
  status: 'queued' | 'running' | 'success' | 'failed'
  phase: 'queued' | 'catalog' | 'alliance' | 'members' | 'complete' | 'failed'
  message: string
  createdAt: string
  finishedAt: string | null
  result?: {
    regionId: number
    regionName: string
    unionId: string
    allianceName: string
  }
}

export interface ManagedAllianceAdminRow extends RegistrationAlliance {
  status: 'active' | 'excluded'
  managed: boolean
  updatedAt: string | null
}

export interface ManagedAllianceAdminResponse {
  rows: ManagedAllianceAdminRow[]
  total: number
  active: number
  excluded: number
}

export interface AllianceMembershipRow extends RegistrationAlliance {
  totalPower: string
  memberCount: number
  expiresAt: string | null
  active: boolean
}

export interface AllianceMembershipBulkRenewalInput {
  scope: 'active' | 'all'
  days: number
}

export interface AllianceMembershipBulkRenewalPreview extends AllianceMembershipBulkRenewalInput {
  total: number
  active: number
  expired: number
  unopened: number
  previewToken: string
}

export interface AllianceMembershipHistoryEntry {
  id: number
  operation: 'open' | 'renew' | 'reduce'
  unit: 'day' | 'week' | 'month'
  duration: number
  previousExpiresAt: string | null
  expiresAt: string
  occurredAt: string
  operator: string
}

export interface AllianceMembershipHistoryPage {
  rows: AllianceMembershipHistoryEntry[]
  nextBeforeId: number | null
}

export interface UserAllianceMembershipHistoryPage {
  allianceName: string
  rows: Array<Omit<AllianceMembershipHistoryEntry, 'operator'>>
  nextBeforeId: number | null
}

export interface AllianceTag {
  name: string
  color: string
}

export interface AllianceTagCatalogItem extends AllianceTag {
  count: number
}

export interface AllianceTagAdminRow extends RegistrationAlliance {
  totalPower: string
  memberCount: number
  minSid: number | null
  maxSid: number | null
  tag: AllianceTag | null
}

export interface AllianceTagFilter {
  query: string
  tagName?: string
  minSid: number
  maxSid: number
}

export type AllianceTagBatchSelection =
  | {
      mode: 'explicit'
      keys: Array<{ regionId: number; unionId: string }>
    }
  | {
      mode: 'all-filtered'
      filter: AllianceTagFilter
      expectedTotal: number
      expectedSelectionDigest?: string
      excludedKeys: Array<{ regionId: number; unionId: string }>
    }

export interface AllianceTagAdminResponse {
  rows: AllianceTagAdminRow[]
  total: number
  selectionDigest: string
  tags: AllianceTagCatalogItem[]
  mountains: {
    minSid: number
    maxSid: number
    names: string[]
  }
}

export interface AllianceTagBatchRequest {
  operation: 'set' | 'clear'
  selection: AllianceTagBatchSelection
  tagName?: string
  tagColor?: string
}

export interface AllianceTagBatchResponse {
  ok: true
  operation: 'set' | 'clear'
  matched: number
  changed: number
  unchanged: number
  tags: AllianceTagCatalogItem[]
}

export interface AdminSiteStats {
  date: string
  todayClicks: number
  todayPageViews: number
  todayRegistrations: number
  totalUsers: number
  memberUsers: number
  activeSessions: number
  generatedAt: string
}

export type AdminUserBaseRole = 'admin' | 'user'
export type AdminUserStatusFilter = 'all' | 'active' | 'disabled'

export interface AdminUserListItem {
  id: number
  username: string
  baseRole: AdminUserBaseRole
  effectiveRole: UserRole
  gameRoleId: string
  gameRoleName: string
  allianceId: number
  allianceName: string
  regionId: number
  regionName: string
  unionId: string
  disabled: boolean
  createdAt: string
  updatedAt: string
  membershipActive: boolean
  membershipExpiresAt: string | null
  activeSessionCount: number
  lastSessionAt: string | null
  miniBound: boolean
  miniBoundAt: string | null
  miniUnboundAt: string | null
  miniRebindAvailableAt: string | null
}

export interface AdminUserListResponse {
  rows: AdminUserListItem[]
  total: number
  page: number
  pageSize: number
}

export interface LoginResponse {
  ok: boolean
  user: LoginUser
  error?: string
}

export interface Leader {
  player_name: string
  power: string
  player_rank: number
}

export interface GradeBucket {
  current: number
  max: number
}

export interface GuildDetail {
  id: number
  name: string
  total_power: string
  union_id: string
  region_id: number
  region_name: string
  parent_alliance: string
  parent_color: string
  flagship: boolean
  last_update_at: string
  grade_s_num: number
  grade_s_max: number
  grade_a_num: number
  grade_a_max: number
  grade_b_num: number
  grade_b_max: number
  grade_c_num: number
  grade_c_max: number
  leaders: Leader[]
  has_rating: boolean
  rating_has_quota?: boolean
  grades: Record<string, GradeBucket>
  is_own_alliance: boolean
}

export interface Member {
  id: number | string
  server_id?: number | null
  server_label?: string
  role_name: string
  role_level: number
  rate: number | string | null
  damage_buff: number
  damage_reduction: number
  strong_heal: number
  weak_heal: number
  strong_spirit: number
  weak_spirit: number
  parry?: string | number | null
  reduce_parry?: string | number | null
  breaking_armor?: string | number | null
  reduce_breaking_armor?: string | number | null
  universe_level?: number | null
  universe_puzzle_level?: number | null
  divine_spinal_level?: number | null
  /** Raw values of the 48 extended attributes keyed by attributeCatalog keys. */
  extra_attributes?: Record<string, string> | null
  latest_power: string
}

export interface DepartedMember {
  id: number | string
  role_name: string
  role_level: number
  last_power: string
  departed_at: string
}

export interface JoinedMember {
  id: number | string
  role_name: string
  role_level: number
  joined_power: string
  joined_at: string
  current_member: boolean | null
}

export interface PowerHistoryRow {
  total_power: string
  member_count: number
  recorded_at: string
}

export interface MemberHistoryRow {
  power: string
  role_level: number
  recorded_at: string
  damage_buff?: number | string | null
  damage_reduction?: number | string | null
  strong_heal?: number | string | null
  weak_heal?: number | string | null
  strong_spirit?: number | string | null
  weak_spirit?: number | string | null
  parry?: number | string | null
  reduce_parry?: number | string | null
  breaking_armor?: number | string | null
  reduce_breaking_armor?: number | string | null
  extra_attributes?: Record<string, string> | null
  source_kind?: 'prior-day'
  source_recorded_at?: string
}

export interface SupremePrediction {
  insufficient: boolean
  s_count: number
  a_count: number
  total: number
  rank_s1_power: string
  rank_end_power: string
  prediction: string
}

export interface MemberChanges {
  days: number
  joined: number
  left: number
}

export type RankingBoard =
  | 'alliance_power'
  | 'alliance_avg_bonus'
  | 'alliance_avg_level'
  | 'leader_power'
  | 'leader_bonus'

export interface RankingResponse {
  board: RankingBoard
  rows: Record<string, unknown>[]
  guest_limited?: boolean
  sort?: string
  trim?: number
}

export interface SearchResponse {
  q: string
  scope: string
  alliances: Array<{
    id: number
    name: string
    total_power: string
    union_id: string
    region_name: string
    parent_alliance: string
    parent_color: string
  }>
  members: Array<{
    id: number
    role_name: string
    role_level: number
    rate: string | number | null
    power_num: string
    latest_power: string
    alliance_id: number
    alliance_name: string
    region_name: string
    parent_alliance: string
  }>
  regions: Array<{
    id: number
    name: string
    display_name: string
    bid: number
    eid: number
    alliance_count: string
    min_sid: number
    max_sid: number
  }>
  parents: Array<Record<string, unknown>>
}

export interface AlliancesStats {
  alliances: number
  users: number
  members: number
  flagship_alliances: number
  last_updated: string
}

export interface AllianceTopRow {
  id: number
  name: string
  total_power: string
  region_name: string
  parent_alliance: string
  parent_color: string
}
