import type { IncomingMessage, ServerResponse } from 'node:http'
import { GuildOverviewError, type createGuildOverviewService, type GuildOverviewSnapshot, type GuildOverviewState } from './guildOverview.ts'
import { RequestSecurityError } from './security.ts'
import { isOwnGuild, type GuildAccessUser } from './guildAccess.ts'
import { buildGuildOverviewExport, GuildOverviewExportError } from './guildOverviewExport.ts'
import type { OverviewRecord } from '../shared/guildOverviewRecords.ts'

export interface GuildOverviewTarget {
  regionId: number
  unionId: string
  guildName: string
  unionServerId: number | null
  accessRegionIds: number[]
}

interface GuildOverviewRouteOptions {
  service: ReturnType<typeof createGuildOverviewService>
  resolveTarget: (regionId: number, unionId: string) => Promise<GuildOverviewTarget | null>
  readJson: (req: IncomingMessage) => Promise<Record<string, unknown>>
  sendJson: (res: ServerResponse, status: number, value: unknown) => void
  sendXlsx: (res: ServerResponse, body: Buffer, filename: string) => void
  collectionBusy: () => Promise<boolean>
  audit: (req: IncomingMessage, event: string, details: Record<string, unknown>) => void
}

const PRIVATE_IDENTIFIER_HEADERS = new Set(['玩家id', 'playerid', '成员标识'])
const WEIYANG_DERIVED_HEADERS = new Set([
  '合计件数',
  '折算成长值',
  '占比',
  '领取率',
  '缺口(共享池基准)',
])
const OUTDATED_SHARED_POOL_WARNING = '领取率与缺口只按本盟共享池总发放成长值作基准；未验证个人额度或实际可领上限。'
const OUTDATED_DUPLICATE_ID_WARNING = '存在昵称重复；相关玩家ID及跨表对照已留空，未按昵称强行合并。'
const PUBLIC_DUPLICATE_NAME_WARNING = '存在昵称重复；记录按原始条目保留，未按昵称强行合并。'
const INTERNAL_PROTOCOL_WARNINGS = new Set([
  '万盟争锋数据来自本次只读响应；f6字段语义未知且未展示。',
  '逐成员逐任务完成状态无可验证只读字段，未构造该数据。',
])

function normalizedHeader(column: string): string {
  return column.replace(/\s/g, '').toLowerCase().replace(/[（）]/g, character => character === '（' ? '(' : ')')
}

/** Private snapshots may retain raw IDs and old cached member labels; neither is needed in public tables. */
export function projectGuildOverviewSnapshot(snapshot: GuildOverviewSnapshot): GuildOverviewSnapshot {
  // Retired implementation notes may still exist in old latest files and archived records.
  // Keep private artifacts unchanged, while applying the same cleanup to UI and XLSX.
  const warnings = snapshot.warnings.filter(warning => !INTERNAL_PROTOCOL_WARNINGS.has(warning.trim()))
  return {
    ...snapshot,
    warnings: snapshot.activity === 'weiyang'
      ? warnings
        .filter(warning => warning.trim() !== OUTDATED_SHARED_POOL_WARNING)
        .map(warning => warning === OUTDATED_DUPLICATE_ID_WARNING ? PUBLIC_DUPLICATE_NAME_WARNING : warning)
      : warnings,
    tables: snapshot.tables
      .filter(table => snapshot.activity !== 'weiyang'
        || (table.id.toLowerCase() !== 'weiyang_send_receive_comparison' && table.title !== '发放领取对照'))
      .map(table => {
        const privateColumns = new Set(table.columns.flatMap((column, index) => {
          const header = normalizedHeader(column)
          return PRIVATE_IDENTIFIER_HEADERS.has(header)
            || (snapshot.activity === 'weiyang' && WEIYANG_DERIVED_HEADERS.has(header))
            ? [index] : []
        }))
        if (!privateColumns.size) return table
        return {
          ...table,
          columns: table.columns.filter((_, index) => !privateColumns.has(index)),
          rows: table.rows.map(row => row.filter((_, index) => !privateColumns.has(index))),
        }
      }),
  }
}

