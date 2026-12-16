import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import {
  isScalarRankingAttributeMode,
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
import {
  addExactDecimals,
  addToDecimalAverage,
  averageExactDecimal,
  compareExactDecimalMeans,
  exactDecimalSortParts,
  formatExactDecimal,
  type DecimalAverageState,
} from './combatRankingDecimals.ts'

export interface LocalRankingQuery {
  attributeMode?: RankingAttributeMode
  /** Legacy input is accepted for compatibility; all ranking orders are descending. */
  direction?: 'asc' | 'desc'
  board: LocalRankingBoard
  limit: number
  sort?: LocalRankingSort
  trim?: number
  regionNames?: ReadonlyMap<number, string>
  /** Public power previews exclude hidden guilds by stable ID, across all source regions. */
  excludedUnionIds?: readonly string[]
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
const allianceIdentityCache = new Map<string, {
  version: string
  identities: Array<{ regionId: number; unionId: string }>
}>()

function decodeDecimalAverageState(value: unknown): DecimalAverageState {
  const [coefficient = '0', scale = '0', count = '0'] = String(value ?? '0:0:0').split(':')
  return { coefficient: BigInt(coefficient), scale: Number(scale), count: Number(count) }
}

function encodeDecimalAverageState(state: DecimalAverageState) {
  return `${state.coefficient}:${state.scale}:${state.count}`
}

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
  db.function('exact_decimal', { useBigIntArguments: true }, (value) => {
    const parts = exactDecimalSortParts(value)
    if (!parts) return null
    return `${parts.integer}${parts.fraction ? `.${parts.fraction}` : ''}`
  })
  db.function('exact_decimal_sum', { useBigIntArguments: true }, (left, right) => addExactDecimals(left, right))
  db.function('exact_decimal_integer_length', { useBigIntArguments: true }, (value) => exactDecimalSortParts(value)?.integerLength ?? null)
  db.function('exact_decimal_integer', { useBigIntArguments: true }, (value) => exactDecimalSortParts(value)?.integer ?? null)
  db.function('exact_decimal_fraction', { useBigIntArguments: true }, (value) => exactDecimalSortParts(value)?.fraction ?? null)
  db.aggregate('exact_decimal_total', {
    useBigIntArguments: true,
    start: () => '0:0:0',
    step: (state, value) => encodeDecimalAverageState(
      addToDecimalAverage(decodeDecimalAverageState(state), value),
    ),
    result: (state) => {
      const total = decodeDecimalAverageState(state)
      return formatExactDecimal({ coefficient: total.coefficient, scale: total.scale })
    },
  })
  readDatabases.set(dbPath, { db, version })
  return db
}

export function closeLocalRankingConnections() {
  for (const { db } of readDatabases.values()) db.close()
  readDatabases.clear()
  allianceIdentityCache.clear()
}

/**
 * Return only source identity pairs needed for ownership/range filtering.
 * The projection is cached against both the history database and its WAL so
 * range requests do not repeatedly scan the raw history tables.
 */
export function queryRankingAllianceIdentities(
  dbPath: string,
): Array<{ regionId: number; unionId: string }> {
  if (!fs.existsSync(dbPath)) return []
  const version = getLocalRankingDataVersion(dbPath)
  const cached = allianceIdentityCache.get(dbPath)
  if (cached?.version === version) return cached.identities

  const db = getReadDatabase(dbPath)
  const tables = new Set((db.prepare(`
    select name from sqlite_master where type = 'table'
      and name in ('union_power_history', 'member_union_status')
  `).all() as DatabaseRow[]).map((row) => text(row.name)))
  const sources = [
    tables.has('union_power_history') ? `
      select region_id, union_id from union_power_history
      where region_id is not null and union_id is not null and trim(cast(union_id as text)) != ''
    ` : '',
    tables.has('member_union_status') ? `
      select region_id, union_id from member_union_status
      where departed_at is null and region_id is not null and union_id is not null
        and trim(cast(union_id as text)) != ''
    ` : '',
  ].filter(Boolean)
  if (!sources.length) {
    allianceIdentityCache.set(dbPath, { version, identities: [] })
    return []
  }
  const rows = db.prepare(`
    select distinct cast(region_id as integer) as region_id, cast(union_id as text) as union_id
    from (${sources.join(' union ')})
    order by region_id asc, union_id asc
  `).all() as DatabaseRow[]
  const identities = rows.flatMap((row) => {
    const regionId = Number(row.region_id)
    const unionId = text(row.union_id).trim()
    return Number.isSafeInteger(regionId) && unionId ? [{ regionId, unionId }] : []
  })
  allianceIdentityCache.set(dbPath, { version, identities })
  return identities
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
  const excluded = query.excludedUnionIds
  // The history PK is (region_id, union_id, recorded_at). Find the latest
  // timestamps in its covering index and fetch only those rows for sorting.
  const rows = db.prepare(`
    with latest as (
      select region_id, union_id, max(recorded_at) as recorded_at
      from union_power_history
      group by region_id, union_id
    )
    select region_id, union_id, union_name, total_power, member_count,
           leader_name, recorded_at
    from latest join union_power_history using (region_id, union_id, recorded_at)
    where 1 = 1
    ${excluded?.length ? 'and cast(union_id as text) not in (select value from json_each(?))' : ''}
    ${filter.sql}
    order by length(replace(total_power, ',', '')) desc,
             replace(total_power, ',', '') desc,
             region_id asc, union_id asc
    limit ?
  `).all(...(excluded?.length ? [JSON.stringify(excluded)] : []), ...filter.params, query.limit) as DatabaseRow[]
  return rows.map((row) => ({
    board: 'alliance_power',
    ...common(row, query),
    totalPower: text(row.total_power),
    leaderName: text(row.leader_name),
  }))
}

function currentMemberCte(mode: Exclude<PairedRankingAttributeMode, 'parry' | 'armor'> = 'damage') {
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

type CombatRankingAttributeMode = 'parry' | 'armor'
type LegacyPairedRankingAttributeMode = Exclude<PairedRankingAttributeMode, CombatRankingAttributeMode>

function isCombatRankingAttributeMode(
  mode: RankingAttributeMode | undefined,
): mode is CombatRankingAttributeMode {
  return mode === 'parry' || mode === 'armor'
}

function legacyPairedRankingMode(mode: RankingAttributeMode | undefined): LegacyPairedRankingAttributeMode {
  return mode === 'heal' || mode === 'spirit' ? mode : 'damage'
}

function combatColumns(mode: CombatRankingAttributeMode) {
  return mode === 'parry'
    ? { first: 'parry', second: 'reduce_parry' }
    : { first: 'breaking_armor', second: 'reduce_breaking_armor' }
}

function hasCombatAttributeColumns(db: DatabaseSync, mode: CombatRankingAttributeMode) {
  try {
    const rows = db.prepare('pragma table_info(member_latest_attributes)').all() as DatabaseRow[]
    const columns = new Set(rows.map((row) => text(row.name)))
    const required = combatColumns(mode)
    return columns.has(required.first) && columns.has(required.second)
  } catch {
    return false
  }
}

function currentCombatMemberCte(mode: CombatRankingAttributeMode) {
  const { first, second } = combatColumns(mode)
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
           exact_decimal(attrs.${first}) as attribute_first,
           exact_decimal(attrs.${second}) as attribute_second
    from member_union_status as status
    left join member_latest_attributes as attrs on attrs.player_id = status.player_id
    left join latest_unions
      on latest_unions.region_id = status.region_id
     and latest_unions.union_id = status.union_id
    where status.departed_at is null
  )
`
}

function exactDecimalOrder(column: string, direction: 'asc' | 'desc') {
  return `exact_decimal_integer_length(${column}) ${direction},
          exact_decimal_integer(${column}) ${direction},
          exact_decimal_fraction(${column}) ${direction}`
}

function queryAllianceCombatAverage(
  db: DatabaseSync,
  query: LocalRankingQuery,
  attributeMode: CombatRankingAttributeMode,
): LocalRankingRow[] {
  if (!hasCombatAttributeColumns(db, attributeMode)) return []
  const sortColumn = query.sort === 'buff'
    ? 'total_attribute_first'
    : query.sort === 'reduction'
      ? 'total_attribute_second'
      : 'total_bonus_sum'
  const trim = Math.max(0, Math.min(20, Math.trunc(query.trim || 0)))
  const filter = allianceFilter(query)
  const rankColumns = trim > 0
    ? `,
             row_number() over (
               partition by region_id, union_id
               order by ${exactDecimalOrder('exact_decimal_sum(attribute_first, attribute_second)', 'asc')}, player_id asc
             ) as value_rank,
             count(*) over (partition by region_id, union_id) as value_count`
    : ''
  const trimWhere = trim > 0 ? 'where value_rank > ? and value_rank <= value_count - ?' : ''
  const trimParams = trim > 0 ? [trim, trim] : []
  const rows = db.prepare(`
    with ${currentCombatMemberCte(attributeMode)},
    valid as (
      select *, exact_decimal_sum(attribute_first, attribute_second) as bonus_sum${rankColumns}
      from current_members
      where attribute_first is not null and attribute_second is not null
      ${filter.sql}
    ),
    aggregated as (
      select region_id, union_id, max(union_name) as union_name,
             count(*) as member_count,
             exact_decimal_total(bonus_sum) as total_bonus_sum,
             exact_decimal_total(attribute_first) as total_attribute_first,
             exact_decimal_total(attribute_second) as total_attribute_second,
             max(last_seen_at) as recorded_at
      from valid
      ${trimWhere}
      group by region_id, union_id
    )
    select * from aggregated
  `).all(...filter.params, ...trimParams) as DatabaseRow[]
  const orderedRows = rows.sort((left, right) => {
    const meanOrder = compareExactDecimalMeans(
      left[sortColumn], number(left.member_count), right[sortColumn], number(right.member_count),
    )
    const leftUnionId = text(left.union_id)
    const rightUnionId = text(right.union_id)
    let unionIdOrder = 0
    if (leftUnionId < rightUnionId) unionIdOrder = -1
    if (leftUnionId > rightUnionId) unionIdOrder = 1
    return -meanOrder
      || number(right.member_count) - number(left.member_count)
      || number(left.region_id) - number(right.region_id)
      || unionIdOrder
  })
  return orderedRows.slice(0, query.limit).map((row) => {
    const memberCount = number(row.member_count)
    const first = averageExactDecimal(row.total_attribute_first, memberCount)!
    const second = averageExactDecimal(row.total_attribute_second, memberCount)!
    const sum = averageExactDecimal(row.total_bonus_sum, memberCount)!
    return {
      board: 'alliance_avg_bonus',
      ...common(row, query),
      avgBonusSum: sum,
      avgDamageBuff: first,
      avgDamageReduction: second,
      attributeMode,
      attributeFirst: first,
      attributeSecond: second,
      attributeSum: sum,
    }
  })
}

function queryLeaderCombatBonus(
  db: DatabaseSync,
  query: LocalRankingQuery,
  attributeMode: CombatRankingAttributeMode,
): LocalRankingRow[] {
  if (!hasCombatAttributeColumns(db, attributeMode)) return []
  const filter = allianceFilter(query)
  const levelFilter = memberLevelFilter(query)
  const sortColumn = query.sort === 'buff'
    ? 'attribute_first'
    : query.sort === 'reduction'
      ? 'attribute_second'
      : 'bonus_sum'
  const tieFirst = sortColumn === 'attribute_first'
    ? ''
    : `, ${exactDecimalOrder('attribute_first', 'desc')}`
  const rows = db.prepare(`
    with ${currentCombatMemberCte(attributeMode)}
    select region_id, union_id, player_id, player_name, union_name,
           last_power, realm_id, attribute_first, attribute_second,
           exact_decimal_sum(attribute_first, attribute_second) as bonus_sum,
           last_seen_at as recorded_at, 1 as member_count
    from current_members
    where attribute_first is not null and attribute_second is not null
    ${filter.sql}
    ${levelFilter.sql}
    order by ${exactDecimalOrder(sortColumn, 'desc')}${tieFirst}, player_id asc
    limit ?
  `).all(...filter.params, ...levelFilter.params, query.limit) as DatabaseRow[]
  return rows.map((row) => {
    const first = text(row.attribute_first)
    const second = text(row.attribute_second)
    const sum = text(row.bonus_sum)
    return {
      board: 'leader_bonus',
      ...common(row, query),
      playerId: text(row.player_id),
      playerName: text(row.player_name) || '未命名成员',
      roleLevel: number(row.realm_id),
      power: text(row.last_power),
      damageBuff: first,
      damageReduction: second,
      bonusSum: sum,
      attributeMode,
      attributeFirst: first,
      attributeSecond: second,
      attributeSum: sum,
    }
  })
}

function queryAllianceBonus(db: DatabaseSync, query: LocalRankingQuery): LocalRankingRow[] {
  if (isCombatRankingAttributeMode(query.attributeMode)) {
    return queryAllianceCombatAverage(db, query, query.attributeMode)
  }
  const attributeMode = legacyPairedRankingMode(query.attributeMode)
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
  if (isCombatRankingAttributeMode(query.attributeMode)) {
    return queryLeaderCombatBonus(db, query, query.attributeMode)
  }
  const attributeMode = parseRankingAttributeMode(query.attributeMode)
  if (isScalarRankingAttributeMode(attributeMode)) {
    return queryLeaderScalarAttribute(db, query, attributeMode)
  }
  const legacyMode = legacyPairedRankingMode(attributeMode)
  const filter = allianceFilter(query)
  const levelFilter = memberLevelFilter(query)
  const orderColumn = query.sort === 'buff' ? 'damage_buff' : query.sort === 'reduction' ? 'damage_reduction' : 'bonus_sum'
  const rows = db.prepare(`
    with ${currentMemberCte(legacyMode)}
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
    const columns = new Set((db.prepare('pragma table_info(union_power_history)').all() as DatabaseRow[])
      .map((row) => text(row.name)))
    const serverIdColumn = columns.has('server_id') ? 'server_id' : 'null'
    const rows = db.prepare(`
      with latest as (
        select region_id, union_id, ${serverIdColumn} as server_id, union_name, total_power, member_count,
               leader_name, recorded_at,
               row_number() over (
                 partition by region_id, union_id
                 order by recorded_at desc
               ) as row_num
        from union_power_history
      )
      select region_id, union_id, server_id, union_name, total_power, member_count,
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
        server_id: row.server_id == null ? undefined : number(row.server_id),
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
