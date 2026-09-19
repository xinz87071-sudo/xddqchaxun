import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'

const POWER_PATTERN = /^\d+$/
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

const ATTRIBUTE_COLUMNS = [
  'damage_buff',
  'damage_reduction',
  'strong_heal',
  'weak_heal',
  'strong_spirit',
  'weak_spirit',
] as const

type AttributeColumn = (typeof ATTRIBUTE_COLUMNS)[number]

const LEVEL_COLUMNS = [
  'universe_level',
  'universe_puzzle_level',
  'divine_spinal_level',
] as const

interface DailyRow {
  player_id: string
  recorded_day: string
  recorded_at: string
  region_id: number
  union_id: string
  server_id: number | null
  player_name: string | null
  union_name: string | null
  fight_power: string
  realm_id: number | null
  position: string | null
  rate: string | null
  universe_level: number | null
  universe_puzzle_level: number | null
  divine_spinal_level: number | null
}

interface AttributeRow extends Record<AttributeColumn, string | null> {
  player_id: string
  server_id: number | null
  region_id: number
  union_id: string
  player_name: string | null
  union_name: string | null
  universe_level: number | null
  universe_puzzle_level: number | null
  divine_spinal_level: number | null
  source_at: string
  source_kind: 'member-latest-source-day' | 'member-attr-history-source-day'
}

interface ProjectionRow {
  source: DailyRow
  previousPower: string | null
  projectedPower: string
  formulaKind: 'delta-from-previous-day' | 'same-as-source-missing-previous'
  attributes: AttributeRow | null
}

interface ExistingRun {
  migration_id: string
  source_players: number
  missing_previous: number
  target_existing_before: number
  target_only_preserved: number
  status_rows_updated: number
  attributes_restored: number
  attributes_missing_source: number
  applied_at: string
}

export interface MemberDailyProjectionOptions {
  dbPath: string
  migrationId: string
  previousDay: string
  sourceDay: string
  targetDay: string
  appliedAt: string
}

export interface MemberDailyProjectionReport {
  migrationId: string
  previousDay: string
  sourceDay: string
  targetDay: string
  appliedAt: string
  alreadyApplied: boolean
  projectedPlayers: number
  missingPreviousDay: number
  targetExistingBefore: number
  targetOnlyPreserved: number
  statusRowsUpdated: number
  attributesRestored: number
  attributesMissingSource: number
  integrityCheck: string
}

function assertOptions(options: MemberDailyProjectionOptions) {
  if (!options.dbPath.trim()) throw new Error('dbPath is required')
  if (!options.migrationId.trim()) throw new Error('migrationId is required')
  for (const [label, day] of [
    ['previousDay', options.previousDay],
    ['sourceDay', options.sourceDay],
    ['targetDay', options.targetDay],
  ] as const) {
    if (!DAY_PATTERN.test(day)) throw new Error(`${label} must use YYYY-MM-DD`)
  }
  if (!(options.previousDay < options.sourceDay && options.sourceDay < options.targetDay)) {
    throw new Error('projection days must be strictly increasing')
  }
}

function tableExists(db: DatabaseSync, table: string) {
  return db.prepare(`
    select 1 from sqlite_master where type = 'table' and name = ? limit 1
  `).get(table) !== undefined
}

function tableColumns(db: DatabaseSync, table: string) {
  return new Set(
    (db.prepare(`pragma table_info(${table})`).all() as unknown as Array<{ name: string }>)
      .map((column) => column.name),
  )
}

function optionalColumnExpressions(
  db: DatabaseSync,
  table: string,
  prefix: string,
  columns: readonly string[],
) {
  const available = tableColumns(db, table)
  const qualifiedPrefix = prefix ? `${prefix}.` : ''
  return columns
    .map((column) => available.has(column) ? `${qualifiedPrefix}${column}` : `null as ${column}`)
    .join(', ')
}

function normalizeLevel(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === '') return null
  const number = Number(value)
  return Number.isInteger(number) && number >= 0 ? number : null
}

function loadDailyRows(db: DatabaseSync, day: string): DailyRow[] {
  const levelSelect = optionalColumnExpressions(db, 'member_daily_history', 'daily', LEVEL_COLUMNS)
  return db.prepare(`
    select player_id, recorded_day, recorded_at, region_id, union_id, server_id,
           player_name, union_name, fight_power, realm_id, position, rate,
           ${levelSelect}
    from member_daily_history as daily
    where daily.recorded_day = ?
    order by player_id
  `).all(day) as unknown as DailyRow[]
}

