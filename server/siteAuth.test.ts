import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { ATTRIBUTE_TREND_COLUMNS } from '../src/pages/attributeTrendColumns.ts'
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

const secondAlliance = {
  allianceId: 1576,
  allianceName: '云游',
  regionId: 411,
  regionName: '朝歌21-扶桑10',
  unionId: '3112702256',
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
  it('persists attribute trend columns by account across login and distinguishes defaults from an empty selection', () => {
    const service = fixture()
    const first = registerTestUser(service, 'trend_preferences_one')
    const second = registerTestUser(service, 'trend_preferences_two', '31127467765', '二道友')
    const columns = ATTRIBUTE_TREND_COLUMNS.map(column => column.key)
    expect(columns).toHaveLength(121)

    expect(service.getAttributeTrendColumns(first.user.id)).toBeNull()
    expect(service.setAttributeTrendColumns(first.user.id, columns)).toEqual(columns)
    expect(service.setAttributeTrendColumns(second.user.id, [])).toEqual([])
    service.logout(first.token)

    const root = roots.at(-1)!
    const reopenedService = new SiteAuthService({
      authDbPath: path.join(root, 'auth.sqlite3'),
      historyDbPath: path.join(root, 'history.sqlite3'),
    })
    services.push(reopenedService)
    const relogged = reopenedService.login('trend_preferences_one', 'Password123')
    expect(reopenedService.getAttributeTrendColumns(relogged.user.id)).toEqual(columns)
    expect(reopenedService.getAttributeTrendColumns(second.user.id)).toEqual([])
  })

  it('clears attribute trend columns when a site account is retired and prevents stale writes', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user
    const first = registerTestUser(service, 'trend_prefs_retired')
    service.setAttributeTrendColumns(first.user.id, ['strong_heal.delta'])

    service.deleteAdminUser(admin, first.user.id)

    const replacement = registerTestUser(service, 'trend_prefs_retired')
    expect(replacement.user.id).not.toBe(first.user.id)
    expect(service.getAttributeTrendColumns(replacement.user.id)).toBeNull()
    expect(() => service.setAttributeTrendColumns(first.user.id, ['parry.delta'])).toThrow(/请先登录/)
    const db = new DatabaseSync(path.join(roots.at(-1)!, 'auth.sqlite3'), { readOnly: true })
    try {
      expect(db.prepare('select count(*) as count from site_user_attribute_trend_preferences').get()).toMatchObject({ count: 0 })
    } finally {
      db.close()
    }
  })

  it('validates attribute trend column preference payloads before updating settings', () => {
    const service = fixture()
    const { user } = registerTestUser(service, 'trend_prefs_validation')
    const columns = ['healDelta', 'reduce_parry.delta']

    expect(service.setAttributeTrendColumns(user.id, [...columns, 'healDelta'])).toEqual(columns)
    expect(() => service.setAttributeTrendColumns(user.id, { columns })).toThrow(/列设置无效/)
    expect(() => service.setAttributeTrendColumns(user.id, [1])).toThrow(/列设置无效/)
    expect(() => service.setAttributeTrendColumns(user.id, ['with spaces'])).toThrow(/列设置无效/)
    expect(() => service.setAttributeTrendColumns(user.id, Array(201).fill('healDelta'))).toThrow(/列设置无效/)
    expect(service.getAttributeTrendColumns(user.id)).toEqual(columns)
  })

  it('stores manual guild ratings in one batch without any quota validation', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user
    const result = service.setGuildManualRatings(admin, 410, '3112702255', [
      { playerId: '31127467764', rating: 4 },
      { playerId: '31127467765', rating: 4 },
    ])

    expect(result).toMatchObject({ matched: 2, changed: 2, unchanged: 0 })
    expect(service.guildManualRatingMap(410, '3112702255')).toEqual(new Map([
      ['31127467764', 4],
      ['31127467765', 4],
    ]))
  })

  it('rejects non-admin and invalid manual guild ratings', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user
    const member = registerTestUser(service, 'manual_rating_member').user

    expect(() => service.setGuildManualRatings(member, 410, '3112702255', [
      { playerId: '31127467764', rating: 2 },
    ])).toThrowError(SiteAuthError)
    expect(() => service.setGuildManualRatings(admin, 410, '3112702255', [
      { playerId: '31127467764', rating: 5 },
    ])).toThrowError(SiteAuthError)
  })

  it('stores Jiuyou forum topics and replies in their published-group scope', () => {
    const service = fixture()
    const author = registerTestUser(service, 'discussion_author').user
    const other = registerTestUser(service, 'discussion_other', '31127467765', '二道友').user
    const scope = {
      eventMonth: '2026-08',
      weekIndex: 2,
      zone: 1,
      half: 'upper' as const,
      groupLabel: '神威A',
    }
    const created = service.createJiuyouDiscussionTopic(author, scope, {
      title: '神威 A 对局讨论',
      body: '这一组的阵容和战力差距怎么看？\n可以结合初始排名分析。',
    })
    const reply = service.createJiuyouDiscussionReply(author, created.id, {
      body: '先看当前初始排名和战力。',
    })
    const nestedReply = service.createJiuyouDiscussionReply(other, created.id, {
      body: '我同意，也要看阵容克制。',
      parentReplyId: reply.id,
    })
    const page = service.listJiuyouDiscussion(author, scope)
    expect(page.topics).toMatchObject([{
      id: created.id,
      title: '神威 A 对局讨论',
      authorName: 'discussion_author',
      replyCount: 2,
      canDelete: true,
      replies: [{
        id: reply.id,
        floor: 1,
        authorName: 'discussion_author',
        canDelete: true,
        replies: [{ id: nestedReply.id, floor: 2, authorName: 'discussion_other', canDelete: false }],
      }],
    }])
    expect(() => service.deleteJiuyouDiscussionEntry(other, 'reply', reply.id)).toThrowError(SiteAuthError)
    const admin = service.login('admin_test', 'Admin123456').user
    expect(service.listAdminJiuyouDiscussionEntries(admin)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: nestedReply.id, kind: 'reply', topicId: created.id, groupLabel: '神威A' }),
      expect.objectContaining({ id: reply.id, kind: 'reply', topicId: created.id, groupLabel: '神威A' }),
      expect.objectContaining({ id: created.id, kind: 'topic', topicId: created.id, groupLabel: '神威A' }),
    ]))
    service.deleteJiuyouDiscussionEntry(admin, 'reply', nestedReply.id, '与讨论无关')
    expect(service.listJiuyouDiscussion(author, scope).topics[0].replies[0].replies[0]).toMatchObject({
      deleted: true,
      body: '该回复已删除',
    })
  })

  it('accepts a one-character Chinese username while rejecting unsupported characters', () => {
    const service = fixture()
    const registered = registerTestUser(service, '道', '31127467766', '三道友')

    expect(registered.user.username).toBe('道')
    expect(() => service.register({
      username: '道友!',
      password: 'Password123',
      gameRoleId: '31127467765',
      gameRoleName: '二道友',
      alliance,
    })).toThrowError(SiteAuthError)
  })

  it('tracks topic likes per account without leaking another account\'s like state', () => {
    const service = fixture()
    const author = registerTestUser(service, 'like_author').user
    const other = registerTestUser(service, 'like_other', '31127467765', '二道友').user
    const scope = {
      eventMonth: '2026-08',
      weekIndex: 2,
      zone: 1,
      half: 'upper' as const,
      groupLabel: '神威A',
    }
    const topic = service.createJiuyouDiscussionTopic(author, scope, {
      title: '点赞测试',
      body: '测试点赞状态。',
    })

    expect(service.setJiuyouDiscussionTopicLiked(author, topic.id, true)).toMatchObject({ liked: true, likeCount: 1 })
    expect(service.listJiuyouDiscussion(author, scope).topics[0]).toMatchObject({
      isAuthor: true,
      liked: true,
      likeCount: 1,
    })
    expect(service.listJiuyouDiscussion(other, scope).topics[0]).toMatchObject({
      isAuthor: false,
      liked: false,
      likeCount: 1,
    })
    expect(service.setJiuyouDiscussionTopicLiked(author, topic.id, false)).toMatchObject({ liked: false, likeCount: 0 })
  })

  it('stores one Jiuyou winner prediction per account and closes at 21:00 Beijing time', () => {
    const service = fixture()
    const author = registerTestUser(service, 'prediction_author').user
    const other = registerTestUser(service, 'prediction_other', '31127467765', '二道友').user
    const scope = {
      eventMonth: '2026-08',
      weekIndex: 2,
      zone: 1,
      half: 'upper' as const,
      groupLabel: '神威A',
    }
    const factions = ['青龙阵营', '白虎阵营']
    const beforeClose = new Date('2026-08-08T12:59:00.000Z')

    const authorFirstPrediction = service.setJiuyouPrediction(author, scope, '青龙阵营', factions, beforeClose)
    expect(authorFirstPrediction).toMatchObject({ selectedFactionLabel: '青龙阵营', open: true })
    expect(authorFirstPrediction.factions).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: '青龙阵营', voteCount: 1, selected: true }),
    ]))
    expect(service.setJiuyouPrediction(other, scope, '白虎阵营', factions, beforeClose).factions)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ label: '青龙阵营', voteCount: 1, selected: false }),
        expect.objectContaining({ label: '白虎阵营', voteCount: 1, selected: true }),
      ]))
    expect(service.setJiuyouPrediction(author, scope, '白虎阵营', factions, beforeClose).selectedFactionLabel)
      .toBe('白虎阵营')
    expect(() => service.setJiuyouPrediction(author, scope, '青龙阵营', factions, new Date('2026-08-08T13:00:00.000Z')))
      .toThrowError(SiteAuthError)
    expect(service.listJiuyouPredictions(author, scope, factions, new Date('2026-08-08T13:00:00.000Z')))
      .toMatchObject({ open: false, selectedFactionLabel: '白虎阵营' })
  })

  it('keeps unconfigured or noncompetitive factions out of Jiuyou predictions', () => {
    const service = fixture()
    const user = registerTestUser(service, 'prediction_empty').user
    const scope = {
      eventMonth: '2026-08',
      weekIndex: 2,
      zone: 1,
      half: 'upper' as const,
      groupLabel: '神威A',
    }
    const beforeClose = new Date('2026-08-08T12:59:00.000Z')

    expect(service.listJiuyouPredictions(user, scope, [], beforeClose)).toMatchObject({
      open: true,
      selectedFactionLabel: null,
      factions: [],
    })
    expect(() => service.setJiuyouPrediction(user, scope, '中立', ['中立'], beforeClose))
      .toThrow('至少配置两个非中立阵营')
    expect(() => service.clearJiuyouPrediction(user, scope, ['中立'], beforeClose))
      .toThrow('至少配置两个非中立阵营')
  })

  it('validates Jiuyou discussion scopes and protects entry ownership', () => {
    const service = fixture()
    const author = registerTestUser(service, 'scope_author').user
    const scope = {
      eventMonth: '2026-08',
      weekIndex: 2,
      zone: 1,
      half: 'upper' as const,
      groupLabel: '神威A',
    }
    expect(() => service.createJiuyouDiscussionTopic(author, { ...scope, weekIndex: 5 }, {
      title: '测试主题',
      body: '测试内容',
    })).toThrowError(SiteAuthError)
    const created = service.createJiuyouDiscussionTopic(author, scope, {
      title: '测试主题',
      body: '测试内容',
    })
    const reply = service.createJiuyouDiscussionReply(author, created.id, { body: '一级回复' })
    const otherTopic = service.createJiuyouDiscussionTopic(author, scope, {
      title: '另一个主题',
      body: '用于校验回复归属。',
    })
    expect(() => service.createJiuyouDiscussionReply(author, otherTopic.id, {
      body: '错误地跨主题回复。',
      parentReplyId: reply.id,
    })).toThrowError(SiteAuthError)
    service.deleteJiuyouDiscussionEntry(author, 'topic', created.id)
    expect(service.listJiuyouDiscussion(author, scope).topics.find((topic) => topic.id === created.id)).toMatchObject({
      deleted: true,
      replyCount: 0,
      canDelete: false,
    })
  })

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

  it('extends an alliance membership by an administrator-selected number of days', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user
    const before = Date.now()

    const renewed = service.renewMembership(admin, alliance, { kind: 'custom-days', days: 45 })

    const duration = new Date(renewed.expiresAt).getTime() - before
    expect(duration).toBeGreaterThanOrEqual(44 * 24 * 60 * 60 * 1000)
    expect(duration).toBeLessThanOrEqual(46 * 24 * 60 * 60 * 1000)
  })

  it('previews active and all catalog guilds, and renews each confirmed guild exactly once', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user
    const member = registerTestUser(service, 'bulk_member').user
    const unopened = { ...secondAlliance, regionId: 412, unionId: '3112702257' }
    const catalog = [alliance, secondAlliance, unopened, alliance]
    const activeExpiry = service.renewMembership(admin, alliance, { kind: 'week' }).expiresAt
    const secondExpiry = service.renewMembership(admin, secondAlliance, { kind: 'week' }).expiresAt
    const expired = service.reduceMembership(admin, secondAlliance, { days: 8, expectedExpiresAt: secondExpiry }).expiresAt
    const input = { scope: 'all', days: 3 } as const
    expect(() => service.previewBulkMembershipRenewal(member, catalog, input)).toThrow(/管理员权限/)
    expect(() => service.previewBulkMembershipRenewal(admin, catalog, { ...input, days: 0 })).toThrow(/天数/)
    expect(service.previewBulkMembershipRenewal(admin, catalog, { ...input, scope: 'active' }))
      .toMatchObject({ active: 1, expired: 0, unopened: 0, total: 1 })
    const preview = service.previewBulkMembershipRenewal(admin, catalog, input)
    expect(preview).toMatchObject({ ...input, active: 1, expired: 1, unopened: 1, total: 3 })
    expect(service.listAllianceMembershipHistory(admin, unopened.regionId, unopened.unionId).rows).toEqual([])
    const confirmed = { ...input, previewToken: preview.previewToken }
    expect(service.bulkRenewMembership(admin, catalog, confirmed)).toEqual({ updated: 3 })
    expect(() => service.bulkRenewMembership(admin, catalog, confirmed)).toThrow(/重新预览/)
    const historyFor = (guild: typeof alliance) =>
      service.listAllianceMembershipHistory(admin, guild.regionId, guild.unionId).rows
    expect(historyFor(alliance)[0]).toMatchObject({
      operation: 'renew', unit: 'day', duration: 3, previousExpiresAt: activeExpiry, operator: 'admin_test',
      expiresAt: new Date(Date.parse(activeExpiry) + 3 * 86400000).toISOString(),
    })
    const reopened = historyFor(secondAlliance)[0]
    expect(reopened).toMatchObject({ operation: 'renew', previousExpiresAt: expired })
    expect(Date.parse(reopened.expiresAt) - Date.parse(reopened.occurredAt)).toBe(3 * 86400000)
    expect(historyFor(unopened)[0]).toMatchObject({ operation: 'open', previousExpiresAt: null })
  })

  it('rejects stale previews even with unchanged counts and rolls back all changes if a history insert fails', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user
    const catalog = [alliance, secondAlliance]
    const input = { scope: 'all', days: 3 } as const
    service.renewMembership(admin, alliance, { kind: 'week' })
    const stale = service.previewBulkMembershipRenewal(admin, catalog, input)
    const latest = service.renewMembership(admin, alliance, { kind: 'week' }).expiresAt
    expect(() => service.bulkRenewMembership(admin, catalog, { ...input, previewToken: stale.previewToken }))
      .toThrow(/重新预览/)
    const preview = service.previewBulkMembershipRenewal(admin, catalog, input)
    const db = new DatabaseSync(path.join(roots.at(-1)!, 'auth.sqlite3'))
    try {
      db.exec(`create trigger reject_bulk_history before insert on site_alliance_membership_history
        when new.union_id = '${secondAlliance.unionId}'
        begin select raise(abort, 'fixture rejects history'); end`)
    } finally { db.close() }
    expect(() => service.bulkRenewMembership(admin, catalog, { ...input, previewToken: preview.previewToken }))
      .toThrow(/fixture rejects history/)
    expect(service.membershipMap().get(`${alliance.regionId}:${alliance.unionId}`)?.expires_at).toBe(latest)
    expect(service.membershipMap().has(`${secondAlliance.regionId}:${secondAlliance.unionId}`)).toBe(false)
    expect(service.listAllianceMembershipHistory(admin, alliance.regionId, alliance.unionId).rows).toHaveLength(2)
  })

  it('records opening, renewal and deduction with original units and an immutable operator name', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user
    const opened = service.renewMembership(admin, alliance, { kind: 'week' })
    const renewed = service.renewMembership(admin, alliance, { kind: 'custom', months: 2 })
    expect(() => service.reduceMembership(admin, alliance, { days: 1, expectedExpiresAt: opened.expiresAt }))
      .toThrow(/已变化/)
    const reduced = service.reduceMembership(admin, alliance, { days: 3, expectedExpiresAt: renewed.expiresAt })
    const db = new DatabaseSync(path.join(roots.at(-1)!, 'auth.sqlite3'))
    try {
      db.prepare("update site_users set username='renamed_admin' where id=?").run(admin.id)
    } finally { db.close() }
    const history = service.listAllianceMembershipHistory(admin, alliance.regionId, alliance.unionId)
    expect(history).toEqual({
      rows: [
        expect.objectContaining({ operation: 'reduce', duration: 3, unit: 'day', previousExpiresAt: renewed.expiresAt, expiresAt: reduced.expiresAt, operator: 'admin_test', occurredAt: expect.any(String) }),
        expect.objectContaining({ operation: 'renew', duration: 2, unit: 'month', previousExpiresAt: opened.expiresAt, expiresAt: renewed.expiresAt, operator: 'admin_test' }),
        expect.objectContaining({ operation: 'open', duration: 1, unit: 'week', previousExpiresAt: null, expiresAt: opened.expiresAt, operator: 'admin_test' }),
      ],
      nextBeforeId: null,
    })
  })

  it('rolls back the expiry when writing its history fails', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user
    const opened = service.renewMembership(admin, alliance, { kind: 'week' })
    const db = new DatabaseSync(path.join(roots.at(-1)!, 'auth.sqlite3'))
    try {
      db.exec(`create trigger reject_history before insert on site_alliance_membership_history
        begin select raise(abort, 'fixture rejects history'); end`)
    } finally { db.close() }

    expect(() => service.renewMembership(admin, alliance, { kind: 'week' })).toThrow(/fixture rejects history/)
    expect(() => service.reduceMembership(admin, alliance, { days: 1, expectedExpiresAt: opened.expiresAt }))
      .toThrow(/fixture rejects history/)
    expect(service.membershipMap().get(`${alliance.regionId}:${alliance.unionId}`)?.expires_at).toBe(opened.expiresAt)
    expect(service.listAllianceMembershipHistory(admin, alliance.regionId, alliance.unionId).rows).toHaveLength(1)
  })

  it('paginates deterministically without duplicating entries when a renewal is added between reads', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user
    for (let i = 0; i < 21; i++) service.renewMembership(admin, alliance, { kind: 'week' })
    const first = service.listAllianceMembershipHistory(admin, alliance.regionId, alliance.unionId)
    expect(first.rows).toHaveLength(20)
    expect(first.nextBeforeId).toBe(first.rows[19].id)
    service.renewMembership(admin, alliance, { kind: 'week' })
    const second = service.listAllianceMembershipHistory(admin, alliance.regionId, alliance.unionId, first.nextBeforeId!)
    expect(second.rows).toEqual([expect.objectContaining({ operation: 'open' })])
    expect(second.rows[0].id).toBeLessThan(first.rows[19].id)
    expect(second.nextBeforeId).toBeNull()
  })

  it('deducts exact days from stored expiry and revokes inherited membership after expiry', () => {
    const service = fixture()
    const registered = registerTestUser(service, 'reduce_member')
    const admin = service.login('admin_test', 'Admin123456').user
    const initial = service.renewMembership(admin, alliance, { kind: 'custom-days', days: 30 })
    const reduced = service.reduceMembership(admin, alliance, { days: 10, expectedExpiresAt: initial.expiresAt })
    expect(Date.parse(initial.expiresAt) - Date.parse(reduced.expiresAt)).toBe(10 * 86400000)
    expect(service.authenticate(registered.token)?.role).toBe('member')
    const expired = service.reduceMembership(admin, alliance, { days: 21, expectedExpiresAt: reduced.expiresAt })
    expect(Date.parse(expired.expiresAt)).toBeLessThan(Date.now())
    expect(service.authenticate(registered.token)?.role).toBe('user')
    const corrected = service.reduceMembership(admin, alliance, { days: 1, expectedExpiresAt: expired.expiresAt })
    expect(Date.parse(expired.expiresAt) - Date.parse(corrected.expiresAt)).toBe(86400000)
  })

  it('rejects invalid deductions, missing memberships, non-admins and stale expiry without writing', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user
    const user = registerTestUser(service, 'reduce_regular').user
    expect(() => service.reduceMembership(admin, alliance, { days: 1, expectedExpiresAt: '' })).toThrow()
    const initial = service.renewMembership(admin, alliance, { kind: 'week' })
    for (const days of [0, -1, 1.5, NaN, Infinity, 3651]) {
      expect(() => service.reduceMembership(admin, alliance, { days, expectedExpiresAt: initial.expiresAt })).toThrow()
    }
    expect(() => service.reduceMembership(user, alliance, { days: 1, expectedExpiresAt: initial.expiresAt })).toThrow(/管理员/)
    expect(() => service.reduceMembership(admin, alliance, { days: 1, expectedExpiresAt: 'stale' })).toThrow(/已变化/)
    const current = service.renewMembership(admin, alliance, { kind: 'week' })
    expect(Date.parse(current.expiresAt) - Date.parse(initial.expiresAt)).toBe(7 * 86400000)
    expect(() => service.reduceMembership(admin, alliance, { days: 1, expectedExpiresAt: initial.expiresAt })).toThrow(/已变化/)
    const reduced = service.reduceMembership(admin, alliance, { days: 1, expectedExpiresAt: current.expiresAt })
    expect(() => service.reduceMembership(admin, alliance, { days: 1, expectedExpiresAt: current.expiresAt })).toThrow(/已变化/)
    expect(service.membershipMap().get(`${alliance.regionId}:${alliance.unionId}`)?.expires_at).toBe(reduced.expiresAt)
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

  it('sets and clears alliance tags in batches with stable change counts', () => {
    const service = fixture()
    const registered = registerTestUser(service, 'batch_member')
    const admin = service.login('admin_test', 'Admin123456').user

    expect(() => service.setAllianceTagsBatch(registered.user, [alliance], {
      tagName: '九霄联盟',
      tagColor: '#49a985',
    })).toThrowError(SiteAuthError)
    expect(service.setAllianceTagsBatch(admin, [alliance, secondAlliance], {
      tagName: '九霄联盟',
      tagColor: '#49A985',
    })).toEqual({
      matched: 2,
      changed: 2,
      unchanged: 0,
      tagName: '九霄联盟',
      tagColor: '#49a985',
    })
    expect(service.setAllianceTagsBatch(admin, [secondAlliance, alliance], {
      tagName: '九霄联盟',
      tagColor: '#49a985',
    })).toMatchObject({ matched: 2, changed: 0, unchanged: 2 })
    expect(service.clearAllianceTagsBatch(admin, [alliance, secondAlliance]))
      .toEqual({ matched: 2, changed: 2, unchanged: 0 })
    expect(service.clearAllianceTagsBatch(admin, [alliance, secondAlliance]))
      .toEqual({ matched: 2, changed: 0, unchanged: 2 })
  })

  it('rolls back every alliance tag when one batch write fails', () => {
    const service = fixture()
    const admin = service.login('admin_test', 'Admin123456').user
    const authPath = path.join(roots.at(-1)!, 'auth.sqlite3')
    const db = new DatabaseSync(authPath)
    db.exec(`
      create trigger fail_second_tag
      before insert on site_alliance_tags
      when new.union_id = '${secondAlliance.unionId}'
      begin
        select raise(abort, 'forced failure');
      end;
    `)
    db.close()

    expect(() => service.setAllianceTagsBatch(admin, [alliance, secondAlliance], {
      tagName: '九霄联盟',
      tagColor: '#49a985',
    })).toThrow(/forced failure/)
    expect(service.allianceTagMap().has(`${alliance.regionId}:${alliance.unionId}`)).toBe(false)
    expect(service.allianceTagMap().has(`${secondAlliance.regionId}:${secondAlliance.unionId}`)).toBe(false)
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

  it('lets administrators clear a user mini binding cooldown without changing the binding relation', () => {
    const service = fixture()
    const registered = registerTestUser(service, 'cooldown_admin_user')
    const code = service.createMiniBindingCode(registered.user)
    service.claimMiniBindingCode(code.code, 'openid-admin-clear')
    service.unbindMiniIdentity(registered.user)
    const admin = service.login('admin_test', 'Admin123456').user

    expect(service.listAdminUsers(admin, { search: 'cooldown_admin_user' }).rows[0]).toMatchObject({
      miniBound: false,
      miniRebindAvailableAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    })
    const result = service.clearAdminMiniBindingCooldown(admin, registered.user.id)
    expect(result.cleared).toBe(true)
    expect(result.user).toMatchObject({ miniBound: false, miniRebindAvailableAt: null })
    expect(service.createMiniBindingCode(registered.user).code).toMatch(/^[A-Z2-9]{8}$/)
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
