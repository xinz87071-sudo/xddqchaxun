import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { SiteAuthService } from './siteAuth.ts'

const alliance = {
  allianceId: 11, allianceName: '测试妖盟', regionId: 2, regionName: '测试山头', unionId: '3100012233',
}
const registration = {
  username: 'mini_fixture_user', password: 'FixturePassword123',
  gameRoleId: '31000112345', gameRoleName: '测试成员', alliance,
}
const cleanup: Array<() => void> = []

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-mini-register-test-'))
  cleanup.push(() => {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('wendingtai-mini-register-test-')) {
      throw new Error('Refusing non-fixture cleanup')
    }
    fs.rmSync(root, { recursive: true, force: true })
  })
  const historyDbPath = path.join(root, 'history.sqlite3')
  const history = new DatabaseSync(historyDbPath)
  history.exec(`
    create table member_union_status (
      region_id integer, union_id text, player_id text, player_name text, departed_at text
    );
    insert into member_union_status values
      (2, '3100012233', '31000112345', '测试成员', null),
      (2, '3100012233', '31000112346', '测试成员', null);
  `)
  history.close()
  const authDbPath = path.join(root, 'auth.sqlite3')
  let now = Date.parse('2026-12-01T00:00:00.000Z')
  const service = new SiteAuthService({
    authDbPath, historyDbPath,
    miniIdentitySecret: 'fixture-only-secret', now: () => new Date(now),
  })
  cleanup.push(() => service.close())
  const db = new DatabaseSync(authDbPath)
  cleanup.push(() => db.close())
  return {
    service, db,
    advanceHours: (hours: number) => { now += hours * 3_600_000 },
    advanceDays: (days: number) => { now += days * 86_400_000 },
    userCount: () => db.prepare('select count(*) as count from site_users').get()?.count,
  }
}

afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

describe('log in with a website account and bind the current WeChat', () => {
  it('binds an existing account without creating another user, web session, or binding code', () => {
    const { service, db, userCount } = fixture()
    const { user } = service.register(registration)
    const guest = service.issueMiniToken('website-login-guest')
    const after = service.loginMiniAccount(guest.token, registration.username.toUpperCase(), registration.password)
    expect(after.identity).toMatchObject({ identityId: guest.identity.identityId, bound: true, siteUser: user })
    expect(service.authenticateMiniToken(guest.token)).toBeNull()
    expect(service.authenticateMiniToken(after.token)).toEqual(after.identity)
    const again = service.loginMiniAccount(after.token, registration.username, registration.password)
    expect(again.identity.miniBoundAt).toBe(after.identity.miniBoundAt)
    expect(service.authenticateMiniToken(after.token)).toBeNull()
    expect(userCount()).toBe(1)
    expect(db.prepare('select count(*) as count from site_sessions').get()?.count).toBe(1)
    expect(db.prepare('select count(*) as count from mini_binding_codes').get()?.count).toBe(0)
  })

  it('keeps existing bindings and sessions on invalid credentials, account disablement, or binding conflicts', () => {
    const { service, db } = fixture()
    const { user } = service.register(registration)
    const guest = service.issueMiniToken('website-login-guest')
    expect(() => service.loginMiniAccount(guest.token, registration.username, 'Incorrect123'))
      .toThrowError(expect.objectContaining({ code: 'invalid_credentials' }))
    db.prepare('update site_users set disabled = 1 where id = ?').run(user.id)
    expect(() => service.loginMiniAccount(guest.token, registration.username, registration.password))
      .toThrowError(expect.objectContaining({ code: 'account_disabled' }))
    db.prepare('update site_users set disabled = 0 where id = ?').run(user.id)
    expect(service.authenticateMiniToken(guest.token)).toEqual(guest.identity)
    const linked = service.loginMiniAccount(guest.token, registration.username, registration.password)
    const visitor = service.issueMiniToken('other-wechat')
    expect(() => service.loginMiniAccount(visitor.token, registration.username, registration.password))
      .toThrowError(expect.objectContaining({ code: 'site_user_already_bound' }))
    const another = { ...registration, username: 'another_fixture', gameRoleId: '31000112346' }
    service.register(another)
    expect(() => service.loginMiniAccount(linked.token, another.username, another.password))
      .toThrowError(expect.objectContaining({ code: 'mini_identity_bound' }))
    expect(service.authenticateMiniToken(linked.token)).toEqual(linked.identity)
    expect(service.authenticateMiniToken(visitor.token)).toEqual(visitor.identity)
  })

  it('respects cooldown on both sides and rejects active review identities', () => {
    const { service } = fixture()
    const { user } = service.register(registration)
    const another = { ...registration, username: 'another_fixture', gameRoleId: '31000112346' }
    service.register(another)
    const guest = service.issueMiniToken('cooldown-wechat')
    service.loginMiniAccount(guest.token, registration.username, registration.password)
    service.unbindMiniIdentity(user)
    const cooled = service.issueMiniToken('cooldown-wechat')
    const visitor = service.issueMiniToken('other-wechat')
    expect(() => service.loginMiniAccount(cooled.token, another.username, another.password))
      .toThrowError(expect.objectContaining({ code: 'binding_cooldown' }))
    expect(() => service.loginMiniAccount(visitor.token, registration.username, registration.password))
      .toThrowError(expect.objectContaining({ code: 'binding_cooldown' }))
    const review = service.createMiniReviewBindingCode(alliance)
    service.claimMiniBindingCodeForToken(review.code, visitor.token)
    expect(() => service.loginMiniAccount(visitor.token, another.username, another.password))
      .toThrowError(expect.objectContaining({ code: 'mini_review_read_only' }))
  })
})