function attributeKey(playerId: string, regionId: number, unionId: string) {
  return `${playerId}\u0000${regionId}\u0000${unionId}`
}

function hasCompleteAttributes(row: Record<string, unknown>) {
  return ATTRIBUTE_COLUMNS.every((column) => {
    const value = row[column]
    return value !== null && value !== undefined && String(value).trim() !== ''
  })
}

function normalizeAttributeRow(
  row: Record<string, unknown>,
  sourceKind: AttributeRow['source_kind'],
  sourceAtColumn: 'updated_at' | 'recorded_at',
): AttributeRow {
  return {
    player_id: String(row.player_id),
    server_id: row.server_id === null ? null : Number(row.server_id),
    region_id: Number(row.region_id),
    union_id: String(row.union_id),
    player_name: row.player_name === null ? null : String(row.player_name),
    union_name: row.union_name === null ? null : String(row.union_name),
    damage_buff: row.damage_buff === null ? null : String(row.damage_buff),
    damage_reduction: row.damage_reduction === null ? null : String(row.damage_reduction),
    strong_heal: row.strong_heal === null ? null : String(row.strong_heal),
    weak_heal: row.weak_heal === null ? null : String(row.weak_heal),
    strong_spirit: row.strong_spirit === null ? null : String(row.strong_spirit),
    weak_spirit: row.weak_spirit === null ? null : String(row.weak_spirit),
    universe_level: normalizeLevel(row.universe_level),
    universe_puzzle_level: normalizeLevel(row.universe_puzzle_level),
    divine_spinal_level: normalizeLevel(row.divine_spinal_level),
    source_at: String(row[sourceAtColumn]),
    source_kind: sourceKind,
  }
}

function loadSourceDayAttributes(db: DatabaseSync, sourceDay: string) {
  const result = new Map<string, AttributeRow>()
  if (tableExists(db, 'member_attr_history')) {
    const historyLevelSelect = optionalColumnExpressions(db, 'member_attr_history', 'history', LEVEL_COLUMNS)
    const historyRows = db.prepare(`
      with ranked as (
        select history.player_id, history.server_id, history.region_id,
               history.union_id, history.player_name, history.union_name,
               history.damage_buff, history.damage_reduction,
               history.strong_heal, history.weak_heal,
               history.strong_spirit, history.weak_spirit,
               ${historyLevelSelect},
               history.recorded_at,
               row_number() over (
                 partition by history.player_id, history.region_id, history.union_id
                 order by history.recorded_at desc
               ) as source_rank
        from member_attr_history as history
        inner join member_daily_history as daily
          on daily.player_id = history.player_id
         and daily.region_id = history.region_id
         and daily.union_id = history.union_id
         and daily.recorded_day = ?
        where substr(history.recorded_at, 1, 10) = ? and history.ok = 1
          and coalesce(trim(history.damage_buff), '') <> ''
          and coalesce(trim(history.damage_reduction), '') <> ''
          and coalesce(trim(history.strong_heal), '') <> ''
          and coalesce(trim(history.weak_heal), '') <> ''
          and coalesce(trim(history.strong_spirit), '') <> ''
          and coalesce(trim(history.weak_spirit), '') <> ''
      )
      select player_id, server_id, region_id, union_id, player_name, union_name,
             damage_buff, damage_reduction, strong_heal, weak_heal,
             strong_spirit, weak_spirit, universe_level,
             universe_puzzle_level, divine_spinal_level, recorded_at
      from ranked
      where source_rank = 1
    `).iterate(sourceDay, sourceDay) as unknown as Iterable<Record<string, unknown>>
    for (const row of historyRows) {
      const normalized = normalizeAttributeRow(row, 'member-attr-history-source-day', 'recorded_at')
      const key = attributeKey(normalized.player_id, normalized.region_id, normalized.union_id)
      if (!result.has(key)) result.set(key, normalized)
    }
  }

  const latestLevelSelect = optionalColumnExpressions(db, 'member_latest_attributes', 'attrs', LEVEL_COLUMNS)
  const latestRows = db.prepare(`
    select player_id, server_id, region_id, union_id, player_name, union_name,
           damage_buff, damage_reduction, strong_heal, weak_heal,
           strong_spirit, weak_spirit, ${latestLevelSelect}, updated_at
    from member_latest_attributes as attrs
    where substr(updated_at, 1, 10) = ? and coalesce(last_error, '') = ''
      and exists (
        select 1 from member_daily_history as daily
        where daily.recorded_day = ?
          and daily.player_id = attrs.player_id
          and daily.region_id = attrs.region_id
          and daily.union_id = attrs.union_id
      )
  `).iterate(sourceDay, sourceDay) as unknown as Iterable<Record<string, unknown>>
  for (const row of latestRows) {
    if (!hasCompleteAttributes(row)) continue
    const normalized = normalizeAttributeRow(row, 'member-latest-source-day', 'updated_at')
    const key = attributeKey(normalized.player_id, normalized.region_id, normalized.union_id)
    if (!result.has(key)) result.set(key, normalized)
  }
  return result
}

