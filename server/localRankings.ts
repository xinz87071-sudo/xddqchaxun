import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import {
  isScalarRankingAttributeMode,
  parsePairedRankingAttributeMode,
  parseRankingAttributeMode,
  type PairedRankingAttributeMode,
  type RankingAttributeMode,
  type ScalarRankingAttributeMode,
} from '../src/localData/rankingAttributes.ts'
import type {
  FullUnionPoolResult,
  LocalRankingBoard,
  LocalRankingRow,
  LocalRankingSort,
} from '../src/localData/types.ts'

export interface LocalRankingQuery {
  attributeMode?: RankingAttributeMode
  /** Legacy input is accepted for compatibility; all ranking orders are descending. */
  direction?: 'asc' | 'desc'
  board: LocalRankingBoard
  limit: number
  sort?: LocalRankingSort
  trim?: number
  regionNames?: ReadonlyMap<number, string>
  allianceFilter?: {
    mode: 'include' | 'exclude'
    keys: readonly string[]
  }
  levelRange?: {
    minLevel: number
    maxLevel: number
  }
}

export interface LocalCatalogStats {
  allianceCount: number
  memberCount: number
  lastUpdated: string
}

interface DatabaseRow {
  [key: string]: unknown
}

interface ReadDatabase {
  db: DatabaseSync
  version: string
}

const readDatabases = new Map<string, ReadDatabase>()

function fileVersion(file: string) {
  try {
    const stat = fs.statSync(file)
    return `${stat.size}:${stat.mtimeMs}`
  } catch {
    return 'missing'
  }
}

/** Changes whenever the SQLite database or its active WAL file changes. */
export function getLocalRankingDataVersion(dbPath: string) {
  return `${fileVersion(dbPath)}|${fileVersion(`${dbPath}-wal`)}`
}

function getReadDatabase(dbPath: string) {
  const version = getLocalRankingDataVersion(dbPath)
  const current = readDatabases.get(dbPath)
  if (current?.version === version) return current.db
  current?.db.close()
  const db = new DatabaseSync(dbPath, { readOnly: true })
  db.function('valid_attribute', (value) => {
    const raw = String(value ?? '').replace(/,/g, '').trim()
    if (!/^\d+(?:\.\d+)?$/.test(raw)) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : null
  })
  readDatabases.set(dbPath, { db, version })
  return db
}

export function closeLocalRankingConnections() {
  for (const { db } of readDatabases.values()) db.close()
  readDatabases.clear()
}

export function compareAllianceTagRanges(
  left: { minSid: number | null; maxSid: number | null; name: string; color: string },
  right: { minSid: number | null; maxSid: number | null; name: string; color: string },
) {
  return (left.minSid ?? Number.MAX_SAFE_INTEGER) - (right.minSid ?? Number.MAX_SAFE_INTEGER)
    || (left.maxSid ?? Number.MAX_SAFE_INTEGER) - (right.maxSid ?? Number.MAX_SAFE_INTEGER)
    || left.name.localeCompare(right.name, 'zh-CN')
    || left.color.localeCompare(right.color)
}

const BOARDS = new Set<LocalRankingBoard>([
  'alliance_power',
  'alliance_avg_bonus',
  'alliance_avg_level',
  'leader_power',
  'leader_bonus',
])

const SORTS = new Set<LocalRankingSort>(['sum', 'buff', 'reduction'])

export function parseLocalRankingBoard(value: string | null): LocalRankingBoard {
  return value && BOARDS.has(value as LocalRankingBoard)
    ? value as LocalRankingBoard
    : 'alliance_power'
}

export function parseLocalRankingSort(value: string | null): LocalRankingSort {
  return value && SORTS.has(value as LocalRankingSort)
    ? value as LocalRankingSort
    : 'sum'
}

function text(value: unknown): string {
  return value == null ? '' : String(value)
}

