import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { SiteAuthError, SiteAuthService } from './siteAuth.ts'

const roots: string[] = []
const services: SiteAuthService[] = []
const alliance = {
  allianceId: 901,
  allianceName: 'fixture盟',
  regionId: 901,
  regionName: 'fixture区',
  unionId: '3100000901',
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-password-reset-'))
  roots.push(root)
  const historyDbPath = path.join(root, 'history.sqlite3')
  const historyDb = new DatabaseSync(historyDbPath)
  historyDb.exec(`
    create table member_union_status (
      region_id integer, union_id text, player_id text, player_name text, departed_at text,
      union_name text default 'fixture盟', last_seen_at text default '2026-11-30T00:00:00Z'
    );
    create table union_power_history (
      region_id integer, union_id text, total_power text, recorded_at text
    );
  `)
  const memberIds: string[] = []
  const memberNames: string[] = []
  const insertMember = historyDb.prepare(`
    insert into member_union_status (region_id, union_id, player_id, player_name, departed_at)
    values (?, ?, ?, ?, null)
  `)
  for (let index = 1; index <= 40; index += 1) {
    const id = String(31127000000 + index)
    const name = `FixtureRole${index}`
    insertMember.run(alliance.regionId, alliance.unionId, id, name)
    memberIds.push(id)
    memberNames.push(name)
  }
  historyDb.close()

  const adminSeedPath = path.join(root, 'admin.json')
  fs.writeFileSync(adminSeedPath, JSON.stringify({
    username: 'fixture_admin',
    password: 'FixtureAdmin123',
    displayName: 'fixture管理员',
  }))
  const service = new SiteAuthService({
    authDbPath: path.join(root, 'auth.sqlite3'),
    historyDbPath,
    adminSeedPath,
    miniIdentitySecret: 'fixture-only-reset-secret',
  })
  services.push(service)

  let nextMember = 0
  const register = (username: string) => {
    const index = nextMember++
    return service.register({
      username,
      password: 'OriginalPass123',
      gameRoleId: memberIds[index],
      gameRoleName: memberNames[index],
      alliance,
    })
  }
  return {
    root,
    service,
    db: (service as unknown as { authDb: DatabaseSync }).authDb,
    admin: service.login('fixture_admin', 'FixtureAdmin123').user,
    register,
  }
}

function expectSiteAuthError(action: () => unknown, code: string, status: number) {
  let error: unknown
  try {
    action()
  } catch (caught) {
    error = caught
  }
  expect(error).toBeInstanceOf(SiteAuthError)
  expect(error).toMatchObject({ code, status })
}

function userRow(db: DatabaseSync, userId: number) {
  return db.prepare('select * from site_users where id = ?').get(userId) as {
    id: number
    username: string
    password_hash: string
    base_role: string
    game_role_id: string
    game_role_name: string
    alliance_id: number
    alliance_name: string
    region_id: number
    region_name: string
    union_id: string
    disabled: number
    updated_at: string
  }
}

