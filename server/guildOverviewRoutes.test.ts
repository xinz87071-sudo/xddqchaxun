import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import type { createGuildOverviewService, GuildOverviewSnapshot, GuildOverviewListItem, GuildOverviewState } from './guildOverview.ts'
import { canUseGuildOverview, createGuildOverviewRouteHandler, projectGuildOverviewSnapshot, type GuildOverviewTarget } from './guildOverviewRoutes.ts'
import type { OverviewRecord, OverviewRecordSummary } from '../shared/guildOverviewRecords.ts'

const own = { role: 'member' as const, region_id: 407, union_id: '3111542378' }
const target: GuildOverviewTarget = { regionId: 408, unionId: own.union_id, guildName: '测试盟', unionServerId: 311154, accessRegionIds: [408, 407] }
const base = `/local-data/cross/407/union/${own.union_id}/overview`
const recordId = '00000000-0000-4000-8000-000000000001'
const calendarRecord: OverviewRecord<GuildOverviewSnapshot> = {
  id: recordId, activity: 'weiyang', label: '手动第1期', startDate: '2026-10-15', endDate: '2026-10-17',
  seasonName: null, seasonStartDate: null, seasonEndDate: null, legacy: false,
  createdAt: '2026-10-15T00:00:00Z', updatedAt: '2026-10-16T00:00:00Z', queriedAt: null, snapshot: null,
}

function fixture() {
  const state: GuildOverviewState = { enabled: true, account: { configured: false }, activities: [], snapshots: { wanmeng: null, weiyang: null }, job: null }
  const service = {
    getState: vi.fn(async () => state),
    isEnabled: vi.fn(async () => state.enabled),
    listGuilds: vi.fn(async (): Promise<GuildOverviewListItem[]> => []),
    setEnabled: vi.fn(async () => state),
    configureAccount: vi.fn(async () => state),
    deleteAccount: vi.fn(async () => state),
    startQuery: vi.fn(async () => ({ id: '00000000-0000-4000-8000-000000000000', status: 'running' })),
    getJob: vi.fn(async () => null),
    listRecords: vi.fn(async (): Promise<OverviewRecordSummary[]> => [calendarRecord]),
    getRecord: vi.fn(async (): Promise<OverviewRecord<GuildOverviewSnapshot> | null> => structuredClone(calendarRecord)),
    saveRecord: vi.fn(async () => calendarRecord),
    attachLatestToRecord: vi.fn(async () => calendarRecord),
  }
  const readJson = vi.fn(async (): Promise<Record<string, unknown>> => ({}))
  const sendJson = vi.fn()
  const sendXlsx = vi.fn()
  const resolveTarget = vi.fn(async () => target)
  const collectionBusy = vi.fn(async () => false)
  const audit = vi.fn()
  const handler = createGuildOverviewRouteHandler({ service: service as unknown as ReturnType<typeof createGuildOverviewService>,
    readJson, sendJson, sendXlsx, resolveTarget, collectionBusy, audit })
  const request = async (pathname = base, method = 'GET', user: typeof own | { role: 'admin' | 'user'; region_id: number; union_id: string } | null = own) => {
    const jsonBefore = sendJson.mock.calls.length
    const filesBefore = sendXlsx.mock.calls.length
    const handled = await handler({ pathname, req: { method } as IncomingMessage, res: {} as ServerResponse, user })
    const args = sendJson.mock.calls.length > jsonBefore ? sendJson.mock.calls.at(-1) : undefined
    const file = sendXlsx.mock.calls.length > filesBefore ? sendXlsx.mock.calls.at(-1) : undefined
    return { handled, status: file ? 200 : args?.[1], body: file?.[1] ?? args?.[2], filename: file?.[2] }
  }
  return { request, service, readJson, sendJson, sendXlsx, resolveTarget, collectionBusy, audit, state }
}