function number(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function allianceFilter(query: LocalRankingQuery) {
  const filter = query.allianceFilter
  if (!filter) return { sql: '', params: [] as string[] }
  if (!filter.keys.length) {
    return filter.mode === 'include'
      ? { sql: 'and 0', params: [] as string[] }
      : { sql: '', params: [] as string[] }
  }
  const operator = filter.mode === 'exclude' ? 'not in' : 'in'
  return {
    sql: `and (cast(region_id as text) || ':' || cast(union_id as text)) ${operator}
      (select value from json_each(?))`,
    params: [JSON.stringify(filter.keys)],
  }
}

function memberLevelFilter(query: LocalRankingQuery) {
  const range = query.levelRange
  if (!range) return { sql: '', params: [] as number[] }
  if (range.maxLevel === Number.POSITIVE_INFINITY) {
    return {
      sql: 'and cast(realm_id as integer) >= ?',
      params: [Math.trunc(range.minLevel)],
    }
  }
  return {
    sql: 'and cast(realm_id as integer) between ? and ?',
    params: [Math.trunc(range.minLevel), Math.trunc(range.maxLevel)],
  }
}

function common(row: DatabaseRow, query: LocalRankingQuery) {
  const regionId = number(row.region_id)
  const unionId = text(row.union_id)
  return {
    regionId,
    regionName: query.regionNames?.get(regionId) || `跨服 ${regionId}`,
    unionId,
    allianceName: text(row.union_name) || `妖盟 ${unionId}`,
    memberCount: number(row.member_count),
    recordedAt: text(row.recorded_at),
    allianceTag: null,
  }
}

function queryAlliancePower(db: DatabaseSync, query: LocalRankingQuery): LocalRankingRow[] {
  const filter = allianceFilter(query)
  const rows = db.prepare(`
    with latest as (
      select *, row_number() over (
        partition by region_id, union_id
        order by recorded_at desc
      ) as row_num
      from union_power_history
    )
    select region_id, union_id, union_name, total_power, member_count,
           leader_name, recorded_at
    from latest
    where row_num = 1
    ${filter.sql}
    order by length(replace(total_power, ',', '')) desc,
             replace(total_power, ',', '') desc,
             region_id asc, union_id asc
    limit ?
  `).all(...filter.params, query.limit) as DatabaseRow[]
  return rows.map((row) => ({
    board: 'alliance_power',
    ...common(row, query),
    totalPower: text(row.total_power),
    leaderName: text(row.leader_name),
  }))
}

function currentMemberCte(mode: PairedRankingAttributeMode = 'damage') {
  const columns = {
    damage: ['damage_buff', 'damage_reduction'],
    heal: ['strong_heal', 'weak_heal'],
    spirit: ['strong_spirit', 'weak_spirit'],
  } as const
  const [first, second] = columns[mode]
  return `
  latest_unions as (
    select region_id, union_id, union_name
    from (
      select region_id, union_id, union_name,
             row_number() over (
               partition by region_id, union_id
               order by recorded_at desc
             ) as name_rank
      from union_power_history
      where union_name is not null and union_name != ''
    )
    where name_rank = 1
  ),
  current_members as (
    select status.region_id, status.union_id, status.player_id,
           status.player_name,
           coalesce(latest_unions.union_name, status.union_name) as union_name,
           status.last_power, status.realm_id,
           case
             when attrs.updated_at is not null and attrs.updated_at > status.last_seen_at
               then attrs.updated_at
             else status.last_seen_at
           end as last_seen_at,
           valid_attribute(attrs.${first}) as damage_buff,
           valid_attribute(attrs.${second}) as damage_reduction
    from member_union_status as status
    left join member_latest_attributes as attrs on attrs.player_id = status.player_id
    left join latest_unions
      on latest_unions.region_id = status.region_id
     and latest_unions.union_id = status.union_id
    where status.departed_at is null
  )
`
}

function queryAllianceBonus(db: DatabaseSync, query: LocalRankingQuery): LocalRankingRow[] {
  const attributeMode = parsePairedRankingAttributeMode(query.attributeMode)
  const sort = query.sort || 'sum'
  const orderColumn = sort === 'buff'
    ? 'avg_damage_buff'
    : sort === 'reduction'
      ? 'avg_damage_reduction'
      : 'avg_bonus_sum'
  const trim = Math.max(0, Math.min(20, Math.trunc(query.trim || 0)))
  const filter = allianceFilter(query)
  const rows = trim === 0
    ? db.prepare(`
      with ${currentMemberCte(attributeMode)},
      aggregated as (
        select region_id, union_id, max(union_name) as union_name,
               count(*) as member_count,
               avg(damage_buff + damage_reduction) as avg_bonus_sum,
               avg(damage_buff) as avg_damage_buff,
               avg(damage_reduction) as avg_damage_reduction,
               max(last_seen_at) as recorded_at
        from current_members
        where damage_buff is not null and damage_reduction is not null
        ${filter.sql}
        group by region_id, union_id
      )
      select * from aggregated
      order by ${orderColumn} desc, member_count desc, region_id asc, union_id asc
      limit ?
    `).all(...filter.params, query.limit) as DatabaseRow[]
    : db.prepare(`
    with ${currentMemberCte(attributeMode)},
    valid as (
      select *, damage_buff + damage_reduction as bonus_sum,
             row_number() over (
               partition by region_id, union_id
               order by damage_buff + damage_reduction asc, player_id asc
             ) as value_rank,
             count(*) over (partition by region_id, union_id) as value_count
      from current_members
      where damage_buff is not null and damage_reduction is not null
      ${filter.sql}
    ),
    aggregated as (
      select region_id, union_id, max(union_name) as union_name,
             count(*) as member_count,
             avg(bonus_sum) as avg_bonus_sum,
             avg(damage_buff) as avg_damage_buff,
             avg(damage_reduction) as avg_damage_reduction,
             max(last_seen_at) as recorded_at
      from valid
      where value_rank > ? and value_rank <= value_count - ?
      group by region_id, union_id
    )
    select * from aggregated
    order by ${orderColumn} desc, member_count desc, region_id asc, union_id asc
    limit ?
  `).all(...filter.params, trim, trim, query.limit) as DatabaseRow[]
  return rows.map((row) => ({
    board: 'alliance_avg_bonus',
    ...common(row, query),
    avgBonusSum: number(row.avg_bonus_sum),
    avgDamageBuff: number(row.avg_damage_buff),
    avgDamageReduction: number(row.avg_damage_reduction),
    attributeMode,
    attributeFirst: number(row.avg_damage_buff),
    attributeSecond: number(row.avg_damage_reduction),
    attributeSum: number(row.avg_bonus_sum),
  }))
}

function queryAllianceLevel(db: DatabaseSync, query: LocalRankingQuery): LocalRankingRow[] {
  const trim = Math.max(0, Math.min(20, Math.trunc(query.trim || 0)))
  const filter = allianceFilter(query)
  const rows = trim === 0
    ? db.prepare(`
      with ${currentMemberCte()},
      aggregated as (
        select region_id, union_id, max(union_name) as union_name,
               count(*) as member_count,
               avg(cast(realm_id as real)) as avg_level,
               max(cast(realm_id as real)) as max_level,
               max(last_seen_at) as recorded_at
        from current_members
        where realm_id is not null and cast(realm_id as real) > 0
        ${filter.sql}
        group by region_id, union_id
      )
      select * from aggregated
      order by avg_level desc, member_count desc, region_id asc, union_id asc
      limit ?
    `).all(...filter.params, query.limit) as DatabaseRow[]
    : db.prepare(`
    with ${currentMemberCte()},
    valid as (
      select *, cast(realm_id as real) as role_level,
             row_number() over (
               partition by region_id, union_id
               order by cast(realm_id as real) asc, player_id asc
             ) as value_rank,
             count(*) over (partition by region_id, union_id) as value_count
      from current_members
      where realm_id is not null and cast(realm_id as real) > 0
      ${filter.sql}
    ),
    aggregated as (
      select region_id, union_id, max(union_name) as union_name,
             count(*) as member_count, avg(role_level) as avg_level,
             max(role_level) as max_level, max(last_seen_at) as recorded_at
      from valid
      where value_rank > ? and value_rank <= value_count - ?
      group by region_id, union_id
    )
    select * from aggregated
    order by avg_level desc, member_count desc, region_id asc, union_id asc
    limit ?
  `).all(...filter.params, trim, trim, query.limit) as DatabaseRow[]
  return rows.map((row) => ({
    board: 'alliance_avg_level',
    ...common(row, query),
    avgLevel: number(row.avg_level),
    maxLevel: number(row.max_level),
  }))
}

function queryLeaderPower(db: DatabaseSync, query: LocalRankingQuery): LocalRankingRow[] {
  const filter = allianceFilter(query)
  const levelFilter = memberLevelFilter(query)
  const rows = db.prepare(`
    with ${currentMemberCte()}
    select region_id, union_id, player_id, player_name, union_name,
           last_power, realm_id, last_seen_at as recorded_at, 1 as member_count
    from current_members
    where last_power is not null and last_power != ''
    ${filter.sql}
    ${levelFilter.sql}
    order by length(replace(last_power, ',', '')) desc,
             replace(last_power, ',', '') desc,
             player_id asc
    limit ?
  `).all(...filter.params, ...levelFilter.params, query.limit) as DatabaseRow[]
  return rows.map((row) => ({
    board: 'leader_power',
    ...common(row, query),
    playerId: text(row.player_id),
    playerName: text(row.player_name) || '未命名成员',
    roleLevel: number(row.realm_id),
    power: text(row.last_power),
  }))
}

function queryLeaderBonus(db: DatabaseSync, query: LocalRankingQuery): LocalRankingRow[] {
  const attributeMode = parseRankingAttributeMode(query.attributeMode)
  if (isScalarRankingAttributeMode(attributeMode)) {
    return queryLeaderScalarAttribute(db, query, attributeMode)
  }
  const filter = allianceFilter(query)
  const levelFilter = memberLevelFilter(query)
  const orderColumn = query.sort === 'buff' ? 'damage_buff' : query.sort === 'reduction' ? 'damage_reduction' : 'bonus_sum'
  const rows = db.prepare(`
    with ${currentMemberCte(attributeMode)}
    select region_id, union_id, player_id, player_name, union_name,
           last_power, realm_id, damage_buff, damage_reduction,
           damage_buff + damage_reduction as bonus_sum,
           last_seen_at as recorded_at, 1 as member_count
    from current_members
    where damage_buff is not null and damage_reduction is not null
    ${filter.sql}
    ${levelFilter.sql}
    order by ${orderColumn} desc, damage_buff desc, player_id asc
    limit ?
  `).all(...filter.params, ...levelFilter.params, query.limit) as DatabaseRow[]
  return rows.map((row) => ({
    board: 'leader_bonus',
    ...common(row, query),
    playerId: text(row.player_id),
    playerName: text(row.player_name) || '未命名成员',
    roleLevel: number(row.realm_id),
    power: text(row.last_power),
    damageBuff: number(row.damage_buff),
    damageReduction: number(row.damage_reduction),
    bonusSum: number(row.bonus_sum),
    attributeMode,
    attributeFirst: number(row.damage_buff),
    attributeSecond: number(row.damage_reduction),
    attributeSum: number(row.bonus_sum),
  }))
}

function queryLeaderScalarAttribute(
  db: DatabaseSync,
  query: LocalRankingQuery,
  attributeMode: ScalarRankingAttributeMode,
): LocalRankingRow[] {
  const filter = allianceFilter(query)
  const levelFilter = memberLevelFilter(query)
  const attributeColumn = attributeMode === 'universe'
    ? 'universe_level'
    : 'divine_spinal_level'
  const rows = db.prepare(`
    with latest_unions as (
      select region_id, union_id, union_name
      from (
        select region_id, union_id, union_name,
               row_number() over (
                 partition by region_id, union_id
                 order by recorded_at desc
               ) as name_rank
        from union_power_history
        where union_name is not null and union_name != ''
      )
      where name_rank = 1
    ),
    current_members as (
      select status.region_id, status.union_id, status.player_id,
             status.player_name,
             coalesce(latest_unions.union_name, status.union_name) as union_name,
             status.last_power, status.realm_id,
             case
               when attrs.updated_at is not null and attrs.updated_at > status.last_seen_at
                 then attrs.updated_at
               else status.last_seen_at
             end as last_seen_at,
             valid_attribute(attrs.${attributeColumn}) as attribute_value
      from member_union_status as status
      left join member_latest_attributes as attrs on attrs.player_id = status.player_id
      left join latest_unions
        on latest_unions.region_id = status.region_id
       and latest_unions.union_id = status.union_id
      where status.departed_at is null
    )
    select region_id, union_id, player_id, player_name, union_name,
           last_power, realm_id, attribute_value,
           last_seen_at as recorded_at, 1 as member_count
    from current_members
    where attribute_value is not null
    ${filter.sql}
    ${levelFilter.sql}
    order by attribute_value desc,
             length(replace(coalesce(last_power, ''), ',', '')) desc,
             replace(coalesce(last_power, ''), ',', '') desc,
             player_id asc
    limit ?
  `).all(...filter.params, ...levelFilter.params, query.limit) as DatabaseRow[]
  return rows.map((row) => ({
    board: 'leader_bonus',
    ...common(row, query),
    playerId: text(row.player_id),
    playerName: text(row.player_name) || '未命名成员',
    roleLevel: number(row.realm_id),
    power: text(row.last_power),
    attributeMode,
    attributeValue: number(row.attribute_value),
  }))
}

export function queryLocalRankings(
  dbPath: string,
  query: LocalRankingQuery,
): LocalRankingRow[] {
  if (!fs.existsSync(dbPath)) return []
  const normalizedQuery = {
    ...query,
    limit: Math.max(1, Math.min(100, Math.trunc(query.limit || 100))),
  }
  const db = getReadDatabase(dbPath)
  switch (normalizedQuery.board) {
    case 'alliance_avg_bonus':
      return queryAllianceBonus(db, normalizedQuery)
    case 'alliance_avg_level':
      return queryAllianceLevel(db, normalizedQuery)
    case 'leader_power':
      return queryLeaderPower(db, normalizedQuery)
    case 'leader_bonus':
      return queryLeaderBonus(db, normalizedQuery)
    default:
      return queryAlliancePower(db, normalizedQuery)
  }
}

/** Return one latest persisted alliance-power row per alliance for display fallback. */
export function queryLatestAlliancePowerRows(dbPath: string, snapshotDb?: DatabaseSync): FullUnionPoolResult[] {
  if (!fs.existsSync(dbPath)) return []
  const db = snapshotDb ?? getReadDatabase(dbPath)
  if (snapshotDb && !db.prepare("select 1 from sqlite_master where type='table' and name='union_power_history'").get()) return []
  try {
    const rows = db.prepare(`
      with latest as (
        select region_id, union_id, union_name, total_power, member_count,
               leader_name, recorded_at,
               row_number() over (
                 partition by region_id, union_id
                 order by recorded_at desc
               ) as row_num
        from union_power_history
      )
      select region_id, union_id, union_name, total_power, member_count,
             leader_name, recorded_at
      from latest
      where row_num = 1
      order by region_id asc, union_id asc
    `).all() as DatabaseRow[]
    return rows.flatMap((row) => {
      const regionId = number(row.region_id)
      const unionId = text(row.union_id).trim()
      if (regionId <= 0 || !unionId) return []
      const power = text(row.total_power)
      return [{
        status: 'success' as const,
        source_region_id: regionId,
        union_id: unionId,
        alliance_name: text(row.union_name),
        total_power_raw: power,
        total_power: power,
        member_count: number(row.member_count),
        leader_name: text(row.leader_name),
        queried_at: text(row.recorded_at),
        stale: true,
      }]
    })
  } catch (error) {
    if (snapshotDb) throw error
    return []
  }
}

export function queryLocalCatalogStats(
  dbPath: string,
  current: Partial<LocalCatalogStats> = {},
): LocalCatalogStats {
  const mergeCurrent = (fallback: LocalCatalogStats): LocalCatalogStats => ({
    allianceCount: Number.isFinite(current.allianceCount) ? Number(current.allianceCount) : fallback.allianceCount,
    memberCount: Number.isFinite(current.memberCount) ? Number(current.memberCount) : fallback.memberCount,
    lastUpdated: current.lastUpdated?.trim() || fallback.lastUpdated,
  })
  if (!fs.existsSync(dbPath)) {
    return mergeCurrent({ allianceCount: 0, memberCount: 0, lastUpdated: '' })
  }
  const db = getReadDatabase(dbPath)
  const totals = db.prepare(`
    select
      count(*) as member_count,
      count(distinct cast(region_id as text) || ':' || cast(union_id as text)) as alliance_count,
      max(last_seen_at) as last_updated
    from member_union_status
    where departed_at is null
  `).get() as { member_count: number; alliance_count: number; last_updated: string | null }
  return mergeCurrent({
    allianceCount: Number(totals.alliance_count || 0),
    memberCount: Number(totals.member_count || 0),
    lastUpdated: totals.last_updated || '',
  })
}
