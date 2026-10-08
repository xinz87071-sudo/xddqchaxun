import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, createHmac } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SiteAuthService, type MiniReviewGuild } from './siteAuth.ts'

const cryptoMockState = vi.hoisted(() => ({
  randomBytesSequence: null as Uint8Array[] | null,
  randomBytesCalls: 0,
}))

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>()
  return {
    ...actual,
    randomBytes: ((size: number) => {
      cryptoMockState.randomBytesCalls += 1
      const candidate = cryptoMockState.randomBytesSequence?.shift()
      return candidate ? Buffer.from(candidate) : actual.randomBytes(size)
    }) as typeof actual.randomBytes,
  }
})

const roots: string[] = []
const services: SiteAuthService[] = []
let nextRoleId = 0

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
  for (let index = 0; index < 50; index += 1) insertMember.run(String(31127467000 + index))
  history.close()
}

function fixture(
  nowRef = { value: new Date('2026-08-18T00:00:00.000Z') },
  sessionDays?: number,
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-mini-review-'))
  roots.push(root)
  const historyPath = path.join(root, 'history.sqlite3')
  const authDbPath = path.join(root, 'auth.sqlite3')
  const adminSeedPath = path.join(root, 'admin.json')
  createHistoryFixture(historyPath)
  fs.writeFileSync(adminSeedPath, JSON.stringify({
    username: 'admin_test',
    password: 'Admin123456',
    displayName: '测试管理员',
  }))
  const service = new SiteAuthService({
    authDbPath,
    historyDbPath: historyPath,
    adminSeedPath,
    miniIdentitySecret: 'test-mini-identity-secret',
    sessionDays,
    now: () => nowRef.value,
  })
  services.push(service)
  return { service, authDbPath, nowRef }
}

function openAuthDb(filePath: string) {
  return new DatabaseSync(filePath)
}

