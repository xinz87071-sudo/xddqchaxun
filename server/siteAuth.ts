import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PersonalPoints } from './personalPoints.ts'
import { normalizeManualGuildRating, type ManualGuildRating } from './guildManualRatings.ts'
import { JIUYOU_ZONE_COUNT } from '../shared/jiuyouMapping.ts'

export type SiteRole = 'admin' | 'member' | 'user'

const MAX_ALLIANCE_TAG_BATCH = 5_000
const MAX_MANUAL_GUILD_RATING_BATCH = 100
const MAX_ATTRIBUTE_TREND_COLUMNS = 200
const ATTRIBUTE_TREND_COLUMN_KEY = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?$/i

function normalizeAttributeTrendColumns(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_ATTRIBUTE_TREND_COLUMNS) return null
  const columns = new Set<string>()
  for (const key of value) {
    if (typeof key !== 'string' || key.length > 48 || !ATTRIBUTE_TREND_COLUMN_KEY.test(key)) return null
    columns.add(key)
  }
  return [...columns]
}

function storedAttributeTrendColumns(json: string | null): string[] | null {
  if (json === null) return null
  try {
    return normalizeAttributeTrendColumns(JSON.parse(json))
  } catch {
    return null
  }
}

export interface SiteAllianceIdentity {
  allianceId: number
  allianceName: string
  regionId: number
  regionName: string
  unionId: string
}

type BulkMembershipInput = { scope: unknown; days: unknown }
const BULK_MEMBERSHIP_PREVIEW_TTL_MS = 5 * 60_000

interface SiteRegistrationInput {
  username: unknown
  password: unknown
  gameRoleId: unknown
  gameRoleName: unknown
  alliance: SiteAllianceIdentity
}

export interface SiteAllianceTag {
  regionId: number
  unionId: string
  allianceName: string
  tagName: string
  tagColor: string
  updatedAt: string
}

export interface ManualGuildRatingAssignment {
  playerId: string
  rating: ManualGuildRating
}

export type ManagedAllianceStatus = 'active' | 'excluded'

export interface ManagedAlliance {
  regionId: number
  unionId: string
  allianceName: string
  regionName: string
  status: ManagedAllianceStatus
  source: string
  createdAt: string
  updatedAt: string
}

export interface SiteUser {
  id: number
  username: string
  role: SiteRole
  role_name: string
  role_id: string
  alliance_id: number
  alliance_name: string
  region_id: number
  region_name: string
  union_id: string
  total_power: string
  parent_alliance: string
  flagship_active: boolean
  flagship_expires_at: string | null
  personal_membership?: {
    active: boolean
    expires_at: string
    region_id: number
    region_name: string
    union_id: string
    alliance_name: string
  } | null
}

interface PersonalMembershipGuildTarget {
  regionId: number
  unionId: string
}

interface PersonalMembershipGuildCandidate extends PersonalMembershipGuildTarget {
  allianceName: string
  regionName: string
  current: boolean
  lastSeenAt: string
  departedAt: string | null
}

interface PersonalMembershipDetails {
  userId: number
  candidates: PersonalMembershipGuildCandidate[]
  defaultGuild: PersonalMembershipGuildTarget | null
  membership: null | (PersonalMembershipGuildTarget & {
    active: boolean
    expiresAt: string
    allianceName: string
    regionName: string
  })
}

type PersonalMembershipDuration = { kind: 'week' | 'month' | 'custom-days'; days?: number }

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

export interface MiniBindingStatus {
  bound: boolean
  miniBoundAt: string | null
  unboundAt: string | null
  rebindAvailableAt: string | null
  siteUsername: string | null
}

export interface MiniReviewGuild {
  regionId: number
  regionName: string
  unionId: string
  allianceName: string
}

export interface MiniIdentityProjection extends MiniBindingStatus {
  identityId: number
  expiresAt: string | null
  siteUser: SiteUser | null
  reviewAccess?: boolean
}

export type AdminUserBaseRole = 'admin' | 'user'
export type AdminUserStatusFilter = 'all' | 'active' | 'disabled'

/**
 * Safe account projection for the administrator account list.
 * Authentication secrets and session credentials are intentionally absent.
 */
export interface AdminUserListItem {
  id: number
  username: string
  baseRole: AdminUserBaseRole
  effectiveRole: SiteRole
  roleName: string
  roleId: string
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
  activeSessions: number
  latestSessionAt: string | null
  activeSessionCount: number
  lastSessionAt: string | null
  miniBound: boolean
  miniBoundAt: string | null
  miniUnboundAt: string | null
  miniRebindAvailableAt: string | null
}

export interface AdminUserListSummary {
  total: number
  active: number
  disabled: number
  admins: number
  members: number
  users: number
}

export interface AdminUserListOptions {
  page?: unknown
  pageSize?: unknown
  search?: unknown
  role?: unknown
  baseRole?: unknown
  effectiveRole?: unknown
  status?: unknown
  disabled?: unknown
}

export interface AdminUserListResponse {
  rows: AdminUserListItem[]
  total: number
  page: number
  pageSize: number
  totalPages: number
  summary: AdminUserListSummary
}

export type JiuyouDiscussionHalf = 'upper' | 'lower'
export type JiuyouDiscussionEntryKind = 'topic' | 'reply'

export interface JiuyouDiscussionScope {
  eventMonth: string
  weekIndex: number
  zone: number
  half: JiuyouDiscussionHalf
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

export interface JiuyouDiscussionModerationEntry extends JiuyouDiscussionScope {
  id: number
  kind: JiuyouDiscussionEntryKind
  topicId: number
  title: string | null
  body: string
  authorName: string
  createdAt: string
  deleted: boolean
  deletedAt: string | null
}

interface UserRow {
  id: number
  username: string
  password_hash: string
  base_role: 'admin' | 'user'
  game_role_id: string
  game_role_name: string
  alliance_id: number
  alliance_name: string
  region_id: number
  region_name: string
  union_id: string
  disabled: number
  created_at: string
  updated_at: string
}

interface MembershipRow {
  expires_at: string
}

type GuildScopeRow = Pick<UserRow, 'region_id' | 'region_name' | 'union_id' | 'alliance_name' | 'alliance_id'>

interface PersonalMembershipRow extends GuildScopeRow, MembershipRow {}

interface PersonalMembershipGuildRow {
  region_id: number
  union_id: string
  union_name: string | null
  last_seen_at: string
  departed_at: string | null
}

interface CurrentAllianceMemberRow {
  player_name: string | null
}

interface MiniIdentityRow {
  id: number
  openid_hash: string
  session_token_hash: string | null
  session_expires_at: string | null
  site_user_id: number | null
  last_site_user_id: number | null
  bound_at: string | null
  unbound_at: string | null
  rebind_available_at: string | null
  created_at: string
  updated_at: string
}

interface MiniBindingCodeRow {
  id: number
  site_user_id: number
  code_hash: string
  expires_at: string
  consumed_at: string | null
  created_at: string
}

interface MiniReviewCodeRow {
  id: number
  code_hash: string
  region_id: number
  region_name: string
  union_id: string
  alliance_name: string
  created_at: string
  revoked_at: string | null
}

interface MiniReviewBindingRow {
  mini_identity_id: number
  review_code_id: number
  bound_at: string
}

interface AllianceTagRow {
  region_id: number
  union_id: string
  alliance_name: string
  tag_name: string
  tag_color: string
  updated_at: string
}

interface ManagedAllianceRow {
  region_id: number
  union_id: string
  alliance_name: string
  region_name: string
  status: ManagedAllianceStatus
  source: string
  created_at: string
  updated_at: string
}

interface AdminSeed {
  username?: unknown
  password?: unknown
  displayName?: unknown
}

export class SiteAuthError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status: number, message: string) {
    super(message)
    this.name = 'SiteAuthError'
    this.code = code
    this.status = status
  }
}

export interface SiteAuthConfig {
  authDbPath: string
  historyDbPath: string
  adminSeedPath?: string
  sessionDays?: number
  miniIdentitySecret?: string
  now?: () => Date
}

function nowIso() {
  return new Date().toISOString()
}