function parsePower(value: string, label: string) {
  if (!POWER_PATTERN.test(value)) throw new Error(`${label} contains non-decimal power`)
  return BigInt(value)
}

function buildProjection(
  sourceRows: DailyRow[],
  previousRows: DailyRow[],
  attributes: Map<string, AttributeRow>,
): ProjectionRow[] {
  const previousByPlayer = new Map(previousRows.map((row) => [row.player_id, row]))
  return sourceRows.map((source) => {
    const sourcePower = parsePower(source.fight_power, 'source day')
    const previous = previousByPlayer.get(source.player_id)
    if (!previous) {
      return {
        source,
        previousPower: null,
        projectedPower: sourcePower.toString(),
        formulaKind: 'same-as-source-missing-previous',
        attributes: attributes.get(attributeKey(source.player_id, source.region_id, source.union_id)) ?? null,
      }
    }
    const projected = sourcePower * 2n - parsePower(previous.fight_power, 'previous day')
    if (projected < 0n) throw new Error('negative projection detected; no rows were written')
    return {
      source,
      previousPower: previous.fight_power,
      projectedPower: projected.toString(),
      formulaKind: 'delta-from-previous-day',
      attributes: attributes.get(attributeKey(source.player_id, source.region_id, source.union_id)) ?? null,
    }
  })
}

function ensureAuditTables(db: DatabaseSync) {
  db.exec(`
    create table if not exists member_daily_projection_runs (
      migration_id text primary key,
      previous_day text not null,
      source_day text not null,
      target_day text not null,
      source_players integer not null,
      missing_previous integer not null,
      target_existing_before integer not null,
      target_only_preserved integer not null,
      status_rows_updated integer not null,
      attributes_restored integer not null,
      attributes_missing_source integer not null,
      applied_at text not null
    );
    create table if not exists member_daily_projection_audit (
      migration_id text not null,
      player_id text not null,
      target_day text not null,
      source_day text not null,
      previous_day text not null,
      source_power text not null,
      previous_power text,
      projected_power text not null,
      formula_kind text not null check (
        formula_kind in ('delta-from-previous-day', 'same-as-source-missing-previous')
      ),
      attrs_source_kind text,
      attrs_source_at text,
      applied_at text not null,
      primary key (migration_id, player_id)
    );
  `)
}

function existingRun(db: DatabaseSync, migrationId: string): ExistingRun | null {
  if (!tableExists(db, 'member_daily_projection_runs')) return null
  return (db.prepare(`
    select migration_id, source_players, missing_previous, target_existing_before,
           target_only_preserved, status_rows_updated, attributes_restored,
           attributes_missing_source, applied_at
    from member_daily_projection_runs
    where migration_id = ?
  `).get(migrationId) as unknown as ExistingRun | undefined) ?? null
}

function reportFromExisting(
  options: MemberDailyProjectionOptions,
  run: ExistingRun,
): MemberDailyProjectionReport {
  return {
    migrationId: options.migrationId,
    previousDay: options.previousDay,
    sourceDay: options.sourceDay,
    targetDay: options.targetDay,
    appliedAt: run.applied_at,
    alreadyApplied: true,
    projectedPlayers: Number(run.source_players),
    missingPreviousDay: Number(run.missing_previous),
    targetExistingBefore: Number(run.target_existing_before),
    targetOnlyPreserved: Number(run.target_only_preserved),
    statusRowsUpdated: Number(run.status_rows_updated),
    attributesRestored: Number(run.attributes_restored),
    attributesMissingSource: Number(run.attributes_missing_source),
    integrityCheck: String(dbIntegrityCheck(options.dbPath)),
  }
}

