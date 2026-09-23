import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type {
  AdminDailyUpdateFailure,
  AdminDailyUpdateMetric,
  AdminDailyUpdateStatus,
} from '../src/localData/types.ts'

export interface AdminAllianceTarget {
  regionId: number
  unionId: string
  regionName?: string
  allianceName?: string
}

export interface AdminDailyUpdateEvidence {
  allianceResults?: unknown
  memberFailures?: unknown
  allianceJobMessage?: unknown
  memberJobMessage?: unknown
}

interface CountRow {
  total: number
  updated: number
  last_updated_at: string | null
}

interface AllianceDetailRow {
  region_id: number
  union_id: string
  last_updated_at: string | null
}

interface MemberDetailRow extends AllianceDetailRow {
  missing_count: number
  missing_record_count: number
  fight_power_missing_count: number
  realm_missing_count: number
  universe_missing_count: number
  spinal_missing_count: number
}

function emptyMetric(): AdminDailyUpdateMetric {
  return {
    updated: 0,
    total: 0,
    remaining: 0,
    percent: 0,
    lastUpdatedAt: null,
  }
}

function metric(row: CountRow | undefined): AdminDailyUpdateMetric {
  const total = Math.max(0, Number(row?.total || 0))
  const updated = Math.min(total, Math.max(0, Number(row?.updated || 0)))
  const roundedPercent = total ? Math.round((updated / total) * 1000) / 10 : 0
  return {
    updated,
    total,
    remaining: Math.max(0, total - updated),
    percent: updated < total ? Math.min(99.9, roundedPercent) : roundedPercent,
    lastUpdatedAt: row?.last_updated_at || null,
  }
}

function hasTable(db: DatabaseSync, table: string): boolean {
  return Boolean(db.prepare(
    "select 1 from sqlite_master where type = 'table' and name = ? limit 1",
  ).get(table))
}

function tableColumns(db: DatabaseSync, table: string): ReadonlySet<string> {
  if (!/^[a-z_]+$/i.test(table) || !hasTable(db, table)) return new Set()
  const rows = db.prepare(`pragma table_info(${table})`).all() as unknown as Array<{ name?: unknown }>
  return new Set(rows.map((row) => textValue(row.name)).filter(Boolean))
}