describe('guild overview route grants', () => {
  it('hides retired protocol implementation notes in cached public snapshots without changing business data', () => {
    const snapshot: GuildOverviewSnapshot = {
      activity: 'wanmeng', regionId: target.regionId, unionId: own.union_id,
      queriedAt: '2026-10-18T00:00:00Z', roundId: null, roundLabel: '',
      warnings: [
        '万盟争锋数据来自本次只读响应；f6字段语义未知且未展示。',
        '逐成员逐任务完成状态无可验证只读字段，未构造该数据。',
        '本轮仍有成员未参与。',
      ],
      tables: [{ id: 'scores', title: '积分', columns: ['成员', '积分'], rows: [['本盟成员', 42]] }],
    }
    const original = structuredClone(snapshot)
    const projected = projectGuildOverviewSnapshot(snapshot)
    expect(projected.warnings).toEqual(['本轮仍有成员未参与。'])
    expect(projected.tables).toEqual(snapshot.tables)
    expect(snapshot).toEqual(original)
  })
  it('lists, creates and edits manual calendars on the canonical guild without requiring an account or game server', async () => {
    const f = fixture()
    f.resolveTarget.mockResolvedValue({ ...target, unionServerId: null })
    expect((await f.request(`${base}/records`)).body.records[0].label).toBe('手动第1期')
    expect(f.service.listRecords).toHaveBeenCalledWith(target.regionId, target.unionId)
    const input = { activity: 'weiyang', label: '手动第1期', startDate: '2026-10-15', endDate: '2026-10-17',
      seasonName: null, seasonStartDate: null, seasonEndDate: null }
    f.readJson.mockResolvedValue({ ...input, regionId: 999, unionId: '999999', snapshot: { password: 'secret' } })
    expect((await f.request(`${base}/records`, 'POST')).status).toBe(201)
    expect(f.service.saveRecord).toHaveBeenLastCalledWith(target.regionId, target.unionId, input)
    expect((await f.request(`${base}/records/${recordId}`, 'PUT')).status).toBe(200)
    expect(f.service.saveRecord).toHaveBeenLastCalledWith(target.regionId, target.unionId, input, recordId)
    expect(f.service.startQuery).not.toHaveBeenCalled()
    expect(JSON.stringify(f.audit.mock.calls)).not.toContain('secret')
  })

  it('projects selected history and exports that record rather than another latest snapshot', async () => {
    const f = fixture()
    const record = structuredClone(calendarRecord)
    record.snapshot = { activity: 'weiyang', regionId: target.regionId, unionId: target.unionId,
      queriedAt: '2026-10-16T00:00:00Z', roundId: record.id, roundLabel: record.label, warnings: [],
      tables: [{ id: 'old', title: '历史发放', columns: ['成员', '玩家ID', '仙阶灵羽石'], rows: [['历史角色', 'private-player-id', 7]] }] }
    record.queriedAt = record.snapshot.queriedAt
    f.service.getRecord.mockResolvedValue(record)
    const detail = await f.request(`${base}/records/${recordId}`)
    expect(detail.status).toBe(200)
    expect(detail.body.record.snapshot.tables[0].rows).toEqual([['历史角色', 7]])
    expect(JSON.stringify(detail.body)).not.toContain('private-player-id')
    expect((await f.request(`${base}/records/${recordId}/export`)).status).toBe(200)
    expect((await f.request(`${base}/records/${recordId}/export/tables/old`)).status).toBe(200)
    expect((await f.request(`${base}/records/${recordId}/export/tables/missing`)).status).toBe(404)
    expect(f.service.getState).not.toHaveBeenCalled()
    expect(f.service.startQuery).not.toHaveBeenCalled()
    expect(record.snapshot.tables[0].columns).toContain('玩家ID')
  })

  it('authorizes every history endpoint and blocks disabled, foreign and malformed targets', async () => {
    const f = fixture()
    for (const [suffix, method] of [['/records', 'GET'], ['/records', 'POST'], [`/records/${recordId}`, 'GET'],
      [`/records/${recordId}`, 'PUT'], [`/records/${recordId}/import-latest`, 'POST'], [`/records/${recordId}/export`, 'GET']]) {
      expect((await f.request(base + suffix, method, null)).status).toBe(401)
      expect((await f.request(base.replace(own.union_id, '999999') + suffix, method)).status).toBe(403)
    }
    expect(f.service.listRecords).not.toHaveBeenCalled()
    expect(f.service.getRecord).not.toHaveBeenCalled()
    f.state.enabled = false
    expect((await f.request(`${base}/records`)).status).toBe(403)
    f.state.enabled = true
    expect((await f.request(`${base}/records/bad-id`)).status).toBe(400)
    f.service.getRecord.mockResolvedValue(null)
    expect((await f.request(`${base}/records/${recordId}`)).status).toBe(404)
  })

  it('copies only existing results on import and forwards a selected record to a live query', async () => {
    const f = fixture()
    expect((await f.request(`${base}/records/${recordId}/import-latest`, 'POST')).status).toBe(200)
    expect(f.service.attachLatestToRecord).toHaveBeenCalledWith(target.regionId, target.unionId, recordId)
    expect(f.service.startQuery).not.toHaveBeenCalled()
    expect((await f.request(`${base}/records/${recordId}/export`)).status).toBe(409)
    f.readJson.mockResolvedValue({ activity: 'weiyang', recordId })
    expect((await f.request(`${base}/queries`, 'POST')).status).toBe(202)
    expect(f.service.startQuery).toHaveBeenCalledWith(target.regionId, target.unionId, 'weiyang', target.unionServerId, recordId)
    f.readJson.mockResolvedValue({ activity: 'weiyang', recordId: { unexpected: true } })
    expect((await f.request(`${base}/queries`, 'POST')).status).toBe(400)
  })
  it('removes identifier columns while preserving rows, task IDs, warnings and the private snapshot', () => {
    const snapshot: GuildOverviewSnapshot = {
      activity: 'wanmeng', regionId: 408, unionId: own.union_id, queriedAt: '2026-10-16T00:00:00Z', roundId: null, roundLabel: '',
      warnings: [
        '离线夹具警告应保留',
        '存在昵称重复；相关玩家ID及跨表对照已留空，未按昵称强行合并。',
        '领取率与缺口只按本盟共享池总发放成长值作基准；未验证个人额度或实际可领上限。',
      ],
      tables: [{ id: 'players', title: '本盟', columns: ['排名', '成员', '玩家 ID', '任务ID', '昵称', 'playerId', '成员标识'], rows: [
        [1, '同名角色', '90071992547409931234', '4', '同名', '90071992547409931234', 'member_old_cache'],
        [2, '同名角色', null, '5', '同名', null, null],
        [3, '其他角色', '90071992547409931235', '6', '其他', '90071992547409931235', 'member_old_cache_2'],
      ] }],
    }
    const original = structuredClone(snapshot)
    const projected = projectGuildOverviewSnapshot(snapshot)
    expect(projected.tables[0].columns).toEqual(['排名', '成员', '任务ID', '昵称'])
    expect(projected.tables[0].rows).toEqual([
      [1, '同名角色', '4', '同名'],
      [2, '同名角色', '5', '同名'],
      [3, '其他角色', '6', '其他'],
    ])
    expect(projected.tables[0].rows).toHaveLength(3)
    expect(projected.warnings).toEqual([
      '离线夹具警告应保留',
      '存在昵称重复；相关玩家ID及跨表对照已留空，未按昵称强行合并。',
      '领取率与缺口只按本盟共享池总发放成长值作基准；未验证个人额度或实际可领上限。',
    ])
    expect(snapshot).toEqual(original)
  })

  it('removes cached comparison tables and derived weiyang metrics with both parenthesis styles', () => {
    const snapshot: GuildOverviewSnapshot = {
      activity: 'weiyang', regionId: 408, unionId: own.union_id, queriedAt: '2026-10-16T00:00:00Z', roundId: null, roundLabel: '',
      warnings: [
        '离线夹具警告应保留',
        '领取率与缺口只按本盟共享池总发放成长值作基准；未验证个人额度或实际可领上限。',
        '其他有效警告',
      ],
      tables: [
        { id: 'weiyang_send_receive_comparison', title: '旧缓存中的对照表', columns: ['成员'], rows: [['不展示']] },
        { id: '2', title: '发放领取对照', columns: ['成员'], rows: [['旧版数字 ID 对照表']] },
        { id: '0', title: '发放记录', columns: [
          '排名', '成员', '仙阶灵羽石', '玄阶灵羽石', '尘阶灵羽石', '合计件数', '折算成长值', '占比', '领取率',
          '缺口（共享池基准）', '缺口(共享池基准)', 'playerId', '成员标识',
        ], rows: [
          [1, '测试角色', 31, 21, 11, 6, 60, '75%', '50%', 5, 5, '90071992547409931234', 'member_old_cache'],
          [2, '测试角色', 32, 22, 12, 7, 70, '80%', '60%', 4, 4, '90071992547409931235', 'member_old_cache_2'],
        ] },
      ],
    }
    const original = structuredClone(snapshot)
    const projected = projectGuildOverviewSnapshot(snapshot)
    expect(projected.tables).toHaveLength(1)
    expect(projected.tables[0]).toMatchObject({ id: '0', title: '发放记录' })
    expect(projected.tables[0].columns).toEqual(['排名', '成员', '仙阶灵羽石', '玄阶灵羽石', '尘阶灵羽石'])
    expect(projected.tables[0].rows).toEqual([
      [1, '测试角色', 31, 21, 11],
      [2, '测试角色', 32, 22, 12],
    ])
    expect(projected.warnings).toEqual(['离线夹具警告应保留', '其他有效警告'])
    expect(snapshot).toEqual(original)
  })
  it('uses member guild identity with canonical-region aliases, not merely login', () => {
    expect(canUseGuildOverview(own, target)).toBe(true)
    expect(canUseGuildOverview({ ...own, region_id: 999 }, target)).toBe(false)
    expect(canUseGuildOverview({ ...own, union_id: '999' }, target)).toBe(false)
    expect(canUseGuildOverview({ ...own, role: 'user' }, target)).toBe(false)
    expect(canUseGuildOverview({ ...own, role: 'admin', region_id: 999 }, target)).toBe(true)
    expect(canUseGuildOverview(null, target)).toBe(false)
  })

  it('rejects anonymous and other guilds before reading data or request credentials', async () => {
    const f = fixture()
    expect((await f.request(base, 'PUT', null)).status).toBe(401)
    expect((await f.request(base.replace(own.union_id, '123456'), 'PUT')).status).toBe(403)
    expect(f.resolveTarget).not.toHaveBeenCalled()
    expect(f.readJson).not.toHaveBeenCalled()
    expect(f.service.getState).not.toHaveBeenCalled()
  })

  it('configures the canonical guild account from credentials only and trusts the resolved guild server', async () => {
    const f = fixture()
    const loaded = await f.request()
    expect(loaded.status).toBe(200)
    expect(loaded.body.target).toEqual({ regionId: target.regionId, unionId: target.unionId, guildName: target.guildName })
    expect(f.service.getState).toHaveBeenCalledWith(target.regionId, target.unionId)
    f.readJson.mockResolvedValue({ username: 'test-account', password: 'test-secret', serverId: 999999, label: 'test-account', regionId: 999, unionId: '999999' })
    const configured = await f.request(`${base}/account`, 'PUT')
    expect(configured.status).toBe(200)
    expect(f.service.configureAccount).toHaveBeenCalledWith(target.regionId, target.unionId,
      { username: 'test-account', password: 'test-secret' })
    expect(configured.body.target).toEqual({ regionId: target.regionId, unionId: target.unionId, guildName: target.guildName })
    expect(JSON.stringify(f.audit.mock.calls)).not.toContain('test-secret')
  })

  it('does not require the guild home server when configuring a cross-server account', async () => {
    const f = fixture()
    f.readJson.mockResolvedValue({ username: 'test-account', password: 'test-secret' })
    f.resolveTarget.mockResolvedValue({ ...target, unionServerId: null })
    const response = await f.request(`${base}/account`, 'PUT')
    expect(response.status).toBe(200)
    expect(f.service.configureAccount).toHaveBeenCalledWith(target.regionId, target.unionId,
      { username: 'test-account', password: 'test-secret' })
  })

  it('blocks disabled state, account writes, query and job polling', async () => {
    const f = fixture()
    f.state.enabled = false
    for (const [suffix, method] of [['', 'GET'], ['/account', 'PUT'], ['/queries', 'POST'], ['/jobs/00000000-0000-4000-8000-000000000000', 'GET'], ['/exports/wanmeng', 'GET']]) {
      expect((await f.request(base + suffix, method)).status).toBe(403)
    }
    expect(f.readJson).not.toHaveBeenCalled()
    expect(f.service.startQuery).not.toHaveBeenCalled()
    expect(f.service.getJob).not.toHaveBeenCalled()
  })

  it('requires administrator for listing and granting, ignoring supplied guildName', async () => {
    const f = fixture()
    const admin = { ...own, role: 'admin' as const }
    const route = `/local-admin/guild-overviews/407/${own.union_id}`
    expect((await f.request('/local-admin/guild-overviews')).status).toBe(403)
    expect((await f.request(route, 'PUT')).status).toBe(403)
    f.readJson.mockResolvedValue({ enabled: true, guildName: 'untrusted name' })
    expect((await f.request(route, 'PUT', admin)).status).toBe(200)
    expect(f.service.setEnabled).toHaveBeenCalledWith(target.regionId, target.unionId, true, target.guildName)
    expect(f.sendJson.mock.calls.at(-1)?.[2]).toMatchObject({ target: { guildName: target.guildName } })
    expect((await f.request('/local-admin/guild-overviews', 'GET', admin)).status).toBe(200)
  })

  it('lets administrators revoke a stored guild without consulting a missing live projection', async () => {
    const f = fixture()
    f.service.listGuilds.mockResolvedValue([{ regionId: 407, unionId: own.union_id, guildName: '已配置盟', enabled: true, accountConfigured: true, updatedAt: '' }])
    f.resolveTarget.mockRejectedValue(new Error('projection unavailable'))
    f.readJson.mockResolvedValue({ enabled: false })
    const result = await f.request(`/local-admin/guild-overviews/407/${own.union_id}`, 'PUT', { ...own, role: 'admin' })
    expect(result.status).toBe(200)
    expect(f.resolveTarget).not.toHaveBeenCalled()
    expect(f.service.setEnabled).toHaveBeenCalledWith(407, own.union_id, false, '已配置盟')
    f.readJson.mockResolvedValue({ enabled: true })
    expect((await f.request(`/local-admin/guild-overviews/407/${own.union_id}`, 'PUT', { ...own, role: 'admin' })).status).toBe(503)
  })

  it('rejects invalid targets and methods without starting a process', async () => {
    const f = fixture()
    expect((await f.request(base.replace('/407/', '/0/'))).status).toBe(400)
    expect((await f.request(base.replace(own.union_id, '..'))).status).toBe(400)
    expect((await f.request(base, 'POST')).status).toBe(405)
    f.readJson.mockResolvedValue({ activity: 'unknown' })
    expect((await f.request(`${base}/queries`, 'POST')).status).toBe(400)
    expect(f.service.startQuery).not.toHaveBeenCalled()
  })

  it('does not start when any legacy collection is busy and never exposes raw failures', async () => {
    const f = fixture()
    f.readJson.mockResolvedValue({ activity: 'wanmeng' })
    f.collectionBusy.mockResolvedValue(true)
    expect((await f.request(`${base}/queries`, 'POST')).status).toBe(409)
    expect(f.service.startQuery).not.toHaveBeenCalled()
    f.service.getState.mockRejectedValue(new Error('password=do-not-expose C:\\private\\file.json'))
    const response = await f.request()
    expect(response.status).toBe(503)
    expect(JSON.stringify(response.body)).not.toContain('do-not-expose')
    expect(JSON.stringify(response.body)).not.toContain('private')
  })

  it('authorizes unlink without resolving a broken shared account pool', async () => {
    const f = fixture()
    f.service.getState.mockRejectedValue(new Error('shared pool unavailable'))
    expect((await f.request()).status).toBe(503)
    const unlinked = await f.request(`${base}/account`, 'DELETE')
    expect(unlinked.status).toBe(200)
    expect(f.service.deleteAccount).toHaveBeenCalledWith(target.regionId, target.unionId)
    expect(f.service.getState).toHaveBeenCalledTimes(1)
  })

  it('exports only a saved success snapshot, supports one table and never starts a new query', async () => {
    const f = fixture()
    expect((await f.request(`${base}/exports/weiyang`)).status).toBe(409)
    f.state.snapshots.weiyang = {
      activity: 'weiyang', regionId: target.regionId, unionId: own.union_id, queriedAt: '2026-10-16T01:00:00Z', roundId: null, roundLabel: '', warnings: [],
      tables: [{ id: 'issued', title: '发放记录', columns: ['玩家ID', '仙阶灵羽石'], rows: [['90071992547409931234', 3]] }],
    }
    const all = await f.request(`${base}/exports/weiyang`)
    expect(all.status).toBe(200)
    expect(Buffer.isBuffer(all.body)).toBe(true)
    expect(all.filename).toMatch(/\.xlsx$/)
    expect((await f.request(`${base}/exports/weiyang/tables/issued`)).status).toBe(200)
    expect((await f.request(`${base}/exports/weiyang/tables/missing`)).status).toBe(404)
    expect((await f.request(`${base}/exports/weiyang/tables/%ZZ`)).status).toBe(400)
    expect((await f.request(`${base}/exports/weiyang`, 'POST')).status).toBe(405)
    expect(f.service.startQuery).not.toHaveBeenCalled()
    expect(f.audit).toHaveBeenCalledWith(expect.anything(), 'guild_overview_export_downloaded', expect.objectContaining({ activity: 'weiyang' }))
  })

  it('rejects anonymous, other-guild and expired users before exporting or resolving any account data', async () => {
    const f = fixture()
    expect((await f.request(`${base}/exports/wanmeng`, 'GET', null)).status).toBe(401)
    expect((await f.request(`${base.replace(own.union_id, '123456')}/exports/wanmeng`)).status).toBe(403)
    expect((await f.request(`${base}/exports/wanmeng`, 'GET', { ...own, role: 'user' })).status).toBe(403)
    expect(f.resolveTarget).not.toHaveBeenCalled()
    expect(f.sendXlsx).not.toHaveBeenCalled()
  })
})
