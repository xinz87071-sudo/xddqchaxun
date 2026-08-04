import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type SiteRole = 'admin' | 'member' | 'user'

export interface SiteAllianceIdentity {
  allianceId: number
  allianceName: string
  regionId: number
  regionName: string
  unionId: string
}

export interface SiteAllianceTag {
  regionId: number
  unionId: string
  allianceName: string
  tagName: string
  tagColor: string
  updatedAt: string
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

interface CurrentAllianceMemberRow {
  player_name: string | null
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

function hasControlCharacter(value: string) {
  return [...value].some((character) => {
    const code = character.codePointAt(0) ?? 0
    return code <= 31 || code === 127
  })
}

function validateCredentials(username: string, password: string) {
  if (!/^[A-Za-z0-9_]{3,24}$/.test(username)) {
    throw new SiteAuthError('invalid_username', 400, '用户名须为 3-24 位字母、数字或下划线')
  }
  if (password.length < 8 || password.length > 72 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw new SiteAuthError('weak_password', 400, '密码须为 8-72 位，并同时包含字母和数字')
  }
}

export class SiteAuthService {
  private readonly config: SiteAuthConfig
  private readonly authDb: DatabaseSync
  private readonly historyDb: DatabaseSync | null
  private readonly sessionDays: number

  constructor(config: SiteAuthConfig) {
    this.config = config
    fs.mkdirSync(path.dirname(config.authDbPath), { recursive: true })
    this.authDb = new DatabaseSync(config.authDbPath)
    this.authDb.exec('pragma journal_mode = WAL; pragma foreign_keys = ON;')
    this.historyDb = fs.existsSync(config.historyDbPath)
      ? new DatabaseSync(config.historyDbPath, { readOnly: true })
      : null
    this.sessionDays = Math.max(1, config.sessionDays ?? 30)
    this.initSchema()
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
    `).get(row.region_id, row.union_id, nowIso()) as MembershipRow | undefined
  }

  private currentAllianceTag(row: UserRow) {
    if (!row.region_id || !row.union_id) return undefined
    return this.authDb.prepare(`
      select tag_name, tag_color from site_alliance_tags
      where region_id = ? and union_id = ?
    `).get(row.region_id, row.union_id) as { tag_name: string; tag_color: string } | undefined
  }

  private currentAllianceMember(row: UserRow): CurrentAllianceMemberRow | undefined {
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

  private latestAlliancePower(row: UserRow) {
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

  private publicUser(row: UserRow): SiteUser {
    const membership = this.currentMembership(row)
    const currentMember = row.base_role === 'admin' ? undefined : this.currentAllianceMember(row)
    const allianceTag = this.currentAllianceTag(row)
    const active = row.base_role === 'admin' || Boolean(membership && currentMember)
    const role: SiteRole = row.base_role === 'admin' ? 'admin' : active ? 'member' : 'user'
    return {
      id: row.id,
      username: row.username,
      role,
      role_name: this.syncCurrentRoleName(row, currentMember),
      role_id: row.game_role_id,
      alliance_id: row.alliance_id,
      alliance_name: row.alliance_name,
      region_id: row.region_id,
      region_name: row.region_name,
      union_id: row.union_id,
      total_power: this.latestAlliancePower(row),
      parent_alliance: allianceTag?.tag_name || '',
      flagship_active: active,
      flagship_expires_at: membership?.expires_at ?? null,
    }
  }

  private userById(id: number) {
    return this.authDb.prepare('select * from site_users where id = ?').get(id) as UserRow | undefined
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

  private adminUserListItem(row: UserRow): AdminUserListItem {
    const publicUser = this.publicUser(row)
    // publicUser may persist a newly observed game role name; read the row again
    // so updatedAt and the returned name describe the same state.
    const syncedRow = this.userById(row.id) || row
    const sessionSummary = this.authDb.prepare(`
      select
        sum(case when expires_at > ? then 1 else 0 end) as count,
        max(created_at) as last_created_at
      from site_sessions
      where user_id = ?
    `).get(nowIso(), row.id) as { count: number | null; last_created_at: string | null }
    return {
      id: syncedRow.id,
      username: syncedRow.username,
      baseRole: syncedRow.base_role,
      effectiveRole: publicUser.role,
      roleName: publicUser.role_name,
      roleId: syncedRow.game_role_id,
      gameRoleId: syncedRow.game_role_id,
      gameRoleName: publicUser.role_name,
      allianceId: syncedRow.alliance_id,
      allianceName: syncedRow.alliance_name,
      regionId: syncedRow.region_id,
      regionName: syncedRow.region_name,
      unionId: syncedRow.union_id,
      disabled: Boolean(syncedRow.disabled),
      createdAt: syncedRow.created_at,
      updatedAt: syncedRow.updated_at,
      membershipActive: syncedRow.base_role === 'admin' ? false : publicUser.flagship_active,
      membershipExpiresAt: publicUser.flagship_expires_at,
      activeSessions: Number(sessionSummary.count || 0),
      latestSessionAt: sessionSummary.last_created_at || null,
      activeSessionCount: Number(sessionSummary.count || 0),
      lastSessionAt: sessionSummary.last_created_at || null,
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

  login(usernameValue: unknown, passwordValue: unknown) {
    const username = cleanText(usernameValue)
    const password = cleanText(passwordValue)
    const row = this.authDb.prepare(
      'select * from site_users where username = ? collate nocase',
    ).get(username) as UserRow | undefined
    if (!row || !passwordMatches(password, row.password_hash)) {
      throw new SiteAuthError('invalid_credentials', 401, '账号或密码错误')
    }
    if (row.disabled) throw new SiteAuthError('account_disabled', 403, '账号已禁用')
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

  register(input: {
    username: unknown
    password: unknown
    gameRoleId: unknown
    gameRoleName: unknown
    alliance: SiteAllianceIdentity
  }) {
    const username = cleanText(input.username)
    const password = cleanText(input.password)
    const gameRoleId = cleanText(input.gameRoleId)
    const gameRoleName = cleanText(input.gameRoleName)
    validateCredentials(username, password)
    this.verifyRegistrationMember({ gameRoleId, gameRoleName, alliance: input.alliance })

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
      const token = this.issueSession(row.id)
      return { token, user: this.publicUser(row) }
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

  changePassword(tokenValue: unknown, currentValue: unknown, nextValue: unknown) {
    const token = cleanText(tokenValue)
    const currentPassword = cleanText(currentValue)
    const nextPassword = cleanText(nextValue)
    const session = this.authDb.prepare(`
      select user_id from site_sessions where token_hash = ? and expires_at > ?
    `).get(hashToken(token), nowIso()) as { user_id: number } | undefined
    if (!session) throw new SiteAuthError('authentication_required', 401, '请先登录')
    const row = this.userById(session.user_id)
    if (!row || !passwordMatches(currentPassword, row.password_hash)) {
      throw new SiteAuthError('invalid_current_password', 422, '当前密码错误')
    }
    validateCredentials(row.username, nextPassword)
    this.authDb.prepare(
      'update site_users set password_hash = ?, updated_at = ? where id = ?',
    ).run(hashPassword(nextPassword), nowIso(), row.id)
    this.authDb.prepare('delete from site_sessions where user_id = ? and token_hash <> ?').run(
      row.id,
      hashToken(token),
    )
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

  adminSiteStats(admin: SiteUser, date = new Date()): AdminSiteStats {
    if (admin.role !== 'admin') throw new SiteAuthError('admin_required', 403, '需要管理员权限')
    const range = beijingDayRange(date)
    const daily = this.authDb.prepare(`
      select page_views, clicks from site_daily_metrics where day = ?
    `).get(range.day) as { page_views: number; clicks: number } | undefined
    const todayRegistrations = this.authDb.prepare(`
      select count(*) as count from site_users
      where base_role = 'user' and created_at >= ? and created_at < ?
    `).get(range.start, range.end) as { count: number }
    const totalUsers = this.authDb.prepare(`
      select count(*) as count from site_users where base_role = 'user'
    `).get() as { count: number }
    const activeSessions = this.authDb.prepare(`
      select count(distinct user_id) as count from site_sessions where expires_at > ?
    `).get(date.toISOString()) as { count: number }
    const userRows = this.authDb.prepare(`
      select * from site_users where base_role = 'user' and disabled = 0
    `).all() as unknown as UserRow[]
    const memberUsers = userRows.reduce(
      (count, row) => count + (this.currentMembership(row) && this.currentAllianceMember(row) ? 1 : 0),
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
      select * from site_users order by id asc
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

  setAllianceTag(
    admin: SiteUser,
    alliance: SiteAllianceIdentity,
    input: { tagName: unknown; tagColor: unknown },
  ) {
    if (admin.role !== 'admin') throw new SiteAuthError('admin_required', 403, '需要管理员权限')
    const tagName = cleanText(input.tagName)
    const tagColor = cleanText(input.tagColor).toLowerCase()
    if (!tagName || tagName.length > 32 || hasControlCharacter(tagName)) {
      throw new SiteAuthError('invalid_alliance_tag_name', 400, '联盟标签须为 1-32 个有效字符')
    }
    if (!/^#[0-9a-f]{6}$/.test(tagColor)) {
      throw new SiteAuthError('invalid_alliance_tag_color', 400, '联盟标签颜色格式无效')
    }
    const updatedAt = nowIso()
    this.authDb.prepare(`
      insert into site_alliance_tags (
        region_id, union_id, alliance_name, tag_name, tag_color, updated_at, updated_by
      ) values (?, ?, ?, ?, ?, ?, ?)
      on conflict(region_id, union_id) do update set
        alliance_name = excluded.alliance_name,
        tag_name = excluded.tag_name,
        tag_color = excluded.tag_color,
        updated_at = excluded.updated_at,
        updated_by = excluded.updated_by
    `).run(
      alliance.regionId,
      alliance.unionId,
      alliance.allianceName,
      tagName,
      tagColor,
      updatedAt,
      admin.id,
    )
    return {
      regionId: alliance.regionId,
      unionId: alliance.unionId,
      allianceName: alliance.allianceName,
      tagName,
      tagColor,
      updatedAt,
    } satisfies SiteAllianceTag
  }

  clearAllianceTag(admin: SiteUser, regionId: number, unionIdValue: unknown) {
    if (admin.role !== 'admin') throw new SiteAuthError('admin_required', 403, '需要管理员权限')
    const unionId = cleanText(unionIdValue)
    if (!Number.isInteger(regionId) || regionId <= 0 || !unionId) {
      throw new SiteAuthError('invalid_alliance_identity', 400, '妖盟标识无效')
    }
    const result = this.authDb.prepare(
      'delete from site_alliance_tags where region_id = ? and union_id = ?',
    ).run(regionId, unionId)
    return { removed: result.changes > 0 }
  }

  renewMembership(
    admin: SiteUser,
    alliance: SiteAllianceIdentity,
    duration: { kind: 'week' | 'month' | 'custom'; months?: number },
  ) {
    if (admin.role !== 'admin') throw new SiteAuthError('admin_required', 403, '需要管理员权限')
    const current = this.authDb.prepare(`
      select expires_at from site_alliance_memberships where region_id = ? and union_id = ?
    `).get(alliance.regionId, alliance.unionId) as MembershipRow | undefined
    const currentDate = current ? new Date(current.expires_at) : new Date(0)
    const base = currentDate.getTime() > Date.now() ? currentDate : new Date()
    if (duration.kind === 'week') {
      base.setUTCDate(base.getUTCDate() + 7)
    } else {
      const months = duration.kind === 'month' ? 1 : Number(duration.months)
      if (!Number.isInteger(months) || months < 1 || months > 120) {
        throw new SiteAuthError('invalid_membership_duration', 400, '自定义月数须为 1-120 的整数')
      }
      base.setUTCMonth(base.getUTCMonth() + months)
    }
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
    `).run(
      alliance.regionId,
      alliance.unionId,
      alliance.allianceId,
      alliance.allianceName,
      expiresAt,
      nowIso(),
      admin.id,
    )
    return { expiresAt }
  }
}
