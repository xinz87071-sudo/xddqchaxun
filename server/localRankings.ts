import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { intersectRankingAllianceFilters } from './rankingMountainRange.ts'
import {
  extraRankingAttributeMode,
  isExtraRankingAttributeMode,
  isScalarRankingAttributeMode,
  parseRankingAttributeMode,
  parseRankingGrowthDays,
  rankingAttributeLabels,
  type ExtraRankingAttributeMode,
  type PairedRankingAttributeMode,
  type RankingAttributeLabels,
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
  addSignedDecimals,
  addToDecimalAverage,
  averageExactDecimal,
  compareExactDecimalMeans,
  compareSignedDecimalMeans,
  exactDecimalDifference,
  exactDecimalSortParts,
  formatExactDecimal,
  formatSignedDecimalAverage,
  type DecimalAverageState,
  type SignedDecimal,
} from './combatRankingDecimals.ts'

export interface LocalRankingQuery {
  attributeMode?: RankingAttributeMode
  /** Legacy input is accepted for compatibility; all ranking orders are descending. */
  direction?: 'asc' | 'desc'
  board: LocalRankingBoard
  /** Attribute-growth window for alliance_avg_bonus_growth; defaults to 30. */
  growthDays?: number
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
  db.function('exact_decimal_key', { useBigIntArguments: true }, (value) => {
    const parts = exactDecimalSortParts(value)
    if (!parts) return null
    return `${String(parts.integerLength).padStart(12, '0')}:${parts.integer}.${parts.fraction}`
  })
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
  'alliance_avg_bonus_growth',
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

function allianceFilter(query: LocalRankingQuery, prefix = '') {
  const filter = query.allianceFilter
  if (!filter) return { sql: '', params: [] as string[] }
  if (!filter.keys.length) {
    return filter.mode === 'include'
      ? { sql: 'and 0', params: [] as string[] }
      : { sql: '', params: [] as string[] }
  }
  const operator = filter.mode === 'exclude' ? 'not in' : 'in'
  return {
    sql: `and (cast(${prefix}region_id as text) || ':' || cast(${prefix}union_id as text)) ${operator}
      (select value from json_each(?))`,
    params: [JSON.stringify(filter.keys)],
  }
}

function memberLevelFilter(query: LocalRankingQuery, prefix = '') {
  const range = query.levelRange
  if (!range) return { sql: '', params: [] as number[] }
  if (range.maxLevel === Number.POSITIVE_INFINITY) {
    return {
      sql: `and cast(${prefix}realm_id as integer) >= ?`,
      params: [Math.trunc(range.minLevel)],
    }
  }
  return {
    sql: `and cast(${prefix}realm_id as integer) between ? and ?`,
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

const MIN_RANKING_MEMBERS = 41
const latestAllianceRows = `
  with latest as (
    select region_id, union_id, max(recorded_at) as recorded_at
    from union_power_history
    group by region_id, union_id
  )
`
const eligibleAllianceRows = `
  from latest join union_power_history using (region_id, union_id, recorded_at)
  where cast(member_count as integer) >= ${MIN_RANKING_MEMBERS}
`

// A new connection is opened on every change of the database or WAL version.
// Eligibility is based on the latest roster size, never the trimmed attribute sample.
const sizesByConnection = new WeakMap<DatabaseSync, Map<string, number>>()
function rankedAllianceSizes(db: DatabaseSync) {
  const cached = sizesByConnection.get(db)
  if (cached) return cached
  const sizes = new Map<string, number>()
  // SQLite takes bare columns from the row holding the single max(); this
  // scans the (region_id, union_id, recorded_at) index once instead of
  // grouping into a CTE and joining the whole history table back.
  const rows = db.prepare(`
    select region_id, union_id, member_count, max(recorded_at) as recorded_at
    from union_power_history
    group by region_id, union_id
    having cast(member_count as integer) >= ${MIN_RANKING_MEMBERS}
  `).all()
  for (const row of rows) sizes.set(`${row.region_id}:${row.union_id}`, Number(row.member_count))
  sizesByConnection.set(db, sizes)
  return sizes
}

function queryAlliancePower(db: DatabaseSync, query: LocalRankingQuery): LocalRankingRow[] {
  const filter = allianceFilter(query)
  const excluded = query.excludedUnionIds
  // The history PK is (region_id, union_id, recorded_at). Find the latest
  // timestamps in its covering index and fetch only those rows for sorting.
  const rows = db.prepare(`
    ${latestAllianceRows}
    select region_id, union_id, union_name, total_power, member_count,
           leader_name, recorded_at
    ${eligibleAllianceRows}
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

function hasExtraAttributeColumn(db: DatabaseSync) {
  try {
    const rows = db.prepare('pragma table_info(member_latest_attributes)').all() as DatabaseRow[]
    return rows.some((row) => text(row.name) === 'extra_attributes')
  } catch {
    return false
  }
}

function extraAttributePath(key: string) {
  return `$."${key.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/** Read one raw attribute from the label-keyed JSON snapshot without trusting malformed JSON. */
function extraAttributeValueExpression(
  mode: Pick<ExtraRankingAttributeMode, 'sourceLabel' | 'key'>,
  column = 'attrs.extra_attributes',
) {
  const labelPath = extraAttributePath(mode.sourceLabel)
  const keyPath = extraAttributePath(mode.key)
  return `case when json_valid(${column}) then
    case when json_type(${column}, '${keyPath}') = 'text' then json_extract(${column}, '${keyPath}')
         when json_type(${column}, '${keyPath}') in ('integer', 'real') then ${column} -> '${keyPath}'
         when json_type(${column}, '${labelPath}') = 'text' then json_extract(${column}, '${labelPath}')
         when json_type(${column}, '${labelPath}') in ('integer', 'real') then ${column} -> '${labelPath}'
    end
  end`
}

function queryLeaderExtraAttribute(
  db: DatabaseSync,
  query: LocalRankingQuery,
  mode: ExtraRankingAttributeMode,
): LocalRankingRow[] {
  if (!hasExtraAttributeColumn(db)) return []
  ensureRankingBase(db)
  const filter = allianceFilter(query, 'rm.')
  const levelFilter = memberLevelFilter(query, 'rm.')
  const rows = db.prepare(`
    with evaluated as materialized (
      select rm.region_id, rm.union_id, rm.player_id, rm.player_name, rm.union_name,
             rm.last_power, rm.realm_id, rm.last_seen_at,
             exact_decimal(${extraAttributeValueExpression(mode)}) as attribute_value
      from ranking_members rm
      join member_latest_attributes attrs on attrs.player_id = rm.player_id
      where attrs.extra_attributes is not null and attrs.extra_attributes != ''
      ${filter.sql}
      ${levelFilter.sql}
    )
    select region_id, union_id, player_id, player_name, union_name,
           last_power, realm_id, attribute_value,
           last_seen_at as recorded_at, 1 as member_count
    from evaluated
    where attribute_value is not null
    order by ${exactDecimalOrder('attribute_value', 'desc')},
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
    attributeMode: mode.key,
    attributeValue: text(row.attribute_value),
  }))
}

function queryAllianceExtraAverage(
  db: DatabaseSync,
  query: LocalRankingQuery,
  mode: ExtraRankingAttributeMode,
): LocalRankingRow[] {
  if (!hasExtraAttributeColumn(db)) return []
  ensureRankingBase(db)
  const filter = allianceFilter(query, 'rm.')
  const trim = Math.max(0, Math.min(20, Math.trunc(query.trim || 0)))
  const rankColumns = trim > 0
    ? `,
             row_number() over (
               partition by region_id, union_id
               order by ${exactDecimalOrder('attribute_value', 'asc')}, player_id asc
             ) as value_rank,
             count(*) over (partition by region_id, union_id) as value_count`
    : ''
  const trimWhere = trim > 0 ? 'where value_rank > ? and value_rank <= value_count - ?' : ''
  const trimParams = trim > 0 ? [trim, trim] : []
  const rows = db.prepare(`
    with evaluated as materialized (
      select rm.region_id, rm.union_id, rm.union_name, rm.player_id, rm.last_seen_at,
             exact_decimal(${extraAttributeValueExpression(mode)}) as attribute_value
      from ranking_members rm
      join member_latest_attributes attrs on attrs.player_id = rm.player_id
      where attrs.extra_attributes is not null and attrs.extra_attributes != ''
      ${filter.sql}
    ),
    valid as (
      select *, attribute_value${rankColumns}
      from evaluated
      where attribute_value is not null
    ),
    aggregated as (
      select region_id, union_id, max(union_name) as union_name,
             count(*) as member_count,
             exact_decimal_total(attribute_value) as total_attribute_value,
             max(last_seen_at) as recorded_at
      from valid
      ${trimWhere}
      group by region_id, union_id
    )
    select * from aggregated
  `).all(...filter.params, ...trimParams) as DatabaseRow[]
  const orderedRows = rows.sort((left, right) => {
    const meanOrder = compareExactDecimalMeans(
      left.total_attribute_value, number(left.member_count),
      right.total_attribute_value, number(right.member_count),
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
    return {
      board: 'alliance_avg_bonus',
      ...common(row, query),
      attributeMode: mode.key,
      attributeValue: averageExactDecimal(row.total_attribute_value, memberCount) ?? '0',
    }
  })
}

function exactDecimalOrder(column: string, direction: 'asc' | 'desc') {
  return `exact_decimal_key(${column}) ${direction}`
}

function queryAllianceCombatAverage(
  db: DatabaseSync,
  query: LocalRankingQuery,
  attributeMode: CombatRankingAttributeMode,
): LocalRankingRow[] {
  if (!hasCombatAttributeColumns(db, attributeMode)) return []
  const { first, second } = combatColumns(attributeMode)
  ensureRankingBase(db)
  const sortColumn = query.sort === 'buff'
    ? 'total_attribute_first'
    : query.sort === 'reduction'
      ? 'total_attribute_second'
      : 'total_bonus_sum'
  const trim = Math.max(0, Math.min(20, Math.trunc(query.trim || 0)))
  const filter = allianceFilter(query, 'rm.')
  const rankColumns = trim > 0
    ? `,
             row_number() over (
               partition by region_id, union_id
               order by ${exactDecimalOrder('bonus_sum', 'asc')}, player_id asc
             ) as value_rank,
             count(*) over (partition by region_id, union_id) as value_count`
    : ''
  const trimWhere = trim > 0 ? 'where value_rank > ? and value_rank <= value_count - ?' : ''
  const trimParams = trim > 0 ? [trim, trim] : []
  const rows = db.prepare(`
    with evaluated as materialized (
      select rm.region_id, rm.union_id, rm.union_name, rm.player_id, rm.last_seen_at,
             exact_decimal(attrs.${first}) as attribute_first,
             exact_decimal(attrs.${second}) as attribute_second
      from ranking_members rm
      join member_latest_attributes attrs on attrs.player_id = rm.player_id
      where 1 = 1 ${filter.sql}
    ),
    scored as materialized (
      select *, exact_decimal_sum(attribute_first, attribute_second) as bonus_sum
      from evaluated
      where attribute_first is not null and attribute_second is not null
    ),
    valid as (
      select *, bonus_sum${rankColumns}
      from scored
    ),
    aggregated as (
      select region_id, union_id, max(union_name) as union_name,
             count(*) as member_count,
             exact_decimal_total(attribute_first) as total_attribute_first,
             exact_decimal_total(attribute_second) as total_attribute_second,
             max(last_seen_at) as recorded_at
      from valid
      ${trimWhere}
      group by region_id, union_id
    )
    select * from aggregated
  `).all(...filter.params, ...trimParams) as DatabaseRow[]
  const withSums = rows.map((row): DatabaseRow => ({
    ...row,
    total_bonus_sum: addExactDecimals(
      text(row.total_attribute_first),
      text(row.total_attribute_second),
    ),
  }))
  const orderedRows = withSums.sort((left, right) => {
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
    const firstValue = averageExactDecimal(row.total_attribute_first, memberCount)!
    const secondValue = averageExactDecimal(row.total_attribute_second, memberCount)!
    const sum = averageExactDecimal(row.total_bonus_sum, memberCount)!
    return {
      board: 'alliance_avg_bonus',
      ...common(row, query),
      avgBonusSum: sum,
      avgDamageBuff: firstValue,
      avgDamageReduction: secondValue,
      attributeMode,
      attributeFirst: firstValue,
      attributeSecond: secondValue,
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
  const { first, second } = combatColumns(attributeMode)
  ensureRankingBase(db)
  const filter = allianceFilter(query, 'rm.')
  const levelFilter = memberLevelFilter(query, 'rm.')
  const sortColumn = query.sort === 'buff'
    ? 'attribute_first'
    : query.sort === 'reduction'
      ? 'attribute_second'
      : 'bonus_sum'
  const tieFirst = sortColumn === 'attribute_first'
    ? ''
    : `, ${exactDecimalOrder('attribute_first', 'desc')}`
  const rows = db.prepare(`
    with evaluated as materialized (
      select rm.region_id, rm.union_id, rm.player_id, rm.player_name, rm.union_name,
             rm.last_power, rm.realm_id, rm.last_seen_at,
             exact_decimal(attrs.${first}) as attribute_first,
             exact_decimal(attrs.${second}) as attribute_second
      from ranking_members rm
      join member_latest_attributes attrs on attrs.player_id = rm.player_id
      where 1 = 1
      ${filter.sql}
      ${levelFilter.sql}
    ),
    scored as materialized (
      select *, exact_decimal_sum(attribute_first, attribute_second) as bonus_sum
      from evaluated
      where attribute_first is not null and attribute_second is not null
    )
    select region_id, union_id, player_id, player_name, union_name,
           last_power, realm_id, attribute_first, attribute_second,
           bonus_sum,
           last_seen_at as recorded_at, 1 as member_count
    from scored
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
  const requestedMode = parseRankingAttributeMode(query.attributeMode)
  if (isExtraRankingAttributeMode(requestedMode)) {
    return queryAllianceExtraAverage(db, query, extraRankingAttributeMode(requestedMode)!)
  }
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
  ensureRankingBase(db)
  const firstColumn = attributeMode === 'heal'
    ? 'strong_heal'
    : attributeMode === 'spirit' ? 'strong_spirit' : 'damage_buff'
  const secondColumn = attributeMode === 'heal'
    ? 'weak_heal'
    : attributeMode === 'spirit' ? 'weak_spirit' : 'damage_reduction'
  const filter = allianceFilter(query, 'rm.')
  const rows = trim === 0
    ? db.prepare(`
      with valid as materialized (
        select rm.region_id, rm.union_id, rm.union_name, rm.player_id, rm.last_seen_at,
               valid_attribute(attrs.${firstColumn}) as damage_buff,
               valid_attribute(attrs.${secondColumn}) as damage_reduction
        from ranking_members rm
        join member_latest_attributes attrs on attrs.player_id = rm.player_id
        where 1 = 1 ${filter.sql}
      ),
      aggregated as (
        select region_id, union_id, max(union_name) as union_name,
               count(*) as member_count,
               avg(damage_buff + damage_reduction) as avg_bonus_sum,
               avg(damage_buff) as avg_damage_buff,
               avg(damage_reduction) as avg_damage_reduction,
               max(last_seen_at) as recorded_at
        from valid
        where damage_buff is not null and damage_reduction is not null
        group by region_id, union_id
      )
      select * from aggregated
      order by ${orderColumn} desc, member_count desc, region_id asc, union_id asc
      limit ?
    `).all(...filter.params, query.limit) as DatabaseRow[]
    : db.prepare(`
    with valid as materialized (
        select rm.region_id, rm.union_id, rm.union_name, rm.player_id, rm.last_seen_at,
               valid_attribute(attrs.${firstColumn}) as damage_buff,
               valid_attribute(attrs.${secondColumn}) as damage_reduction
        from ranking_members rm
        join member_latest_attributes attrs on attrs.player_id = rm.player_id
        where 1 = 1 ${filter.sql}
      ),
    ranked as (
      select *, damage_buff + damage_reduction as bonus_sum,
             row_number() over (
               partition by region_id, union_id
               order by damage_buff + damage_reduction asc, player_id asc
             ) as value_rank,
             count(*) over (partition by region_id, union_id) as value_count
      from valid
      where damage_buff is not null and damage_reduction is not null
    ),
    aggregated as (
      select region_id, union_id, max(union_name) as union_name,
             count(*) as member_count,
             avg(bonus_sum) as avg_bonus_sum,
             avg(damage_buff) as avg_damage_buff,
             avg(damage_reduction) as avg_damage_reduction,
             max(last_seen_at) as recorded_at
      from ranked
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
  ensureRankingBase(db)
  const filter = allianceFilter(query)
  const rows = trim === 0
    ? db.prepare(`
      select region_id, union_id, max(union_name) as union_name,
             count(*) as member_count,
             avg(cast(realm_id as real)) as avg_level,
             max(cast(realm_id as real)) as max_level,
             max(last_seen_at) as recorded_at
      from ranking_members
      where realm_id is not null and cast(realm_id as real) > 0
      ${filter.sql}
      group by region_id, union_id
      order by avg_level desc, member_count desc, region_id asc, union_id asc
      limit ?
    `).all(...filter.params, query.limit) as DatabaseRow[]
    : db.prepare(`
    with valid as (
      select *, cast(realm_id as real) as role_level,
             row_number() over (
               partition by region_id, union_id
               order by cast(realm_id as real) asc, player_id asc
             ) as value_rank,
             count(*) over (partition by region_id, union_id) as value_count
      from ranking_members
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
  ensureRankingBase(db)
  const filter = allianceFilter(query)
  const levelFilter = memberLevelFilter(query)
  const rows = db.prepare(`
    select region_id, union_id, player_id, player_name, union_name,
           last_power, realm_id, last_seen_at as recorded_at, 1 as member_count
    from ranking_members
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
  if (isExtraRankingAttributeMode(attributeMode)) {
    return queryLeaderExtraAttribute(db, query, extraRankingAttributeMode(attributeMode)!)
  }
  const legacyMode = legacyPairedRankingMode(attributeMode)
  ensureRankingBase(db)
  const firstColumn = legacyMode === 'heal'
    ? 'strong_heal'
    : legacyMode === 'spirit' ? 'strong_spirit' : 'damage_buff'
  const secondColumn = legacyMode === 'heal'
    ? 'weak_heal'
    : legacyMode === 'spirit' ? 'weak_spirit' : 'damage_reduction'
  const filter = allianceFilter(query, 'rm.')
  const levelFilter = memberLevelFilter(query, 'rm.')
  const orderColumn = query.sort === 'buff' ? 'damage_buff' : query.sort === 'reduction' ? 'damage_reduction' : 'bonus_sum'
  const rows = db.prepare(`
    with valid as materialized (
      select rm.region_id, rm.union_id, rm.player_id, rm.player_name, rm.union_name,
             rm.last_power, rm.realm_id, rm.last_seen_at,
             valid_attribute(attrs.${firstColumn}) as damage_buff,
             valid_attribute(attrs.${secondColumn}) as damage_reduction
      from ranking_members rm
      join member_latest_attributes attrs on attrs.player_id = rm.player_id
      where 1 = 1
      ${filter.sql}
      ${levelFilter.sql}
    )
    select region_id, union_id, player_id, player_name, union_name,
           last_power, realm_id, damage_buff, damage_reduction,
           damage_buff + damage_reduction as bonus_sum,
           last_seen_at as recorded_at, 1 as member_count
    from valid
    where damage_buff is not null and damage_reduction is not null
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
  ensureRankingBase(db)
  const filter = allianceFilter(query, 'rm.')
  const levelFilter = memberLevelFilter(query, 'rm.')
  const attributeColumn = attributeMode === 'universe'
    ? 'universe_level'
    : 'divine_spinal_level'
  const rows = db.prepare(`
    with evaluated as materialized (
      select rm.region_id, rm.union_id, rm.player_id, rm.player_name, rm.union_name,
             rm.last_power, rm.realm_id, rm.last_seen_at,
             valid_attribute(attrs.${attributeColumn}) as attribute_value
      from ranking_members rm
      join member_latest_attributes attrs on attrs.player_id = rm.player_id
      where 1 = 1
      ${filter.sql}
      ${levelFilter.sql}
    )
    select region_id, union_id, player_id, player_name, union_name,
           last_power, realm_id, attribute_value,
           last_seen_at as recorded_at, 1 as member_count
    from evaluated
    where attribute_value is not null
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

const GROWTH_BASELINE_GRACE_DAYS = 3
const ZERO_SIGNED_DECIMAL: SignedDecimal = { coefficient: 0n, scale: 0 }

function shiftIsoDay(day: string, deltaDays: number): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!match) return null
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + deltaDays))
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10)
}

function tableColumnSet(db: DatabaseSync, table: string): Set<string> {
  try {
    return new Set((db.prepare(`pragma table_info(${table})`).all() as DatabaseRow[])
      .map((row) => text(row.name)))
  } catch {
    return new Set()
  }
}

const rankingBaseReady = new WeakSet<DatabaseSync>()

/**
 * Materialize the shared "current members" projection once per read connection
 * (i.e. once per database/WAL version). Every attribute board then scans a
 * compact ~209k row temp table instead of rebuilding the union-name window and
 * joining status×attributes for each query and filter.
 */
function ensureRankingBase(db: DatabaseSync) {
  if (rankingBaseReady.has(db)) return
  const unionColumns = tableColumnSet(db, 'union_power_history')
  if (unionColumns.size > 0) {
    // With a single max() aggregate, bare union_name comes from the latest row.
    db.exec(`
      create temp table latest_union_names as
      select region_id, union_id, union_name, max(recorded_at) as recorded_at
      from union_power_history
      where union_name is not null and union_name != ''
      group by region_id, union_id
    `)
  } else {
    db.exec(`
      create temp table latest_union_names (
        region_id integer, union_id text, union_name text, recorded_at text
      )
    `)
  }
  const attrColumns = tableColumnSet(db, 'member_latest_attributes')
  const hasAttrs = attrColumns.size > 0
  const attrUpdatedAt = hasAttrs && attrColumns.has('updated_at') ? 'attrs.updated_at' : 'null'
  db.exec(`
    create temp table ranking_members as
    select status.region_id, status.union_id, status.player_id, status.player_name,
           coalesce(lu.union_name, status.union_name) as union_name,
           status.last_power, status.realm_id,
           case
             when ${attrUpdatedAt} is not null and ${attrUpdatedAt} > status.last_seen_at
               then ${attrUpdatedAt}
             else status.last_seen_at
           end as last_seen_at,
           ${attrUpdatedAt} as attrs_updated_at
    from member_union_status as status
    ${hasAttrs ? 'left join member_latest_attributes as attrs on attrs.player_id = status.player_id' : ''}
    left join latest_union_names as lu
      on lu.region_id = status.region_id
     and lu.union_id = status.union_id
    where status.departed_at is null
  `)
  rankingBaseReady.add(db)
}

interface GrowthTrimItem {
  playerId: string
  first: SignedDecimal
  second?: SignedDecimal
  sum?: SignedDecimal
  metric: SignedDecimal
}

interface GrowthGroup {
  regionId: number
  unionId: string
  unionName: string
  memberCount: number
  totalFirst: SignedDecimal
  totalSecond: SignedDecimal
  totalSum: SignedDecimal
  latestSeen: string
  trimItems: GrowthTrimItem[] | null
}

/**
 * Alliance average attribute growth: for every current member subtract the
 * latest persisted attribute value from the snapshot nearest the cutoff day.
 * Members without a valid baseline are excluded; exact decimal strings keep
 * big integers and negative deltas intact.
 */
function queryAllianceGrowth(db: DatabaseSync, query: LocalRankingQuery): LocalRankingRow[] {
  const mode: RankingAttributeLabels = rankingAttributeLabels(query.attributeMode)
  const latestColumns = tableColumnSet(db, 'member_latest_attributes')
  const dailyColumns = tableColumnSet(db, 'member_daily_history')
  let latestFirst = ''
  let baseFirst = ''
  let latestSecond = ''
  let baseSecond = ''
  let paired = false
  if (mode.kind === 'paired') {
    paired = true
    const columns = mode.key === 'damage'
      ? ['damage_buff', 'damage_reduction']
      : mode.key === 'heal'
        ? ['strong_heal', 'weak_heal']
        : mode.key === 'spirit'
          ? ['strong_spirit', 'weak_spirit']
          : mode.key === 'parry'
            ? ['parry', 'reduce_parry']
            : ['breaking_armor', 'reduce_breaking_armor']
    if (!columns.every((column) => latestColumns.has(column) && dailyColumns.has(column))) return []
    latestFirst = `attrs.${columns[0]}`
    latestSecond = `attrs.${columns[1]}`
    baseFirst = `base.${columns[0]}`
    baseSecond = `base.${columns[1]}`
  } else if (mode.kind === 'scalar') {
    const column = mode.key === 'universe' ? 'universe_level' : 'divine_spinal_level'
    if (!latestColumns.has(column) || !dailyColumns.has(column)) return []
    latestFirst = `attrs.${column}`
    baseFirst = `base.${column}`
  } else {
    if (!latestColumns.has('extra_attributes') || !dailyColumns.has('extra_attributes')) return []
    latestFirst = extraAttributeValueExpression(mode, 'attrs.extra_attributes')
    baseFirst = extraAttributeValueExpression(mode, 'base.extra_attributes')
  }

  const growthDays = parseRankingGrowthDays(query.growthDays)
  const anchorRow = db.prepare('select max(updated_at) as anchor from member_latest_attributes').get() as DatabaseRow | undefined
  const anchorMatch = /^(\d{4}-\d{2}-\d{2})/.exec(text(anchorRow?.anchor))
  if (!anchorMatch) return []
  const cutoffDay = shiftIsoDay(anchorMatch[1], -growthDays)
  const earliestDay = cutoffDay ? shiftIsoDay(cutoffDay, -GROWTH_BASELINE_GRACE_DAYS) : null
  if (!cutoffDay || !earliestDay) return []

  ensureRankingBase(db)
  const filter = allianceFilter(query, 'rm.')
  const trim = Math.max(0, Math.min(20, Math.trunc(query.trim || 0)))
  const rows = db.prepare(`
    with growth_members as materialized (
      select rm.region_id, rm.union_id, rm.player_id, rm.union_name,
             rm.attrs_updated_at as updated_at, rm.last_seen_at as last_seen_at,
             ${latestFirst} as latest_first,
             ${baseFirst} as base_first,
             base.recorded_day as baseline_day
             ${paired ? `, ${latestSecond} as latest_second, ${baseSecond} as base_second` : ''}
      from ranking_members as rm
      join member_latest_attributes as attrs on attrs.player_id = rm.player_id
      join member_daily_history as base on base.rowid = (
        select d.rowid from member_daily_history as d
        where d.player_id = rm.player_id
          and d.recorded_day <= ? and d.recorded_day >= ?
        order by d.recorded_day desc
        limit 1
      )
      where 1 = 1
      ${filter.sql}
    )
    select region_id, union_id, player_id, union_name, updated_at, last_seen_at,
           latest_first, base_first
           ${paired ? ', latest_second, base_second' : ''}
    from growth_members
  `).all(cutoffDay, earliestDay, ...filter.params) as DatabaseRow[]

  const groups = new Map<string, GrowthGroup>()
  for (const row of rows) {
    const first = exactDecimalDifference(text(row.latest_first), text(row.base_first))
    if (!first) continue
    let second: SignedDecimal | undefined
    let sum: SignedDecimal | undefined
    if (paired) {
      const secondDelta = exactDecimalDifference(text(row.latest_second), text(row.base_second))
      if (!secondDelta) continue
      second = secondDelta
      sum = addSignedDecimals(first, second)
    }
    const groupKey = `${number(row.region_id)}:${text(row.union_id)}`
    let group = groups.get(groupKey)
    if (!group) {
      group = {
        regionId: number(row.region_id),
        unionId: text(row.union_id),
        unionName: text(row.union_name),
        memberCount: 0,
        totalFirst: ZERO_SIGNED_DECIMAL,
        totalSecond: ZERO_SIGNED_DECIMAL,
        totalSum: ZERO_SIGNED_DECIMAL,
        latestSeen: '',
        trimItems: trim > 0 ? [] : null,
      }
      groups.set(groupKey, group)
    }
    group.memberCount += 1
    group.totalFirst = addSignedDecimals(group.totalFirst, first)
    if (paired) {
      group.totalSecond = addSignedDecimals(group.totalSecond, second!)
      group.totalSum = addSignedDecimals(group.totalSum, sum!)
    }
    const seen = text(row.updated_at) || text(row.last_seen_at)
    if (seen > group.latestSeen) group.latestSeen = seen
    if (group.trimItems) {
      group.trimItems.push({
        playerId: text(row.player_id),
        first,
        ...(paired ? { second, sum } : {}),
        metric: paired ? sum! : first,
      })
    }
  }

  let activeGroups = [...groups.values()].filter((group) => group.memberCount > 0)
  if (trim > 0) {
    const keptGroups: GrowthGroup[] = []
    for (const group of activeGroups) {
      const items = [...(group.trimItems || [])].sort((left, right) => {
        const order = compareSignedDecimalMeans(left.metric, 1, right.metric, 1)
        if (order) return order
        if (left.playerId < right.playerId) return -1
        if (left.playerId > right.playerId) return 1
        return 0
      })
      const selected = items.slice(trim, Math.max(trim, items.length - trim))
      if (!selected.length) continue
      let totalFirst = ZERO_SIGNED_DECIMAL
      let totalSecond = ZERO_SIGNED_DECIMAL
      let totalSum = ZERO_SIGNED_DECIMAL
      for (const item of selected) {
        totalFirst = addSignedDecimals(totalFirst, item.first)
        if (paired) {
          totalSecond = addSignedDecimals(totalSecond, item.second!)
          totalSum = addSignedDecimals(totalSum, item.sum!)
        }
      }
      keptGroups.push({
        ...group,
        memberCount: selected.length,
        totalFirst,
        totalSecond,
        totalSum,
        trimItems: null,
      })
    }
    activeGroups = keptGroups
  }

  const sort = query.sort || 'sum'
  const totalForSort = (group: GrowthGroup) => {
    if (!paired) return group.totalFirst
    if (sort === 'buff') return group.totalFirst
    if (sort === 'reduction') return group.totalSecond
    return group.totalSum
  }
  activeGroups.sort((left, right) => {
    const meanOrder = compareSignedDecimalMeans(
      totalForSort(left), left.memberCount, totalForSort(right), right.memberCount,
    )
    const leftUnionId = left.unionId
    const rightUnionId = right.unionId
    let unionIdOrder = 0
    if (leftUnionId < rightUnionId) unionIdOrder = -1
    if (leftUnionId > rightUnionId) unionIdOrder = 1
    return -meanOrder
      || right.memberCount - left.memberCount
      || left.regionId - right.regionId
      || unionIdOrder
  })

  return activeGroups.slice(0, query.limit).map((group) => {
    const commonRow = {
      region_id: group.regionId,
      union_id: group.unionId,
      union_name: group.unionName,
      member_count: group.memberCount,
      recorded_at: group.latestSeen,
    }
    const avgFirst = formatSignedDecimalAverage(group.totalFirst, group.memberCount) ?? '0'
    if (!paired) {
      return {
        board: 'alliance_avg_bonus_growth',
        ...common(commonRow, query),
        growthDays,
        attributeMode: mode.key,
        attributeValue: avgFirst,
      }
    }
    const avgSecond = formatSignedDecimalAverage(group.totalSecond, group.memberCount) ?? '0'
    const avgSum = formatSignedDecimalAverage(group.totalSum, group.memberCount) ?? '0'
    return {
      board: 'alliance_avg_bonus_growth',
      ...common(commonRow, query),
      growthDays,
      attributeMode: mode.key,
      attributeFirst: avgFirst,
      attributeSecond: avgSecond,
      attributeSum: avgSum,
      attributeValue: sort === 'buff' ? avgFirst : sort === 'reduction' ? avgSecond : avgSum,
    }
  })
}

export function queryLocalRankings(
  dbPath: string,
  query: LocalRankingQuery,
): LocalRankingRow[] {
  if (!fs.existsSync(dbPath)) return []
  const normalizedQuery = {
    ...query,
    growthDays: parseRankingGrowthDays(query.growthDays),
    limit: Math.max(1, Math.min(100, Math.trunc(query.limit || 100))),
  }
  const db = getReadDatabase(dbPath)
  if (normalizedQuery.board === 'leader_power') return queryLeaderPower(db, normalizedQuery)
  if (normalizedQuery.board === 'leader_bonus') return queryLeaderBonus(db, normalizedQuery)
  if (normalizedQuery.board === 'alliance_power') return queryAlliancePower(db, normalizedQuery)

  const sizes = rankedAllianceSizes(db)
  const allianceFilter = intersectRankingAllianceFilters(normalizedQuery.allianceFilter, {
    mode: 'include', keys: [...sizes.keys()],
  })
  if (!allianceFilter?.keys.length) return []
  const eligibleQuery = { ...normalizedQuery, allianceFilter }
  const rows = normalizedQuery.board === 'alliance_avg_bonus'
    ? queryAllianceBonus(db, eligibleQuery)
    : normalizedQuery.board === 'alliance_avg_bonus_growth'
      ? queryAllianceGrowth(db, eligibleQuery)
      : queryAllianceLevel(db, eligibleQuery)
  return rows.map(row => ({
    ...row,
    sampleCount: row.memberCount,
    memberCount: sizes.get(`${row.regionId}:${row.unionId}`)!,
  }))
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