export function canUseGuildOverview(user: GuildAccessUser | null | undefined, target: Pick<GuildOverviewTarget, 'accessRegionIds' | 'unionId'>) {
  return Boolean(user && (user.role === 'admin' || (user.role === 'member'
    && target.accessRegionIds.some(regionId => isOwnGuild(user, regionId, target.unionId)))))
}

/** Browser-cookie-only adapter; every read, poll and mutation rechecks the current guild grant. */
export function createGuildOverviewRouteHandler(options: GuildOverviewRouteOptions) {
  return async (request: {
    req: IncomingMessage
    res: ServerResponse
    pathname: string
    user: GuildAccessUser | null
  }): Promise<boolean> => {
    const { req, res, pathname, user } = request
    const adminList = pathname === '/local-admin/guild-overviews'
    const adminMatch = pathname.match(/^\/local-admin\/guild-overviews\/(\d+)\/([^/]+)$/)
    const guildMatch = pathname.match(/^\/local-data\/cross\/(\d+)\/union\/([^/]+)\/overview(?:\/(account|queries|jobs\/([0-9a-f-]{36})|exports\/(wanmeng|weiyang)(?:\/tables\/([^/]+))?|records(?:\/([^/]+)(?:\/(import-latest|export)(?:\/tables\/([^/]+))?)?)?))?$/i)
    if (!adminList && !adminMatch && !guildMatch) return false
    const send = (status: number, value: unknown) => options.sendJson(res, status, value)
    const fail = (status: number, error: string, message: string) => send(status, { ok: false, error, message })
    try {
      if (!user) {
        fail(401, 'authentication_required', '请登录后访问妖盟概览')
        return true
      }
      const snapshotView = (snapshot: GuildOverviewSnapshot) => projectGuildOverviewSnapshot(snapshot)
      const recordView = (record: OverviewRecord<GuildOverviewSnapshot>) => ({
        ...record, snapshot: record.snapshot ? snapshotView(record.snapshot) : null,
      })
      const stateView = (state: GuildOverviewState): GuildOverviewState => ({
        ...state,
        snapshots: {
          wanmeng: state.snapshots.wanmeng ? snapshotView(state.snapshots.wanmeng) : null,
          weiyang: state.snapshots.weiyang ? snapshotView(state.snapshots.weiyang) : null,
        },
      })
      if ((adminList || adminMatch) && user.role !== 'admin') {
        fail(403, 'admin_required', '只有管理员可以开通妖盟概览')
        return true
      }
      if (adminList) {
        if (req.method !== 'GET') fail(405, 'method_not_allowed', '该接口仅支持 GET')
        else send(200, { ok: true, guilds: await options.service.listGuilds() })
        return true
      }
      const match = adminMatch || guildMatch!
      const requestedRegion = Number(match[1])
      const unionId = match[2]
      if (!Number.isSafeInteger(requestedRegion) || requestedRegion <= 0 || !/^\d{1,24}$/.test(unionId)) {
        fail(400, 'invalid_guild_target', '妖盟目标参数无效')
        return true
      }
      // Reject obvious non-owner requests before looking up any other guild's data.
      if (user.role !== 'admin' && (user.role !== 'member' || user.union_id !== unionId)) {
        fail(403, 'own_guild_required', '仅该妖盟已绑定会员及管理员可访问概览')
        return true
      }
      let adminInput: Record<string, unknown> | undefined
      if (adminMatch) {
        if (req.method !== 'PUT') {
          fail(405, 'method_not_allowed', '该接口仅支持 PUT')
          return true
        }
        adminInput = await options.readJson(req)
        if (typeof adminInput.enabled !== 'boolean') {
          fail(400, 'invalid_enabled', '请指定是否开通妖盟概览')
          return true
        }
        // Revocation must remain possible when a previously configured guild
        // disappears from (or cannot currently build) the live data projection.
        if (!adminInput.enabled) {
          const stored = (await options.service.listGuilds()).find(row => row.regionId === requestedRegion && row.unionId === unionId)
          if (stored) {
            const state = await options.service.setEnabled(requestedRegion, unionId, false, stored.guildName || `妖盟 #${unionId}`)
            options.audit(req, 'admin_guild_overview_access_changed', { regionId: requestedRegion, unionId, enabled: false })
            send(200, { ok: true, ...stateView(state), target: { regionId: requestedRegion, unionId, guildName: stored.guildName } })
            return true
          }
        }
      }
      const target = await options.resolveTarget(requestedRegion, unionId)
      if (!target) {
        fail(404, 'guild_not_found', '未找到妖盟，请从妖盟详情进入')
        return true
      }
      if (!canUseGuildOverview(user, target)) {
        fail(403, 'own_guild_required', '仅该妖盟已绑定会员及管理员可访问概览')
        return true
      }
      const { regionId, guildName } = target
      if (adminMatch) {
        const enabled = adminInput!.enabled === true
        const state = await options.service.setEnabled(regionId, unionId, enabled, guildName)
        options.audit(req, 'admin_guild_overview_access_changed', { regionId, unionId, enabled })
        send(200, { ok: true, ...stateView(state), target: { regionId, unionId, guildName } })
        return true
      }
      // Authorization/revocation must not depend on resolving credentials.
      // In particular, a broken shared pool must not block a local unlink.
      if (!(await options.service.isEnabled(regionId, unionId))) {
        fail(403, 'guild_overview_disabled', '管理员尚未为该妖盟开通概览')
        return true
      }
      const action = guildMatch![3] || ''
      if (action === 'records' || action.startsWith('records/')) {
        const id = guildMatch![7]
        const subAction = guildMatch![8]
        if (id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
          fail(400, 'overview_record_invalid', '活动档案标识无效')
          return true
        }
        if (!id && req.method === 'GET') {
          send(200, { ok: true, records: await options.service.listRecords(regionId, unionId) })
        } else if ((!id && req.method === 'POST') || (id && !subAction && req.method === 'PUT')) {
          const input = await options.readJson(req)
          // Only manual calendar metadata is accepted. Never accept a browser-supplied snapshot or guild identity.
          const metadata = { activity: input.activity, label: input.label, startDate: input.startDate, endDate: input.endDate,
            seasonName: input.seasonName, seasonStartDate: input.seasonStartDate, seasonEndDate: input.seasonEndDate }
          const record = id
            ? await options.service.saveRecord(regionId, unionId, metadata, id)
            : await options.service.saveRecord(regionId, unionId, metadata)
          options.audit(req, 'guild_overview_record_saved', { regionId, unionId, recordId: record.id, activity: record.activity })
          send(id ? 200 : 201, { ok: true, record })
        } else if (id && subAction === 'import-latest' && !guildMatch![9] && req.method === 'POST') {
          const record = await options.service.attachLatestToRecord(regionId, unionId, id)
          options.audit(req, 'guild_overview_record_snapshot_attached', { regionId, unionId, recordId: id, activity: record.activity })
          send(200, { ok: true, record: recordView(record) })
        } else if (id && (!subAction || subAction === 'export') && req.method === 'GET') {
          const record = await options.service.getRecord(regionId, unionId, id)
          if (!record) {
            fail(404, 'overview_record_not_found', '未找到该妖盟的活动档案')
            return true
          }
          if (!subAction) send(200, { ok: true, record: recordView(record) })
          else if (!record.snapshot) fail(409, 'overview_snapshot_required', '该档案尚未采集数据，暂无可导出表格')
          else {
            let tableId: string | undefined
            if (guildMatch![9]) {
              try { tableId = decodeURIComponent(guildMatch![9]) } catch {
                fail(400, 'invalid_export_request', '导出表格参数无效')
                return true
              }
            }
            const file = buildGuildOverviewExport(snapshotView(record.snapshot), guildName, tableId, record)
            options.audit(req, 'guild_overview_record_export_downloaded', { regionId, unionId, recordId: id, activity: record.activity,
              ...(tableId ? { tableId } : {}) })
            options.sendXlsx(res, file.body, file.filename)
          }
        } else fail(405, 'method_not_allowed', '该操作不支持此请求方法')
      } else if (!action && req.method === 'GET') {
        const state = await options.service.getState(regionId, unionId)
        send(200, { ok: true, ...stateView(state), target: { regionId, unionId, guildName } })
      } else if (action.startsWith('exports/') && req.method === 'GET') {
        const activity = guildMatch![5].toLowerCase() as 'wanmeng' | 'weiyang'
        let tableId: string | undefined
        if (guildMatch![6]) {
          try { tableId = decodeURIComponent(guildMatch![6]) } catch {
            fail(400, 'invalid_export_request', '导出表格参数无效')
            return true
          }
        }
        const state = await options.service.getState(regionId, unionId)
        const snapshot = state.snapshots[activity]
        if (!snapshot) {
          fail(409, 'overview_snapshot_required', '请先成功查询该活动，再导出表格')
          return true
        }
        // Apply exactly the same public table projection as the on-page data.
        const file = buildGuildOverviewExport(snapshotView(snapshot), guildName, tableId)
        options.audit(req, 'guild_overview_export_downloaded', { regionId, unionId, activity, ...(tableId ? { tableId } : {}) })
        options.sendXlsx(res, file.body, file.filename)
      } else if (action === 'account' && req.method === 'PUT') {
        const input = await options.readJson(req)
        const result = await options.service.configureAccount(regionId, target.unionId, {
          username: input.username,
          password: input.password,
        })
        options.audit(req, 'guild_overview_account_configured', { regionId, unionId: target.unionId })
        send(200, { ok: true, ...stateView(result), target: { regionId, unionId: target.unionId, guildName } })
      } else if (action === 'account' && req.method === 'DELETE') {
        const result = await options.service.deleteAccount(regionId, unionId)
        options.audit(req, 'guild_overview_account_deleted', { regionId, unionId })
        send(200, { ok: true, ...stateView(result), target: { regionId, unionId, guildName } })
      } else if (action === 'queries' && req.method === 'POST') {
        const input = await options.readJson(req)
        if (input.activity !== 'wanmeng' && input.activity !== 'weiyang') {
          fail(400, 'invalid_activity', '请选择万盟争锋或未央仙境')
          return true
        }
        if (input.recordId !== undefined && (typeof input.recordId !== 'string'
          || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.recordId))) {
          fail(400, 'overview_record_invalid', '请先选择有效的活动档案')
          return true
        }
        if (!target.unionServerId || !Number.isSafeInteger(target.unionServerId) || target.unionServerId <= 0) {
          fail(409, 'guild_server_unknown', '妖盟原始服号缺失，请先更新该妖盟的数据')
          return true
        }
        if (await options.collectionBusy()) {
          fail(409, 'collection_busy', '其他采集任务正在执行，请稍后查询，避免账号顶号')
          return true
        }
        const job = input.recordId === undefined
          ? await options.service.startQuery(regionId, unionId, input.activity, target.unionServerId)
          : await options.service.startQuery(regionId, unionId, input.activity, target.unionServerId, input.recordId)
        options.audit(req, 'guild_overview_query_started', { regionId, unionId, activity: input.activity, jobId: job.id,
          ...(input.recordId ? { recordId: input.recordId } : {}) })
        send(202, { ok: true, job })
      } else if (action.startsWith('jobs/') && req.method === 'GET') {
        const result = await options.service.getJob(regionId, unionId, guildMatch![4])
        if (!result) fail(404, 'overview_job_not_found', '未找到该妖盟的查询任务')
        else send(200, { ok: true, ...result, ...(result.snapshot ? { snapshot: snapshotView(result.snapshot) } : {}) })
      } else {
        fail(405, 'method_not_allowed', '该操作不支持此请求方法')
      }
    } catch (error) {
      if (error instanceof GuildOverviewError || error instanceof RequestSecurityError || error instanceof GuildOverviewExportError) {
        fail(error.status, error.code, error.message)
      } else {
        fail(503, 'guild_overview_unavailable', '妖盟概览暂不可用，请稍后重试')
      }
    }
    return true
  }
}
