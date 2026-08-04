import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { SiteAuthError, SiteAuthService } from './siteAuth.ts'

const roots: string[] = []
const services: SiteAuthService[] = []

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-auth-'))
  roots.push(root)
  const historyPath = path.join(root, 'history.sqlite3')
  const history = new DatabaseSync(historyPath)
  history.exec(`
    create table member_union_status (
      region_id integer, union_id text, player_id text, player_name text, departed_at text
    );
    create table union_power_history (
      region_id integer, union_id text, total_power text, recorded_at text
    );
    insert into member_union_status values (410, '3112702255', '31127467764', '道友', null);
    insert into member_union_status values (410, '3112702255', '31127467765', '二道友', null);
    insert into member_union_status values (410, '3112702255', '31127467766', '三道友', null);
    insert into union_power_history values (410, '3112702255', '123456', '2026-08-01T12:00:00Z');
  `)
  history.close()
  const seedPath = path.join(root, 'admin.json')
  fs.writeFileSync(seedPath, JSON.stringify({
    username: 'admin_test',
    password: 'Admin123456',
    displayName: '测试管理员',
  }))
  const service = new SiteAuthService({
    authDbPath: path.join(root, 'auth.sqlite3'),
    historyDbPath: historyPath,
    adminSeedPath: seedPath,
  })
  services.push(service)
  return service
}