function dbIntegrityCheck(dbPath: string) {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db.prepare('pragma integrity_check').get() as Record<string, unknown> | undefined
    return row ? String(Object.values(row)[0]) : 'missing-result'
  } finally {
    db.close()
  }
}

function statementChanges(statement: StatementSync, ...values: SQLInputValue[]) {
  return Number(statement.run(...values).changes)
}

function verifyCompletedProjection(
  db: DatabaseSync,
  options: MemberDailyProjectionOptions,
  run: ExistingRun,
) {
  const sourceRows = loadDailyRows(db, options.sourceDay)
  if (sourceRows.length !== Number(run.source_players)) {
    throw new Error('completed projection verification failed: source row count changed')
  }
  const projection = buildProjection(
    sourceRows,
    loadDailyRows(db, options.previousDay),
    new Map<string, AttributeRow>(),
  )
  const targetRows = loadDailyRows(db, options.targetDay)
  if (targetRows.length !== projection.length + Number(run.target_only_preserved)) {
    throw new Error('completed projection verification failed: target row count changed')
  }
  const targetByPlayer = new Map(targetRows.map((row) => [row.player_id, row.fight_power]))
  const auditRows = db.prepare(`
    select player_id, projected_power
    from member_daily_projection_audit
    where migration_id = ?
  `).all(options.migrationId) as unknown as Array<{ player_id: string; projected_power: string }>
  if (auditRows.length !== projection.length) {
    throw new Error('completed projection verification failed: audit row count changed')
  }
  const auditByPlayer = new Map(auditRows.map((row) => [row.player_id, row.projected_power]))
  for (const row of projection) {
    if (
      targetByPlayer.get(row.source.player_id) !== row.projectedPower
      || auditByPlayer.get(row.source.player_id) !== row.projectedPower
    ) {
      throw new Error('completed projection verification failed: projected power changed')
    }
  }
}