function memberStatusHasUniquePrimaryKey(db: DatabaseSync): boolean {
  if (!hasTable(db, 'member_union_status')) return false
  const rows = db.prepare('pragma table_info(member_union_status)').all() as unknown as Array<{ name?: unknown; pk?: unknown }>
  const primaryKey = rows
    .filter((row) => Number(row.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map((row) => textValue(row.name))
  return primaryKey.length === 3
    && primaryKey[0] === 'region_id'
    && primaryKey[1] === 'union_id'
    && primaryKey[2] === 'player_id'
}

function targetKey(regionId: number, unionId: string) {
  return `${regionId}:${unionId}`
}

function textValue(value: unknown) {
  return value == null ? '' : String(value).trim()
}

function numberValue(value: unknown) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function recordList(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    : []
}

function safeReasonDetail(value: unknown) {
  return textValue(value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\b(token|password|passwd|authorization|cookie)\s*[=:]\s*[^\s,;]+/gi, '$1=[已隐藏]')
    .slice(0, 240)
}

function withReasonDetail(prefix: string, detail: unknown) {
  const safeDetail = safeReasonDetail(detail)
  return safeDetail ? `${prefix}：${safeDetail}` : prefix
}

function targetFromEvidence(
  row: Record<string, unknown>,
  targetByKey: ReadonlyMap<string, AdminAllianceTarget>,
  targets: readonly AdminAllianceTarget[],
) {
  const unionId = textValue(row.union_id ?? row.unionId)
  if (!unionId) return null
  const regionId = numberValue(row.source_region_id ?? row.region_id ?? row.regionId)
  if (regionId != null) return targetByKey.get(targetKey(regionId, unionId)) || null
  const matches = targets.filter((target) => target.unionId === unionId)
  return matches.length === 1 ? matches[0] : null
}

function allianceEvidenceReasons(
  evidence: AdminDailyUpdateEvidence,
  targetByKey: ReadonlyMap<string, AdminAllianceTarget>,
  targets: readonly AdminAllianceTarget[],
) {
  const reasons = new Map<string, string>()
  for (const row of recordList(evidence.allianceResults)) {
    const target = targetFromEvidence(row, targetByKey, targets)
    if (!target) continue
    const status = textValue(row.status)
    const stale = row.stale === true
    const detail = row.refresh_error ?? row.error
    const reason = stale
      ? withReasonDetail('本次采集失败，暂时沿用上次成功数据', detail)
      : status === 'unavailable'
        ? withReasonDetail('妖盟当前不可用', detail)
        : status === 'failed'
          ? withReasonDetail('采集失败', detail)
          : ''
    if (reason) reasons.set(targetKey(target.regionId, target.unionId), reason)
  }
  return reasons
}

function memberEvidenceReasons(
  evidence: AdminDailyUpdateEvidence,
  targetByKey: ReadonlyMap<string, AdminAllianceTarget>,
  targets: readonly AdminAllianceTarget[],
) {
  const reasons = new Map<string, string>()
  for (const row of recordList(evidence.memberFailures)) {
    const target = targetFromEvidence(row, targetByKey, targets)
    if (!target) continue
    reasons.set(
      targetKey(target.regionId, target.unionId),
      withReasonDetail('成员清单采集失败', row.error),
    )
  }
  return reasons
}

function isRecordedOnDay(recordedAt: string | null, day: string) {
  return recordedAt?.slice(0, 10) === day
}

function targetFailure(
  target: AdminAllianceTarget,
  scope: AdminDailyUpdateFailure['scope'],
  missingCount: number,
  reason: string,
  lastUpdatedAt: string | null,
): AdminDailyUpdateFailure {
  return {
    scope,
    regionId: target.regionId,
    regionName: target.regionName?.trim() || `战区 #${target.regionId}`,
    unionId: target.unionId,
    allianceName: target.allianceName?.trim() || `妖盟 #${target.unionId}`,
    missingCount,
    reason,
    lastUpdatedAt,
  }
}

export function chinaCalendarDay(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const values = new Map(parts.map((part) => [part.type, part.value]))
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`
}

function nextMonthStart(month: string) {
  const [year, monthNumber] = month.split('-').map(Number)
  const nextYear = monthNumber === 12 ? year + 1 : year
  const nextNumber = monthNumber === 12 ? 1 : monthNumber + 1
  return `${nextYear}-${String(nextNumber).padStart(2, '0')}-01`
}

export function queryAdminDailyUpdateStatus(
  dbPath: string,
  targets: readonly AdminAllianceTarget[],
  day = chinaCalendarDay(),
  evidence: AdminDailyUpdateEvidence = {},
): AdminDailyUpdateStatus {
  const uniqueTargets = [...new Map(targets
    .filter((target) => Number.isInteger(target.regionId) && target.regionId > 0 && target.unionId.trim())
    .map((target) => [
      `${target.regionId}:${target.unionId.trim()}`,
      {
        ...target,
        regionId: target.regionId,
        unionId: target.unionId.trim(),
      },
    ])).values()]
  const empty: AdminDailyUpdateStatus = {
    day,
    generatedAt: new Date().toISOString(),
    alliances: emptyMetric(),
    members: emptyMetric(),
    ratings: emptyMetric(),
    failures: [],
  }
  if (!uniqueTargets.length || !fs.existsSync(dbPath)) return empty

  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const targetsJson = JSON.stringify(uniqueTargets)
    const targetByKey = new Map(uniqueTargets.map((target) => [targetKey(target.regionId, target.unionId), target]))
    const allianceReasons = allianceEvidenceReasons(evidence, targetByKey, uniqueTargets)
    const memberReasons = memberEvidenceReasons(evidence, targetByKey, uniqueTargets)
    let alliances = emptyMetric()
    let members = emptyMetric()
    let ratings = emptyMetric()
    let allianceDetails: AllianceDetailRow[] = []
    let memberDetails: MemberDetailRow[] = []

    if (hasTable(db, 'union_power_history')) {
      const row = db.prepare(`
        with targets(region_id, union_id) as (
          select cast(json_extract(value, '$.regionId') as integer),
                 cast(json_extract(value, '$.unionId') as text)
          from json_each(?)
        ), latest as (
          select history.region_id, history.union_id, max(history.recorded_at) as recorded_at
          from union_power_history as history
          inner join targets
            on targets.region_id = history.region_id and targets.union_id = history.union_id
          group by history.region_id, history.union_id
        )
        select count(*) as total,
               coalesce(sum(case when substr(latest.recorded_at, 1, 10) = ? then 1 else 0 end), 0) as updated,
               max(case when substr(latest.recorded_at, 1, 10) = ? then latest.recorded_at end) as last_updated_at
        from targets
        left join latest
          on latest.region_id = targets.region_id and latest.union_id = targets.union_id
      `).get(targetsJson, day, day) as CountRow | undefined
      alliances = metric(row)
      allianceDetails = db.prepare(`
        with targets(region_id, union_id) as (
          select cast(json_extract(value, '$.regionId') as integer),
                 cast(json_extract(value, '$.unionId') as text)
          from json_each(?)
        ), latest as (
          select history.region_id, history.union_id, max(history.recorded_at) as recorded_at
          from union_power_history as history
          inner join targets
            on targets.region_id = history.region_id and targets.union_id = history.union_id
          group by history.region_id, history.union_id
        )
        select targets.region_id, targets.union_id, latest.recorded_at as last_updated_at
        from targets
        left join latest
          on latest.region_id = targets.region_id and latest.union_id = targets.union_id
      `).all(targetsJson) as unknown as AllianceDetailRow[]
    } else {
      alliances = { ...emptyMetric(), total: uniqueTargets.length, remaining: uniqueTargets.length }
      allianceDetails = uniqueTargets.map((target) => ({
        region_id: target.regionId,
        union_id: target.unionId,
        last_updated_at: null,
      }))
    }

    const activeMemberSelect = memberStatusHasUniquePrimaryKey(db) ? 'select' : 'select distinct'
    if (hasTable(db, 'member_union_status') && hasTable(db, 'member_daily_history')) {
      const dailyColumns = tableColumns(db, 'member_daily_history')
      const dailyValue = (column: string) => dailyColumns.has(column) ? `daily.${column}` : 'null'
      const todayFields = `
        ${dailyValue('fight_power')} as fight_power,
        ${dailyValue('realm_id')} as realm_id,
        ${dailyValue('universe_level')} as universe_level,
        ${dailyValue('divine_spinal_level')} as divine_spinal_level
      `
      const completeToday = `
        today.player_id is not null
        and today.fight_power is not null
        and today.realm_id is not null
        and today.universe_level is not null
        and today.divine_spinal_level is not null
      `
      const row = db.prepare(`
        with targets(region_id, union_id) as (
          select cast(json_extract(value, '$.regionId') as integer),
                 cast(json_extract(value, '$.unionId') as text)
          from json_each(?)
        ), active_members as (
          ${activeMemberSelect} status.region_id, status.union_id, status.player_id
          from member_union_status as status
          inner join targets
            on targets.region_id = status.region_id and targets.union_id = status.union_id
          where status.departed_at is null
        ), today as (
          select daily.region_id, daily.union_id, daily.player_id, daily.recorded_at,
                 ${todayFields}
          from member_daily_history as daily
          inner join targets
            on targets.region_id = daily.region_id and targets.union_id = daily.union_id
          where daily.recorded_day = ?
        )
        select count(*) as total,
               coalesce(sum(case when ${completeToday} then 1 else 0 end), 0) as updated,
               max(today.recorded_at) as last_updated_at
        from active_members
        left join today
          on today.region_id = active_members.region_id
         and today.union_id = active_members.union_id
         and today.player_id = active_members.player_id
      `).get(targetsJson, day) as CountRow | undefined
      members = metric(row)
      memberDetails = db.prepare(`
        with targets(region_id, union_id) as (
          select cast(json_extract(value, '$.regionId') as integer),
                 cast(json_extract(value, '$.unionId') as text)
          from json_each(?)
        ), active_members as (
          ${activeMemberSelect} status.region_id, status.union_id, status.player_id
          from member_union_status as status
          inner join targets
            on targets.region_id = status.region_id and targets.union_id = status.union_id
          where status.departed_at is null
        ), today as (
          select daily.region_id, daily.union_id, daily.player_id, daily.recorded_at,
                 ${todayFields}
          from member_daily_history as daily
          inner join targets
            on targets.region_id = daily.region_id and targets.union_id = daily.union_id
          where daily.recorded_day = ?
        )
        select targets.region_id,
               targets.union_id,
               count(active_members.player_id)
                 - coalesce(sum(case when ${completeToday} then 1 else 0 end), 0) as missing_count,
               count(active_members.player_id) - count(today.player_id) as missing_record_count,
               coalesce(sum(case
                 when today.player_id is not null and today.fight_power is null then 1 else 0
               end), 0) as fight_power_missing_count,
               coalesce(sum(case
                 when today.player_id is not null and today.realm_id is null then 1 else 0
               end), 0) as realm_missing_count,
               coalesce(sum(case
                 when today.player_id is not null and today.universe_level is null then 1 else 0
               end), 0) as universe_missing_count,
               coalesce(sum(case
                 when today.player_id is not null and today.divine_spinal_level is null then 1 else 0
               end), 0) as spinal_missing_count,
               max(today.recorded_at) as last_updated_at
        from targets
        left join active_members
          on active_members.region_id = targets.region_id and active_members.union_id = targets.union_id
        left join today
          on today.region_id = active_members.region_id
         and today.union_id = active_members.union_id
         and today.player_id = active_members.player_id
        group by targets.region_id, targets.union_id
      `).all(targetsJson, day) as unknown as MemberDetailRow[]
    }

    if (hasTable(db, 'member_union_status')) {
      const hasDailyRatings = tableColumns(db, 'member_daily_history').has('rate')
      const hasRatingObservations = hasTable(db, 'member_rating_observations')
      const hasMonthlyRatings = hasTable(db, 'member_monthly_ratings')
      if (!hasMonthlyRatings && !hasDailyRatings && !hasRatingObservations) {
        const legacyRow = db.prepare(`
          with targets(region_id, union_id) as (
            select cast(json_extract(value, '$.regionId') as integer),
                   cast(json_extract(value, '$.unionId') as text)
            from json_each(?)
          ), active_members as (
            ${activeMemberSelect} status.region_id, status.union_id, status.player_id, status.rate, status.last_seen_at
            from member_union_status as status
            inner join targets on targets.region_id = status.region_id and targets.union_id = status.union_id
            where status.departed_at is null
          )
          select count(*) as total,
                 coalesce(sum(case when active_members.rate is not null and trim(cast(active_members.rate as text)) <> '' then 1 else 0 end), 0) as updated,
                 max(active_members.last_seen_at) as last_updated_at
          from active_members
          where substr(active_members.last_seen_at, 1, 10) = ?
        `).get(targetsJson, day) as CountRow | undefined
        ratings = metric(legacyRow)
      }
      if (!hasMonthlyRatings && !hasDailyRatings && !hasRatingObservations) {
        // Legacy databases have no monthly rating source; retain the old daily metric.
      } else {
      const month = day.slice(0, 7)
      const monthStart = `${month}-01`
      const monthEnd = nextMonthStart(month)
      const monthlySnapshotJoin = hasMonthlyRatings ? `
          left join member_monthly_ratings as monthly
            on monthly.rating_month = ?
           and monthly.region_id = active_members.region_id
           and monthly.union_id = active_members.union_id
           and monthly.player_id = active_members.player_id
      ` : ''
      const monthlyDailySource = !hasMonthlyRatings && hasDailyRatings ? `
          select daily.region_id, daily.union_id, daily.player_id, daily.recorded_at
          from member_daily_history as daily
          inner join targets on targets.region_id = daily.region_id and targets.union_id = daily.union_id
          where daily.recorded_at >= ? and daily.recorded_at < ?
            and daily.rate is not null and trim(cast(daily.rate as text)) <> ''
      ` : `
          select cast(null as integer) as region_id, cast(null as text) as union_id,
                 cast(null as text) as player_id, cast(null as text) as recorded_at
          where 0
      `
      const monthlyObservationUnion = !hasMonthlyRatings && hasRatingObservations ? `
          select observations.region_id, observations.union_id, observations.player_id, observations.recorded_at
          from member_rating_observations as observations
          inner join targets on targets.region_id = observations.region_id and targets.union_id = observations.union_id
          where observations.recorded_at >= ? and observations.recorded_at < ?
      ` : ''
      const monthlySources = [monthlyDailySource, monthlyObservationUnion]
        .filter(Boolean)
        .join('\n          union all\n')
      const monthlyCte = hasMonthlyRatings ? '' : `, monthly_ratings as (
          ${monthlySources}
        )`
      const ratingParams: Array<string> = hasMonthlyRatings
        ? [targetsJson, month]
        : [targetsJson]
      if (!hasMonthlyRatings && hasDailyRatings) ratingParams.push(monthStart, monthEnd)
      if (!hasMonthlyRatings && hasRatingObservations) ratingParams.push(monthStart, monthEnd)
      const row = db.prepare(`
        with targets(region_id, union_id) as (
          select cast(json_extract(value, '$.regionId') as integer),
                 cast(json_extract(value, '$.unionId') as text)
          from json_each(?)
        ), active_members as (
          ${activeMemberSelect} status.region_id, status.union_id, status.player_id
          from member_union_status as status
          inner join targets on targets.region_id = status.region_id and targets.union_id = status.union_id
          where status.departed_at is null
        )${monthlyCte}
        select count(*) as total,
               count(distinct case when ${hasMonthlyRatings ? 'monthly.player_id' : 'monthly_ratings.player_id'} is not null then
                 active_members.region_id || ':' || active_members.union_id || ':' || active_members.player_id end) as updated,
               max(${hasMonthlyRatings ? 'monthly.first_success_at' : 'monthly_ratings.recorded_at'}) as last_updated_at
        from active_members
        ${monthlySnapshotJoin}
        ${hasMonthlyRatings ? '' : `left join monthly_ratings
          on monthly_ratings.region_id = active_members.region_id
         and monthly_ratings.union_id = active_members.union_id
         and monthly_ratings.player_id = active_members.player_id`}
      `).get(...ratingParams) as CountRow | undefined
      ratings = metric(row)
      }
    }

    const failures: AdminDailyUpdateFailure[] = []
    for (const detail of allianceDetails) {
      if (isRecordedOnDay(detail.last_updated_at, day)) continue
      const target = targetByKey.get(targetKey(detail.region_id, detail.union_id))
      if (!target) continue
      const reason = allianceReasons.get(targetKey(target.regionId, target.unionId))
        || (detail.last_updated_at
          ? `今日尚未写入妖盟总战力（上次成功：${detail.last_updated_at}）`
          : withReasonDetail('今日没有该妖盟的采集结果', evidence.allianceJobMessage))
      failures.push(targetFailure(target, 'alliance-power', 1, reason, detail.last_updated_at))
    }
    const reportedMemberFailureKeys = new Set<string>()
    for (const detail of memberDetails) {
      const missingCount = Math.max(0, Number(detail.missing_count) || 0)
      if (!missingCount) continue
      const target = targetByKey.get(targetKey(detail.region_id, detail.union_id))
      if (!target) continue
      const key = targetKey(target.regionId, target.unionId)
      reportedMemberFailureKeys.add(key)
      const reasonParts: string[] = []
      const missingRecordCount = Math.max(0, Number(detail.missing_record_count) || 0)
      const fightPowerMissingCount = Math.max(0, Number(detail.fight_power_missing_count) || 0)
      const realmMissingCount = Math.max(0, Number(detail.realm_missing_count) || 0)
      const universeMissingCount = Math.max(0, Number(detail.universe_missing_count) || 0)
      const spinalMissingCount = Math.max(0, Number(detail.spinal_missing_count) || 0)
      if (missingRecordCount) reasonParts.push(`今日未写入成员记录 ${missingRecordCount} 人`)
      if (fightPowerMissingCount) reasonParts.push(`战力未返回 ${fightPowerMissingCount} 人`)
      if (realmMissingCount) reasonParts.push(`境界未返回 ${realmMissingCount} 人`)
      if (universeMissingCount) reasonParts.push(`小世界未返回 ${universeMissingCount} 人`)
      if (spinalMissingCount) reasonParts.push(`神脊未返回 ${spinalMissingCount} 人`)
      const evidenceReason = memberReasons.get(key)
      if (evidenceReason) reasonParts.push(evidenceReason)
      failures.push(targetFailure(
        target,
        'member-data',
        missingCount,
        reasonParts.length
          ? reasonParts.join('；')
          : withReasonDetail(`今日仍有 ${missingCount} 名成员属性未完整`, evidence.memberJobMessage),
        detail.last_updated_at,
      ))
    }
    for (const [key, reason] of memberReasons) {
      if (reportedMemberFailureKeys.has(key)) continue
      const target = targetByKey.get(key)
      if (!target) continue
      failures.push(targetFailure(target, 'member-data', 0, reason, null))
    }

    return {
      day,
      generatedAt: new Date().toISOString(),
      alliances,
      members,
      ratings,
      failures,
    }
  } finally {
    db.close()
  }
}