afterEach(() => {
  while (services.length) services.pop()!.close()
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

const alliance = {
  allianceId: 1575,
  allianceName: '钱来',
  regionId: 410,
  regionName: '鹿蹄9-朝歌20',
  unionId: '3112702255',
}

function registerTestUser(service: SiteAuthService, username: string, gameRoleId = '31127467764', gameRoleName = '道友') {
  return service.register({
    username,
    password: 'Password123',
    gameRoleId,
    gameRoleName,
    alliance,
  })
}

describe('site auth service', () => {
  it('verifies the selected alliance member before account credentials are submitted', () => {
    const service = fixture()
    expect(service.hasCurrentAllianceMembers(410, '3112702255')).toBe(true)
    expect(service.hasCurrentAllianceMembers(410, 'missing')).toBe(false)
    expect(service.verifyRegistrationMember({
      gameRoleId: '31127467764',
      gameRoleName: '道友',
      alliance,
    })).toEqual({ gameRoleId: '31127467764', gameRoleName: '道友' })

    expect(() => service.verifyRegistrationMember({
      gameRoleId: '31127467764',
      gameRoleName: '错误名称',
      alliance,
    })).toThrowError(SiteAuthError)
  })

  it('registers only a real current member and prevents duplicate role registration', () => {
    const service = fixture()
    const first = service.register({
      username: 'member_one',
      password: 'Password123',
      gameRoleId: '31127467764',
      gameRoleName: '道友',
      alliance,
    })
    expect(first.user.role).toBe('user')
    expect(service.authenticate(first.token)?.role_id).toBe('31127467764')

    expect(() => service.register({
      username: 'member_two',
      password: 'Password123',
      gameRoleId: '31127467764',
      gameRoleName: '道友',
      alliance,
    })).toThrowError(SiteAuthError)
  })

  it('inherits member access from the alliance and extends from the current expiry', () => {
    const service = fixture()
    const registered = service.register({
      username: 'member_one',
      password: 'Password123',
      gameRoleId: '31127467764',
      gameRoleName: '道友',
      alliance,
    })
    const adminLogin = service.login('admin_test', 'Admin123456')
    const first = service.renewMembership(adminLogin.user, alliance, { kind: 'week' })
    expect(service.authenticate(registered.token)?.role).toBe('member')
    const second = service.renewMembership(adminLogin.user, alliance, { kind: 'month' })
    expect(new Date(second.expiresAt).getTime()).toBeGreaterThan(new Date(first.expiresAt).getTime())
  })

  it('keeps membership active and syncs the stored role name after a player rename', () => {
    const service = fixture()
    const registered = service.register({
      username: 'renamed_member',
      password: 'Password123',
      gameRoleId: '31127467764',
      gameRoleName: '道友',
      alliance,
    })
    const admin = service.login('admin_test', 'Admin123456').user
    service.renewMembership(admin, alliance, { kind: 'week' })

    const root = roots.at(-1)!
    const history = new DatabaseSync(path.join(root, 'history.sqlite3'))
    history.prepare(`
      update member_union_status set player_name = ?
      where region_id = ? and union_id = ? and player_id = ?
    `).run('新道友', alliance.regionId, alliance.unionId, '31127467764')
    history.close()

    expect(service.authenticate(registered.token)).toMatchObject({
      role: 'member',
      role_name: '新道友',
      flagship_active: true,
    })

    const departedHistory = new DatabaseSync(path.join(root, 'history.sqlite3'))
    departedHistory.prepare(`
      update member_union_status set departed_at = ?
      where region_id = ? and union_id = ? and player_id = ?
    `).run('2026-08-04T12:00:00Z', alliance.regionId, alliance.unionId, '31127467764')
    departedHistory.close()

    expect(service.authenticate(registered.token)).toMatchObject({
      role: 'user',
      role_name: '新道友',
      flagship_active: false,
    })
  })

  it('lets only administrators set, update, and clear alliance tags', () => {
    const service = fixture()
    const registered = service.register({
      username: 'member_one',
      password: 'Password123',
      gameRoleId: '31127467764',
      gameRoleName: '道友',
      alliance,
    })
    const admin = service.login('admin_test', 'Admin123456').user

    expect(() => service.setAllianceTag(registered.user, alliance, {
      tagName: '九霄联盟',
      tagColor: '#49a985',
    })).toThrowError(SiteAuthError)

    expect(service.setAllianceTag(admin, alliance, {
      tagName: '九霄联盟',
      tagColor: '#49A985',
    })).toMatchObject({
      regionId: 410,
      unionId: '3112702255',
      allianceName: '钱来',
      tagName: '九霄联盟',
      tagColor: '#49a985',
    })
    expect(service.allianceTagMap().get('410:3112702255')).toMatchObject({
      tagName: '九霄联盟',
      tagColor: '#49a985',
    })
    expect(service.authenticate(registered.token)?.parent_alliance).toBe('九霄联盟')

    expect(service.clearAllianceTag(admin, 410, '3112702255')).toEqual({ removed: true })
    expect(service.allianceTagMap().has('410:3112702255')).toBe(false)
  })

  it('rejects invalid alliance tag names and colors', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user

    expect(() => service.setAllianceTag(admin, alliance, {
      tagName: '',
      tagColor: '#49a985',
    })).toThrowError(SiteAuthError)
    expect(() => service.setAllianceTag(admin, alliance, {
      tagName: '九霄联盟',
      tagColor: 'green',
    })).toThrowError(SiteAuthError)
  })

  it('lets administrators exclude and restore alliances without deleting their identity', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user
    const regular = service.register({
      username: 'member_one',
      password: 'Password123',
      gameRoleId: '31127467764',
      gameRoleName: '道友',
      alliance,
    }).user

    expect(() => service.setManagedAlliance(regular, alliance, 'excluded')).toThrowError(SiteAuthError)
    expect(service.setManagedAlliance(admin, alliance, 'excluded')).toMatchObject({
      unionId: alliance.unionId,
      status: 'excluded',
    })
    expect(service.excludedAllianceIds()).toEqual(new Set([alliance.unionId]))

    expect(service.setManagedAlliance(admin, alliance, 'active')).toMatchObject({ status: 'active' })
    expect(service.excludedAllianceIds().size).toBe(0)
    expect(service.managedAllianceMap().get(alliance.unionId)?.allianceName).toBe(alliance.allianceName)
  })

  it('records anonymous daily activity and exposes real account totals only to administrators', () => {
    const service = fixture()
    const registered = service.register({
      username: 'member_one',
      password: 'Password123',
      gameRoleId: '31127467764',
      gameRoleName: '道友',
      alliance,
    })
    const admin = service.login('admin_test', 'Admin123456').user
    service.renewMembership(admin, alliance, { kind: 'week' })
    service.recordSiteActivity({ pageViews: 3, clicks: 8 })
    service.recordSiteActivity({ pageViews: 2, clicks: 4 })

    expect(service.adminSiteStats(admin)).toMatchObject({
      todayClicks: 12,
      todayPageViews: 5,
      todayRegistrations: 1,
      totalUsers: 1,
      memberUsers: 1,
      activeSessions: 2,
    })
    expect(() => service.adminSiteStats(registered.user)).toThrowError(SiteAuthError)
  })

  it('requires an administrator before listing or changing user accounts', () => {
    const service = fixture()
    const registered = registerTestUser(service, 'regular_user')

    expect(() => service.listAdminUsers(registered.user)).toThrowError(SiteAuthError)
    expect(() => service.disableUser(registered.user, registered.user.id)).toThrowError(SiteAuthError)
    expect(() => service.forceLogoutUser(registered.user, registered.user.id)).toThrowError(SiteAuthError)
  })

  it('supports account search, role/status filters, pagination, and a secret-free projection', () => {
    const service = fixture()
    const first = registerTestUser(service, 'first_user')
    const second = registerTestUser(service, 'second_user', '31127467765', '二道友')
    const admin = service.login('admin_test', 'Admin123456').user
    service.renewMembership(admin, alliance, { kind: 'week' })

    const firstPage = service.listAdminUsers(admin, { page: 1, pageSize: 1 })
    expect(firstPage).toMatchObject({ page: 1, pageSize: 1, total: 3 })
    expect(firstPage.rows).toHaveLength(1)
    expect(firstPage.rows[0]).toMatchObject({
      username: 'admin_test',
      baseRole: 'admin',
      effectiveRole: 'admin',
      membershipActive: false,
      activeSessionCount: 1,
    })

    const secondPage = service.listAdminUsers(admin, { page: 2, pageSize: 1 })
    expect(secondPage.rows[0]).toMatchObject({ id: first.user.id, username: 'first_user' })
    expect(service.listAdminUsers(admin, { search: '二道友' }).rows).toMatchObject([
      { id: second.user.id, gameRoleName: '二道友' },
    ])
    expect(service.listAdminUsers(admin, { role: 'member' }).rows.map((row) => row.username))
      .toEqual(['first_user', 'second_user'])

    service.disableUser(admin, second.user.id)
    expect(service.listAdminUsers(admin, { status: 'disabled' }).rows).toMatchObject([
      { id: second.user.id, disabled: true, activeSessionCount: 0 },
    ])
    for (const row of service.listAdminUsers(admin).rows) {
      expect(row).not.toHaveProperty('password_hash')
      expect(row).not.toHaveProperty('token')
      expect(row).not.toHaveProperty('sessionToken')
      expect(JSON.stringify(row)).not.toContain('scrypt$')
    }
  })

  it('disables accounts and invalidates sessions until an administrator re-enables them', () => {
    const service = fixture()
    const registered = registerTestUser(service, 'toggle_user')
    const secondToken = service.login('toggle_user', 'Password123').token
    const admin = service.login('admin_test', 'Admin123456').user

    const disabled = service.disableUser(admin, registered.user.id)
    expect(disabled.user).toMatchObject({ id: registered.user.id, disabled: true })
    expect(disabled.revokedSessions).toBeGreaterThanOrEqual(2)
    expect(service.authenticate(registered.token)).toBeNull()
    expect(service.authenticate(secondToken)).toBeNull()
    expect(() => service.login('toggle_user', 'Password123')).toThrowError(SiteAuthError)

    const enabled = service.enableUser(admin, registered.user.id)
    expect(enabled.user).toMatchObject({ id: registered.user.id, disabled: false })
    const login = service.login('toggle_user', 'Password123')
    expect(service.authenticate(login.token)?.username).toBe('toggle_user')
  })

  it('force-logs out a regular account without changing its disabled state', () => {
    const service = fixture()
    const registered = registerTestUser(service, 'logout_user')
    const secondToken = service.login('logout_user', 'Password123').token
    const admin = service.login('admin_test', 'Admin123456').user

    const result = service.forceLogoutUser(admin, registered.user.id)
    expect(result).toMatchObject({ userId: registered.user.id })
    expect(result.revokedSessions).toBeGreaterThanOrEqual(2)
    expect(service.authenticate(registered.token)).toBeNull()
    expect(service.authenticate(secondToken)).toBeNull()
    expect(service.listAdminUsers(admin, { search: 'logout_user' }).rows[0]).toMatchObject({
      disabled: false,
      activeSessionCount: 0,
    })
  })

  it('protects administrator accounts from disable, enable, and forced logout operations', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user

    expect(() => service.disableUser(admin, admin.id)).toThrowError(SiteAuthError)
    expect(() => service.enableUser(admin, admin.id)).toThrowError(SiteAuthError)
    expect(() => service.forceLogoutUser(admin, admin.id)).toThrowError(SiteAuthError)
    expect(service.login('admin_test', 'Admin123456').user.role).toBe('admin')
  })

  it('shows the latest synchronized role name in the administrator account list', () => {
    const service = fixture()
    registerTestUser(service, 'renamed_list_user')
    const admin = service.login('admin_test', 'Admin123456').user
    service.renewMembership(admin, alliance, { kind: 'week' })

    const root = roots.at(-1)!
    const history = new DatabaseSync(path.join(root, 'history.sqlite3'))
    history.prepare(`
      update member_union_status set player_name = ?
      where region_id = ? and union_id = ? and player_id = ?
    `).run('列表新名称', alliance.regionId, alliance.unionId, '31127467764')
    history.close()

    expect(service.listAdminUsers(admin, { search: 'renamed_list_user' }).rows[0]).toMatchObject({
      gameRoleId: '31127467764',
      gameRoleName: '列表新名称',
      effectiveRole: 'member',
      membershipActive: true,
    })
  })
})
