import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { SiteAuthError, SiteAuthService } from './siteAuth.ts'

const roots: string[] = []
const services: SiteAuthService[] = []
let nextRoleId = 0

function fixture(nowRef = { value: new Date('2026-08-18T00:00:00.000Z') }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-mini-binding-'))
  roots.push(root)
  const historyPath = path.join(root, 'history.sqlite3')
  createHistoryFixture(historyPath)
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
    miniIdentitySecret: 'test-mini-identity-secret',
    now: () => nowRef.value,
  })
  services.push(service)
  return service
}

function createHistoryFixture(historyPath: string) {
  const history = new DatabaseSync(historyPath)
  history.exec(`
    create table member_union_status (
      region_id integer, union_id text, player_id text, player_name text, departed_at text
    );
    create table union_power_history (
      region_id integer, union_id text, total_power text, recorded_at text
    );
    insert into union_power_history values (410, '3112702255', '123456', '2026-08-01T12:00:00Z');
  `)
  const insertMember = history.prepare(
    "insert into member_union_status values (410, '3112702255', ?, '道友', null)",
  )
  for (let index = 0; index < 50; index += 1) {
    insertMember.run(String(31127467000 + index))
  }
  history.close()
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

function registerUser(service: SiteAuthService, username = 'binding_user') {
  return service.register({
    username,
    password: 'Password123',
    gameRoleId: String(31127467000 + nextRoleId++),
    gameRoleName: '道友',
    alliance,
  }).user
}

describe('mini binding domain', () => {
  it('creates a one-time binding code and consumes it exactly once', () => {
    const service = fixture()
    const user = registerUser(service)
    const issued = service.createMiniBindingCode(user)

    expect(issued.code).toMatch(/^[A-Z2-9]{8}$/)
    expect(service.claimMiniBindingCode(issued.code, 'openid-a')).toMatchObject({ bound: true })
    expect(() => service.claimMiniBindingCode(issued.code, 'openid-b')).toThrowError(
      expect.objectContaining({ code: 'binding_code_used', status: 409 }),
    )
  })

  it('allows only one mini identity per site user and one site user per mini identity', () => {
    const service = fixture()
    const first = registerUser(service, 'first_binding_user')
    const second = registerUser(service, 'second_binding_user')
    const firstCode = service.createMiniBindingCode(first)
    service.claimMiniBindingCode(firstCode.code, 'openid-a')

    expect(() => service.createMiniBindingCode(first)).toThrowError(
      expect.objectContaining({ code: 'site_user_already_bound', status: 409 }),
    )
    const secondCode = service.createMiniBindingCode(second)
    expect(() => service.claimMiniBindingCode(secondCode.code, 'openid-a')).toThrowError(
      expect.objectContaining({ code: 'mini_identity_bound', status: 409 }),
    )
  })

  it('sets a seven-day cooldown and revokes the mini token when unbound', () => {
    const service = fixture()
    const user = registerUser(service, 'cooldown_binding_user')
    const code = service.createMiniBindingCode(user)
    service.claimMiniBindingCode(code.code, 'openid-c')
    const token = service.issueMiniToken('openid-c').token

    const result = service.unbindMiniIdentity(user)
    expect(result.rebindAvailableAt).toBe('2026-08-25T00:00:00.000Z')
    expect(service.authenticateMiniToken(token)).toBeNull()
    expect(() => service.createMiniBindingCode(user)).toThrowError(
      expect.objectContaining({ code: 'binding_cooldown', status: 409 }),
    )
  })

  it('hides an expired cooldown from the mini identity projection', () => {
    const nowRef = { value: new Date('2026-08-18T00:00:00.000Z') }
    const service = fixture(nowRef)
    const user = registerUser(service, 'expired_cooldown_user')
    const code = service.createMiniBindingCode(user)
    service.claimMiniBindingCode(code.code, 'openid-expired-cooldown')
    service.unbindMiniIdentity(user)

    nowRef.value = new Date('2026-08-26T00:00:00.000Z')
    expect(service.issueMiniToken('openid-expired-cooldown').identity).toMatchObject({
      bound: false,
      rebindAvailableAt: null,
    })
  })
  it('allows the bound mini token to initiate the same seven-day unbind flow', () => {
    const service = fixture()
    const user = registerUser(service, 'mini_unbind_user')
    const code = service.createMiniBindingCode(user)
    service.claimMiniBindingCode(code.code, 'openid-mini-unbind')
    const token = service.issueMiniToken('openid-mini-unbind').token

    const result = service.unbindMiniIdentityForToken(token)
    expect(result.rebindAvailableAt).toBe('2026-08-25T00:00:00.000Z')
    expect(service.authenticateMiniToken(token)).toBeNull()
    expect(() => service.createMiniBindingCode(user)).toThrowError(
      expect.objectContaining({ code: 'binding_cooldown', status: 409 }),
    )
  })

  it('projects a bound mini token into the same website user permissions', () => {
    const service = fixture()
    const user = registerUser(service, 'linked_access_user')
    const code = service.createMiniBindingCode(user)
    service.claimMiniBindingCode(code.code, 'openid-linked-access')
    const token = service.issueMiniToken('openid-linked-access').token

    expect(service.authenticateMiniBoundUser(token)).toMatchObject({
      id: user.id,
      username: 'linked_access_user',
      role: 'user',
    })
    expect(service.authenticateMiniToken(token)).toMatchObject({
      bound: true,
      siteUser: expect.objectContaining({ id: user.id }),
    })

    service.unbindMiniIdentity(user)
    expect(service.authenticateMiniBoundUser(token)).toBeNull()
  })

  it('rejects expired binding codes without changing identity state', () => {
    let current = new Date('2026-08-18T00:00:00.000Z')
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-mini-expiry-'))
    roots.push(root)
    const historyPath = path.join(root, 'history.sqlite3')
    createHistoryFixture(historyPath)
    const service = new SiteAuthService({
      authDbPath: path.join(root, 'auth.sqlite3'),
      historyDbPath: historyPath,
      miniIdentitySecret: 'test-mini-identity-secret',
      now: () => current,
    })
    services.push(service)
    const user = registerUser(service, 'expired_binding_user')
    const code = service.createMiniBindingCode(user)
    current = new Date('2026-08-18T00:10:01.000Z')

    expect(() => service.claimMiniBindingCode(code.code, 'openid-expired')).toThrowError(
      expect.objectContaining({ code: 'binding_code_expired', status: 410 }),
    )
  })

  it('exposes domain failures as SiteAuthError instances', () => {
    const service = fixture()
    const user = registerUser(service, 'invalid_binding_user')

    expect(() => service.claimMiniBindingCode('INVALID!', 'openid-invalid')).toThrowError(SiteAuthError)
    expect(() => service.unbindMiniIdentity(user)).toThrowError(
      expect.objectContaining({ code: 'mini_not_bound', status: 409 }),
    )
  })
})
