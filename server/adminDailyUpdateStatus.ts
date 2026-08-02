import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { AdminDailyUpdateMetric, AdminDailyUpdateStatus } from '../src/localData/types.ts'

export interface AdminAllianceTarget {
  regionId: number
  unionId: string
}

interface CountRow {
  total: number
  updated: number
  last_updated_at: string | null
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
  return {
    updated,
    total,
    remaining: Math.max(0, total - updated),
    percent: total ? Math.round((updated / total) * 1000) / 10 : 0,
    lastUpdatedAt: row?.last_updated_at || null,
  }
}

function hasTable(db: DatabaseSync, table: string): boolean {
  return Boolean(db.prepare(
    "select 1 from sqlite_master where type = 'table' and name = ? limit 1",
  ).get(table))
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

export function queryAdminDailyUpdateStatus(
  dbPath: string,
  targets: readonly AdminAllianceTarget[],
  day = chinaCalendarDay(),
): AdminDailyUpdateStatus {
  const uniqueTargets = [...new Map(targets
    .filter((target) => Number.isInteger(target.regionId) && target.regionId > 0 && target.unionId.trim())
    .map((target) => [
      `${target.regionId}:${target.unionId.trim()}`,
      { regionId: target.regionId, unionId: target.unionId.trim() },
    ])).values()]
  const empty: AdminDailyUpdateStatus = {
    day,
    generatedAt: new Date().toISOString(),
    alliances: emptyMetric(),
    members: emptyMetric(),
  }
  if (!uniqueTargets.length || !fs.existsSync(dbPath)) return empty

  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const targetsJson = JSON.stringify(uniqueTargets)
    let alliances = emptyMetric()
    let members = emptyMetric()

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
    } else {
      alliances = { ...emptyMetric(), total: uniqueTargets.length, remaining: uniqueTargets.length }
    }

    if (hasTable(db, 'member_union_status') && hasTable(db, 'member_daily_history')) {
      const row = db.prepare(`
        with targets(region_id, union_id) as (
          select cast(json_extract(value, '$.regionId') as integer),
                 cast(json_extract(value, '$.unionId') as text)
          from json_each(?)
        ), active_members as (
          select status.region_id, status.union_id, status.player_id
          from member_union_status as status
          inner join targets
            on targets.region_id = status.region_id and targets.union_id = status.union_id
          where status.departed_at is null
        ), today as (
          select daily.region_id, daily.union_id, daily.player_id, daily.recorded_at
          from member_daily_history as daily
          inner join targets
            on targets.region_id = daily.region_id and targets.union_id = daily.union_id
          where daily.recorded_day = ?
        )
        select count(*) as total,
               count(today.player_id) as updated,
               max(today.recorded_at) as last_updated_at
        from active_members
        left join today
          on today.region_id = active_members.region_id
         and today.union_id = active_members.union_id
         and today.player_id = active_members.player_id
      `).get(targetsJson, day) as CountRow | undefined
      members = metric(row)
    }

    return {
      day,
      generatedAt: new Date().toISOString(),
      alliances,
      members,
    }
  } finally {
    db.close()
  }
}