afterEach(() => {
  while (services.length) services.pop()!.close()
  while (roots.length) {
    const root = path.resolve(roots.pop()!)
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('wendingtai-password-reset-')) {
      throw new Error('Refusing non-fixture cleanup')
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})

describe('administrator account deletion', () => {
  it('releases the role for a new account without transferring the old login, personal membership, or history', () => {
    const { service, db, admin, register } = fixture()
    const old = register('former_owner')
    const secondSession = service.login('former_owner', 'OriginalPass123')
    const role = userRow(db, old.user.id)
    const expiry = service.renewMembership(admin, alliance, { kind: 'week' }).expiresAt
    service.renewPersonalMembership(admin, old.user.id, { kind: 'week' }, alliance)
    const code = service.createMiniBindingCode(old.user)
    const mini = service.issueMiniToken('fixture-delete-openid')
    service.claimMiniBindingCodeForToken(code.code, mini.token)
    db.prepare(`insert into jiuyou_discussion_topics
      (event_month, week_index, zone, half, group_label, author_user_id, author_username, title, body, created_at)
      values ('2026-11', 1, 1, 'upper', 'A', ?, ?, '主题', '内容', '2026-11-01T00:00:00Z')`)
      .run(old.user.id, 'former_owner')

    expectSiteAuthError(() => service.deleteAdminUser(old.user, old.user.id), 'admin_required', 403)
    expectSiteAuthError(() => service.deleteAdminUser(admin, admin.id), 'admin_account_protected', 403)
    expect(service.deleteAdminUser(admin, old.user.id)).toEqual({ userId: old.user.id, revokedSessions: 2 })
    expect(service.authenticate(old.token)).toBeNull()
    expect(service.authenticate(secondSession.token)).toBeNull()
    expect(service.authenticateMiniToken(mini.token)).toBeNull()
    expect(db.prepare('select 1 from mini_binding_codes where site_user_id = ?').get(old.user.id)).toBeUndefined()
    expect(db.prepare('select site_user_id, last_site_user_id, bound_at from mini_identities').get())
      .toMatchObject({ site_user_id: null, last_site_user_id: null, bound_at: null })
    expectSiteAuthError(() => service.login('former_owner', 'OriginalPass123'), 'invalid_credentials', 401)
    expect(service.listAdminUsers(admin, {}).rows.some(row => row.id === old.user.id)).toBe(false)
    expect(service.adminSiteStats(admin).totalUsers).toBe(0)
    expectSiteAuthError(() => service.enableUser(admin, old.user.id), 'user_not_found', 404)

    const next = service.register({
      username: 'new_owner', password: 'ReplacementPass123', gameRoleId: role.game_role_id,
      gameRoleName: role.game_role_name, alliance,
    })
    expect(next.user.id).not.toBe(old.user.id)
    expect(next.user.personal_membership).toBeUndefined()
    expect(next.user.role).toBe('member')
    expect(service.membershipMap().get(`${alliance.regionId}:${alliance.unionId}`)?.expires_at).toBe(expiry)
    expect(db.prepare('select author_user_id, author_username from jiuyou_discussion_topics').get())
      .toMatchObject({ author_user_id: old.user.id, author_username: 'former_owner' })
    expectSiteAuthError(() => service.deleteAdminUser(admin, old.user.id), 'user_not_found', 404)
    expect(service.authenticate(next.token)?.id).toBe(next.user.id)
  })
})

describe('administrator user password reset', () => {
  it('uses the exact persisted username as password for short, numeric, Chinese, and mixed-case usernames', () => {
    const { service, db, admin, register } = fixture()
    const usernames = ['a', '12345', '道', 'MiXeDName']

    for (const username of usernames) {
      const registered = register(username)
      const reset = service.resetAdminUserPassword(admin, registered.user.id)
      expect(reset).toMatchObject({
        user: { id: registered.user.id, username, baseRole: 'user', disabled: false },
        revokedSessions: 1,
        revokedMiniSessions: 0,
      })
      expect(JSON.stringify(reset)).not.toContain('scrypt$')
      expect(service.authenticate(registered.token)).toBeNull()
      expectSiteAuthError(
        () => service.login(username, 'OriginalPass123'),
        'invalid_credentials',
        401,
      )
      expect(service.login(username, username).user.username).toBe(username)
      const stored = userRow(db, registered.user.id).password_hash
      expect(stored).toMatch(/^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/)
      expect(stored).not.toBe(username)
    }

    const mixedCase = service.listAdminUsers(admin, { search: 'MiXeDName' }).rows[0]
    const oldHash = userRow(db, mixedCase.id).password_hash
    const secondReset = service.resetAdminUserPassword(admin, mixedCase.id)
    const newHash = userRow(db, mixedCase.id).password_hash
    expect(secondReset.revokedSessions).toBe(1)
    expect(newHash).not.toBe(oldHash)
    expect(newHash.split('$')[1]).not.toBe(oldHash.split('$')[1])
    expect(service.login('MiXeDName', 'MiXeDName').user.username).toBe('MiXeDName')
  })

  it('keeps registration and self-service password strength rules unchanged', () => {
    const { service, register } = fixture()
    const registered = register('弱口令检查')

    expectSiteAuthError(
      () => service.register({
        username: 'weak_candidate',
        password: '道',
        gameRoleId: '31127000020',
        gameRoleName: 'FixtureRole20',
        alliance,
      }),
      'weak_password',
      400,
    )
    expectSiteAuthError(
      () => service.changePassword(registered.token, 'OriginalPass123', '弱口令检查'),
      'weak_password',
      400,
    )
    expect(service.login('弱口令检查', 'OriginalPass123').user.username).toBe('弱口令检查')
  })

  it('rechecks the real admin, validates IDs, and protects every base_role=admin account', () => {
    const { service, db, admin, register } = fixture()
    const target = register('reset_target')
    const ordinary = register('reset_ordinary')

    expectSiteAuthError(
      () => service.resetAdminUserPassword(ordinary.user, target.user.id),
      'admin_required',
      403,
    )
    expectSiteAuthError(
      () => service.resetAdminUserPassword({ ...ordinary.user, role: 'admin' }, target.user.id),
      'admin_required',
      403,
    )
    expectSiteAuthError(
      () => service.resetAdminUserPassword({ ...admin, id: 999_999 }, target.user.id),
      'admin_required',
      403,
    )

    for (const invalidId of ['', 'abc', 0, -1, Number.MAX_SAFE_INTEGER + 1]) {
      expectSiteAuthError(
        () => service.resetAdminUserPassword(admin, invalidId),
        'invalid_user_id',
        400,
      )
    }
    expectSiteAuthError(
      () => service.resetAdminUserPassword(admin, 999_999),
      'user_not_found',
      404,
    )

    expectSiteAuthError(
      () => service.resetAdminUserPassword(admin, admin.id),
      'admin_account_protected',
      403,
    )
    db.prepare("update site_users set base_role = 'admin' where id = ?").run(target.user.id)
    expectSiteAuthError(
      () => service.resetAdminUserPassword(admin, target.user.id),
      'admin_account_protected',
      403,
    )

    db.prepare('update site_users set disabled = 1 where id = ?').run(admin.id)
    expectSiteAuthError(
      () => service.resetAdminUserPassword(admin, ordinary.user.id),
      'admin_required',
      403,
    )
  })

  it('does not re-enable a disabled account or persist incidental game-role changes while resetting its password', () => {
    const { root, service, db, admin, register } = fixture()
    const target = register('disabled_reset')
    service.setAdminUserDisabled(admin, target.user.id, true)
    const before = userRow(db, target.user.id)
    const history = new DatabaseSync(path.join(root, 'history.sqlite3'))
    try {
      history.prepare('update member_union_status set player_name = ? where player_id = ?')
        .run('ChangedFixtureRole', before.game_role_id)
    } finally {
      history.close()
    }

    const reset = service.resetAdminUserPassword(admin, target.user.id)
    expect(reset.user.disabled).toBe(true)
    expect(userRow(db, target.user.id)).toMatchObject({
      disabled: 1,
      game_role_name: before.game_role_name,
      game_role_id: before.game_role_id,
      base_role: before.base_role,
    })
    expectSiteAuthError(() => service.login('disabled_reset', 'disabled_reset'), 'account_disabled', 403)
    expectSiteAuthError(() => service.login('disabled_reset', 'OriginalPass123'), 'invalid_credentials', 401)
    service.setAdminUserDisabled(admin, target.user.id, false)
    expect(service.login('disabled_reset', 'disabled_reset').user.username).toBe('disabled_reset')
  })

  it('atomically revokes target website/mini sessions and pending codes without changing account bindings or other users', () => {
    const { service, db, admin, register } = fixture()
    const target = register('fixture_target')
    const targetSecondSession = service.login('fixture_target', 'OriginalPass123').token
    const other = register('fixture_other')
    const otherMiniToken = service.issueMiniToken('fixture-other-openid').token
    const otherBindingCode = service.createMiniBindingCode(other.user)
    service.claimMiniBindingCode(otherBindingCode.code, 'fixture-other-openid')
    const targetMiniToken = service.issueMiniToken('fixture-target-openid').token
    const targetBindingCode = service.createMiniBindingCode(target.user)
    service.claimMiniBindingCode(targetBindingCode.code, 'fixture-target-openid')
    service.renewMembership(admin, alliance, { kind: 'week' })

    const targetIdentity = service.authenticateMiniToken(targetMiniToken)
    const otherIdentity = service.authenticateMiniToken(otherMiniToken)
    expect(targetIdentity?.bound).toBe(true)
    expect(otherIdentity?.bound).toBe(true)
    const targetIdentityId = targetIdentity!.identityId
    const beforeIdentity = db.prepare('select * from mini_identities where id = ?').get(targetIdentityId) as {
      site_user_id: number
      last_site_user_id: number
      bound_at: string
      unbound_at: string | null
      rebind_available_at: string | null
      session_token_hash: string
      session_expires_at: string
    }
    const cooldownAt = '2030-01-02T03:04:05.000Z'
    db.prepare('update mini_identities set rebind_available_at = ? where id = ?').run(cooldownAt, targetIdentityId)

    const unusedCodeHash = 'fixture-unused-target-code-hash'
    const usedCodeHash = 'fixture-used-target-code-hash'
    db.prepare(`
      insert into mini_binding_codes (site_user_id, code_hash, expires_at, consumed_at, created_at)
      values (?, ?, ?, null, ?)
    `).run(target.user.id, unusedCodeHash, '2030-01-01T00:00:00.000Z', '2029-01-01T00:00:00.000Z')
    db.prepare(`
      insert into mini_binding_codes (site_user_id, code_hash, expires_at, consumed_at, created_at)
      values (?, ?, ?, ?, ?)
    `).run(target.user.id, usedCodeHash, '2030-01-01T00:00:00.000Z', '2029-01-01T01:00:00.000Z', '2029-01-01T00:00:00.000Z')
    const otherPendingCodeHash = 'fixture-other-pending-code-hash'
    db.prepare(`
      insert into mini_binding_codes (site_user_id, code_hash, expires_at, consumed_at, created_at)
      values (?, ?, ?, null, ?)
    `).run(other.user.id, otherPendingCodeHash, '2030-01-01T00:00:00.000Z', '2029-01-01T00:00:00.000Z')

    const beforeUser = userRow(db, target.user.id)
    const beforeMembership = db.prepare(`
      select region_id, union_id, alliance_id, alliance_name, expires_at, updated_at, updated_by
      from site_alliance_memberships where region_id = ? and union_id = ?
    `).get(alliance.regionId, alliance.unionId)
    const otherUserToken = other.token
    const adminToken = service.login('fixture_admin', 'FixtureAdmin123').token

    const reset = service.resetAdminUserPassword(admin, target.user.id)

    expect(reset).toMatchObject({
      user: {
        id: target.user.id,
        username: 'fixture_target',
        baseRole: 'user',
        disabled: false,
        miniBound: true,
        miniBoundAt: beforeIdentity.bound_at,
      },
      revokedSessions: 2,
      revokedMiniSessions: 1,
    })
    expect(service.authenticate(target.token)).toBeNull()
    expect(service.authenticate(targetSecondSession)).toBeNull()
    expect(service.authenticate(otherUserToken)?.username).toBe('fixture_other')
    expect(service.authenticate(adminToken)?.username).toBe('fixture_admin')
    expect(service.authenticateMiniToken(targetMiniToken)).toBeNull()
    expect(service.authenticateMiniToken(otherMiniToken)?.bound).toBe(true)

    const afterUser = userRow(db, target.user.id)
    expect(afterUser).toMatchObject({
      username: beforeUser.username,
      base_role: beforeUser.base_role,
      game_role_id: beforeUser.game_role_id,
      game_role_name: beforeUser.game_role_name,
      alliance_id: beforeUser.alliance_id,
      alliance_name: beforeUser.alliance_name,
      region_id: beforeUser.region_id,
      region_name: beforeUser.region_name,
      union_id: beforeUser.union_id,
      disabled: beforeUser.disabled,
    })
    expect(afterUser.password_hash).not.toBe(beforeUser.password_hash)
    expect(db.prepare(`
      select region_id, union_id, alliance_id, alliance_name, expires_at, updated_at, updated_by
      from site_alliance_memberships where region_id = ? and union_id = ?
    `).get(alliance.regionId, alliance.unionId)).toEqual(beforeMembership)

    const afterIdentity = db.prepare('select * from mini_identities where id = ?').get(targetIdentityId) as typeof beforeIdentity
    expect(afterIdentity).toMatchObject({
      site_user_id: beforeIdentity.site_user_id,
      last_site_user_id: beforeIdentity.last_site_user_id,
      bound_at: beforeIdentity.bound_at,
      unbound_at: beforeIdentity.unbound_at,
      rebind_available_at: cooldownAt,
      session_token_hash: null,
      session_expires_at: null,
    })
    expect(db.prepare('select count(*) as count from site_sessions where user_id = ?').get(target.user.id))
      .toMatchObject({ count: 0 })
    expect(db.prepare('select count(*) as count from mini_binding_codes where site_user_id = ? and consumed_at is null')
      .get(target.user.id)).toMatchObject({ count: 0 })
    expect(db.prepare('select count(*) as count from mini_binding_codes where site_user_id = ? and code_hash = ?')
      .get(target.user.id, usedCodeHash)).toMatchObject({ count: 1 })
    expect(db.prepare('select count(*) as count from mini_binding_codes where site_user_id = ? and code_hash = ?')
      .get(other.user.id, otherPendingCodeHash)).toMatchObject({ count: 1 })
    const resetLogin = service.login('fixture_target', 'fixture_target')
    expect(resetLogin.user.username).toBe('fixture_target')
    expect(service.getMiniBindingStatus(resetLogin.user)).toMatchObject({ bound: true, miniBoundAt: beforeIdentity.bound_at })
  })

  it('rolls back the password/session/token mutations if pending-code cleanup fails', () => {
    const { service, db, admin, register } = fixture()
    const target = register('fixture_rollback')
    const secondSession = service.login('fixture_rollback', 'OriginalPass123').token
    const miniToken = service.issueMiniToken('fixture-rollback-openid').token
    const initialBindingCode = service.createMiniBindingCode(target.user)
    service.claimMiniBindingCode(initialBindingCode.code, 'fixture-rollback-openid')
    db.prepare(`
      insert into mini_binding_codes (site_user_id, code_hash, expires_at, consumed_at, created_at)
      values (?, 'fixture-rollback-pending', ?, null, ?)
    `).run(target.user.id, '2030-01-01T00:00:00.000Z', '2029-01-01T00:00:00.000Z')
    db.exec(`
      create trigger fixture_abort_reset_code_cleanup
      before delete on mini_binding_codes
      when old.site_user_id = ${target.user.id} and old.consumed_at is null
      begin select raise(abort, 'fixture reset rollback'); end;
    `)
    const beforeHash = userRow(db, target.user.id).password_hash
    const beforeSessionCount = (db.prepare('select count(*) as count from site_sessions where user_id = ?')
      .get(target.user.id) as { count: number }).count

    expect(() => service.resetAdminUserPassword(admin, target.user.id)).toThrow(/fixture reset rollback/)

    expect(userRow(db, target.user.id).password_hash).toBe(beforeHash)
    expect((db.prepare('select count(*) as count from site_sessions where user_id = ?')
      .get(target.user.id) as { count: number }).count).toBe(beforeSessionCount)
    expect(service.authenticate(target.token)?.username).toBe('fixture_rollback')
    expect(service.authenticate(secondSession)?.username).toBe('fixture_rollback')
    expect(service.authenticateMiniToken(miniToken)?.bound).toBe(true)
    expect(service.login('fixture_rollback', 'OriginalPass123').user.username).toBe('fixture_rollback')
    expectSiteAuthError(
      () => service.login('fixture_rollback', 'fixture_rollback'),
      'invalid_credentials',
      401,
    )
  })
})