function beijingDay(date: Date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

function beijingDayRange(date: Date) {
  const day = beijingDay(date)
  const start = new Date(`${day}T00:00:00+08:00`)
  const end = new Date(start.getTime() + 86_400_000)
  return { day, start: start.toISOString(), end: end.toISOString() }
}

function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

function hashPassword(password: string) {
  const salt = randomBytes(16)
  const derived = scryptSync(password, salt, 64)
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`
}

function passwordMatches(password: string, stored: string) {
  const [algorithm, saltHex, hashHex] = stored.split('$')
  if (algorithm !== 'scrypt' || !saltHex || !hashHex) return false
  const expected = Buffer.from(hashHex, 'hex')
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

function cleanText(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

const MINI_BINDING_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function normalizeMiniOpenid(value: unknown) {
  const openid = cleanText(value)
  if (!openid || openid.length > 256 || hasControlCharacter(openid)) {
    throw new SiteAuthError('invalid_mini_identity', 400, '小程序身份无效')
  }
  return openid
}

function normalizeMiniBindingCode(value: unknown) {
  const code = cleanText(value).toUpperCase()
  if (!/^[A-Z2-9]{8}$/.test(code)) {
    throw new SiteAuthError('binding_code_invalid', 400, '绑定码无效')
  }
  return code
}

function normalizeMiniReviewGuild(value: MiniReviewGuild): MiniReviewGuild {
  const source = value as MiniReviewGuild | null | undefined
  const regionId = source?.regionId
  const regionName = cleanText(source?.regionName)
  const unionId = cleanText(source?.unionId)
  const allianceName = cleanText(source?.allianceName)
  if (typeof regionId !== 'number' || !Number.isSafeInteger(regionId) || regionId <= 0
    || !regionName || regionName.length > 200 || hasControlCharacter(regionName)
    || !/^\d{1,32}$/.test(unionId)
    || !allianceName || allianceName.length > 200 || hasControlCharacter(allianceName)) {
    throw new SiteAuthError('invalid_mini_review_guild', 400, '审核妖盟信息无效')
  }
  return {
    regionId,
    regionName,
    unionId,
    allianceName,
  }
}

function generateMiniBindingCode() {
  const bytes = randomBytes(8)
  return [...bytes].map((byte) => MINI_BINDING_CODE_ALPHABET[byte % MINI_BINDING_CODE_ALPHABET.length]).join('')
}

function hasControlCharacter(value: string) {
  return [...value].some((character) => {
    const code = character.codePointAt(0) ?? 0
    return code <= 31 || code === 127
  })
}

function hasUnsafeDiscussionCharacter(value: string) {
  return [...value].some((character) => {
    const code = character.codePointAt(0) ?? 0
    return (code <= 31 && code !== 10 && code !== 13) || code === 127
  })
}

function validateCredentials(username: string, password: string) {
  if (!/^[\p{Script=Han}A-Za-z0-9_]{1,24}$/u.test(username)) {
    throw new SiteAuthError('invalid_username', 400, '用户名须为 1-24 位汉字、字母、数字或下划线')
  }
  if (password.length < 8 || password.length > 72 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw new SiteAuthError('weak_password', 400, '密码须为 8-72 位，并同时包含字母和数字')
  }
}

function normalizeJiuyouDiscussionScope(value: Partial<JiuyouDiscussionScope>): JiuyouDiscussionScope {
  const eventMonth = cleanText(value.eventMonth)
  const weekIndex = Number(value.weekIndex)
  const zone = Number(value.zone)
  const half = value.half
  const groupLabel = cleanText(value.groupLabel)
  if (!/^\d{4}-\d{2}$/.test(eventMonth)) {
    throw new SiteAuthError('invalid_discussion_scope', 400, '九幽月份无效')
  }
  if (!Number.isInteger(weekIndex) || weekIndex < 1 || weekIndex > 4) {
    throw new SiteAuthError('invalid_discussion_scope', 400, '九幽周次无效')
  }
  if (!Number.isInteger(zone) || zone < 1 || zone > JIUYOU_ZONE_COUNT) {
    throw new SiteAuthError('invalid_discussion_scope', 400, '九幽战区无效')
  }
  if (half !== 'upper' && half !== 'lower') {
    throw new SiteAuthError('invalid_discussion_scope', 400, '九幽半区无效')
  }
  if (!groupLabel || groupLabel.length > 48 || hasControlCharacter(groupLabel)) {
    throw new SiteAuthError('invalid_discussion_scope', 400, '九幽分组无效')
  }
  return { eventMonth, weekIndex, zone, half, groupLabel }
}

function jiuyouPredictionCloseAt(scope: JiuyouDiscussionScope): string {
  const [year, month] = scope.eventMonth.split('-').map(Number)
  let day = 1
  while (new Date(Date.UTC(year, month - 1, day)).getUTCDay() !== 6) day += 1
  day += (scope.weekIndex - 1) * 7
  return new Date(Date.UTC(year, month - 1, day, 13)).toISOString()
}

function normalizeJiuyouPredictionFactions(value: readonly string[], minimum = 0): string[] {
  if (!Array.isArray(value) || value.length > 12) {
    throw new SiteAuthError('invalid_prediction_factions', 400, '胜负预测阵营无效')
  }
  const labels = value.map((label) => cleanText(label))
  if (labels.some((label) => (
    !label || [...label].length > 24 || hasUnsafeDiscussionCharacter(label)
  ))) {
    throw new SiteAuthError('invalid_prediction_factions', 400, '胜负预测阵营无效')
  }
  const unique = new Set(labels.map((label) => label.toLocaleLowerCase()))
  if (unique.size !== labels.length) {
    throw new SiteAuthError('invalid_prediction_factions', 400, '胜负预测阵营重复')
  }
  if (labels.length < minimum) {
    throw new SiteAuthError('jiuyou_prediction_unavailable', 409, '至少配置两个非中立阵营后才能进行胜负预测')
  }
  return labels
}

function normalizeDiscussionText(value: unknown, field: string, minLength: number, maxLength: number) {
  const text = cleanText(value)
  if (text.length < minLength || text.length > maxLength || hasUnsafeDiscussionCharacter(text)) {
    throw new SiteAuthError('invalid_discussion_content', 400, `${field}须为 ${minLength}-${maxLength} 个字符`)
  }
  return text
}

function normalizeDiscussionId(value: unknown, code: string) {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : cleanText(value)
  if (!/^\d+$/.test(text)) throw new SiteAuthError(code, 400, '讨论记录无效')
  const id = Number(text)
  if (!Number.isSafeInteger(id) || id <= 0) throw new SiteAuthError(code, 400, '讨论记录无效')
  return id
}

export class SiteAuthService {
  readonly personalPoints: PersonalPoints
  private readonly config: SiteAuthConfig
  private readonly authDb: DatabaseSync
  private readonly historyDb: DatabaseSync | null
  private readonly sessionDays: number
  private readonly miniIdentitySecret: string
  private readonly clock: () => Date
  private readonly bulkMembershipPreviews = new Map<number, { token: string; fingerprint: string; validUntil: number }>()

  constructor(config: SiteAuthConfig) {
    this.config = config
    fs.mkdirSync(path.dirname(config.authDbPath), { recursive: true })
    this.authDb = new DatabaseSync(config.authDbPath)
    this.authDb.exec('pragma journal_mode = WAL; pragma foreign_keys = ON;')
    this.historyDb = fs.existsSync(config.historyDbPath)
      ? new DatabaseSync(config.historyDbPath, { readOnly: true })
      : null
    this.sessionDays = Math.max(1, config.sessionDays ?? 30)
    this.miniIdentitySecret = config.miniIdentitySecret
      || process.env.WENDINGTAI_MINI_IDENTITY_SECRET
      || randomBytes(32).toString('hex')
    this.clock = config.now || (() => new Date())
    this.initSchema()
    this.personalPoints = new PersonalPoints(this.authDb, () => this.clock().getTime())
    this.seedAdmin()
  }

  close() {
    this.historyDb?.close()
    this.authDb.close()
  }

  private initSchema() {
    this.authDb.exec(`
      create table if not exists site_users (
        id integer primary key autoincrement,
        username text not null collate nocase unique,
        password_hash text not null,
        base_role text not null check (base_role in ('admin', 'user')),
        game_role_id text not null,
        game_role_name text not null,
        alliance_id integer not null default 0,
        alliance_name text not null default '',
        region_id integer not null default 0,
        region_name text not null default '',
        union_id text not null default '',
        disabled integer not null default 0,
        deleted_at text,
        created_at text not null,
        updated_at text not null,
        unique (game_role_id, game_role_name)
      );
      create table if not exists site_sessions (
        token_hash text primary key,
        user_id integer not null references site_users(id) on delete cascade,
        created_at text not null,
        expires_at text not null
      );
      create index if not exists idx_site_sessions_user on site_sessions(user_id);
      create table if not exists site_user_attribute_trend_preferences (
        user_id integer primary key references site_users(id) on delete cascade,
        columns_json text not null
      );
      create table if not exists mini_identities (
        id integer primary key autoincrement,
        provider text not null default 'wechat',
        openid_hash text not null unique,
        session_token_hash text,
        session_expires_at text,
        site_user_id integer references site_users(id) on delete set null,
        last_site_user_id integer references site_users(id) on delete set null,
        bound_at text,
        unbound_at text,
        rebind_available_at text,
        created_at text not null,
        updated_at text not null
      );
      create index if not exists idx_mini_identities_site_user
        on mini_identities(site_user_id);
      create index if not exists idx_mini_identities_last_site_user
        on mini_identities(last_site_user_id);
      create unique index if not exists idx_mini_identities_bound_user
        on mini_identities(site_user_id)
        where site_user_id is not null;
      create table if not exists mini_guest_attribute_trend_preferences (
        identity_id integer primary key references mini_identities(id) on delete cascade,
        columns_json text not null
      );
      create table if not exists mini_binding_codes (
        id integer primary key autoincrement,
        site_user_id integer not null references site_users(id) on delete cascade,
        code_hash text not null unique,
        expires_at text not null,
        consumed_at text,
        created_at text not null
      );
      create index if not exists idx_mini_binding_codes_user
        on mini_binding_codes(site_user_id, created_at desc);
      create table if not exists mini_review_codes (
        id integer primary key autoincrement,
        code_hash text not null unique,
        region_id integer not null,
        region_name text not null,
        union_id text not null,
        alliance_name text not null,
        created_at text not null,
        revoked_at text
      );
      create table if not exists mini_review_bindings (
        mini_identity_id integer primary key references mini_identities(id) on delete cascade,
        review_code_id integer not null references mini_review_codes(id) on delete cascade,
        bound_at text not null
      );
      create index if not exists idx_mini_review_bindings_code
        on mini_review_bindings(review_code_id, bound_at desc);
      create table if not exists site_alliance_memberships (
        region_id integer not null,
        union_id text not null,
        alliance_id integer not null,
        alliance_name text not null,
        expires_at text not null,
        updated_at text not null,
        updated_by integer references site_users(id),
        primary key (region_id, union_id)
      );
      create table if not exists site_alliance_membership_history (
        id integer primary key,
        region_id integer not null,
        union_id text not null,
        operation text not null check (operation in ('open', 'renew', 'reduce')),
        unit text not null check (unit in ('day', 'week', 'month')),
        duration integer not null check (duration > 0),
        previous_expires_at text,
        expires_at text not null,
        occurred_at text not null,
        operator text not null
      );
      create index if not exists idx_site_alliance_membership_history_guild
        on site_alliance_membership_history(region_id, union_id, id desc);
      create index if not exists idx_site_alliance_membership_history_union
        on site_alliance_membership_history(union_id, id desc);
      create table if not exists site_personal_memberships (
        user_id integer primary key references site_users(id) on delete cascade,
        region_id integer not null,
        region_name text not null default '',
        union_id text not null,
        alliance_id integer not null default 0,
        alliance_name text not null,
        expires_at text not null,
        updated_at text not null,
        updated_by integer not null references site_users(id)
      );
      create table if not exists site_alliance_tags (
        region_id integer not null,
        union_id text not null,
        alliance_name text not null default '',
        tag_name text not null,
        tag_color text not null default '#d3a649',
        updated_at text not null,
        updated_by integer references site_users(id),
        primary key (region_id, union_id)
      );
      create index if not exists idx_site_alliance_tags_name on site_alliance_tags(tag_name);
      create table if not exists site_guild_manual_member_ratings (
        region_id integer not null,
        union_id text not null,
        player_id text not null,
        rating integer not null check (rating between 0 and 4),
        updated_at text not null,
        updated_by integer references site_users(id),
        primary key (region_id, union_id, player_id)
      );
      create table if not exists site_daily_metrics (
        day text primary key,
        page_views integer not null default 0,
        clicks integer not null default 0,
        updated_at text not null
      );
      create table if not exists site_managed_alliances (
        union_id text primary key,
        region_id integer not null,
        alliance_name text not null default '',
        region_name text not null default '',
        status text not null default 'active' check (status in ('active', 'excluded')),
        source text not null default 'catalog',
        created_at text not null,
        updated_at text not null,
        updated_by integer references site_users(id)
      );
      create index if not exists idx_site_managed_alliances_status
        on site_managed_alliances(status, region_id, union_id);
      create table if not exists jiuyou_discussion_topics (
        id integer primary key autoincrement,
        event_month text not null,
        week_index integer not null check (week_index between 1 and 4),
        zone integer not null check (zone between 1 and 99),
        half text not null check (half in ('upper', 'lower')),
        group_label text not null,
        author_user_id integer not null references site_users(id),
        author_username text not null,
        title text not null,
        body text not null,
        created_at text not null,
        deleted_at text,
        deleted_by integer references site_users(id),
        deleted_reason text
      );
      create index if not exists idx_jiuyou_discussion_topics_scope
        on jiuyou_discussion_topics(event_month, week_index, zone, half, group_label, created_at desc);
      create table if not exists jiuyou_discussion_replies (
        id integer primary key autoincrement,
        topic_id integer not null references jiuyou_discussion_topics(id),
        parent_reply_id integer references jiuyou_discussion_replies(id),
        author_user_id integer not null references site_users(id),
        author_username text not null,
        body text not null,
        created_at text not null,
        deleted_at text,
        deleted_by integer references site_users(id),
        deleted_reason text
      );
      create index if not exists idx_jiuyou_discussion_replies_topic
        on jiuyou_discussion_replies(topic_id, created_at asc);
      create table if not exists jiuyou_discussion_topic_likes (
        topic_id integer not null references jiuyou_discussion_topics(id),
        user_id integer not null references site_users(id),
        created_at text not null,
        primary key (topic_id, user_id)
      );
      create index if not exists idx_jiuyou_discussion_topic_likes_topic
        on jiuyou_discussion_topic_likes(topic_id, created_at asc);
      create table if not exists jiuyou_match_predictions (
        event_month text not null,
        week_index integer not null check (week_index between 1 and 4),
        zone integer not null check (zone between 1 and 99),
        half text not null check (half in ('upper', 'lower')),
        group_label text not null,
        user_id integer not null references site_users(id),
        faction_label text not null,
        created_at text not null,
        updated_at text not null,
        primary key (event_month, week_index, zone, half, group_label, user_id)
      );
      create index if not exists idx_jiuyou_match_predictions_scope
        on jiuyou_match_predictions(event_month, week_index, zone, half, group_label, faction_label);
    `)
    const userColumns = this.authDb.prepare('pragma table_info(site_users)').all() as Array<{ name: string }>
    if (!userColumns.some((column) => column.name === 'deleted_at')) {
      this.authDb.exec('alter table site_users add column deleted_at text')
    }
    const miniIdentityColumns = this.authDb.prepare('pragma table_info(mini_identities)').all() as Array<{ name: string }>
    if (miniIdentityColumns.length && !miniIdentityColumns.some((column) => column.name === 'last_site_user_id')) {
      this.authDb.exec('alter table mini_identities add column last_site_user_id integer references site_users(id) on delete set null')
      this.authDb.exec('create index if not exists idx_mini_identities_last_site_user on mini_identities(last_site_user_id)')
    }
    this.authDb.exec(`
      create unique index if not exists idx_mini_identities_bound_user
        on mini_identities(site_user_id)
        where site_user_id is not null;
    `)
    const replyColumns = this.authDb.prepare('pragma table_info(jiuyou_discussion_replies)').all() as Array<{ name: string }>
    if (!replyColumns.some((column) => column.name === 'parent_reply_id')) {
      this.authDb.exec('alter table jiuyou_discussion_replies add column parent_reply_id integer')
    }
    this.authDb.exec(`
      create index if not exists idx_jiuyou_discussion_replies_parent
        on jiuyou_discussion_replies(topic_id, parent_reply_id, created_at asc);
    `)
  }

  private seedAdmin() {
    const exists = this.authDb.prepare(
      "select 1 from site_users where base_role = 'admin' limit 1",
    ).get()
    if (exists) return

    let seed: AdminSeed = {
      username: process.env.WENDINGTAI_ADMIN_USERNAME,
      password: process.env.WENDINGTAI_ADMIN_PASSWORD,
      displayName: process.env.WENDINGTAI_ADMIN_DISPLAY_NAME,
    }
    if (this.config.adminSeedPath && fs.existsSync(this.config.adminSeedPath)) {
      seed = JSON.parse(fs.readFileSync(this.config.adminSeedPath, 'utf8')) as AdminSeed
    }
    const username = cleanText(seed.username)
    const password = cleanText(seed.password)
    if (!username || !password) return
    validateCredentials(username, password)
    const displayName = cleanText(seed.displayName) || '管理员'
    const timestamp = nowIso()
    this.authDb.prepare(`
      insert into site_users (
        username, password_hash, base_role, game_role_id, game_role_name,
        alliance_id, alliance_name, region_id, region_name, union_id,
        created_at, updated_at
      ) values (?, ?, 'admin', ?, ?, 0, '问鼎台管理', 0, '管理后台', '', ?, ?)
    `).run(username, hashPassword(password), `admin:${username}`, displayName, timestamp, timestamp)
  }

  private currentMembership(row: UserRow): MembershipRow | undefined {
    if (!row.region_id || !row.union_id) return undefined
    return this.authDb.prepare(`
      select expires_at from site_alliance_memberships
      where region_id = ? and union_id = ? and expires_at > ?
    `).get(row.region_id, row.union_id, this.clock().toISOString()) as MembershipRow | undefined
  }

  private personalMembership(userId: number): PersonalMembershipRow | undefined {
    return this.authDb.prepare(`
      select region_id, region_name, union_id, alliance_id, alliance_name, expires_at
      from site_personal_memberships where user_id = ?
    `).get(userId) as PersonalMembershipRow | undefined
  }

  private currentAllianceTag(row: GuildScopeRow) {
    if (!row.region_id || !row.union_id) return undefined
    return this.authDb.prepare(`
      select tag_name, tag_color from site_alliance_tags
      where region_id = ? and union_id = ?
    `).get(row.region_id, row.union_id) as { tag_name: string; tag_color: string } | undefined
  }

  private currentAllianceMember(row: GuildScopeRow & Pick<UserRow, 'game_role_id'>): CurrentAllianceMemberRow | undefined {
    if (!this.historyDb || !row.region_id || !row.union_id || !row.game_role_id) return undefined
    try {
      return this.historyDb.prepare(`
        select player_name from member_union_status
        where region_id = ? and union_id = ? and player_id = ?
          and departed_at is null
        limit 1
      `).get(row.region_id, row.union_id, row.game_role_id) as CurrentAllianceMemberRow | undefined
    } catch {
      return undefined
    }
  }

  private syncCurrentRoleName(row: UserRow, member: CurrentAllianceMemberRow | undefined) {
    const currentName = cleanText(member?.player_name)
    if (!currentName || currentName === row.game_role_name) return row.game_role_name
    try {
      this.authDb.prepare(`
        update site_users set game_role_name = ?, updated_at = ? where id = ?
      `).run(currentName, nowIso(), row.id)
    } catch {
      // Keep authentication available if legacy duplicate accounts prevent the profile sync.
    }
    return currentName
  }

  private latestAlliancePower(row: GuildScopeRow) {
    if (!this.historyDb || !row.region_id || !row.union_id) return '0'
    try {
      const result = this.historyDb.prepare(`
        select total_power from union_power_history
        where region_id = ? and union_id = ?
        order by recorded_at desc limit 1
      `).get(row.region_id, row.union_id) as { total_power?: unknown } | undefined
      return result?.total_power == null ? '0' : String(result.total_power)
    } catch {
      return '0'
    }
  }

  private publicUser(row: UserRow, persistCurrentRoleName = true): SiteUser {
    const membership = this.currentMembership(row)
    const currentMember = row.base_role === 'admin' ? undefined : this.currentAllianceMember(row)
    const personal = row.base_role === 'admin' || row.disabled ? undefined : this.personalMembership(row.id)
    const activePersonal = personal && personal.expires_at > this.clock().toISOString() ? personal : undefined
    const guild = activePersonal ?? row
    const allianceTag = this.currentAllianceTag(guild)
    const sameGuild = guild.region_id === row.region_id && guild.union_id === row.union_id
    const displayMember = activePersonal && !sameGuild
      ? this.currentAllianceMember({ ...guild, game_role_id: row.game_role_id }) ?? currentMember
      : currentMember
    const active = row.base_role === 'admin' || Boolean(activePersonal || (membership && currentMember))
    const expiries = [
      activePersonal?.expires_at,
      (!activePersonal || (sameGuild && currentMember)) ? membership?.expires_at : undefined,
    ].filter((value): value is string => value !== undefined)
    const role: SiteRole = row.base_role === 'admin' ? 'admin' : active ? 'member' : 'user'
    return {
      id: row.id,
      username: row.username,
      role,
      role_name: persistCurrentRoleName
        ? this.syncCurrentRoleName(row, displayMember)
        : cleanText(displayMember?.player_name) || row.game_role_name,
      role_id: row.game_role_id,
      alliance_id: guild.alliance_id,
      alliance_name: guild.alliance_name,
      region_id: guild.region_id,
      region_name: guild.region_name,
      union_id: guild.union_id,
      total_power: this.latestAlliancePower(guild),
      parent_alliance: allianceTag?.tag_name || '',
      flagship_active: active,
      flagship_expires_at: expiries.sort().at(-1) ?? null,
      ...(personal ? { personal_membership: {
        active: Boolean(activePersonal),
        expires_at: personal.expires_at,
        region_id: personal.region_id,
        region_name: personal.region_name,
        union_id: personal.union_id,
        alliance_name: personal.alliance_name,
      }} : {}),
    }
  }

  private userById(id: number) {
    return this.authDb.prepare('select * from site_users where id = ? and deleted_at is null').get(id) as UserRow | undefined
  }

  getAttributeTrendColumns(userId: number): string[] | null {
    const row = this.authDb.prepare(`
      select preferences.columns_json
      from site_users as users
      left join site_user_attribute_trend_preferences as preferences on preferences.user_id = users.id
      where users.id = ? and users.disabled = 0 and users.deleted_at is null
    `).get(userId) as { columns_json: string | null } | undefined
    if (!row) throw new SiteAuthError('authentication_required', 401, '请先登录')
    return storedAttributeTrendColumns(row.columns_json)
  }

  setAttributeTrendColumns(userId: number, columns: unknown): string[] {
    const normalized = normalizeAttributeTrendColumns(columns)
    if (!normalized) throw new SiteAuthError('invalid_attribute_trend_columns', 400, '属性提升列设置无效')
    const result = this.authDb.prepare(`
      insert into site_user_attribute_trend_preferences (user_id, columns_json)
      select id, ? from site_users
      where id = ? and disabled = 0 and deleted_at is null
      on conflict (user_id) do update set columns_json = excluded.columns_json
    `).run(JSON.stringify(normalized), userId)
    if (!result.changes) throw new SiteAuthError('authentication_required', 401, '请先登录')
    return normalized
  }

  // Guest settings stay with the WeChat identity, never with its last linked user.
  getMiniGuestAttributeTrendColumns(identityId: number): string[] | null {
    const row = this.authDb.prepare(`
      select preferences.columns_json from mini_identities as identity
      left join mini_guest_attribute_trend_preferences as preferences on preferences.identity_id = identity.id
      where identity.id = ? and identity.site_user_id is null
    `).get(identityId) as { columns_json: string | null } | undefined
    if (!row) throw new SiteAuthError('account_changed', 409, '登录账号已变化，请重新打开属性提升')
    return storedAttributeTrendColumns(row.columns_json)
  }

  setMiniGuestAttributeTrendColumns(identityId: number, columns: unknown): string[] {
    const normalized = normalizeAttributeTrendColumns(columns)
    if (!normalized) throw new SiteAuthError('invalid_attribute_trend_columns', 400, '属性提升列设置无效')
    const result = this.authDb.prepare(`
      insert into mini_guest_attribute_trend_preferences (identity_id, columns_json)
      select id, ? from mini_identities where id = ? and site_user_id is null
      on conflict (identity_id) do update set columns_json = excluded.columns_json
    `).run(JSON.stringify(normalized), identityId)
    if (!result.changes) throw new SiteAuthError('account_changed', 409, '登录账号已变化，请重新打开属性提升')
    return normalized
  }

  private assertAdmin(admin: SiteUser) {
    if (!admin || admin.role !== 'admin') {
      throw new SiteAuthError('admin_required', 403, '需要管理员权限')
    }
    const row = this.userById(admin.id)
    if (!row || row.base_role !== 'admin' || row.disabled) {
      throw new SiteAuthError('admin_required', 403, '需要管理员权限')
    }
    return row
  }

  private parseAdminUserId(value: unknown) {
    const text = typeof value === 'number' && Number.isSafeInteger(value)
      ? String(value)
      : cleanText(value)
    if (!/^\d+$/.test(text)) {
      throw new SiteAuthError('invalid_user_id', 400, '账号 ID 无效')
    }
    const id = Number(text)
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new SiteAuthError('invalid_user_id', 400, '账号 ID 无效')
    }
    return id
  }

  private parseAdminListInteger(value: unknown, fallback: number, min: number, max: number, code: string) {
    if (value === undefined || value === null || value === '') return fallback
    const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : cleanText(value)
    if (!/^\d+$/.test(text)) {
      throw new SiteAuthError(code, 400, '分页参数无效')
    }
    const number = Number(text)
    if (!Number.isSafeInteger(number) || number < min || number > max) {
      throw new SiteAuthError(code, 400, '分页参数无效')
    }
    return number
  }

  private adminUserListItem(row: UserRow, persistCurrentRoleName = true): AdminUserListItem {
    const publicUser = this.publicUser(row, persistCurrentRoleName)
    // publicUser may persist a newly observed game role name; read the row again
    // so updatedAt and the returned name describe the same state.
    const syncedRow = persistCurrentRoleName ? this.userById(row.id) || row : row
    const sessionSummary = this.authDb.prepare(`
      select
        sum(case when expires_at > ? then 1 else 0 end) as count,
        max(created_at) as last_created_at
      from site_sessions
      where user_id = ?
    `).get(nowIso(), row.id) as { count: number | null; last_created_at: string | null }
    const miniIdentity = this.miniIdentityForUser(syncedRow.id)
    const miniBound = Boolean(miniIdentity?.site_user_id === syncedRow.id && miniIdentity.bound_at)
    const miniRebindAvailableAt = this.miniRebindAvailableAt(miniIdentity)
    return {
      id: syncedRow.id,
      username: syncedRow.username,
      baseRole: syncedRow.base_role,
      effectiveRole: publicUser.role,
      roleName: publicUser.role_name,
      roleId: syncedRow.game_role_id,
      gameRoleId: syncedRow.game_role_id,
      gameRoleName: publicUser.role_name,
      allianceId: publicUser.alliance_id,
      allianceName: publicUser.alliance_name,
      regionId: publicUser.region_id,
      regionName: publicUser.region_name,
      unionId: publicUser.union_id,
      disabled: Boolean(syncedRow.disabled),
      createdAt: syncedRow.created_at,
      updatedAt: syncedRow.updated_at,
      membershipActive: syncedRow.base_role === 'admin' ? false : publicUser.flagship_active,
      membershipExpiresAt: publicUser.flagship_expires_at,
      activeSessions: Number(sessionSummary.count || 0),
      latestSessionAt: sessionSummary.last_created_at || null,
      activeSessionCount: Number(sessionSummary.count || 0),
      lastSessionAt: sessionSummary.last_created_at || null,
      miniBound,
      miniBoundAt: miniBound ? miniIdentity?.bound_at || null : null,
      miniUnboundAt: miniIdentity?.unbound_at || null,
      miniRebindAvailableAt,
    }
  }

  private issueSession(userId: number) {
    const token = randomBytes(32).toString('base64url')
    const createdAt = nowIso()
    const expiresAt = new Date(Date.now() + this.sessionDays * 86_400_000).toISOString()
    this.authDb.prepare(`
      insert into site_sessions (token_hash, user_id, created_at, expires_at)
      values (?, ?, ?, ?)
    `).run(hashToken(token), userId, createdAt, expiresAt)
    return token
  }

  private verifySiteCredentials(usernameValue: unknown, passwordValue: unknown) {
    const username = cleanText(usernameValue)
    const password = cleanText(passwordValue)
    const row = this.authDb.prepare(
      'select * from site_users where username = ? collate nocase and deleted_at is null',
    ).get(username) as UserRow | undefined
    if (!row || !passwordMatches(password, row.password_hash)) {
      throw new SiteAuthError('invalid_credentials', 401, '账号或密码错误')
    }
    if (row.disabled) throw new SiteAuthError('account_disabled', 403, '账号已禁用')
    return row
  }

  login(usernameValue: unknown, passwordValue: unknown) {
    const row = this.verifySiteCredentials(usernameValue, passwordValue)
    const token = this.issueSession(row.id)
    return { token, user: this.publicUser(row) }
  }

  verifyRegistrationMember(input: {
    gameRoleId: unknown
    gameRoleName: unknown
    alliance: SiteAllianceIdentity
  }) {
    const gameRoleId = cleanText(input.gameRoleId)
    const gameRoleName = cleanText(input.gameRoleName)
    if (!/^\d{6,20}$/.test(gameRoleId)) {
      throw new SiteAuthError('invalid_game_role_id', 400, '请输入正确的数字角色 ID')
    }
    if (!gameRoleName || gameRoleName.length > 40) {
      throw new SiteAuthError('invalid_game_role_name', 400, '请输入正确的角色名称')
    }
    if (!this.historyDb) {
      throw new SiteAuthError('member_data_unavailable', 503, '成员数据库暂不可用')
    }
    const member = this.historyDb.prepare(`
      select 1 from member_union_status
      where region_id = ? and union_id = ? and player_id = ? and player_name = ?
        and departed_at is null
      limit 1
    `).get(
      input.alliance.regionId,
      input.alliance.unionId,
      gameRoleId,
      gameRoleName,
    )
    if (!member) {
      throw new SiteAuthError(
        'game_member_mismatch',
        422,
        '角色 ID、名称与所选妖盟当前成员数据不一致',
      )
    }
    return { gameRoleId, gameRoleName }
  }

  hasCurrentAllianceMembers(regionId: number, unionId: string): boolean {
    if (!this.historyDb) return false
    const row = this.historyDb.prepare(`
      select 1 from member_union_status
      where region_id = ? and union_id = ? and departed_at is null
      limit 1
    `).get(regionId, unionId)
    return Boolean(row)
  }

  private createRegisteredUser(input: SiteRegistrationInput) {
    const username = cleanText(input.username)
    const password = cleanText(input.password)
    validateCredentials(username, password)
    const { gameRoleId, gameRoleName } = this.verifyRegistrationMember(input)

    const timestamp = nowIso()
    try {
      const result = this.authDb.prepare(`
        insert into site_users (
          username, password_hash, base_role, game_role_id, game_role_name,
          alliance_id, alliance_name, region_id, region_name, union_id,
          created_at, updated_at
        ) values (?, ?, 'user', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        username,
        hashPassword(password),
        gameRoleId,
        gameRoleName,
        input.alliance.allianceId,
        input.alliance.allianceName,
        input.alliance.regionId,
        input.alliance.regionName,
        input.alliance.unionId,
        timestamp,
        timestamp,
      )
      const row = this.userById(Number(result.lastInsertRowid))
      if (!row) throw new Error('registered user missing')
      return row
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes('site_users.username')) {
        throw new SiteAuthError('username_taken', 409, '该用户名已注册')
      }
      if (message.includes('site_users.game_role_id')) {
        throw new SiteAuthError('game_role_registered', 409, '该角色 ID 与名称已注册账号')
      }
      throw error
    }
  }

  register(input: SiteRegistrationInput) {
    const row = this.createRegisteredUser(input)
    const token = this.issueSession(row.id)
    return { token, user: this.publicUser(row) }
  }

  authenticate(tokenValue: unknown): SiteUser | null {
    const token = cleanText(tokenValue)
    if (!token) return null
    const session = this.authDb.prepare(`
      select user_id from site_sessions
      where token_hash = ? and expires_at > ?
    `).get(hashToken(token), nowIso()) as { user_id: number } | undefined
    if (!session) return null
    const row = this.userById(session.user_id)
    if (!row || row.disabled) return null
    return this.publicUser(row)
  }

  logout(tokenValue: unknown) {
    const token = cleanText(tokenValue)
    if (token) this.authDb.prepare('delete from site_sessions where token_hash = ?').run(hashToken(token))
  }

  private miniRebindAvailableAt(row: MiniIdentityRow | undefined | null, now = this.miniNow()) {
    if (!row?.rebind_available_at) return null
    const stored = Date.parse(row.rebind_available_at)
    const unbound = row.unbound_at ? Date.parse(row.unbound_at) : NaN
    const deadline = Number.isFinite(unbound) ? Math.min(stored, unbound + 3_600_000) : stored
    return deadline > now.getTime() ? new Date(deadline).toISOString() : null
  }

  private miniNow() {
    return this.clock()
  }

  private miniNowIso() {
    return this.miniNow().toISOString()
  }

  private miniIdentityHash(openid: string) {
    return createHmac('sha256', this.miniIdentitySecret).update(openid).digest('hex')
  }

  private assertMiniSiteUser(user: SiteUser) {
    const row = this.userById(user?.id)
    if (!row || row.disabled) {
      throw new SiteAuthError('authentication_required', 401, '请先登录')
    }
    return row
  }

  private miniIdentityForUser(userId: number) {
    return this.authDb.prepare(`
      select * from mini_identities
      where site_user_id = ? or last_site_user_id = ?
      order by updated_at desc
      limit 1
    `).get(userId, userId) as MiniIdentityRow | undefined
  }

  activePointsIdentityForWebUser(user: SiteUser) {
    const row = this.authDb.prepare(`
      SELECT id FROM mini_identities
      WHERE site_user_id = ? AND bound_at IS NOT NULL
      LIMIT 1
    `).get(user.id) as { id: number } | undefined
    return row?.id ?? null
  }

  private miniReviewBindingForIdentity(identityId: number) {
    return this.authDb.prepare(`
      select
        binding.bound_at,
        review.id as review_code_id,
        review.region_id,
        review.region_name,
        review.union_id,
        review.alliance_name
      from mini_review_bindings as binding
      join mini_review_codes as review on review.id = binding.review_code_id
      where binding.mini_identity_id = ? and review.revoked_at is null
      limit 1
    `).get(identityId) as {
      bound_at: string
      review_code_id: number
      region_id: number
      region_name: string
      union_id: string
      alliance_name: string
    } | undefined
  }

  private miniReviewSiteUser(identity: MiniIdentityRow, guild: MiniReviewGuild): SiteUser {
    return {
      id: -identity.id,
      username: '绑定账号',
      role: 'member',
      role_name: '绑定账号',
      role_id: '',
      alliance_id: 0,
      alliance_name: guild.allianceName,
      region_id: guild.regionId,
      region_name: guild.regionName,
      union_id: guild.unionId,
      total_power: '0',
      parent_alliance: '',
      flagship_active: true,
      flagship_expires_at: null,
    }
  }

  private miniProjection(row: MiniIdentityRow): MiniIdentityProjection {
    const siteUserRow = row.site_user_id ? this.userById(row.site_user_id) : undefined
    const siteUser = row.site_user_id && row.bound_at && siteUserRow && !siteUserRow.disabled
      ? this.publicUser(siteUserRow)
      : null
    const reviewBinding = row.site_user_id === null
      ? this.miniReviewBindingForIdentity(row.id)
      : undefined
    const reviewGuild: MiniReviewGuild | null = reviewBinding
      ? {
        regionId: reviewBinding.region_id,
        regionName: reviewBinding.region_name,
        unionId: reviewBinding.union_id,
        allianceName: reviewBinding.alliance_name,
      }
      : null
    const projectedSiteUser = reviewGuild ? this.miniReviewSiteUser(row, reviewGuild) : siteUser
    const rebindAvailableAt = this.miniRebindAvailableAt(row)
    return {
      identityId: row.id,
      bound: reviewBinding ? true : Boolean(row.site_user_id && row.bound_at),
      miniBoundAt: reviewBinding?.bound_at || row.bound_at,
      unboundAt: row.unbound_at,
      rebindAvailableAt: reviewBinding ? null : rebindAvailableAt,
      siteUsername: reviewBinding ? '绑定账号' : siteUser?.username || null,
      expiresAt: row.session_expires_at,
      siteUser: projectedSiteUser,
      ...(reviewBinding ? { reviewAccess: true } : {}),
    }
  }

  createMiniBindingCode(user: SiteUser) {
    const row = this.assertMiniSiteUser(user)
    const now = this.miniNow()
    const nowIsoValue = now.toISOString()
    const current = this.miniIdentityForUser(row.id)
    if (current?.site_user_id && current.bound_at) {
      throw new SiteAuthError('site_user_already_bound', 409, '当前网站账号已经绑定小程序')
    }
    if (this.miniRebindAvailableAt(current, now)) {
      throw new SiteAuthError('binding_cooldown', 409, '解绑后 1 小时内不能换绑小程序')
    }

    const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString()
    let code = ''
    let codeHash = ''
    this.authDb.exec('begin immediate')
    try {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        code = generateMiniBindingCode()
        codeHash = hashToken(code)
        const ordinaryExists = this.authDb.prepare(
          'select 1 from mini_binding_codes where code_hash = ? limit 1',
        ).get(codeHash)
        const reviewExists = this.authDb.prepare(
          'select 1 from mini_review_codes where code_hash = ? limit 1',
        ).get(codeHash)
        if (!ordinaryExists && !reviewExists) break
        code = ''
      }
      if (!code) {
        throw new SiteAuthError('mini_binding_code_generation_failed', 500, '绑定码生成失败')
      }
      this.authDb.prepare(`
        delete from mini_binding_codes
        where site_user_id = ? and consumed_at is null
      `).run(row.id)
      this.authDb.prepare(`
        insert into mini_binding_codes (site_user_id, code_hash, expires_at, created_at)
        values (?, ?, ?, ?)
      `).run(row.id, codeHash, expiresAt, nowIsoValue)
      this.authDb.exec('commit')
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
    return { code, expiresAt }
  }

  createMiniReviewBindingCode(guildValue: MiniReviewGuild) {
    const guild = normalizeMiniReviewGuild(guildValue)
    const createdAt = this.miniNowIso()
    this.authDb.exec('begin immediate')
    try {
      let code = ''
      let codeHash = ''
      for (let attempt = 0; attempt < 10; attempt += 1) {
        code = generateMiniBindingCode()
        codeHash = hashToken(code)
        const reviewExists = this.authDb.prepare(
          'select 1 from mini_review_codes where code_hash = ? limit 1',
        ).get(codeHash)
        const ordinaryExists = this.authDb.prepare(
          'select 1 from mini_binding_codes where code_hash = ? limit 1',
        ).get(codeHash)
        if (!reviewExists && !ordinaryExists) break
        code = ''
      }
      if (!code) {
        throw new SiteAuthError('mini_review_code_generation_failed', 500, '绑定码生成失败')
      }
      const result = this.authDb.prepare(`
        insert into mini_review_codes (
          code_hash, region_id, region_name, union_id, alliance_name, created_at
        ) values (?, ?, ?, ?, ?, ?)
      `).run(
        codeHash,
        guild.regionId,
        guild.regionName,
        guild.unionId,
        guild.allianceName,
        createdAt,
      )
      this.authDb.exec('commit')
      return { id: Number(result.lastInsertRowid), code, guild, createdAt }
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
  }

  revokeMiniReviewBindingCode(id: number) {
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new SiteAuthError('invalid_mini_review_code_id', 400, '绑定码无效')
    }
    const result = this.authDb.prepare(`
      update mini_review_codes set revoked_at = ?
      where id = ? and revoked_at is null
    `).run(this.miniNowIso(), id)
    return { id, revoked: Number(result.changes || 0) > 0 }
  }

  getMiniReviewBindingCode(id: number) {
    if (!Number.isSafeInteger(id) || id <= 0) return null
    const row = this.authDb.prepare(`
      select
        review.id,
        review.region_id,
        review.region_name,
        review.union_id,
        review.alliance_name,
        review.created_at,
        review.revoked_at,
        (select count(*) from mini_review_bindings as binding
         where binding.review_code_id = review.id) as identity_count
      from mini_review_codes as review
      where review.id = ?
      limit 1
    `).get(id) as {
      id: number
      region_id: number
      region_name: string
      union_id: string
      alliance_name: string
      created_at: string
      revoked_at: string | null
      identity_count: number
    } | undefined
    if (!row) return null
    return {
      id: row.id,
      guild: {
        regionId: row.region_id,
        regionName: row.region_name,
        unionId: row.union_id,
        allianceName: row.alliance_name,
      } satisfies MiniReviewGuild,
      createdAt: row.created_at,
      revokedAt: row.revoked_at,
      identityCount: Number(row.identity_count),
    }
  }

  claimMiniBindingCode(codeValue: unknown, openidValue: unknown) {
    const openid = normalizeMiniOpenid(openidValue)
    return this.claimMiniBindingCodeHash(codeValue, this.miniIdentityHash(openid))
  }

  claimMiniBindingCodeForToken(codeValue: unknown, tokenValue: unknown) {
    const token = cleanText(tokenValue)
    if (!token) throw new SiteAuthError('mini_auth_required', 401, '小程序登录已失效')
    const identity = this.authDb.prepare(`
      select openid_hash from mini_identities
      where session_token_hash = ? and session_expires_at > ?
      limit 1
    `).get(hashToken(token), this.miniNowIso()) as { openid_hash: string } | undefined
    if (!identity) throw new SiteAuthError('mini_token_expired', 401, '小程序登录已失效')
    return this.claimMiniBindingCodeHash(codeValue, identity.openid_hash)
  }

  private claimMiniReviewBindingCodeHash(
    reviewCode: MiniReviewCodeRow,
    identityHash: string,
    nowIsoValue: string,
  ) {
    let identity = this.authDb.prepare(`
      select * from mini_identities where openid_hash = ? limit 1
    `).get(identityHash) as MiniIdentityRow | undefined
    if (!identity) {
      const result = this.authDb.prepare(`
        insert into mini_identities (provider, openid_hash, created_at, updated_at)
        values ('wechat', ?, ?, ?)
      `).run(identityHash, nowIsoValue, nowIsoValue)
      identity = this.authDb.prepare('select * from mini_identities where id = ?').get(
        Number(result.lastInsertRowid),
      ) as unknown as MiniIdentityRow
    }
    if (identity.site_user_id !== null || identity.bound_at) {
      throw new SiteAuthError('mini_identity_bound', 409, '该小程序已经绑定网站账号')
    }
    if (this.miniRebindAvailableAt(identity, new Date(nowIsoValue))) {
      throw new SiteAuthError('binding_cooldown', 409, '该小程序仍在换绑冷却期')
    }

    const existing = this.authDb.prepare(`
      select review_code_id, bound_at from mini_review_bindings
      where mini_identity_id = ? limit 1
    `).get(identity.id) as MiniReviewBindingRow | undefined
    if (existing?.review_code_id === reviewCode.id) {
      return {
        bound: true as const,
        boundAt: existing.bound_at,
        reviewAccess: true as const,
        rebindAvailableAt: null,
      }
    }
    if (existing) {
      this.authDb.prepare(`
        update mini_review_bindings set review_code_id = ?, bound_at = ?
        where mini_identity_id = ?
      `).run(reviewCode.id, nowIsoValue, identity.id)
    } else {
      this.authDb.prepare(`
        insert into mini_review_bindings (mini_identity_id, review_code_id, bound_at)
        values (?, ?, ?)
      `).run(identity.id, reviewCode.id, nowIsoValue)
    }
    return {
      bound: true as const,
      boundAt: nowIsoValue,
      reviewAccess: true as const,
      rebindAvailableAt: null,
    }
  }

  private claimMiniBindingCodeHash(codeValue: unknown, identityHash: string) {
    const code = normalizeMiniBindingCode(codeValue)
    const now = this.miniNow()
    const nowIsoValue = now.toISOString()
    const codeHash = hashToken(code)

    this.authDb.exec('begin immediate')
    try {
      const reviewCode = this.authDb.prepare(`
        select * from mini_review_codes where code_hash = ? limit 1
      `).get(codeHash) as MiniReviewCodeRow | undefined
      if (reviewCode) {
        if (reviewCode.revoked_at) {
          throw new SiteAuthError('mini_review_code_revoked', 410, '绑定码已撤销')
        }
        const result = this.claimMiniReviewBindingCodeHash(reviewCode, identityHash, nowIsoValue)
        this.authDb.exec('commit')
        return result
      }

      const binding = this.authDb.prepare(`
        select * from mini_binding_codes where code_hash = ? limit 1
      `).get(codeHash) as MiniBindingCodeRow | undefined
      if (!binding) throw new SiteAuthError('binding_code_invalid', 400, '绑定码无效')
      if (binding.consumed_at) throw new SiteAuthError('binding_code_used', 409, '绑定码已经使用')
      if (new Date(binding.expires_at).getTime() <= now.getTime()) {
        throw new SiteAuthError('binding_code_expired', 410, '绑定码已过期，请重新生成')
      }

      const siteUser = this.userById(binding.site_user_id)
      if (!siteUser || siteUser.disabled) {
        throw new SiteAuthError('authentication_required', 401, '网站账号不可用')
      }
      const existingUserBinding = this.miniIdentityForUser(siteUser.id)
      if (existingUserBinding?.site_user_id && existingUserBinding.bound_at) {
        throw new SiteAuthError('site_user_already_bound', 409, '当前网站账号已经绑定小程序')
      }
      if (this.miniRebindAvailableAt(existingUserBinding, now)) {
        throw new SiteAuthError('binding_cooldown', 409, '解绑后 1 小时内不能换绑小程序')
      }

      const existingIdentity = this.authDb.prepare(`
        select * from mini_identities where openid_hash = ? limit 1
      `).get(identityHash) as MiniIdentityRow | undefined
      if (existingIdentity?.site_user_id && existingIdentity.bound_at) {
        throw new SiteAuthError('mini_identity_bound', 409, '该小程序已经绑定其他网站账号')
      }
      if (this.miniRebindAvailableAt(existingIdentity, now)) {
        throw new SiteAuthError('binding_cooldown', 409, '该小程序仍在换绑冷却期')
      }

      let miniIdentityId: number
      if (existingIdentity) {
        this.authDb.prepare(`
          update mini_identities
          set site_user_id = ?, last_site_user_id = ?, bound_at = ?,
              unbound_at = null, rebind_available_at = null, updated_at = ?
          where id = ?
        `).run(siteUser.id, siteUser.id, nowIsoValue, nowIsoValue, existingIdentity.id)
        miniIdentityId = existingIdentity.id
      } else {
        const inserted = this.authDb.prepare(`
          insert into mini_identities (
            provider, openid_hash, site_user_id, last_site_user_id,
            bound_at, created_at, updated_at
          ) values ('wechat', ?, ?, ?, ?, ?, ?)
        `).run(identityHash, siteUser.id, siteUser.id, nowIsoValue, nowIsoValue, nowIsoValue)
        miniIdentityId = Number(inserted.lastInsertRowid)
      }
      this.authDb.prepare('delete from mini_review_bindings where mini_identity_id = ?').run(miniIdentityId)
      this.authDb.prepare(`
        update mini_binding_codes set consumed_at = ? where id = ?
      `).run(nowIsoValue, binding.id)
      this.authDb.exec('commit')
      return { bound: true as const, boundAt: nowIsoValue }
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
  }

  getMiniBindingStatus(user: SiteUser): MiniBindingStatus {
    const row = this.assertMiniSiteUser(user)
    const identity = this.miniIdentityForUser(row.id)
    if (!identity) {
      return {
        bound: false,
        miniBoundAt: null,
        unboundAt: null,
        rebindAvailableAt: null,
        siteUsername: null,
      }
    }
    const projection = this.miniProjection(identity)
    return {
      bound: projection.bound,
      miniBoundAt: projection.miniBoundAt,
      unboundAt: projection.unboundAt,
      rebindAvailableAt: projection.rebindAvailableAt,
      siteUsername: projection.siteUsername,
    }
  }

  private unbindMiniIdentityRow(identity: MiniIdentityRow) {
    if (!identity.site_user_id || !identity.bound_at) {
      throw new SiteAuthError('mini_not_bound', 409, '当前没有绑定小程序')
    }
    const unboundAt = this.miniNow()
    const unboundAtIso = unboundAt.toISOString()
    const rebindAvailableAt = new Date(unboundAt.getTime() + 3_600_000).toISOString()
    this.authDb.prepare(`
      update mini_identities
      set site_user_id = null, last_site_user_id = ?, bound_at = null,
          unbound_at = ?, rebind_available_at = ?,
          session_token_hash = null, session_expires_at = null, updated_at = ?
      where id = ? and site_user_id = ?
    `).run(identity.site_user_id, unboundAtIso, rebindAvailableAt, unboundAtIso, identity.id, identity.site_user_id)
    return { rebindAvailableAt }
  }

  unbindMiniIdentity(user: SiteUser) {
    const row = this.assertMiniSiteUser(user)
    const identity = this.authDb.prepare(`
      select * from mini_identities
      where site_user_id = ? and bound_at is not null
      limit 1
    `).get(row.id) as MiniIdentityRow | undefined
    if (!identity) throw new SiteAuthError('mini_not_bound', 409, '当前网站账号没有绑定小程序')
    return this.unbindMiniIdentityRow(identity)
  }

  unbindMiniIdentityForToken(tokenValue: unknown) {
    const token = cleanText(tokenValue)
    if (!token) throw new SiteAuthError('mini_auth_required', 401, '小程序登录已失效')
    const identity = this.authDb.prepare(`
      select * from mini_identities
      where session_token_hash = ? and session_expires_at > ?
      limit 1
    `).get(hashToken(token), this.miniNowIso()) as MiniIdentityRow | undefined
    if (!identity) throw new SiteAuthError('mini_token_expired', 401, '小程序登录已失效')
    const tokenHash = hashToken(token)
    const reviewBinding = this.authDb.prepare(`
      select 1 from mini_review_bindings where mini_identity_id = ? limit 1
    `).get(identity.id)
    if (!reviewBinding) return this.unbindMiniIdentityRow(identity)

    this.authDb.exec('begin immediate')
    try {
      const current = this.authDb.prepare(`
        select * from mini_identities
        where id = ? and session_token_hash = ? and session_expires_at > ?
        limit 1
      `).get(identity.id, tokenHash, this.miniNowIso()) as MiniIdentityRow | undefined
      if (!current) throw new SiteAuthError('mini_token_expired', 401, '小程序登录已失效')
      if (current.site_user_id && current.bound_at) {
        const result = this.unbindMiniIdentityRow(current)
        this.authDb.exec('commit')
        return result
      }
      const hasReviewBinding = this.authDb.prepare(`
        select 1 from mini_review_bindings where mini_identity_id = ? limit 1
      `).get(current.id)
      if (!hasReviewBinding) {
        throw new SiteAuthError('mini_not_bound', 409, '当前没有绑定小程序')
      }
      this.authDb.prepare('delete from mini_review_bindings where mini_identity_id = ?').run(current.id)
      this.authDb.prepare(`
        update mini_identities
        set session_token_hash = null, session_expires_at = null, updated_at = ?
        where id = ? and session_token_hash = ?
      `).run(this.miniNowIso(), current.id, tokenHash)
      this.authDb.exec('commit')
      return { reviewAccess: true as const, rebindAvailableAt: null }
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
  }

  clearAdminMiniBindingCooldown(admin: SiteUser, userIdValue: unknown) {
    this.assertAdmin(admin)
    const userId = this.parseAdminUserId(userIdValue)
    const target = this.userById(userId)
    if (!target) throw new SiteAuthError('user_not_found', 404, '账号不存在')
    const identity = this.miniIdentityForUser(userId)
    let cleared = false
    if (identity?.rebind_available_at) {
      const result = this.authDb.prepare(`
        update mini_identities
        set rebind_available_at = null, updated_at = ?
        where id = ? and rebind_available_at is not null
      `).run(this.miniNowIso(), identity.id)
      cleared = Number(result.changes || 0) > 0
    }
    const updated = this.userById(userId)
    if (!updated) throw new SiteAuthError('user_not_found', 404, '账号不存在')
    return { user: this.adminUserListItem(updated), cleared }
  }

  private withMiniAccountSession(
    tokenValue: unknown,
    resolveUser: (current: MiniIdentityRow, now: Date) => UserRow,
  ) {
    const currentToken = cleanText(tokenValue)
    if (!currentToken) {
      throw new SiteAuthError('mini_auth_required', 401, '请先在小程序中登录')
    }
    const currentTokenHash = hashToken(currentToken)
    this.authDb.exec('begin immediate')
    try {
      const now = this.miniNow()
      const timestamp = now.toISOString()
      const current = this.authDb.prepare(`
        select * from mini_identities
        where session_token_hash = ? and session_expires_at > ?
        limit 1
      `).get(currentTokenHash, timestamp) as MiniIdentityRow | undefined
      if (!current) {
        throw new SiteAuthError('mini_token_expired', 401, '小程序登录已失效，请重新登录')
      }
      if (this.miniReviewBindingForIdentity(current.id)) {
        throw new SiteAuthError('mini_review_read_only', 403, '审核体验账号不能登录或注册网站账号')
      }
      if (this.miniRebindAvailableAt(current, now)) {
        throw new SiteAuthError('binding_cooldown', 409, '该小程序仍在换绑冷却期')
      }

      const user = resolveUser(current, now)
      const token = randomBytes(32).toString('base64url')
      const expiresAt = new Date(now.getTime() + this.sessionDays * 86_400_000).toISOString()
      const updated = this.authDb.prepare(`
        update mini_identities
        set site_user_id = ?, last_site_user_id = ?, bound_at = ?,
            unbound_at = null, rebind_available_at = null,
            session_token_hash = ?, session_expires_at = ?, updated_at = ?
        where id = ? and session_token_hash = ? and (site_user_id is null or site_user_id = ?)
        returning *
      `).get(
        user.id, user.id, current.bound_at || timestamp, hashToken(token),
        expiresAt, timestamp, current.id, currentTokenHash, user.id,
      ) as MiniIdentityRow | undefined
      if (!updated) {
        throw new SiteAuthError('mini_registration_conflict', 409, '微信绑定状态已变化，请刷新后重试')
      }
      this.authDb.prepare('delete from mini_review_bindings where mini_identity_id = ?').run(current.id)
      const identity = this.miniProjection(updated)
      this.authDb.exec('commit')
      return { token, expiresAt, identity }
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
  }

  registerMiniAccount(tokenValue: unknown, input: SiteRegistrationInput) {
    return this.withMiniAccountSession(tokenValue, (current) => {
      if (current.site_user_id !== null) {
        throw new SiteAuthError('mini_identity_bound', 409, '当前微信已绑定网站账号')
      }
      return this.createRegisteredUser(input)
    })
  }

  loginMiniAccount(tokenValue: unknown, username: unknown, password: unknown) {
    return this.withMiniAccountSession(tokenValue, (current, now) => {
      const user = this.verifySiteCredentials(username, password)
      if (current.site_user_id !== null && current.site_user_id !== user.id) {
        throw new SiteAuthError('mini_identity_bound', 409, '当前微信已绑定其他网站账号')
      }
      if (this.authDb.prepare(`
        select 1 from mini_identities where site_user_id = ? and id != ? limit 1
      `).get(user.id, current.id)) {
        throw new SiteAuthError('site_user_already_bound', 409, '该网站账号已绑定其他微信')
      }
      const pending = this.authDb.prepare(`
        select * from mini_identities
        where last_site_user_id = ? and site_user_id is null and rebind_available_at > ?
      `).all(user.id, now.toISOString()) as unknown as MiniIdentityRow[]
      if (pending.some(row => this.miniRebindAvailableAt(row, now))) {
        throw new SiteAuthError('binding_cooldown', 409, '该网站账号仍在换绑冷却期')
      }
      return user
    })
  }

  issueMiniToken(openidValue: unknown) {
    const openid = normalizeMiniOpenid(openidValue)
    const identityHash = this.miniIdentityHash(openid)
    const now = this.miniNow()
    const nowIsoValue = now.toISOString()
    const token = randomBytes(32).toString('base64url')
    const expiresAt = new Date(now.getTime() + this.sessionDays * 86_400_000).toISOString()
    let identity = this.authDb.prepare(
      'select * from mini_identities where openid_hash = ? limit 1',
    ).get(identityHash) as MiniIdentityRow | undefined
    if (!identity) {
      const result = this.authDb.prepare(`
        insert into mini_identities (provider, openid_hash, created_at, updated_at)
        values ('wechat', ?, ?, ?)
      `).run(identityHash, nowIsoValue, nowIsoValue)
      identity = this.authDb.prepare('select * from mini_identities where id = ?').get(
        Number(result.lastInsertRowid),
      ) as unknown as MiniIdentityRow
    }
    this.authDb.prepare(`
      update mini_identities
      set session_token_hash = ?, session_expires_at = ?, updated_at = ?
      where id = ?
    `).run(hashToken(token), expiresAt, nowIsoValue, identity.id)
    const updated = this.authDb.prepare('select * from mini_identities where id = ?').get(identity.id) as unknown as MiniIdentityRow
    return { token, expiresAt, identity: this.miniProjection(updated) }
  }

  authenticateMiniToken(tokenValue: unknown): MiniIdentityProjection | null {
    const token = cleanText(tokenValue)
    if (!token) return null
    const identity = this.authDb.prepare(`
      select * from mini_identities
      where session_token_hash = ? and session_expires_at > ?
      limit 1
    `).get(hashToken(token), this.miniNowIso()) as MiniIdentityRow | undefined
    if (!identity) return null
    return this.miniProjection(identity)
  }

  authenticateMiniBoundUser(tokenValue: unknown): SiteUser | null {
    const token = cleanText(tokenValue)
    if (!token) return null
    const identity = this.authDb.prepare(`
      select * from mini_identities
      where session_token_hash = ?
        and session_expires_at > ?
        and site_user_id is not null
        and bound_at is not null
      limit 1
    `).get(hashToken(token), this.miniNowIso()) as MiniIdentityRow | undefined
    if (!identity?.site_user_id) return null
    const row = this.userById(identity.site_user_id)
    if (!row || row.disabled) return null
    return this.publicUser(row)
  }

  changePassword(tokenValue: unknown, currentValue: unknown, nextValue: unknown) {
    const token = cleanText(tokenValue)
    const tokenHash = hashToken(token)
    const session = this.authDb.prepare(`
      select user_id from site_sessions where token_hash = ? and expires_at > ?
    `).get(tokenHash, nowIso()) as { user_id: number } | undefined
    if (!session) throw new SiteAuthError('authentication_required', 401, '请先登录')
    this.changeUserPassword(session.user_id, currentValue, nextValue, tokenHash)
  }

  changeMiniPassword(token: unknown, currentValue: unknown, nextValue: unknown) {
    if (this.authenticateMiniToken(token)?.reviewAccess) throw new SiteAuthError('mini_review_read_only', 403, '当前账号仅支持查看数据')
    const user = this.authenticateMiniBoundUser(token)
    if (!user) throw new SiteAuthError('mini_binding_required', 403, '请先绑定网站账号')
    this.changeUserPassword(user.id, currentValue, nextValue)
  }

  private changeUserPassword(userId: number, currentValue: unknown, nextValue: unknown, keepWebSessionHash?: string) {
    const row = this.userById(userId)
    const currentPassword = cleanText(currentValue)
    const nextPassword = cleanText(nextValue)
    if (row?.disabled) throw new SiteAuthError('account_disabled', 403, '账号已禁用')
    if (!row || !passwordMatches(currentPassword, row.password_hash)) {
      throw new SiteAuthError('invalid_current_password', 422, '当前密码错误')
    }
    validateCredentials(row.username, nextPassword)
    const passwordHash = hashPassword(nextPassword)
    this.authDb.exec('begin immediate')
    try {
      const updated = this.authDb.prepare('update site_users set password_hash = ?, updated_at = ? where id = ? and disabled = 0 and password_hash = ?')
        .run(passwordHash, nowIso(), row.id, row.password_hash)
      if (updated.changes !== 1) throw new SiteAuthError('invalid_current_password', 422, '密码已变更，请重新确认')
      if (keepWebSessionHash) {
        this.authDb.prepare('delete from site_sessions where user_id = ? and token_hash <> ?').run(row.id, keepWebSessionHash)
      } else {
        this.authDb.prepare('delete from site_sessions where user_id = ?').run(row.id)
      }
      this.authDb.exec('commit')
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
  }

  recordSiteActivity(input: { pageViews?: unknown; clicks?: unknown }, date = new Date()) {
    const pageViews = Math.min(50, Math.max(0, Math.trunc(Number(input.pageViews) || 0)))
    const clicks = Math.min(200, Math.max(0, Math.trunc(Number(input.clicks) || 0)))
    if (!pageViews && !clicks) return
    const day = beijingDay(date)
    this.authDb.prepare(`
      insert into site_daily_metrics (day, page_views, clicks, updated_at)
      values (?, ?, ?, ?)
      on conflict(day) do update set
        page_views = page_views + excluded.page_views,
        clicks = clicks + excluded.clicks,
        updated_at = excluded.updated_at
    `).run(day, pageViews, clicks, date.toISOString())
  }

  private assertDiscussionActor(user: SiteUser) {
    const row = this.userById(user?.id)
    if (!row || row.disabled) {
      throw new SiteAuthError('authentication_required', 401, '请先登录')
    }
    return row
  }

  listJiuyouPredictions(
    user: SiteUser,
    scopeInput: Partial<JiuyouDiscussionScope>,
    factionLabelsInput: readonly string[],
    now = new Date(),
  ): JiuyouPredictionPage {
    const actor = this.assertDiscussionActor(user)
    const scope = normalizeJiuyouDiscussionScope(scopeInput)
    const factionLabels = normalizeJiuyouPredictionFactions(factionLabelsInput)
    const closesAt = jiuyouPredictionCloseAt(scope)
    if (!factionLabels.length) {
      return {
        scope,
        closesAt,
        open: now.getTime() < new Date(closesAt).getTime(),
        selectedFactionLabel: null,
        factions: [],
      }
    }
    const placeholders = factionLabels.map(() => '?').join(', ')
    const counts = this.authDb.prepare(`
      select faction_label, count(*) as count
      from jiuyou_match_predictions
      where event_month = ? and week_index = ? and zone = ? and half = ? and group_label = ?
        and faction_label in (${placeholders})
      group by faction_label
    `).all(
      scope.eventMonth,
      scope.weekIndex,
      scope.zone,
      scope.half,
      scope.groupLabel,
      ...factionLabels,
    ) as Array<{ faction_label: string; count: number }>
    const selected = this.authDb.prepare(`
      select faction_label from jiuyou_match_predictions
      where event_month = ? and week_index = ? and zone = ? and half = ? and group_label = ? and user_id = ?
    `).get(
      scope.eventMonth,
      scope.weekIndex,
      scope.zone,
      scope.half,
      scope.groupLabel,
      actor.id,
    ) as { faction_label: string } | undefined
    const selectedFactionLabel = selected && factionLabels.includes(selected.faction_label)
      ? selected.faction_label
      : null
    const countsByLabel = new Map(counts.map((row) => [row.faction_label, Number(row.count || 0)]))
    return {
      scope,
      closesAt,
      open: now.getTime() < new Date(closesAt).getTime(),
      selectedFactionLabel,
      factions: factionLabels.map((label) => ({
        label,
        voteCount: countsByLabel.get(label) || 0,
        selected: label === selectedFactionLabel,
      })),
    }
  }

  setJiuyouPrediction(
    user: SiteUser,
    scopeInput: Partial<JiuyouDiscussionScope>,
    factionLabelInput: unknown,
    factionLabelsInput: readonly string[],
    now = new Date(),
  ): JiuyouPredictionPage {
    const actor = this.assertDiscussionActor(user)
    const scope = normalizeJiuyouDiscussionScope(scopeInput)
    const factionLabels = normalizeJiuyouPredictionFactions(factionLabelsInput, 2)
    const factionLabel = cleanText(factionLabelInput)
    if (!factionLabels.includes(factionLabel)) {
      throw new SiteAuthError('invalid_prediction_faction', 400, '请选择当前分组的可预测阵营')
    }
    const closesAt = jiuyouPredictionCloseAt(scope)
    if (now.getTime() >= new Date(closesAt).getTime()) {
      throw new SiteAuthError('jiuyou_prediction_closed', 409, '本组胜负预测已于比赛日 21:00 截止')
    }
    const timestamp = now.toISOString()
    this.authDb.prepare(`
      insert into jiuyou_match_predictions (
        event_month, week_index, zone, half, group_label, user_id, faction_label, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
      on conflict(event_month, week_index, zone, half, group_label, user_id) do update set
        faction_label = excluded.faction_label,
        updated_at = excluded.updated_at
    `).run(
      scope.eventMonth,
      scope.weekIndex,
      scope.zone,
      scope.half,
      scope.groupLabel,
      actor.id,
      factionLabel,
      timestamp,
      timestamp,
    )
    return this.listJiuyouPredictions(user, scope, factionLabels, now)
  }

  clearJiuyouPrediction(
    user: SiteUser,
    scopeInput: Partial<JiuyouDiscussionScope>,
    factionLabelsInput: readonly string[],
    now = new Date(),
  ): JiuyouPredictionPage {
    const actor = this.assertDiscussionActor(user)
    const scope = normalizeJiuyouDiscussionScope(scopeInput)
    const factionLabels = normalizeJiuyouPredictionFactions(factionLabelsInput, 2)
    const closesAt = jiuyouPredictionCloseAt(scope)
    if (now.getTime() >= new Date(closesAt).getTime()) {
      throw new SiteAuthError('jiuyou_prediction_closed', 409, '本组胜负预测已于比赛日 21:00 截止')
    }
    this.authDb.prepare(`
      delete from jiuyou_match_predictions
      where event_month = ? and week_index = ? and zone = ? and half = ? and group_label = ? and user_id = ?
    `).run(scope.eventMonth, scope.weekIndex, scope.zone, scope.half, scope.groupLabel, actor.id)
    return this.listJiuyouPredictions(user, scope, factionLabels, now)
  }

  listJiuyouDiscussion(user: SiteUser, scopeInput: Partial<JiuyouDiscussionScope>): JiuyouDiscussionPage {
    const actor = this.assertDiscussionActor(user)
    const scope = normalizeJiuyouDiscussionScope(scopeInput)
    const topics = this.authDb.prepare(`
      select
        topic.id, topic.author_user_id, topic.author_username, topic.title, topic.body,
        topic.created_at, topic.deleted_at,
        (select count(*) from jiuyou_discussion_replies reply
          where reply.topic_id = topic.id and reply.deleted_at is null) as reply_count
        , (select count(*) from jiuyou_discussion_topic_likes topic_like
          where topic_like.topic_id = topic.id) as like_count
        , exists(select 1 from jiuyou_discussion_topic_likes topic_like
          where topic_like.topic_id = topic.id and topic_like.user_id = ?) as liked
      from jiuyou_discussion_topics topic
      where topic.event_month = ? and topic.week_index = ? and topic.zone = ?
        and topic.half = ? and topic.group_label = ?
      order by topic.created_at desc, topic.id desc
      limit 30
    `).all(
      actor.id,
      scope.eventMonth,
      scope.weekIndex,
      scope.zone,
      scope.half,
      scope.groupLabel,
    ) as unknown as Array<{
      id: number
      author_user_id: number
      author_username: string
      title: string
      body: string
      created_at: string
      deleted_at: string | null
      reply_count: number
      like_count: number
      liked: number
    }>
    const topicIds = topics.filter((topic) => !topic.deleted_at).map((topic) => topic.id)
    const repliesByTopic = new Map<number, JiuyouDiscussionReply[]>()
    if (topicIds.length) {
      const placeholders = topicIds.map(() => '?').join(', ')
      const replies = this.authDb.prepare(`
        select id, topic_id, parent_reply_id, author_user_id, author_username, body, created_at, deleted_at
        from jiuyou_discussion_replies
        where topic_id in (${placeholders})
        order by created_at asc, id asc
      `).all(...topicIds) as unknown as Array<{
        id: number
        topic_id: number
        parent_reply_id: number | null
        author_user_id: number
        author_username: string
        body: string
        created_at: string
        deleted_at: string | null
      }>
      const flatRepliesByTopic = new Map<number, JiuyouDiscussionReply[]>()
      const repliesById = new Map<number, JiuyouDiscussionReply>()
      for (const reply of replies) {
        const values = flatRepliesByTopic.get(reply.topic_id) || []
        const value: JiuyouDiscussionReply = {
          id: reply.id,
          floor: values.length + 1,
          authorName: reply.author_username,
          body: reply.deleted_at ? '该回复已删除' : reply.body,
          createdAt: reply.created_at,
          deleted: Boolean(reply.deleted_at),
          canDelete: !reply.deleted_at && (actor.id === reply.author_user_id || actor.base_role === 'admin'),
          replies: [],
        }
        values.push(value)
        repliesById.set(reply.id, value)
        flatRepliesByTopic.set(reply.topic_id, values)
      }
      for (const topicId of flatRepliesByTopic.keys()) {
        const roots: JiuyouDiscussionReply[] = []
        for (const reply of replies.filter((value) => value.topic_id === topicId)) {
          const value = repliesById.get(reply.id)!
          const parent = reply.parent_reply_id == null ? null : repliesById.get(reply.parent_reply_id)
          if (parent) parent.replies.push(value)
          else roots.push(value)
        }
        repliesByTopic.set(topicId, roots)
      }
    }
    return {
      scope,
      topics: topics.map((topic) => ({
        id: topic.id,
        title: topic.deleted_at ? '已删除主题' : topic.title,
        body: topic.deleted_at ? '该主题已删除' : topic.body,
        authorName: topic.author_username,
        createdAt: topic.created_at,
        deleted: Boolean(topic.deleted_at),
        isAuthor: actor.id === topic.author_user_id,
        replyCount: topic.deleted_at ? 0 : Number(topic.reply_count || 0),
        likeCount: topic.deleted_at ? 0 : Number(topic.like_count || 0),
        liked: !topic.deleted_at && Boolean(topic.liked),
        canDelete: !topic.deleted_at && (actor.id === topic.author_user_id || actor.base_role === 'admin'),
        replies: topic.deleted_at ? [] : repliesByTopic.get(topic.id) || [],
      })),
    }
  }

  createJiuyouDiscussionTopic(
    user: SiteUser,
    scopeInput: Partial<JiuyouDiscussionScope>,
    input: { title?: unknown; body?: unknown },
  ) {
    const actor = this.assertDiscussionActor(user)
    const scope = normalizeJiuyouDiscussionScope(scopeInput)
    const body = normalizeDiscussionText(input.body, '内容', 1, 1_200)
    const title = cleanText(input.title)
      ? normalizeDiscussionText(input.title, '标题', 1, 60)
      : [...body].slice(0, 60).join('')
    const timestamp = nowIso()
    const result = this.authDb.prepare(`
      insert into jiuyou_discussion_topics (
        event_month, week_index, zone, half, group_label,
        author_user_id, author_username, title, body, created_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      scope.eventMonth,
      scope.weekIndex,
      scope.zone,
      scope.half,
      scope.groupLabel,
      actor.id,
      actor.username,
      title,
      body,
      timestamp,
    )
    return { id: Number(result.lastInsertRowid), scope }
  }

  jiuyouDiscussionTopicScope(user: SiteUser, topicIdValue: unknown) {
    this.assertDiscussionActor(user)
    const topicId = normalizeDiscussionId(topicIdValue, 'invalid_discussion_topic')
    const topic = this.authDb.prepare(`
      select event_month, week_index, zone, half, group_label, deleted_at
      from jiuyou_discussion_topics where id = ?
    `).get(topicId) as {
      event_month: string
      week_index: number
      zone: number
      half: JiuyouDiscussionHalf
      group_label: string
      deleted_at: string | null
    } | undefined
    if (!topic || topic.deleted_at) {
      throw new SiteAuthError('discussion_topic_not_found', 404, '讨论主题不存在')
    }
    return normalizeJiuyouDiscussionScope({
      eventMonth: topic.event_month,
      weekIndex: topic.week_index,
      zone: topic.zone,
      half: topic.half,
      groupLabel: topic.group_label,
    })
  }

  setJiuyouDiscussionTopicLiked(user: SiteUser, topicIdValue: unknown, liked: boolean) {
    const actor = this.assertDiscussionActor(user)
    const topicId = normalizeDiscussionId(topicIdValue, 'invalid_discussion_topic')
    const scope = this.jiuyouDiscussionTopicScope(user, topicId)
    if (liked) {
      this.authDb.prepare(`
        insert or ignore into jiuyou_discussion_topic_likes (topic_id, user_id, created_at)
        values (?, ?, ?)
      `).run(topicId, actor.id, nowIso())
    } else {
      this.authDb.prepare(`
        delete from jiuyou_discussion_topic_likes where topic_id = ? and user_id = ?
      `).run(topicId, actor.id)
    }
    const likeCount = this.authDb.prepare(`
      select count(*) as count from jiuyou_discussion_topic_likes where topic_id = ?
    `).get(topicId) as { count: number }
    return { topicId, scope, liked, likeCount: Number(likeCount.count || 0) }
  }

  createJiuyouDiscussionReply(
    user: SiteUser,
    topicIdValue: unknown,
    input: { body?: unknown; parentReplyId?: unknown },
  ) {
    const actor = this.assertDiscussionActor(user)
    const topicId = normalizeDiscussionId(topicIdValue, 'invalid_discussion_topic')
    const body = normalizeDiscussionText(input.body, '内容', 1, 1_200)
    const topic = this.authDb.prepare(`
      select event_month, week_index, zone, half, group_label, deleted_at
      from jiuyou_discussion_topics where id = ?
    `).get(topicId) as {
      event_month: string
      week_index: number
      zone: number
      half: JiuyouDiscussionHalf
      group_label: string
      deleted_at: string | null
    } | undefined
    if (!topic || topic.deleted_at) {
      throw new SiteAuthError('discussion_topic_not_found', 404, '讨论主题不存在')
    }
    const hasParent = input.parentReplyId !== undefined && input.parentReplyId !== null && input.parentReplyId !== ''
    const parentReplyId = hasParent
      ? normalizeDiscussionId(input.parentReplyId, 'invalid_discussion_parent_reply')
      : null
    if (parentReplyId != null) {
      const parent = this.authDb.prepare(`
        select topic_id, deleted_at from jiuyou_discussion_replies where id = ?
      `).get(parentReplyId) as { topic_id: number; deleted_at: string | null } | undefined
      if (!parent || parent.topic_id !== topicId || parent.deleted_at) {
        throw new SiteAuthError('discussion_parent_reply_not_found', 404, '要回复的内容不存在')
      }
    }
    const replyCount = this.authDb.prepare(`
      select count(*) as count from jiuyou_discussion_replies
      where topic_id = ? and deleted_at is null
    `).get(topicId) as { count: number }
    if (Number(replyCount.count || 0) >= 120) {
      throw new SiteAuthError('discussion_reply_limit', 409, '该主题的回复已达上限')
    }
    const timestamp = nowIso()
    const result = this.authDb.prepare(`
      insert into jiuyou_discussion_replies (
        topic_id, parent_reply_id, author_user_id, author_username, body, created_at
      ) values (?, ?, ?, ?, ?, ?)
    `).run(topicId, parentReplyId, actor.id, actor.username, body, timestamp)
    return {
      id: Number(result.lastInsertRowid),
      topicId,
      scope: normalizeJiuyouDiscussionScope({
        eventMonth: topic.event_month,
        weekIndex: topic.week_index,
        zone: topic.zone,
        half: topic.half,
        groupLabel: topic.group_label,
      }),
    }
  }

  deleteJiuyouDiscussionEntry(
    user: SiteUser,
    kind: JiuyouDiscussionEntryKind,
    entryIdValue: unknown,
    reasonValue?: unknown,
  ) {
    const actor = this.assertDiscussionActor(user)
    const entryId = normalizeDiscussionId(entryIdValue, 'invalid_discussion_entry')
    const isTopic = kind === 'topic'
    const entry = this.authDb.prepare(isTopic ? `
      select id, author_user_id, deleted_at, event_month, week_index, zone, half, group_label
      from jiuyou_discussion_topics where id = ?
    ` : `
      select reply.id, reply.author_user_id, reply.deleted_at,
        topic.event_month, topic.week_index, topic.zone, topic.half, topic.group_label
      from jiuyou_discussion_replies reply
      join jiuyou_discussion_topics topic on topic.id = reply.topic_id
      where reply.id = ?
    `).get(entryId) as {
      id: number
      author_user_id: number
      deleted_at: string | null
      event_month: string
      week_index: number
      zone: number
      half: JiuyouDiscussionHalf
      group_label: string
    } | undefined
    if (!entry) throw new SiteAuthError('discussion_entry_not_found', 404, '讨论记录不存在')
    if (entry.deleted_at) throw new SiteAuthError('discussion_entry_deleted', 409, '讨论记录已删除')
    if (actor.id !== entry.author_user_id && actor.base_role !== 'admin') {
      throw new SiteAuthError('discussion_delete_forbidden', 403, '无权删除该讨论记录')
    }
    const reason = actor.base_role === 'admin' && reasonValue != null && cleanText(reasonValue)
      ? normalizeDiscussionText(reasonValue, '删除原因', 1, 160)
      : null
    this.authDb.prepare(isTopic ? `
      update jiuyou_discussion_topics
      set deleted_at = ?, deleted_by = ?, deleted_reason = ?
      where id = ?
    ` : `
      update jiuyou_discussion_replies
      set deleted_at = ?, deleted_by = ?, deleted_reason = ?
      where id = ?
    `).run(nowIso(), actor.id, reason, entryId)
    return {
      scope: normalizeJiuyouDiscussionScope({
        eventMonth: entry.event_month,
        weekIndex: entry.week_index,
        zone: entry.zone,
        half: entry.half,
        groupLabel: entry.group_label,
      }),
    }
  }

  listAdminJiuyouDiscussionEntries(admin: SiteUser, limitValue: unknown = 80): JiuyouDiscussionModerationEntry[] {
    this.assertAdmin(admin)
    const limit = typeof limitValue === 'number' && Number.isInteger(limitValue)
      ? Math.max(1, Math.min(limitValue, 200))
      : 80
    return this.authDb.prepare(`
      select * from (
        select
          topic.id, 'topic' as kind, topic.id as topic_id, topic.event_month, topic.week_index,
          topic.zone, topic.half, topic.group_label, topic.title, topic.body, topic.author_username,
          topic.created_at, topic.deleted_at
        from jiuyou_discussion_topics topic
        union all
        select
          reply.id, 'reply' as kind, reply.topic_id, topic.event_month, topic.week_index,
          topic.zone, topic.half, topic.group_label, null as title, reply.body, reply.author_username,
          reply.created_at, reply.deleted_at
        from jiuyou_discussion_replies reply
        join jiuyou_discussion_topics topic on topic.id = reply.topic_id
      ) entries
      order by created_at desc, id desc
      limit ?
    `).all(limit).map((entry) => {
      const row = entry as {
        id: number
        kind: JiuyouDiscussionEntryKind
        topic_id: number
        event_month: string
        week_index: number
        zone: number
        half: JiuyouDiscussionHalf
        group_label: string
        title: string | null
        body: string
        author_username: string
        created_at: string
        deleted_at: string | null
      }
      return {
        id: row.id,
        kind: row.kind,
        topicId: row.topic_id,
        eventMonth: row.event_month,
        weekIndex: row.week_index,
        zone: row.zone,
        half: row.half,
        groupLabel: row.group_label,
        title: row.title,
        body: row.body,
        authorName: row.author_username,
        createdAt: row.created_at,
        deleted: Boolean(row.deleted_at),
        deletedAt: row.deleted_at,
      }
    })
  }

  adminSiteStats(admin: SiteUser, date = new Date()): AdminSiteStats {
    if (admin.role !== 'admin') throw new SiteAuthError('admin_required', 403, '需要管理员权限')
    const range = beijingDayRange(date)
    const daily = this.authDb.prepare(`
      select page_views, clicks from site_daily_metrics where day = ?
    `).get(range.day) as { page_views: number; clicks: number } | undefined
    const todayRegistrations = this.authDb.prepare(`
      select count(*) as count from site_users
      where base_role = 'user' and deleted_at is null and created_at >= ? and created_at < ?
    `).get(range.start, range.end) as { count: number }
    const totalUsers = this.authDb.prepare(`
      select count(*) as count from site_users where base_role = 'user' and deleted_at is null
    `).get() as { count: number }
    const activeSessions = this.authDb.prepare(`
      select count(distinct user_id) as count from site_sessions where expires_at > ?
    `).get(date.toISOString()) as { count: number }
    const userRows = this.authDb.prepare(`
      select * from site_users where base_role = 'user' and disabled = 0 and deleted_at is null
    `).all() as unknown as UserRow[]
    const memberUsers = userRows.reduce(
      (count, row) => count + (
        (this.personalMembership(row.id)?.expires_at ?? '') > date.toISOString()
        || Boolean(this.currentMembership(row) && this.currentAllianceMember(row)) ? 1 : 0
      ),
      0,
    )
    return {
      date: range.day,
      todayClicks: Number(daily?.clicks || 0),
      todayPageViews: Number(daily?.page_views || 0),
      todayRegistrations: Number(todayRegistrations.count || 0),
      totalUsers: Number(totalUsers.count || 0),
      memberUsers,
      activeSessions: Number(activeSessions.count || 0),
      generatedAt: date.toISOString(),
    }
  }

  listAdminUsers(admin: SiteUser, options: AdminUserListOptions = {}): AdminUserListResponse {
    this.assertAdmin(admin)
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new SiteAuthError('invalid_user_options', 400, '账号列表参数无效')
    }
    const page = this.parseAdminListInteger(options.page, 1, 1, 10_000, 'invalid_page')
    const pageSize = this.parseAdminListInteger(options.pageSize, 20, 1, 100, 'invalid_page_size')
    if (options.search !== undefined && options.search !== null && typeof options.search !== 'string') {
      throw new SiteAuthError('invalid_user_search', 400, '搜索条件无效')
    }
    const search = cleanText(options.search)
    if (search.length > 100 || hasControlCharacter(search)) {
      throw new SiteAuthError('invalid_user_search', 400, '搜索条件无效')
    }

    const roleValue = options.role === undefined || options.role === null || options.role === ''
      ? 'all'
      : cleanText(options.role).toLowerCase()
    if (!['all', 'admin', 'member', 'user'].includes(roleValue)) {
      throw new SiteAuthError('invalid_user_role_filter', 400, '角色筛选条件无效')
    }

    const baseRoleValue = options.baseRole === undefined || options.baseRole === null || options.baseRole === ''
      ? 'all'
      : cleanText(options.baseRole).toLowerCase()
    if (!['all', 'admin', 'user'].includes(baseRoleValue)) {
      throw new SiteAuthError('invalid_user_base_role_filter', 400, '基础角色筛选条件无效')
    }
    const effectiveRoleValue = options.effectiveRole === undefined
      || options.effectiveRole === null || options.effectiveRole === ''
      ? 'all'
      : cleanText(options.effectiveRole).toLowerCase()
    if (!['all', 'admin', 'member', 'user'].includes(effectiveRoleValue)) {
      throw new SiteAuthError('invalid_user_role_filter', 400, '角色筛选条件无效')
    }

    let statusValue = options.status === undefined || options.status === null || options.status === ''
      ? 'all'
      : cleanText(options.status).toLowerCase()
    if (!['all', 'active', 'disabled'].includes(statusValue)) {
      throw new SiteAuthError('invalid_user_status_filter', 400, '账号状态筛选条件无效')
    }
    if (options.disabled !== undefined && options.disabled !== null && options.disabled !== '') {
      if (typeof options.disabled === 'boolean') {
        statusValue = options.disabled ? 'disabled' : 'active'
      } else {
        const disabled = cleanText(options.disabled).toLowerCase()
        if (disabled === 'true' || disabled === '1') statusValue = 'disabled'
        else if (disabled === 'false' || disabled === '0') statusValue = 'active'
        else if (disabled === 'all') statusValue = 'all'
        else throw new SiteAuthError('invalid_user_status_filter', 400, '账号状态筛选条件无效')
      }
    }

    const searchValue = search.toLocaleLowerCase()
    const rows = this.authDb.prepare(`
      select * from site_users where deleted_at is null order by id asc
    `).all() as unknown as UserRow[]
    const projected = rows.map((row) => this.adminUserListItem(row))
    const summary: AdminUserListSummary = {
      total: projected.length,
      active: projected.filter((row) => !row.disabled).length,
      disabled: projected.filter((row) => row.disabled).length,
      admins: projected.filter((row) => row.baseRole === 'admin').length,
      members: projected.filter((row) => row.effectiveRole === 'member').length,
      users: projected.filter((row) => row.effectiveRole === 'user').length,
    }
    const filtered = projected
      .filter((row) => {
        if (roleValue !== 'all' && row.effectiveRole !== roleValue) return false
        if (baseRoleValue !== 'all' && row.baseRole !== baseRoleValue) return false
        if (effectiveRoleValue !== 'all' && row.effectiveRole !== effectiveRoleValue) return false
        if (statusValue === 'active' && row.disabled) return false
        if (statusValue === 'disabled' && !row.disabled) return false
        if (!searchValue) return true
        const haystack = [
          row.username,
          row.gameRoleId,
          row.gameRoleName,
          row.allianceName,
          row.regionName,
          row.unionId,
          row.regionId,
          row.allianceId,
        ].join(' ').toLocaleLowerCase()
        return haystack.includes(searchValue)
      })
    const offset = (page - 1) * pageSize
    return {
      rows: filtered.slice(offset, offset + pageSize),
      total: filtered.length,
      page,
      pageSize,
      totalPages: Math.ceil(filtered.length / pageSize),
      summary,
    }
  }

  deleteAdminUser(admin: SiteUser, userIdValue: unknown) {
    this.assertAdmin(admin)
    const userId = this.parseAdminUserId(userIdValue)
    this.authDb.exec('begin immediate')
    try {
      this.assertAdmin(admin)
      const target = this.userById(userId)
      if (!target) throw new SiteAuthError('user_not_found', 404, '账号不存在')
      if (target.base_role === 'admin') {
        throw new SiteAuthError('admin_account_protected', 403, '不能操作管理员账号')
      }
      const timestamp = nowIso()
      const revoked = this.authDb.prepare('delete from site_sessions where user_id = ?').run(userId)
      this.authDb.prepare('delete from mini_binding_codes where site_user_id = ?').run(userId)
      this.authDb.prepare('delete from site_personal_memberships where user_id = ?').run(userId)
      this.authDb.prepare('delete from site_user_attribute_trend_preferences where user_id = ?').run(userId)
      this.authDb.prepare(`
        update mini_identities
        set site_user_id = null, last_site_user_id = null, bound_at = null, unbound_at = ?,
          rebind_available_at = null, session_token_hash = null, session_expires_at = null, updated_at = ?
        where site_user_id = ?
      `).run(timestamp, timestamp, userId)
      // Do not clear a live binding/session for a different account.
      this.authDb.prepare(`
        update mini_identities
        set last_site_user_id = null
        where last_site_user_id = ?
      `).run(userId)
      // Keep only the internal identity for historical foreign keys, not a
      // login or registration claim. Neither reserved value is registrable.
      const retired = `!deleted:${userId}`
      this.authDb.prepare(`
        update site_users
        set username = ?, password_hash = '', game_role_id = ?, game_role_name = '',
          alliance_id = 0, alliance_name = '', region_id = 0, region_name = '', union_id = '',
          disabled = 1, deleted_at = ?, updated_at = ?
        where id = ?
      `).run(retired, retired, timestamp, timestamp, userId)
      this.authDb.exec('commit')
      return { userId, revokedSessions: Number(revoked.changes) }
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
  }

  setAdminUserDisabled(admin: SiteUser, userIdValue: unknown, disabledValue: unknown) {
    this.assertAdmin(admin)
    const userId = this.parseAdminUserId(userIdValue)
    if (typeof disabledValue !== 'boolean') {
      throw new SiteAuthError('invalid_account_status', 400, '账号状态无效')
    }
    const target = this.userById(userId)
    if (!target) throw new SiteAuthError('user_not_found', 404, '账号不存在')
    if (target.base_role === 'admin') {
      throw new SiteAuthError('admin_account_protected', 403, '不能操作管理员账号')
    }
    this.authDb.prepare(`
      update site_users set disabled = ?, updated_at = ? where id = ?
    `).run(disabledValue ? 1 : 0, nowIso(), userId)
    let revokedSessions = 0
    if (disabledValue) {
      const result = this.authDb.prepare('delete from site_sessions where user_id = ?').run(userId)
      revokedSessions = Number(result.changes || 0)
    }
    const updated = this.userById(userId)
    if (!updated) throw new SiteAuthError('user_not_found', 404, '账号不存在')
    return {
      user: this.adminUserListItem(updated),
      revokedSessions,
    }
  }

  disableUser(admin: SiteUser, userIdValue: unknown) {
    return this.setAdminUserDisabled(admin, userIdValue, true)
  }

  enableUser(admin: SiteUser, userIdValue: unknown) {
    return this.setAdminUserDisabled(admin, userIdValue, false)
  }

  forceLogoutAdminUser(admin: SiteUser, userIdValue: unknown) {
    this.assertAdmin(admin)
    const userId = this.parseAdminUserId(userIdValue)
    const target = this.userById(userId)
    if (!target) throw new SiteAuthError('user_not_found', 404, '账号不存在')
    if (target.base_role === 'admin') {
      throw new SiteAuthError('admin_account_protected', 403, '不能操作管理员账号')
    }
    const result = this.authDb.prepare('delete from site_sessions where user_id = ?').run(userId)
    const revokedSessions = Number(result.changes || 0)
    return {
      userId,
      revokedSessions,
    }
  }

  forceLogoutUser(admin: SiteUser, userIdValue: unknown) {
    return this.forceLogoutAdminUser(admin, userIdValue)
  }

  resetAdminUserPassword(admin: SiteUser, userIdValue: unknown) {
    // Recheck the administrator against the database inside the same write
    // transaction as the reset so a stale/fabricated SiteUser cannot authorize it.
    this.assertAdmin(admin)
    const userId = this.parseAdminUserId(userIdValue)

    this.authDb.exec('begin immediate')
    try {
      this.assertAdmin(admin)
      const target = this.userById(userId)
      if (!target) throw new SiteAuthError('user_not_found', 404, '账号不存在')
      if (target.base_role === 'admin') {
        throw new SiteAuthError('admin_account_protected', 403, '不能操作管理员账号')
      }

      // The database username is the reset password by contract. Do not apply
      // the normal registration/change-password strength policy here.
      const passwordHash = hashPassword(target.username)
      const timestamp = nowIso()
      this.authDb.prepare(`
        update site_users set password_hash = ?, updated_at = ? where id = ?
      `).run(passwordHash, timestamp, userId)

      const revokedSessionsResult = this.authDb.prepare(
        'delete from site_sessions where user_id = ?',
      ).run(userId)
      const miniSessionCount = this.authDb.prepare(`
        select count(*) as count from mini_identities
        where site_user_id = ? and bound_at is not null and session_token_hash is not null
      `).get(userId) as { count: number }
      this.authDb.prepare(`
        update mini_identities
        set session_token_hash = null, session_expires_at = null, updated_at = ?
        where site_user_id = ? and bound_at is not null
          and (session_token_hash is not null or session_expires_at is not null)
      `).run(timestamp, userId)
      this.authDb.prepare(`
        delete from mini_binding_codes
        where site_user_id = ? and consumed_at is null
      `).run(userId)

      const updated = this.userById(userId)
      if (!updated) throw new SiteAuthError('user_not_found', 404, '账号不存在')
      // Avoid incidental game-role synchronization: password reset must not
      // change the target's profile, membership, role, binding, or status.
      const user = this.adminUserListItem(updated, false)
      const result = {
        user,
        revokedSessions: Number(revokedSessionsResult.changes || 0),
        revokedMiniSessions: Number(miniSessionCount.count || 0),
      }
      this.authDb.exec('commit')
      return result
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
  }

  private personalMembershipTarget(userIdValue: unknown) {
    const user = this.userById(this.parseAdminUserId(userIdValue))
    if (!user) throw new SiteAuthError('user_not_found', 404, '账号不存在')
    if (user.base_role === 'admin') {
      throw new SiteAuthError('admin_account_protected', 403, '不能操作管理员账号')
    }
    if (user.disabled) throw new SiteAuthError('account_disabled', 409, '该账号已停用')
    return user
  }

  private observedPersonalGuilds(user: UserRow): PersonalMembershipGuildCandidate[] {
    if (!this.historyDb || !/^\d{6,20}$/.test(user.game_role_id)) return []
    let rows: PersonalMembershipGuildRow[]
    try {
      rows = this.historyDb.prepare(`
        select region_id, union_id, union_name, last_seen_at, departed_at
        from member_union_status where player_id = ?
        order by max(last_seen_at, coalesce(departed_at, last_seen_at)) desc,
          (departed_at is not null) desc, (region_id = ?) desc, region_id, union_id
      `).all(user.game_role_id, user.region_id) as unknown as PersonalMembershipGuildRow[]
    } catch {
      throw new SiteAuthError('member_data_unavailable', 503, '成员历史暂不可用，无法确认所属妖盟')
    }
    if (rows.length === 0) return []

    const managed = this.authDb.prepare(`
      select region_id, alliance_name, region_name from site_managed_alliances where union_id = ?
    `)
    const byUnion = new Map<string, PersonalMembershipGuildCandidate>()
    for (const row of rows) {
      if (!Number.isSafeInteger(row.region_id) || row.region_id <= 0
        || !/^\d{6,20}$/.test(row.union_id) || !row.last_seen_at || byUnion.has(row.union_id)) continue
      const catalog = managed.get(row.union_id) as Pick<GuildScopeRow, 'region_id' | 'alliance_name' | 'region_name'> | undefined
      byUnion.set(row.union_id, {
        regionId: row.region_id,
        unionId: row.union_id,
        regionName: row.region_id === catalog?.region_id ? catalog.region_name
          : row.region_id === user.region_id ? user.region_name : '',
        allianceName: cleanText(row.union_name) || catalog?.alliance_name
          || (row.union_id === user.union_id ? user.alliance_name : '') || `妖盟 ${row.union_id}`,
        current: row.departed_at === null,
        lastSeenAt: row.last_seen_at,
        departedAt: row.departed_at,
      })
    }
    return [...byUnion.values()].sort((a, b) => Number(b.current) - Number(a.current))
  }

  private personalMembershipDetailsForUser(user: UserRow, now: string): PersonalMembershipDetails {
    const observed = this.observedPersonalGuilds(user)
    const current = observed.filter((candidate) => candidate.current)
    const excluded = this.excludedAllianceIds()
    const candidates = observed.filter((candidate) => !excluded.has(candidate.unionId))
    const occurrence = (candidate?: PersonalMembershipGuildCandidate) => {
      if (!candidate) return ''
      return candidate.departedAt && candidate.departedAt > candidate.lastSeenAt
        ? candidate.departedAt : candidate.lastSeenAt
    }
    const defaultCandidate = current.length === 1 ? current[0]
      : current.length === 0 && occurrence(candidates[0]) !== occurrence(candidates[1]) ? candidates[0] : undefined
    const defaultGuild = defaultCandidate && !excluded.has(defaultCandidate.unionId)
      ? { regionId: defaultCandidate.regionId, unionId: defaultCandidate.unionId }
      : null
    const membership = this.personalMembership(user.id)
    return {
      userId: user.id,
      candidates,
      defaultGuild,
      membership: membership ? {
        active: membership.expires_at > now,
        expiresAt: membership.expires_at,
        regionId: membership.region_id,
        unionId: membership.union_id,
        allianceName: membership.alliance_name,
        regionName: membership.region_name,
      } : null,
    }
  }

  personalMembershipDetails(admin: SiteUser, userId: number): PersonalMembershipDetails {
    this.assertAdmin(admin)
    return this.personalMembershipDetailsForUser(this.personalMembershipTarget(userId), this.clock().toISOString())
  }

  renewPersonalMembership(
    admin: SiteUser,
    userId: number,
    duration: PersonalMembershipDuration,
    target?: PersonalMembershipGuildTarget,
  ): PersonalMembershipDetails {
    this.assertAdmin(admin)
    const days = duration?.kind === 'week' ? 7 : duration?.days
    if (duration?.kind !== 'month' && (
      !['week', 'custom-days'].includes(duration?.kind) || typeof days !== 'number'
      || !Number.isInteger(days) || days < 1 || days > 3650
    )) {
      throw new SiteAuthError('invalid_membership_duration', 400, '请选择一周、一个月或 1–3650 天')
    }

    this.authDb.exec('begin immediate')
    try {
      this.assertAdmin(admin)
      const user = this.personalMembershipTarget(userId)
      const now = this.clock().toISOString()
      const details = this.personalMembershipDetailsForUser(user, now)
      const choice = target ?? details.defaultGuild
      if (!choice) {
        throw new SiteAuthError('personal_membership_guild_required', 422, '无法自动确定所属妖盟，请确认后再续费')
      }
      const guild = details.candidates.find((candidate) => (
        candidate.regionId === choice.regionId && candidate.unionId === choice.unionId
      ))
      if (!guild) {
        throw new SiteAuthError('personal_membership_guild_mismatch', 422, '只能绑定该角色可用的所属妖盟')
      }
      const base = new Date(details.membership?.active ? details.membership.expiresAt : now)
      if (duration.kind === 'month') {
        const day = base.getUTCDate()
        base.setUTCMonth(base.getUTCMonth() + 1, 1)
        const lastDay = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)).getUTCDate()
        base.setUTCDate(Math.min(day, lastDay))
      } else {
        base.setUTCDate(base.getUTCDate() + (days ?? 0))
      }
      const expiresAt = base.toISOString()
      this.authDb.prepare(`
        insert into site_personal_memberships (
          user_id, region_id, region_name, union_id, alliance_id, alliance_name, expires_at, updated_at, updated_by
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(user_id) do update set
          region_id=excluded.region_id, region_name=excluded.region_name, union_id=excluded.union_id,
          alliance_id=excluded.alliance_id, alliance_name=excluded.alliance_name,
          expires_at=excluded.expires_at, updated_at=excluded.updated_at, updated_by=excluded.updated_by
      `).run(user.id, guild.regionId, guild.regionName, guild.unionId, guild.unionId === user.union_id ? user.alliance_id : 0,
        guild.allianceName, expiresAt, now, admin.id)
      this.authDb.exec('commit')
      return { ...details, membership: {
        active: true, expiresAt, regionId: guild.regionId, unionId: guild.unionId,
        allianceName: guild.allianceName, regionName: guild.regionName,
      }}
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
  }

  membershipMap() {
    const rows = this.authDb.prepare(`
      select region_id, union_id, alliance_id, alliance_name, expires_at, updated_at
      from site_alliance_memberships
    `).all() as Array<Record<string, string | number>>
    return new Map(rows.map((row) => [`${row.region_id}:${row.union_id}`, row]))
  }

  allianceTagMap() {
    const rows = this.authDb.prepare(`
      select region_id, union_id, alliance_name, tag_name, tag_color, updated_at
      from site_alliance_tags
      order by tag_name collate nocase, region_id, union_id
    `).all() as unknown as AllianceTagRow[]
    return new Map(rows.map((row) => [
      `${row.region_id}:${row.union_id}`,
      {
        regionId: row.region_id,
        unionId: row.union_id,
        allianceName: row.alliance_name,
        tagName: row.tag_name,
        tagColor: row.tag_color,
        updatedAt: row.updated_at,
      } satisfies SiteAllianceTag,
    ]))
  }

  guildManualRatingMap(regionId: number, unionIdValue: unknown) {
    const unionId = this.normalizeManualGuildRatingScope(regionId, unionIdValue)
    const rows = this.authDb.prepare(`
      select player_id, rating
      from site_guild_manual_member_ratings
      where region_id = ? and union_id = ?
      order by player_id
    `).all(regionId, unionId) as Array<{ player_id: string; rating: number }>
    return new Map(rows.map((row) => [row.player_id, row.rating as ManualGuildRating]))
  }

  setGuildManualRatings(
    admin: SiteUser,
    regionId: number,
    unionIdValue: unknown,
    assignments: Array<{ playerId: unknown; rating: unknown }>,
  ) {
    this.assertAdmin(admin)
    const unionId = this.normalizeManualGuildRatingScope(regionId, unionIdValue)
    if (!Array.isArray(assignments) || assignments.length === 0 || assignments.length > MAX_MANUAL_GUILD_RATING_BATCH) {
      throw new SiteAuthError('invalid_manual_rating_batch', 400, '人工评级成员数量无效')
    }
    const targets = new Map<string, ManualGuildRating>()
    for (const assignment of assignments) {
      const playerId = cleanText(assignment?.playerId)
      const rating = normalizeManualGuildRating(assignment?.rating)
      if (!/^\d{1,20}$/.test(playerId) || rating == null) {
        throw new SiteAuthError('invalid_manual_rating', 400, '人工评级参数无效')
      }
      targets.set(playerId, rating)
    }
    if (targets.size === 0) {
      throw new SiteAuthError('invalid_manual_rating_batch', 400, '人工评级成员数量无效')
    }

    const existingStatement = this.authDb.prepare(`
      select rating from site_guild_manual_member_ratings
      where region_id = ? and union_id = ? and player_id = ?
    `)
    const upsertStatement = this.authDb.prepare(`
      insert into site_guild_manual_member_ratings (
        region_id, union_id, player_id, rating, updated_at, updated_by
      ) values (?, ?, ?, ?, ?, ?)
      on conflict(region_id, union_id, player_id) do update set
        rating = excluded.rating,
        updated_at = excluded.updated_at,
        updated_by = excluded.updated_by
    `)
    const updatedAt = nowIso()
    let changed = 0
    let unchanged = 0
    this.authDb.exec('begin immediate')
    try {
      for (const [playerId, rating] of targets) {
        const existing = existingStatement.get(regionId, unionId, playerId) as { rating: number } | undefined
        if (existing?.rating === rating) {
          unchanged += 1
          continue
        }
        upsertStatement.run(regionId, unionId, playerId, rating, updatedAt, admin.id)
        changed += 1
      }
      this.authDb.exec('commit')
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
    return {
      matched: targets.size,
      changed,
      unchanged,
      assignments: this.guildManualRatingMap(regionId, unionId),
    }
  }

  private normalizeManualGuildRatingScope(regionId: number, unionIdValue: unknown) {
    const unionId = cleanText(unionIdValue)
    if (!Number.isInteger(regionId) || regionId <= 0 || !/^\d{6,20}$/.test(unionId)) {
      throw new SiteAuthError('invalid_alliance_identity', 400, '妖盟标识无效')
    }
    return unionId
  }

  managedAllianceMap() {
    const rows = this.authDb.prepare(`
      select region_id, union_id, alliance_name, region_name, status, source, created_at, updated_at
      from site_managed_alliances
      order by region_id, union_id
    `).all() as unknown as ManagedAllianceRow[]
    return new Map(rows.map((row) => [row.union_id, {
      regionId: row.region_id,
      unionId: row.union_id,
      allianceName: row.alliance_name,
      regionName: row.region_name,
      status: row.status,
      source: row.source,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    } satisfies ManagedAlliance]))
  }

  excludedAllianceIds() {
    const rows = this.authDb.prepare(`
      select union_id from site_managed_alliances where status = 'excluded'
    `).all() as Array<{ union_id: string }>
    return new Set(rows.map((row) => row.union_id))
  }

  setManagedAlliance(
    admin: SiteUser,
    alliance: SiteAllianceIdentity,
    status: ManagedAllianceStatus,
    source = 'admin',
  ) {
    if (admin.role !== 'admin') throw new SiteAuthError('admin_required', 403, '需要管理员权限')
    const unionId = cleanText(alliance.unionId)
    if (!/^\d{6,20}$/.test(unionId) || !Number.isInteger(alliance.regionId) || alliance.regionId <= 0) {
      throw new SiteAuthError('invalid_alliance_identity', 400, '妖盟标识无效')
    }
    const timestamp = nowIso()
    this.authDb.prepare(`
      insert into site_managed_alliances (
        union_id, region_id, alliance_name, region_name, status, source,
        created_at, updated_at, updated_by
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
      on conflict(union_id) do update set
        region_id = excluded.region_id,
        alliance_name = excluded.alliance_name,
        region_name = excluded.region_name,
        status = excluded.status,
        source = excluded.source,
        updated_at = excluded.updated_at,
        updated_by = excluded.updated_by
    `).run(
      unionId,
      alliance.regionId,
      alliance.allianceName,
      alliance.regionName,
      status,
      cleanText(source) || 'admin',
      timestamp,
      timestamp,
      admin.id,
    )
    return this.managedAllianceMap().get(unionId) as ManagedAlliance
  }

  private normalizeAllianceTagInput(input: { tagName: unknown; tagColor: unknown }) {
    const tagName = cleanText(input.tagName)
    const tagColor = cleanText(input.tagColor).toLowerCase()
    if (!tagName || tagName.length > 32 || hasControlCharacter(tagName)) {
      throw new SiteAuthError('invalid_alliance_tag_name', 400, '联盟标签须为 1-32 个有效字符')
    }
    if (!/^#[0-9a-f]{6}$/.test(tagColor)) {
      throw new SiteAuthError('invalid_alliance_tag_color', 400, '联盟标签颜色格式无效')
    }
    return { tagName, tagColor }
  }

  private normalizeAllianceTagBatch(alliances: SiteAllianceIdentity[]) {
    if (!Array.isArray(alliances)) {
      throw new SiteAuthError('invalid_selection', 400, '批量选择参数无效')
    }
    const unique = new Map<string, SiteAllianceIdentity>()
    for (const alliance of alliances) {
      const unionId = cleanText(alliance?.unionId)
      const regionId = alliance?.regionId
      if (!Number.isInteger(regionId) || regionId <= 0 || !/^\d{8,20}$/.test(unionId)) {
        throw new SiteAuthError('invalid_alliance_identity', 400, '妖盟标识无效')
      }
      const key = `${regionId}:${unionId}`
      if (!unique.has(key)) {
        unique.set(key, {
          allianceId: Number.isInteger(alliance.allianceId) ? alliance.allianceId : 0,
          allianceName: cleanText(alliance.allianceName),
          regionId,
          regionName: cleanText(alliance.regionName),
          unionId,
        })
      }
      if (unique.size > MAX_ALLIANCE_TAG_BATCH) {
        throw new SiteAuthError(
          'too_many_targets',
          400,
          `一次最多处理 ${MAX_ALLIANCE_TAG_BATCH} 个妖盟`,
        )
      }
    }
    if (unique.size === 0) {
      throw new SiteAuthError('empty_selection', 400, '请选择至少一个妖盟')
    }
    return [...unique.values()]
  }

  setAllianceTagsBatch(
    admin: SiteUser,
    alliances: SiteAllianceIdentity[],
    input: { tagName: unknown; tagColor: unknown },
  ) {
    this.assertAdmin(admin)
    const { tagName, tagColor } = this.normalizeAllianceTagInput(input)
    const targets = this.normalizeAllianceTagBatch(alliances)
    const updatedAt = nowIso()
    const existingStatement = this.authDb.prepare(`
      select alliance_name, tag_name, tag_color
      from site_alliance_tags
      where region_id = ? and union_id = ?
    `)
    const upsertStatement = this.authDb.prepare(`
      insert into site_alliance_tags (
        region_id, union_id, alliance_name, tag_name, tag_color, updated_at, updated_by
      ) values (?, ?, ?, ?, ?, ?, ?)
      on conflict(region_id, union_id) do update set
        alliance_name = excluded.alliance_name,
        tag_name = excluded.tag_name,
        tag_color = excluded.tag_color,
        updated_at = excluded.updated_at,
        updated_by = excluded.updated_by
    `)
    let changed = 0
    let unchanged = 0
    this.authDb.exec('begin immediate')
    try {
      for (const alliance of targets) {
        const existing = existingStatement.get(alliance.regionId, alliance.unionId) as
          | { alliance_name: string; tag_name: string; tag_color: string }
          | undefined
        if (
          existing?.alliance_name === alliance.allianceName
          && existing.tag_name === tagName
          && existing.tag_color === tagColor
        ) {
          unchanged += 1
          continue
        }
        upsertStatement.run(
          alliance.regionId,
          alliance.unionId,
          alliance.allianceName,
          tagName,
          tagColor,
          updatedAt,
          admin.id,
        )
        changed += 1
      }
      this.authDb.exec('commit')
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
    return {
      matched: targets.length,
      changed,
      unchanged,
      tagName,
      tagColor,
    }
  }

  clearAllianceTagsBatch(admin: SiteUser, alliances: SiteAllianceIdentity[]) {
    this.assertAdmin(admin)
    const targets = this.normalizeAllianceTagBatch(alliances)
    const deleteStatement = this.authDb.prepare(
      'delete from site_alliance_tags where region_id = ? and union_id = ?',
    )
    let changed = 0
    this.authDb.exec('begin immediate')
    try {
      for (const alliance of targets) {
        const result = deleteStatement.run(alliance.regionId, alliance.unionId)
        changed += Number(result.changes || 0)
      }
      this.authDb.exec('commit')
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
    return {
      matched: targets.length,
      changed,
      unchanged: targets.length - changed,
    }
  }

  setAllianceTag(
    admin: SiteUser,
    alliance: SiteAllianceIdentity,
    input: { tagName: unknown; tagColor: unknown },
  ) {
    const result = this.setAllianceTagsBatch(admin, [alliance], input)
    const stored = this.allianceTagMap().get(`${alliance.regionId}:${alliance.unionId}`)
    if (!stored || result.matched !== 1) {
      throw new SiteAuthError('alliance_tag_write_failed', 500, '联盟标签保存失败')
    }
    return stored
  }

  clearAllianceTag(admin: SiteUser, regionId: number, unionIdValue: unknown) {
    const unionId = cleanText(unionIdValue)
    const result = this.clearAllianceTagsBatch(admin, [{
      allianceId: 0,
      allianceName: '',
      regionId,
      regionName: '',
      unionId,
    }])
    return { removed: result.changed > 0 }
  }

  listAllianceMembershipHistory(
    admin: SiteUser, regionIdValue: unknown, unionIdValue: unknown, beforeIdValue?: unknown,
  ) {
    this.assertAdmin(admin)
    const regionId = this.membershipHistoryPositiveInteger(regionIdValue)
    const unionId = cleanText(unionIdValue)
    if (regionId === null || !/^\d{6,20}$/.test(unionId)) {
      throw new SiteAuthError('invalid_alliance_identity', 400, '妖盟编号无效')
    }
    return this.readAllianceMembershipHistory(regionId, unionId, this.membershipHistoryCursor(beforeIdValue))
  }

  listMyAllianceMembershipHistory(user: SiteUser, beforeIdValue?: unknown) {
    const account = this.userById(user.id)
    if (!account || account.disabled) {
      throw new SiteAuthError('authentication_required', 401, '请先登录')
    }
    // The public account projection can reflect a personal membership tied to an old guild.
    const current = this.observedPersonalGuilds(account).filter(guild => guild.current)
    const guild = current[0]
    if (current.length !== 1 || this.excludedAllianceIds().has(guild.unionId)) {
      throw new SiteAuthError('current_alliance_not_found', 404, '暂无可确认的当前妖盟')
    }
    const beforeId = this.membershipHistoryCursor(beforeIdValue)
    // The catalog identifies the guild by union ID; region IDs may change after a merge.
    if (beforeId !== null && !this.authDb.prepare(`
      select 1 from site_alliance_membership_history where union_id = ? and id = ?
    `).get(guild.unionId, beforeId)) {
      throw new SiteAuthError('invalid_history_cursor', 400, '当前妖盟已变动或分页位置无效，请重新查看')
    }
    const page = this.readAllianceMembershipHistory(null, guild.unionId, beforeId)
    return {
      allianceName: guild.allianceName,
      rows: page.rows.map(({ id, operation, unit, duration, previousExpiresAt, expiresAt, occurredAt }) =>
        ({ id, operation, unit, duration, previousExpiresAt, expiresAt, occurredAt })),
      nextBeforeId: page.nextBeforeId,
    }
  }

  private membershipHistoryPositiveInteger(value: unknown) {
    const text = typeof value === 'number' ? String(value) : cleanText(value)
    if (!/^\d+$/.test(text)) return null
    const number = Number(text)
    return Number.isSafeInteger(number) && number > 0 ? number : null
  }

  private membershipHistoryCursor(value: unknown) {
    if (value == null) return null
    const beforeId = this.membershipHistoryPositiveInteger(value)
    if (beforeId === null) {
      throw new SiteAuthError('invalid_history_cursor', 400, '续费记录分页位置无效')
    }
    return beforeId
  }

  private readAllianceMembershipHistory(regionId: number | null, unionId: string, beforeId: number | null) {
    const pageSize = 20
    const rows = this.authDb.prepare(`
      select id, operation, unit, duration, previous_expires_at as previousExpiresAt,
        expires_at as expiresAt, occurred_at as occurredAt, operator
      from site_alliance_membership_history
      where union_id = ? ${regionId === null ? '' : 'and region_id = ?'}
        ${beforeId === null ? '' : 'and id < ?'}
      order by id desc limit ?
    `).all(unionId, ...(regionId === null ? [] : [regionId]),
      ...(beforeId === null ? [] : [beforeId]), pageSize + 1) as Array<{
      id: number
      operation: 'open' | 'renew' | 'reduce'
      unit: 'day' | 'week' | 'month'
      duration: number
      previousExpiresAt: string | null
      expiresAt: string
      occurredAt: string
      operator: string
    }>
    return { rows: rows.slice(0, pageSize), nextBeforeId: rows.length > pageSize ? rows[pageSize - 1].id : null }
  }

  private bulkMembershipPlan(catalog: readonly SiteAllianceIdentity[], input: BulkMembershipInput, now: Date) {
    const { scope, days } = input
    if (scope !== 'active' && scope !== 'all') {
      throw new SiteAuthError('invalid_membership_scope', 400, '请选择有效的妖盟范围')
    }
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 3650) {
      throw new SiteAuthError('invalid_membership_duration', 400, '增加天数须为 1-3650 的整数')
    }
    const memberships = this.membershipMap()
    const eligible = new Map(catalog.map(alliance => [`${alliance.regionId}:${alliance.unionId}`, alliance]))
    const targets = []
    const counts = { active: 0, expired: 0, unopened: 0 }
    for (const key of [...eligible.keys()].sort()) {
      const previousExpiresAt = memberships.get(key)?.expires_at as string | undefined ?? null
      const previousTime = previousExpiresAt === null ? NaN : Date.parse(previousExpiresAt)
      const category = previousExpiresAt === null ? 'unopened' : previousTime > now.getTime() ? 'active' : 'expired'
      if (scope === 'active' && category !== 'active') continue
      counts[category]++
      targets.push({ key, alliance: eligible.get(key)!, previousExpiresAt, previousTime, category })
    }
    const fingerprint = createHash('sha256').update(JSON.stringify([
      scope, days, targets.map(({ key, previousExpiresAt, category }) => [key, previousExpiresAt, category]),
    ])).digest('hex')
    return { summary: { scope, days, total: targets.length, ...counts }, fingerprint, targets }
  }

  previewBulkMembershipRenewal(admin: SiteUser, catalog: readonly SiteAllianceIdentity[], input: BulkMembershipInput) {
    const actor = this.assertAdmin(admin)
    const now = this.clock()
    for (const [id, saved] of this.bulkMembershipPreviews) {
      if (saved.validUntil <= now.getTime()) this.bulkMembershipPreviews.delete(id)
    }
    const { summary, fingerprint } = this.bulkMembershipPlan(catalog, input, now)
    const previewToken = randomBytes(32).toString('base64url')
    this.bulkMembershipPreviews.set(actor.id, { token: previewToken, fingerprint, validUntil: now.getTime() + BULK_MEMBERSHIP_PREVIEW_TTL_MS })
    return { ...summary, previewToken }
  }

  bulkRenewMembership(admin: SiteUser, catalog: readonly SiteAllianceIdentity[], input: BulkMembershipInput & { previewToken: unknown }) {
    const actor = this.assertAdmin(admin)
    const now = this.clock()
    const stale = () => new SiteAuthError('membership_preview_stale', 409, '预览已失效或妖盟会员状态已变化，请重新预览后确认')
    const preview = this.bulkMembershipPreviews.get(actor.id)
    if (!preview || preview.token !== input.previewToken || preview.validUntil <= now.getTime()) throw stale()
    this.bulkMembershipPreviews.delete(actor.id)
    this.authDb.exec('begin immediate')
    try {
      const { summary, fingerprint, targets } = this.bulkMembershipPlan(catalog, input, now)
      if (!targets.length || fingerprint !== preview.fingerprint) throw stale()
      const occurredAt = now.toISOString()
      const upsert = this.authDb.prepare(`
        insert into site_alliance_memberships (region_id, union_id, alliance_id, alliance_name, expires_at, updated_at, updated_by)
        values (?, ?, ?, ?, ?, ?, ?)
        on conflict(region_id, union_id) do update set
          alliance_id = excluded.alliance_id, alliance_name = excluded.alliance_name,
          expires_at = excluded.expires_at, updated_at = excluded.updated_at, updated_by = excluded.updated_by
      `)
      const history = this.authDb.prepare(`
        insert into site_alliance_membership_history
          (region_id, union_id, operation, unit, duration, previous_expires_at, expires_at, occurred_at, operator)
        values (?, ?, ?, 'day', ?, ?, ?, ?, ?)
      `)
      for (const { alliance, previousExpiresAt, previousTime, category } of targets) {
        const baseTime = category === 'active' ? previousTime : now.getTime()
        const expiresAt = new Date(baseTime + summary.days * 86400000).toISOString()
        upsert.run(alliance.regionId, alliance.unionId, alliance.allianceId, alliance.allianceName, expiresAt, occurredAt, actor.id)
        history.run(alliance.regionId, alliance.unionId, category === 'unopened' ? 'open' : 'renew',
          summary.days, previousExpiresAt, expiresAt, occurredAt, actor.username)
      }
      this.authDb.exec('commit')
      return { updated: targets.length }
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
  }

  private changeAllianceMembership(
    admin: SiteUser,
    alliance: SiteAllianceIdentity,
    change: (previousExpiresAt: string | null, occurredAt: string) => {
      operation: 'open' | 'renew' | 'reduce'
      unit: 'day' | 'week' | 'month'
      duration: number
      expiresAt: string
    },
  ) {
    this.authDb.exec('begin immediate')
    try {
      const actor = this.assertAdmin(admin)
      const current = this.authDb.prepare(`
        select expires_at from site_alliance_memberships where region_id = ? and union_id = ?
      `).get(alliance.regionId, alliance.unionId) as MembershipRow | undefined
      const previousExpiresAt = current?.expires_at ?? null
      const occurredAt = this.clock().toISOString()
      const { operation, unit, duration, expiresAt } = change(previousExpiresAt, occurredAt)
      this.authDb.prepare(`
        insert into site_alliance_membership_history
          (region_id, union_id, operation, unit, duration, previous_expires_at, expires_at, occurred_at, operator)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(alliance.regionId, alliance.unionId, operation, unit, duration, previousExpiresAt, expiresAt, occurredAt, actor.username)
      this.authDb.exec('commit')
      return { expiresAt }
    } catch (error) {
      this.authDb.exec('rollback')
      throw error
    }
  }

  reduceMembership(
    admin: SiteUser,
    alliance: SiteAllianceIdentity,
    input: { days: number; expectedExpiresAt: string },
  ) {
    if (admin.role !== 'admin') throw new SiteAuthError('admin_required', 403, '需要管理员权限')
    if (!Number.isInteger(input.days) || input.days < 1 || input.days > 3650) {
      throw new SiteAuthError('invalid_membership_duration', 400, '扣减天数须为 1-3650 的整数')
    }
    return this.changeAllianceMembership(admin, alliance, (previousExpiresAt, occurredAt) => {
      if (!previousExpiresAt || !Number.isFinite(Date.parse(previousExpiresAt))) {
        throw new SiteAuthError('membership_not_found', 400, '该妖盟尚未开通会员，不能扣减时长')
      }
      if (input.expectedExpiresAt !== previousExpiresAt) {
        throw new SiteAuthError('membership_changed', 409, '会员到期时间已变化，请重新查询后操作')
      }
      const expiresAt = new Date(Date.parse(previousExpiresAt) - input.days * 86400000).toISOString()
      const result = this.authDb.prepare(`
        update site_alliance_memberships set expires_at = ?, updated_at = ?, updated_by = ?
        where region_id = ? and union_id = ? and expires_at = ?
      `).run(expiresAt, occurredAt, admin.id, alliance.regionId, alliance.unionId, previousExpiresAt)
      if (result.changes !== 1) {
        throw new SiteAuthError('membership_changed', 409, '会员到期时间已变化，请重新查询后操作')
      }
      return { operation: 'reduce', unit: 'day', duration: input.days, expiresAt }
    })
  }

  renewMembership(
    admin: SiteUser,
    alliance: SiteAllianceIdentity,
    duration: { kind: 'week' | 'month' | 'custom' | 'custom-days'; months?: number; days?: number },
  ) {
    if (admin.role !== 'admin') throw new SiteAuthError('admin_required', 403, '需要管理员权限')
    const unit = duration.kind === 'week' ? 'week' : duration.kind === 'custom-days' ? 'day' : 'month'
    const count = duration.kind === 'custom-days' ? Number(duration.days) : duration.kind === 'custom' ? Number(duration.months) : 1
    if (!Number.isInteger(count) || count < 1 || count > (unit === 'day' ? 3650 : 120)) {
      throw new SiteAuthError('invalid_membership_duration', 400, unit === 'day'
        ? '自定义天数须为 1-3650 的整数' : '自定义月数须为 1-120 的整数')
    }
    return this.changeAllianceMembership(admin, alliance, (previousExpiresAt, occurredAt) => {
      const current = previousExpiresAt ? Date.parse(previousExpiresAt) : NaN
      const timestamp = Date.parse(occurredAt)
      const base = new Date(current > timestamp ? current : timestamp)
      if (unit === 'month') base.setUTCMonth(base.getUTCMonth() + count)
      else base.setUTCDate(base.getUTCDate() + count * (unit === 'week' ? 7 : 1))
      const expiresAt = base.toISOString()
      this.authDb.prepare(`
        insert into site_alliance_memberships (
          region_id, union_id, alliance_id, alliance_name, expires_at, updated_at, updated_by
        ) values (?, ?, ?, ?, ?, ?, ?)
        on conflict(region_id, union_id) do update set
          alliance_id = excluded.alliance_id,
          alliance_name = excluded.alliance_name,
          expires_at = excluded.expires_at,
          updated_at = excluded.updated_at,
          updated_by = excluded.updated_by
      `).run(alliance.regionId, alliance.unionId, alliance.allianceId, alliance.allianceName, expiresAt, occurredAt, admin.id)
      return { operation: previousExpiresAt === null ? 'open' : 'renew', unit, duration: count, expiresAt }
    })
  }
}