describe('register a website account from a current WeChat session', () => {
  it('binds the new website account to the same WeChat identity, rotates the mini token, and does not issue a web session or a code', () => {
    const { service, db } = fixture()
    const before = service.issueMiniToken('fixture-wechat')
    const result = service.registerMiniAccount(before.token, registration)

    expect(result.token).not.toBe(before.token)
    expect(result.identity).toMatchObject({
      identityId: before.identity.identityId, bound: true,
      siteUsername: registration.username, expiresAt: result.expiresAt,
      siteUser: { username: registration.username, role: 'user', role_id: registration.gameRoleId },
    })
    expect(service.authenticateMiniToken(before.token)).toBeNull()
    expect(service.authenticateMiniToken(result.token)).toEqual(result.identity)
    expect(db.prepare('select count(*) as count from site_sessions').get()?.count).toBe(0)
    expect(db.prepare('select count(*) as count from mini_binding_codes').get()?.count).toBe(0)
    const login = service.login(registration.username, registration.password)
    expect(login.user).toEqual(result.identity.siteUser)
    expect(service.getMiniBindingStatus(login.user)).toMatchObject({ bound: true })
    expect(service.issueMiniToken('fixture-wechat').identity.siteUser).toEqual(login.user)
  })

  it('reuses website validation and uniqueness without binding or changing a valid guest session on failure', () => {
    const { service, userCount } = fixture()
    const before = service.issueMiniToken('fixture-wechat')
    expect(() => service.registerMiniAccount(before.token, { ...registration, password: 'weak' }))
      .toThrowError(expect.objectContaining({ code: 'weak_password' }))
    expect(() => service.registerMiniAccount(before.token, { ...registration, gameRoleName: '不匹配' }))
      .toThrowError(expect.objectContaining({ code: 'game_member_mismatch' }))
    expect(userCount()).toBe(0)
    service.register(registration)
    expect(() => service.registerMiniAccount(before.token, { ...registration, gameRoleId: '31000112346' }))
      .toThrowError(expect.objectContaining({ code: 'username_taken' }))
    expect(() => service.registerMiniAccount(before.token, { ...registration, username: 'another_fixture' }))
      .toThrowError(expect.objectContaining({ code: 'game_role_registered' }))
    expect(userCount()).toBe(1)
    expect(service.authenticateMiniToken(before.token)).toMatchObject({ bound: false })
  })

  it('caps a legacy seven-day cooldown on both sides at one hour from unbinding', () => {
    const { service, db, advanceHours } = fixture()
    const user = service.register(registration).user
    service.claimMiniBindingCode(service.createMiniBindingCode(user).code, 'legacy-wechat')
    service.unbindMiniIdentity(user)
    db.prepare('update mini_identities set rebind_available_at = ? where last_site_user_id = ?')
      .run('2026-12-08T00:00:00.000Z', user.id)
    const replacement = service.issueMiniToken('replacement-wechat')
    advanceHours(3599 / 3600)
    expect(service.issueMiniToken('legacy-wechat').identity.rebindAvailableAt).toBe('2026-12-01T01:00:00.000Z')
    expect(() => service.loginMiniAccount(replacement.token, registration.username, registration.password))
      .toThrowError(expect.objectContaining({ code: 'binding_cooldown' }))
    advanceHours(1 / 3600)
    expect(service.issueMiniToken('legacy-wechat').identity.rebindAvailableAt).toBeNull()
    expect(service.loginMiniAccount(replacement.token, registration.username, registration.password).identity.bound).toBe(true)
  })

  it('retains existing bindings and respects the one-hour WeChat cooldown', () => {
    const { service, userCount, advanceHours } = fixture()
    const existing = service.register(registration).user
    const code = service.createMiniBindingCode(existing)
    service.claimMiniBindingCode(code.code, 'fixture-wechat')
    const bound = service.issueMiniToken('fixture-wechat')
    const another = { ...registration, username: 'another_fixture', gameRoleId: '31000112346' }
    expect(() => service.registerMiniAccount(bound.token, another))
      .toThrowError(expect.objectContaining({ code: 'mini_identity_bound' }))
    expect(service.authenticateMiniToken(bound.token)?.siteUser).toEqual(existing)
    service.unbindMiniIdentity(existing)
    const guest = service.issueMiniToken('fixture-wechat')
    expect(() => service.registerMiniAccount(guest.token, another))
      .toThrowError(expect.objectContaining({ code: 'binding_cooldown' }))
    expect(userCount()).toBe(1)
    advanceHours(1)
    expect(service.registerMiniAccount(guest.token, another).identity.siteUsername).toBe(another.username)
  })

  it('rejects an expired WeChat session and an active read-only review identity', () => {
    const { service, userCount, advanceDays } = fixture()
    const expired = service.issueMiniToken('fixture-expired-wechat')
    advanceDays(31)
    expect(() => service.registerMiniAccount(expired.token, registration))
      .toThrowError(expect.objectContaining({ code: 'mini_token_expired' }))
    const guest = service.issueMiniToken('fixture-review-wechat')
    const code = service.createMiniReviewBindingCode(alliance)
    service.claimMiniBindingCodeForToken(code.code, guest.token)
    expect(() => service.registerMiniAccount(guest.token, registration))
      .toThrowError(expect.objectContaining({ code: 'mini_review_read_only' }))
    expect(service.authenticateMiniToken(guest.token)).toMatchObject({ reviewAccess: true })
    expect(userCount()).toBe(0)
  })

  it('rolls back the new account and token changes if SQLite cannot write the binding', () => {
    const { service, db, userCount } = fixture()
    const before = service.issueMiniToken('fixture-wechat')
    db.exec(`
      create trigger fixture_binding_failure before update of site_user_id on mini_identities
      when new.site_user_id is not null
      begin select raise(abort, 'fixture binding write failure'); end;
    `)
    expect(() => service.registerMiniAccount(before.token, registration)).toThrow('fixture binding write failure')
    expect(userCount()).toBe(0)
    expect(service.authenticateMiniToken(before.token)).toEqual(before.identity)
    db.exec('drop trigger fixture_binding_failure')
    expect(service.registerMiniAccount(before.token, registration).identity.siteUsername).toBe(registration.username)
  })
})