export function applyMemberDailyProjection(
  options: MemberDailyProjectionOptions,
): MemberDailyProjectionReport {
  assertOptions(options)
  const db = new DatabaseSync(options.dbPath)
  db.exec('pragma busy_timeout = 30000')
  let transactionActive = false
  try {
    db.exec('begin immediate')
    transactionActive = true
    const completed = existingRun(db, options.migrationId)
    if (completed) {
      verifyCompletedProjection(db, options, completed)
      db.exec('commit')
      transactionActive = false
      return reportFromExisting(options, completed)
    }

    const sourceRows = loadDailyRows(db, options.sourceDay)
    if (sourceRows.length === 0) throw new Error('source day has no member rows')
    const previousRows = loadDailyRows(db, options.previousDay)
    const targetRowsBefore = loadDailyRows(db, options.targetDay)
    const sourceIds = new Set(sourceRows.map((row) => row.player_id))
    const targetOnlyIds = new Set(
      targetRowsBefore.filter((row) => !sourceIds.has(row.player_id)).map((row) => row.player_id),
    )
    const projection = buildProjection(
      sourceRows,
      previousRows,
      loadSourceDayAttributes(db, options.sourceDay),
    )
    const missingPrevious = projection.filter((row) => row.previousPower === null).length
    const attributesMissingSource = projection.filter((row) => row.attributes === null).length

    ensureAuditTables(db)
      const dailyHasLevels = LEVEL_COLUMNS.every((column) => tableColumns(db, 'member_daily_history').has(column))
      const upsertDaily = db.prepare(dailyHasLevels ? `
        insert into member_daily_history (
          player_id, recorded_day, recorded_at, region_id, union_id, server_id,
          player_name, union_name, fight_power, realm_id, position, rate,
          universe_level, universe_puzzle_level, divine_spinal_level
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(player_id, recorded_day) do update set
          recorded_at=excluded.recorded_at,
          region_id=excluded.region_id,
          union_id=excluded.union_id,
          server_id=excluded.server_id,
          player_name=excluded.player_name,
          union_name=excluded.union_name,
          fight_power=excluded.fight_power,
          realm_id=excluded.realm_id,
          position=excluded.position,
          rate=excluded.rate,
          universe_level=coalesce(excluded.universe_level, member_daily_history.universe_level),
          universe_puzzle_level=coalesce(excluded.universe_puzzle_level, member_daily_history.universe_puzzle_level),
          divine_spinal_level=coalesce(excluded.divine_spinal_level, member_daily_history.divine_spinal_level)
      ` : `
        insert into member_daily_history (
          player_id, recorded_day, recorded_at, region_id, union_id, server_id,
          player_name, union_name, fight_power, realm_id, position, rate
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(player_id, recorded_day) do update set
          recorded_at=excluded.recorded_at,
          region_id=excluded.region_id,
          union_id=excluded.union_id,
          server_id=excluded.server_id,
          player_name=excluded.player_name,
          union_name=excluded.union_name,
          fight_power=excluded.fight_power,
          realm_id=excluded.realm_id,
          position=excluded.position,
          rate=excluded.rate
      `)
      const updateStatus = db.prepare(`
        update member_union_status
        set server_id = ?, player_name = ?, union_name = ?, last_power = ?,
            realm_id = ?, position = ?, rate = ?, last_seen_at = ?
        where player_id = ? and region_id = ? and union_id = ? and departed_at is null
      `)
      const insertMissingStatus = db.prepare(`
        insert into member_union_status (
          region_id, union_id, player_id, server_id, player_name, union_name,
          last_power, realm_id, position, rate, first_seen_at, last_seen_at, departed_at
        )
        select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null
        where not exists (
          select 1 from member_union_status
          where player_id = ? and departed_at is null
        )
        on conflict(region_id, union_id, player_id) do nothing
      `)
      const latestHasLevels = LEVEL_COLUMNS.every((column) => tableColumns(db, 'member_latest_attributes').has(column))
      const upsertAttributes = db.prepare(latestHasLevels ? `
        insert into member_latest_attributes (
          player_id, server_id, region_id, union_id, player_name, union_name,
          damage_buff, damage_reduction, strong_heal, weak_heal,
          strong_spirit, weak_spirit, universe_level, universe_puzzle_level,
          divine_spinal_level, updated_at, last_error
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
        on conflict(player_id) do update set
          server_id=excluded.server_id,
          region_id=excluded.region_id,
          union_id=excluded.union_id,
          player_name=excluded.player_name,
          union_name=excluded.union_name,
          damage_buff=excluded.damage_buff,
          damage_reduction=excluded.damage_reduction,
          strong_heal=excluded.strong_heal,
          weak_heal=excluded.weak_heal,
          strong_spirit=excluded.strong_spirit,
          weak_spirit=excluded.weak_spirit,
          universe_level=coalesce(excluded.universe_level, member_latest_attributes.universe_level),
          universe_puzzle_level=coalesce(excluded.universe_puzzle_level, member_latest_attributes.universe_puzzle_level),
          divine_spinal_level=coalesce(excluded.divine_spinal_level, member_latest_attributes.divine_spinal_level),
          updated_at=excluded.updated_at,
          last_error=''
      ` : `
        insert into member_latest_attributes (
          player_id, server_id, region_id, union_id, player_name, union_name,
          damage_buff, damage_reduction, strong_heal, weak_heal,
          strong_spirit, weak_spirit, updated_at, last_error
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
        on conflict(player_id) do update set
          server_id=excluded.server_id,
          region_id=excluded.region_id,
          union_id=excluded.union_id,
          player_name=excluded.player_name,
          union_name=excluded.union_name,
          damage_buff=excluded.damage_buff,
          damage_reduction=excluded.damage_reduction,
          strong_heal=excluded.strong_heal,
          weak_heal=excluded.weak_heal,
          strong_spirit=excluded.strong_spirit,
          weak_spirit=excluded.weak_spirit,
          updated_at=excluded.updated_at,
          last_error=''
      `)
      const insertAudit = db.prepare(`
        insert into member_daily_projection_audit (
          migration_id, player_id, target_day, source_day, previous_day,
          source_power, previous_power, projected_power, formula_kind,
          attrs_source_kind, attrs_source_at, applied_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)

      let statusRowsUpdated = 0
      let attributesRestored = 0
      for (const row of projection) {
        const source = row.source
        const levelValues = LEVEL_COLUMNS.map((column) =>
          row.attributes?.[column] ?? source[column] ?? null,
        )
        upsertDaily.run(
          ...(dailyHasLevels
            ? [
                source.player_id,
                options.targetDay,
                options.appliedAt,
                source.region_id,
                source.union_id,
                source.server_id,
                source.player_name,
                source.union_name,
                row.projectedPower,
                source.realm_id,
                source.position,
                source.rate,
                ...levelValues,
              ]
            : [
                source.player_id,
                options.targetDay,
                options.appliedAt,
                source.region_id,
                source.union_id,
                source.server_id,
                source.player_name,
                source.union_name,
                row.projectedPower,
                source.realm_id,
                source.position,
                source.rate,
              ]) as SQLInputValue[],
        )
        const statusUpdated = statementChanges(
          updateStatus,
          source.server_id,
          source.player_name,
          source.union_name,
          row.projectedPower,
          source.realm_id,
          source.position,
          source.rate,
          options.appliedAt,
          source.player_id,
          source.region_id,
          source.union_id,
        )
        statusRowsUpdated += statusUpdated
        if (statusUpdated === 0) {
          statusRowsUpdated += statementChanges(
            insertMissingStatus,
            source.region_id,
            source.union_id,
            source.player_id,
            source.server_id,
            source.player_name,
            source.union_name,
            row.projectedPower,
            source.realm_id,
            source.position,
            source.rate,
            source.recorded_at,
            options.appliedAt,
            source.player_id,
          )
        }
        if (row.attributes) {
          const attrs = row.attributes
          upsertAttributes.run(
            ...(latestHasLevels
              ? [
                  source.player_id,
                  source.server_id,
                  source.region_id,
                  source.union_id,
                  source.player_name,
                  source.union_name,
                  attrs.damage_buff,
                  attrs.damage_reduction,
                  attrs.strong_heal,
                  attrs.weak_heal,
                  attrs.strong_spirit,
                  attrs.weak_spirit,
                  attrs.universe_level,
                  attrs.universe_puzzle_level,
                  attrs.divine_spinal_level,
                  options.appliedAt,
                ]
              : [
                  source.player_id,
                  source.server_id,
                  source.region_id,
                  source.union_id,
                  source.player_name,
                  source.union_name,
                  attrs.damage_buff,
                  attrs.damage_reduction,
                  attrs.strong_heal,
                  attrs.weak_heal,
                  attrs.strong_spirit,
                  attrs.weak_spirit,
                  options.appliedAt,
                ]) as SQLInputValue[],
          )
          attributesRestored += 1
        }
        insertAudit.run(
          options.migrationId,
          source.player_id,
          options.targetDay,
          options.sourceDay,
          options.previousDay,
          source.fight_power,
          row.previousPower,
          row.projectedPower,
          row.formulaKind,
          row.attributes?.source_kind ?? null,
          row.attributes?.source_at ?? null,
          options.appliedAt,
        )
      }

      const targetRowsAfter = loadDailyRows(db, options.targetDay)
      const targetByPlayer = new Map(targetRowsAfter.map((row) => [row.player_id, row]))
      for (const row of projection) {
        if (targetByPlayer.get(row.source.player_id)?.fight_power !== row.projectedPower) {
          throw new Error('target-day formula verification failed')
        }
      }
      const targetOnlyAfter = targetRowsAfter.filter((row) => targetOnlyIds.has(row.player_id)).length
      if (targetOnlyAfter !== targetOnlyIds.size) {
        throw new Error('target-only player preservation verification failed')
      }

      db.prepare(`
        insert into member_daily_projection_runs (
          migration_id, previous_day, source_day, target_day, source_players,
          missing_previous, target_existing_before, target_only_preserved,
          status_rows_updated, attributes_restored, attributes_missing_source, applied_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        options.migrationId,
        options.previousDay,
        options.sourceDay,
        options.targetDay,
        projection.length,
        missingPrevious,
        targetRowsBefore.length,
        targetOnlyIds.size,
        statusRowsUpdated,
        attributesRestored,
        attributesMissingSource,
        options.appliedAt,
      )
      const integrity = db.prepare('pragma integrity_check').get() as Record<string, unknown> | undefined
      const integrityCheck = integrity ? String(Object.values(integrity)[0]) : 'missing-result'
      if (integrityCheck !== 'ok') throw new Error(`database integrity check failed: ${integrityCheck}`)
      db.exec('commit')
      transactionActive = false
      return {
        migrationId: options.migrationId,
        previousDay: options.previousDay,
        sourceDay: options.sourceDay,
        targetDay: options.targetDay,
        appliedAt: options.appliedAt,
        alreadyApplied: false,
        projectedPlayers: projection.length,
        missingPreviousDay: missingPrevious,
        targetExistingBefore: targetRowsBefore.length,
        targetOnlyPreserved: targetOnlyIds.size,
        statusRowsUpdated,
        attributesRestored,
        attributesMissingSource,
        integrityCheck,
      }
  } catch (error) {
    if (transactionActive) db.exec('rollback')
    throw error
  } finally {
    db.close()
  }
}
