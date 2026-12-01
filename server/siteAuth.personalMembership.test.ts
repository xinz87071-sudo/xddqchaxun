import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { canConfigureGuildRatingAccount, canExportGuildMembers, canReadGuildTrends } from './guildAccess.ts'
import { SiteAuthService } from './siteAuth.ts'

const initial = { regionId: 410, unionId: '3112702255', allianceId: 7, allianceName: '旧盟', regionName: '旧战区' }
const current = { regionId: 411, unionId: '3112702256', allianceId: 8, allianceName: '当前盟', regionName: '当前战区' }
const third = { regionId: 412, unionId: '3112702257', allianceId: 9, allianceName: '另一个盟', regionName: '另一个区' }
const player = '31127467764'
const other = '31127467765'
const cleanups: Array<() => void> = []

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-personal-membership-'))
  const authPath = path.join(root, 'auth.sqlite3')
  const historyPath = path.join(root, 'history.sqlite3')
  const history = new DatabaseSync(historyPath)
  history.exec(`
    create table member_union_status (
      region_id integer, union_id text, player_id text, player_name text,
      union_name text, last_seen_at text, departed_at text,
      primary key (region_id, union_id, player_id)
    );
    create table union_power_history (
      region_id integer, union_id text, total_power text, recorded_at text
    );
    insert into union_power_history values (411, '3112702256', '123456', '2026-08-01 12:00:00');
  `)
  const see = (guild = initial, at = '2026-08-01 10:00:00', departed: string | null = null, playerId = player) =>
    history.prepare('insert or replace into member_union_status values (?, ?, ?, ?, ?, ?, ?)').run(
      guild.regionId, guild.unionId, playerId, playerId === player ? '道友' : '另一道友', guild.allianceName, at, departed,
    )
  see()
  see(initial, '2026-08-01 10:00:00', null, other)
  const adminSeedPath = path.join(root, 'admin.json')
  fs.writeFileSync(adminSeedPath, JSON.stringify({ username: 'admin_test', password: 'Admin123456' }))
  let now = new Date('2026-08-03T12:00:00Z')
  const service = new SiteAuthService({ authDbPath: authPath, historyDbPath: historyPath, adminSeedPath, now: () => now })
  cleanups.push(() => { service.close(); history.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const admin = service.login('admin_test', 'Admin123456').user
  const register = (username: string, playerId: string, name: string) => service.register({
    username, password: 'Password123', gameRoleId: playerId, gameRoleName: name, alliance: initial,
  })
  const account = register('personal_member', player, '道友')
  const unaffected = register('ordinary_user', other, '另一道友')
  const moveToCurrent = () => {
    see(initial, '2026-08-01 10:00:00', '2026-08-02 10:00:00')
    see(current, '2026-08-02 11:00:00')
    service.setManagedAlliance(admin, current, 'active')
  }
  return { service, admin, account, unaffected, see, moveToCurrent, clock: (value: string) => { now = new Date(value) } }
}

afterEach(() => { while (cleanups.length) cleanups.pop()!() })

describe('personal site memberships', () => {
  it('defaults to the current guild and gives exactly the individual the ordinary member role and permissions', () => {
    const { service, admin, account, unaffected, moveToCurrent } = fixture()
    moveToCurrent()
    expect(service.personalMembershipDetails(admin, account.user.id)).toMatchObject({
      defaultGuild: { regionId: current.regionId, unionId: current.unionId },
      candidates: [
        { current: true, allianceName: current.allianceName, regionName: current.regionName },
        { current: false, allianceName: initial.allianceName },
      ],
      membership: null,
    })
    const renewed = service.renewPersonalMembership(admin, account.user.id, { kind: 'week' })
    expect(renewed.membership).toMatchObject({ active: true, expiresAt: '2026-08-10T12:00:00.000Z' })
    const member = service.authenticate(account.token)!
    expect(member).toMatchObject({
      role: 'member', region_id: current.regionId, union_id: current.unionId, total_power: '123456',
      flagship_active: true, personal_membership: { active: true, union_id: current.unionId },
    })
    expect(canReadGuildTrends(member, current.regionId, current.unionId)).toBe(true)
    expect(canConfigureGuildRatingAccount(member, current.regionId, current.unionId)).toBe(true)
    expect(canExportGuildMembers(member, current.regionId, current.unionId)).toBe(true)
    expect(canExportGuildMembers(member, initial.regionId, initial.unionId)).toBe(false)
    expect(service.authenticate(unaffected.token)?.role).toBe('user')
    expect(service.membershipMap().size).toBe(0)
  })

  it('uses the latest previous guild if no current guild exists, without restricting ordinary permissions', () => {
    const { service, admin, account, moveToCurrent, see } = fixture()
    moveToCurrent()
    see(current, '2026-08-02 11:00:00', '2026-08-03 11:30:00')
    expect(service.personalMembershipDetails(admin, account.user.id).defaultGuild)
      .toEqual({ regionId: current.regionId, unionId: current.unionId })
    service.renewPersonalMembership(admin, account.user.id, { kind: 'custom-days', days: 4 })
    const member = service.authenticate(account.token)!
    expect(member.role).toBe('member')
    expect(canReadGuildTrends(member, current.regionId, current.unionId)).toBe(true)
    expect(canConfigureGuildRatingAccount(member, current.regionId, current.unionId)).toBe(true)
    expect(canExportGuildMembers(member, current.regionId, current.unionId)).toBe(true)
  })

  it('deduplicates source aliases and does not treat an older active copy as current', () => {
    const { service, admin, account, moveToCurrent, see } = fixture()
    moveToCurrent()
    see({ ...initial, regionId: 790 }, '2026-08-01 11:00:00')
    see({ ...current, regionId: 791 }, '2026-08-02 12:00:00')
    const summary = service.personalMembershipDetails(admin, account.user.id)
    expect(summary.candidates).toMatchObject([
      { unionId: current.unionId, regionId: 791, current: true },
      { unionId: initial.unionId, regionId: initial.regionId, current: false },
    ])
    expect(summary.defaultGuild).toEqual({ regionId: 791, unionId: current.unionId })
  })

  it('does not silently choose between conflicting current guilds or grant an unrelated binding', () => {
    const { service, admin, account, see, moveToCurrent } = fixture()
    moveToCurrent()
    see(third, '2026-08-02 12:00:00')
    expect(service.personalMembershipDetails(admin, account.user.id).defaultGuild).toBeNull()
    expect(() => service.renewPersonalMembership(admin, account.user.id, { kind: 'week' }))
      .toThrow(/确认/)
    expect(() => service.renewPersonalMembership(admin, account.user.id, { kind: 'week' }, {
      ...current, unionId: '9999999999',
    })).toThrow(/所属妖盟/)
    const renewed = service.renewPersonalMembership(admin, account.user.id, { kind: 'week' }, current)
    expect(renewed.membership?.unionId).toBe(current.unionId)
  })

  it('does not guess a history fallback when the latest departure evidence ties', () => {
    const { service, admin, account, see } = fixture()
    see(initial, '2026-08-01 10:00:00', '2026-08-02 12:00:00')
    see(current, '2026-08-02 11:00:00', '2026-08-02 12:00:00')
    expect(service.personalMembershipDetails(admin, account.user.id)).toMatchObject({
      defaultGuild: null,
      candidates: [{ current: false }, { current: false }],
    })
    expect(() => service.renewPersonalMembership(admin, account.user.id, { kind: 'week' })).toThrow(/确认/)
  })

  it('extends active individual time, expires it independently, and restores ordinary guild selection', () => {
    const { service, admin, account, clock, moveToCurrent, see } = fixture()
    moveToCurrent()
    service.renewMembership(admin, initial, { kind: 'month' })
    service.renewPersonalMembership(admin, account.user.id, { kind: 'week' }, current)
    clock('2026-08-05T12:00:00Z')
    expect(service.renewPersonalMembership(admin, account.user.id, { kind: 'custom-days', days: 2 }, current).membership?.expiresAt)
      .toBe('2026-08-12T12:00:00.000Z')
    clock('2026-08-12T12:00:00Z')
    expect(service.authenticate(account.token)).toMatchObject({ role: 'user', union_id: initial.unionId, personal_membership: { active: false } })
    see(initial, '2026-08-12 19:00:00')
    expect(service.authenticate(account.token)).toMatchObject({ role: 'member', union_id: initial.unionId })
  })

  it('checks administrator identity, disabled users, and paused bindings on write', () => {
    const { service, admin, account, unaffected } = fixture()
    expect(() => service.personalMembershipDetails(account.user, account.user.id)).toThrow(/管理员权限/)
    expect(() => service.renewPersonalMembership({ ...account.user, role: 'admin' }, account.user.id, { kind: 'week' }))
      .toThrow(/管理员权限/)
    expect(() => service.renewPersonalMembership(admin, admin.id, { kind: 'week' })).toThrow(/管理员账号/)
    service.setAdminUserDisabled(admin, unaffected.user.id, true)
    expect(() => service.renewPersonalMembership(admin, unaffected.user.id, { kind: 'week' })).toThrow(/停用/)
    service.setManagedAlliance(admin, initial, 'excluded')
    expect(() => service.renewPersonalMembership(admin, account.user.id, { kind: 'week' }, initial))
      .toThrow(/所属妖盟/)
  })
})
