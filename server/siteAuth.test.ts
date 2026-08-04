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
})