afterEach(() => {
  while (services.length) services.pop()!.close()
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

const guild: MiniReviewGuild = {
  regionId: 410,
  regionName: '鹿蹄9-朝歌20',
  unionId: '3112702255',
  allianceName: '平台审核体验妖盟',
}

const bindingCodeAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function codeRandomBytes(code: string) {
  return Buffer.from([...code].map((character) => bindingCodeAlphabet.indexOf(character)))
}

function queueRandomCodes(...codes: string[]) {
  cryptoMockState.randomBytesCalls = 0
  cryptoMockState.randomBytesSequence = codes.map(codeRandomBytes)
}

const alliance = {
  allianceId: 1575,
  allianceName: '钱来',
  regionId: 410,
  regionName: '鹿蹄9-朝歌20',
  unionId: '3112702255',
}

function registerUser(service: SiteAuthService, username: string) {
  return service.register({
    username,
    password: 'Password123',
    gameRoleId: String(31127467000 + nextRoleId++),
    gameRoleName: '道友',
    alliance,
  }).user
}

describe('mini review binding domain', () => {
  it('retries a normal code that collides with a reusable review code', () => {
    const { service } = fixture()
    const reviewCode = service.createMiniReviewBindingCode(guild)
    const user = registerUser(service, 'review_collision_user')
    const availableCode = reviewCode.code === '22222222' ? '33333333' : '22222222'
    queueRandomCodes(reviewCode.code, availableCode)
    try {
      const issued = service.createMiniBindingCode(user)
      expect(issued.code).toBe(availableCode)
      expect(cryptoMockState.randomBytesCalls).toBe(2)
    } finally {
      cryptoMockState.randomBytesSequence = null
    }
  })

  it('rolls back ordinary-code reissue when every candidate collides with a review hash', () => {
    const { service } = fixture()
    const user = registerUser(service, 'review_rollback_user')
    const original = service.createMiniBindingCode(user)
    const reviewCode = service.createMiniReviewBindingCode(guild)
    queueRandomCodes(...Array.from({ length: 10 }, () => reviewCode.code))
    try {
      expect(() => service.createMiniBindingCode(user)).toThrowError(
        expect.objectContaining({ code: 'mini_binding_code_generation_failed', status: 500 }),
      )
      expect(cryptoMockState.randomBytesCalls).toBe(10)
    } finally {
      cryptoMockState.randomBytesSequence = null
    }

    expect(service.claimMiniBindingCode(original.code, 'openid-review-collision-rollback')).toMatchObject({ bound: true })
  })

  it('creates only a hashed reusable code with a validated guild snapshot and no site-user foreign key', () => {
    const { service, authDbPath } = fixture()
    const db = openAuthDb(authDbPath)
    try {
      const originalUserCount = Number((db.prepare('select count(*) as count from site_users').get() as { count: number }).count)
      const originalMembershipCount = Number((db.prepare('select count(*) as count from site_alliance_memberships').get() as { count: number }).count)
      const created = service.createMiniReviewBindingCode(guild)
      expect(created).toMatchObject({ id: expect.any(Number), guild, createdAt: '2026-08-18T00:00:00.000Z' })
      expect(created.code).toMatch(/^[A-Z2-9]{8}$/)

      const stored = db.prepare('select * from mini_review_codes where id = ?').get(created.id) as Record<string, unknown>
      expect(stored.code_hash).toBeTruthy()
      expect(stored.code_hash).toBe(requireHash(created.code))
      expect(Object.keys(stored)).not.toContain('code')
      expect(JSON.stringify(stored)).not.toContain(created.code)
      expect(service.getMiniReviewBindingCode(created.id)).toEqual({
        id: created.id,
        guild,
        createdAt: created.createdAt,
        revokedAt: null,
        identityCount: 0,
      })
      expect(JSON.stringify(service.getMiniReviewBindingCode(created.id))).not.toContain(created.code)

      const codeForeignKeys = db.prepare('pragma foreign_key_list(mini_review_codes)').all() as Array<{ table: string }>
      expect(codeForeignKeys).toEqual([])
      const bindingForeignKeys = db.prepare('pragma foreign_key_list(mini_review_bindings)').all() as Array<{ table: string }>
      expect(bindingForeignKeys.map((row) => row.table).sort()).toEqual(['mini_identities', 'mini_review_codes'])
      expect(Number((db.prepare('select count(*) as count from site_users').get() as { count: number }).count)).toBe(originalUserCount)
      expect(Number((db.prepare('select count(*) as count from site_alliance_memberships').get() as { count: number }).count)).toBe(originalMembershipCount)
    } finally {
      db.close()
    }
  })

  it('validates review guild identifiers and names before persistence', () => {
    const { service, authDbPath } = fixture()
    const db = openAuthDb(authDbPath)
    try {
      for (const invalid of [
        { ...guild, regionId: 0 },
        { ...guild, regionId: 1.5 },
        { ...guild, regionName: '  ' },
        { ...guild, allianceName: 'x'.repeat(201) },
        { ...guild, unionId: '12abc' },
      ]) {
        expect(() => service.createMiniReviewBindingCode(invalid)).toThrowError(
          expect.objectContaining({ code: 'invalid_mini_review_guild', status: 400 }),
        )
      }
      expect(Number((db.prepare('select count(*) as count from mini_review_codes').get() as { count: number }).count)).toBe(0)
    } finally {
      db.close()
    }
  })

  it('allows three distinct identities to reuse one code and makes same-code claims idempotent', () => {
    const { service, authDbPath, nowRef } = fixture()
    const code = service.createMiniReviewBindingCode(guild)
    const tokens = ['openid-review-a', 'openid-review-b', 'openid-review-c'].map((openid) => (
      service.issueMiniToken(openid).token
    ))

    const first = service.claimMiniBindingCodeForToken(code.code, tokens[0])
    const firstAt = first.boundAt
    expect(first).toMatchObject({ bound: true, reviewAccess: true, rebindAvailableAt: null })
    expect(service.claimMiniBindingCodeForToken(code.code, tokens[0])).toMatchObject({
      bound: true,
      reviewAccess: true,
      boundAt: firstAt,
    })
    for (const token of tokens.slice(1)) {
      expect(service.claimMiniBindingCodeForToken(code.code, token)).toMatchObject({
        bound: true,
        reviewAccess: true,
        rebindAvailableAt: null,
      })
    }

    for (const token of tokens) {
      const identity = service.authenticateMiniToken(token)
      expect(identity).toMatchObject({
        bound: true,
        reviewAccess: true,
        rebindAvailableAt: null,
        siteUsername: '平台审核体验账号',
        siteUser: {
          id: expect.any(Number),
          username: '平台审核体验账号',
          role: 'member',
          role_name: '平台审核体验账号',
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
        },
      })
      expect(identity!.siteUser!.id).toBeLessThan(0)
      expect(service.authenticateMiniBoundUser(token)).toBeNull()
      expect(service.authenticate(token)).toBeNull()
    }
    nowRef.value = new Date('2026-08-18T00:10:01.000Z')
    const lateToken = service.issueMiniToken('openid-review-after-ten-minutes').token
    expect(service.claimMiniBindingCodeForToken(code.code, lateToken)).toMatchObject({
      bound: true,
      reviewAccess: true,
      rebindAvailableAt: null,
    })
    expect(service.getMiniReviewBindingCode(code.id)?.identityCount).toBe(4)

    const db = openAuthDb(authDbPath)
    try {
      const linkedIdentities = db.prepare(`
        select identity.site_user_id, identity.last_site_user_id, identity.bound_at,
               binding.review_code_id
        from mini_identities as identity
        join mini_review_bindings as binding on binding.mini_identity_id = identity.id
      `).all() as Array<Record<string, unknown>>
      expect(linkedIdentities).toHaveLength(4)
      expect(linkedIdentities.every((row) => row.site_user_id === null
        && row.last_site_user_id === null && row.bound_at === null
        && row.review_code_id === code.id)).toBe(true)
    } finally {
      db.close()
    }
  })

  it('preserves review access across token rotation and invalidates it immediately on code revocation', () => {
    const { service, nowRef } = fixture()
    const code = service.createMiniReviewBindingCode(guild)
    const firstToken = service.issueMiniToken('openid-review-rotate').token
    const claimed = service.claimMiniBindingCodeForToken(code.code, firstToken)

    nowRef.value = new Date('2026-08-18T00:01:00.000Z')
    const rotated = service.issueMiniToken('openid-review-rotate')
    expect(service.authenticateMiniToken(firstToken)).toBeNull()
    expect(rotated.identity).toMatchObject({ reviewAccess: true, bound: true })
    expect(rotated.identity.miniBoundAt).toBe(claimed.boundAt)

    expect(service.revokeMiniReviewBindingCode(code.id)).toEqual({ id: code.id, revoked: true })
    expect(service.revokeMiniReviewBindingCode(code.id)).toEqual({ id: code.id, revoked: false })
    expect(service.getMiniReviewBindingCode(code.id)?.revokedAt).toBe(nowRef.value.toISOString())
    expect(service.authenticateMiniToken(rotated.token)).toMatchObject({
      identityId: rotated.identity.identityId,
      bound: false,
      siteUser: null,
      rebindAvailableAt: null,
    })
    expect(service.authenticateMiniToken(rotated.token)).not.toHaveProperty('reviewAccess', true)
    expect(() => service.claimMiniBindingCodeForToken(code.code, rotated.token)).toThrowError(
      expect.objectContaining({ code: 'mini_review_code_revoked', status: 410 }),
    )
  })

  it('rejects expired mini tokens for review claims and authentication without changing the binding', () => {
    const { service, nowRef } = fixture(undefined, 1)
    const code = service.createMiniReviewBindingCode(guild)
    const token = service.issueMiniToken('openid-review-expired').token
    service.claimMiniBindingCodeForToken(code.code, token)

    nowRef.value = new Date('2026-08-19T00:00:00.001Z')
    expect(service.authenticateMiniToken(token)).toBeNull()
    expect(() => service.claimMiniBindingCodeForToken(code.code, token)).toThrowError(
      expect.objectContaining({ code: 'mini_token_expired', status: 401 }),
    )
    expect(service.getMiniReviewBindingCode(code.id)?.identityCount).toBe(1)
  })

  it('does not override a real binding or an active ordinary rebind cooldown', () => {
    const { service } = fixture()
    const reviewCode = service.createMiniReviewBindingCode(guild)
    const user = registerUser(service, 'review_conflict_user')
    const ordinaryCode = service.createMiniBindingCode(user)
    const boundToken = service.issueMiniToken('openid-review-real-bound').token
    service.claimMiniBindingCodeForToken(ordinaryCode.code, boundToken)

    expect(() => service.claimMiniBindingCodeForToken(reviewCode.code, boundToken)).toThrowError(
      expect.objectContaining({ code: 'mini_identity_bound', status: 409 }),
    )

    service.unbindMiniIdentity(user)
    const cooldownToken = service.issueMiniToken('openid-review-real-bound').token
    expect(() => service.claimMiniBindingCodeForToken(reviewCode.code, cooldownToken)).toThrowError(
      expect.objectContaining({ code: 'binding_cooldown', status: 409 }),
    )
    expect(service.authenticateMiniToken(cooldownToken)).toMatchObject({ bound: false, siteUser: null })
    expect(service.getMiniReviewBindingCode(reviewCode.id)?.identityCount).toBe(0)
  })

  it('lets a successful ordinary code replace review mode but keeps review mode on ordinary-code failures', () => {
    const { service } = fixture()
    const reviewCode = service.createMiniReviewBindingCode(guild)
    const reviewToken = service.issueMiniToken('openid-review-replace').token
    service.claimMiniBindingCodeForToken(reviewCode.code, reviewToken)

    const usedOrdinaryCode = service.createMiniBindingCode(registerUser(service, 'review_other_user'))
    const otherToken = service.issueMiniToken('openid-review-other').token
    service.claimMiniBindingCodeForToken(usedOrdinaryCode.code, otherToken)
    expect(() => service.claimMiniBindingCodeForToken(usedOrdinaryCode.code, reviewToken)).toThrowError(
      expect.objectContaining({ code: 'binding_code_used', status: 409 }),
    )
    expect(service.authenticateMiniToken(reviewToken)).toMatchObject({ bound: true, reviewAccess: true })

    const realUser = registerUser(service, 'review_replacement_user')
    const replacementCode = service.createMiniBindingCode(realUser)
    const replaced = service.claimMiniBindingCodeForToken(replacementCode.code, reviewToken)
    expect(replaced).toMatchObject({ bound: true, boundAt: expect.any(String) })
    expect(replaced).not.toHaveProperty('reviewAccess')
    expect(service.authenticateMiniToken(reviewToken)).toMatchObject({
      bound: true,
      siteUser: expect.objectContaining({ id: realUser.id, username: realUser.username }),
    })
    expect(service.authenticateMiniToken(reviewToken)).not.toHaveProperty('reviewAccess', true)
    expect(service.authenticateMiniBoundUser(reviewToken)?.id).toBe(realUser.id)
    expect(service.getMiniReviewBindingCode(reviewCode.id)?.identityCount).toBe(0)
  })

  it('does not break an existing review association when the ordinary code belongs to a disabled user', () => {
    const { service } = fixture()
    const reviewCode = service.createMiniReviewBindingCode(guild)
    const reviewToken = service.issueMiniToken('openid-review-disabled-target').token
    service.claimMiniBindingCodeForToken(reviewCode.code, reviewToken)
    const disabledUser = registerUser(service, 'review_disabled_user')
    const disabledUserCode = service.createMiniBindingCode(disabledUser)
    const admin = service.login('admin_test', 'Admin123456').user
    service.disableUser(admin, disabledUser.id)

    expect(() => service.claimMiniBindingCodeForToken(disabledUserCode.code, reviewToken)).toThrowError(
      expect.objectContaining({ code: 'authentication_required', status: 401 }),
    )
    expect(service.authenticateMiniToken(reviewToken)).toMatchObject({ bound: true, reviewAccess: true })
    expect(service.getMiniReviewBindingCode(reviewCode.id)?.identityCount).toBe(1)
  })

  it('review unbind removes only that identity, revokes its token, and adds no normal cooldown', () => {
    const { service, authDbPath } = fixture()
    const code = service.createMiniReviewBindingCode(guild)
    const tokens = ['openid-review-unbind-a', 'openid-review-unbind-b', 'openid-review-unbind-c'].map((openid) => (
      service.issueMiniToken(openid).token
    ))
    for (const token of tokens) service.claimMiniBindingCodeForToken(code.code, token)

    expect(service.unbindMiniIdentityForToken(tokens[0])).toEqual({
      reviewAccess: true,
      rebindAvailableAt: null,
    })
    expect(service.authenticateMiniToken(tokens[0])).toBeNull()
    expect(service.authenticateMiniToken(tokens[1])).toMatchObject({ reviewAccess: true, bound: true })
    expect(service.authenticateMiniToken(tokens[2])).toMatchObject({ reviewAccess: true, bound: true })
    expect(service.getMiniReviewBindingCode(code.id)?.identityCount).toBe(2)

    const db = openAuthDb(authDbPath)
    try {
      const row = db.prepare(`
        select site_user_id, last_site_user_id, bound_at, unbound_at, rebind_available_at
        from mini_identities where openid_hash = ?
      `).get(requireHmac('openid-review-unbind-a')) as Record<string, unknown>
      expect(row).toMatchObject({
        site_user_id: null,
        last_site_user_id: null,
        bound_at: null,
        unbound_at: null,
        rebind_available_at: null,
      })
    } finally {
      db.close()
    }
  })

  it('allows self-unbind to clear a revoked review association without applying ordinary cooldown', () => {
    const { service, authDbPath } = fixture()
    const code = service.createMiniReviewBindingCode(guild)
    const token = service.issueMiniToken('openid-review-unbind-revoked').token
    service.claimMiniBindingCodeForToken(code.code, token)
    service.revokeMiniReviewBindingCode(code.id)
    expect(service.authenticateMiniToken(token)).toMatchObject({ bound: false, siteUser: null })

    expect(service.unbindMiniIdentityForToken(token)).toEqual({
      reviewAccess: true,
      rebindAvailableAt: null,
    })
    expect(service.authenticateMiniToken(token)).toBeNull()
    expect(service.getMiniReviewBindingCode(code.id)?.identityCount).toBe(0)

    const db = openAuthDb(authDbPath)
    try {
      const row = db.prepare(`
        select site_user_id, last_site_user_id, unbound_at, rebind_available_at
        from mini_identities where openid_hash = ?
      `).get(requireHmac('openid-review-unbind-revoked')) as Record<string, unknown>
      expect(row).toMatchObject({
        site_user_id: null,
        last_site_user_id: null,
        unbound_at: null,
        rebind_available_at: null,
      })
    } finally {
      db.close()
    }
  })
})

function requireHash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function requireHmac(value: string) {
  return createHmac('sha256', 'test-mini-identity-secret').update(value).digest('hex')
}
