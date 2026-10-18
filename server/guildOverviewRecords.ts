import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  OverviewRecord,
  OverviewRecordInput,
  OverviewRecordSummary,
} from '../shared/guildOverviewRecords.ts'

export interface OverviewRecordTarget {
  regionId: number
  unionId: string
}

export type StoredOverviewRecord = OverviewRecord<unknown>

export class GuildOverviewRecordStorageError extends Error {
  readonly code: 'invalid' | 'not_found' | 'duplicate' | 'storage_failure'

  constructor(code: GuildOverviewRecordStorageError['code']) {
    super(code)
    this.name = 'GuildOverviewRecordStorageError'
    this.code = code
  }
}

interface DatabaseRecord extends OverviewRecordSummary {
  guildRegionId: number
  guildUnionId: string
  snapshotJson: string | null
}

const CREATE_SCHEMA = `
CREATE TABLE IF NOT EXISTS guild_overview_records (
  region_id INTEGER NOT NULL,
  union_id TEXT NOT NULL,
  id TEXT NOT NULL,
  activity TEXT NOT NULL,
  label TEXT NOT NULL,
  start_date TEXT,
  end_date TEXT,
  season_name TEXT,
  season_start_date TEXT,
  season_end_date TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  queried_at TEXT,
  legacy INTEGER NOT NULL CHECK (legacy IN (0, 1)),
  snapshot_json TEXT,
  snapshot_hash TEXT,
  PRIMARY KEY (region_id, union_id, id)
);
CREATE INDEX IF NOT EXISTS guild_overview_records_order
  ON guild_overview_records(region_id, union_id, activity, start_date, updated_at);
CREATE INDEX IF NOT EXISTS guild_overview_records_snapshot_hash
  ON guild_overview_records(region_id, union_id, activity, snapshot_hash);
`

function summaryOf(row: DatabaseRecord): OverviewRecordSummary {
  const {
    guildRegionId: _guildRegionId,
    guildUnionId: _guildUnionId,
    snapshotJson: _snapshotJson,
    ...summary
  } = row
  return summary
}

function parseRow(row: Record<string, unknown>): DatabaseRecord {
  if (typeof row.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(row.id)
    || typeof row.activity !== 'string'
    || typeof row.label !== 'string'
    || typeof row.created_at !== 'string'
    || typeof row.updated_at !== 'string'
    || (row.start_date !== null && typeof row.start_date !== 'string')
    || (row.end_date !== null && typeof row.end_date !== 'string')
    || (row.season_name !== null && typeof row.season_name !== 'string')
    || (row.season_start_date !== null && typeof row.season_start_date !== 'string')
    || (row.season_end_date !== null && typeof row.season_end_date !== 'string')
    || (row.queried_at !== null && typeof row.queried_at !== 'string')
    || (row.snapshot_json !== null && typeof row.snapshot_json !== 'string')
    || (row.legacy !== 0 && row.legacy !== 1)) {
    throw new GuildOverviewRecordStorageError('storage_failure')
  }
  const activity = row.activity
  if (activity !== 'weiyang' && activity !== 'wanmeng' && activity !== 'beiming' && activity !== 'tianmo') {
    throw new GuildOverviewRecordStorageError('storage_failure')
  }
  if (typeof row.region_id !== 'number' || !Number.isSafeInteger(row.region_id) || row.region_id <= 0
    || typeof row.union_id !== 'string' || !row.union_id) {
    throw new GuildOverviewRecordStorageError('storage_failure')
  }
  return {
    guildRegionId: row.region_id,
    guildUnionId: row.union_id,
    id: row.id,
    activity,
    label: row.label,
    startDate: row.start_date as string | null,
    endDate: row.end_date as string | null,
    seasonName: row.season_name as string | null,
    seasonStartDate: row.season_start_date as string | null,
    seasonEndDate: row.season_end_date as string | null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    queriedAt: row.queried_at as string | null,
    legacy: row.legacy === 1,
    snapshotJson: row.snapshot_json as string | null,
  }
}

function snapshotDigest(snapshotJson: string) {
  return createHash('sha256').update(snapshotJson, 'utf8').digest('hex')
}

export function createGuildOverviewRecordsStore(outputsRoot: string) {
  const databaseFile = path.join(path.resolve(outputsRoot), 'guild_overview_records.sqlite3')

  function withDatabase<T>(write: boolean, operation: (database: DatabaseSync) => T): T {
    let database: DatabaseSync | undefined
    let transactionOpen = false
    try {
      fs.mkdirSync(path.dirname(databaseFile), { recursive: true, mode: 0o700 })
      database = new DatabaseSync(databaseFile)
      database.exec('PRAGMA busy_timeout = 5000')
      database.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
      transactionOpen = true
      database.exec(CREATE_SCHEMA)
      const result = operation(database)
      database.exec('COMMIT')
      transactionOpen = false
      return result
    } catch (error) {
      if (transactionOpen && database) {
        try { database.exec('ROLLBACK') } catch { /* keep public storage errors generic */ }
      }
      if (error instanceof GuildOverviewRecordStorageError) throw error
      throw new GuildOverviewRecordStorageError('storage_failure')
    } finally {
      if (database) {
        try { database.close() } catch { /* never leak SQLite diagnostics or a path */ }
      }
      try { fs.chmodSync(databaseFile, 0o600) } catch { /* Windows may not expose POSIX modes. */ }
    }
  }

  function selectOne(database: DatabaseSync, target: OverviewRecordTarget, id: string): DatabaseRecord | null {
    const row = database.prepare(`
      SELECT region_id, union_id, id, activity, label, start_date, end_date,
             season_name, season_start_date, season_end_date, created_at, updated_at,
             queried_at, legacy, snapshot_json
      FROM guild_overview_records
      WHERE region_id = ? AND union_id = ? AND id = ?
    `).get(target.regionId, target.unionId, id)
    return row ? parseRow(row as Record<string, unknown>) : null
  }

  function insertRow(
    database: DatabaseSync,
    target: OverviewRecordTarget,
    record: OverviewRecordSummary,
    snapshotJson: string | null,
    hash: string | null,
  ) {
    database.prepare(`
      INSERT INTO guild_overview_records (
        region_id, union_id, id, activity, label, start_date, end_date,
        season_name, season_start_date, season_end_date, created_at, updated_at,
        queried_at, legacy, snapshot_json, snapshot_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      target.regionId,
      target.unionId,
      record.id,
      record.activity,
      record.label,
      record.startDate,
      record.endDate,
      record.seasonName,
      record.seasonStartDate,
      record.seasonEndDate,
      record.createdAt,
      record.updatedAt,
      record.queriedAt,
      record.legacy ? 1 : 0,
      snapshotJson,
      hash,
    )
  }

  function list(regionId: number, unionId: string): OverviewRecordSummary[] {
    return withDatabase(false, (database) => {
      const rows = database.prepare(`
        SELECT region_id, union_id, id, activity, label, start_date, end_date,
               season_name, season_start_date, season_end_date, created_at, updated_at,
               queried_at, legacy, NULL AS snapshot_json
        FROM guild_overview_records
        WHERE region_id = ? AND union_id = ?
        ORDER BY activity ASC, start_date DESC, updated_at DESC, id ASC
      `).all(regionId, unionId)
      return rows.map((row) => summaryOf(parseRow(row as Record<string, unknown>)))
    })
  }

  function get(target: OverviewRecordTarget, id: string): StoredOverviewRecord | null {
    return withDatabase(false, (database) => {
      const row = selectOne(database, target, id)
      if (!row) return null
      let snapshot: unknown = null
      if (row.snapshotJson !== null) {
        try {
          snapshot = JSON.parse(row.snapshotJson) as unknown
        } catch {
          throw new GuildOverviewRecordStorageError('storage_failure')
        }
      }
      const summary = summaryOf(row)
      return { ...summary, snapshot }
    })
  }

  function saveMetadata(
    target: OverviewRecordTarget,
    input: OverviewRecordInput,
    id: string | null,
    now: string,
  ): OverviewRecordSummary {
    return withDatabase(true, (database) => {
      const existing = id ? selectOne(database, target, id) : null
      if (id && !existing) throw new GuildOverviewRecordStorageError('not_found')
      if (existing && existing.activity !== input.activity) throw new GuildOverviewRecordStorageError('invalid')
      const duplicate = database.prepare(`
        SELECT id FROM guild_overview_records
        WHERE region_id = ? AND union_id = ? AND activity = ? AND label = ?
          AND COALESCE(season_name, '') = COALESCE(?, '')
          AND id <> COALESCE(?, '')
        LIMIT 1
      `).get(target.regionId, target.unionId, input.activity, input.label, input.seasonName, id ?? '')
      if (duplicate) throw new GuildOverviewRecordStorageError('duplicate')

      const record: OverviewRecordSummary = {
        id: existing?.id ?? randomUUID(),
        activity: input.activity,
        label: input.label,
        startDate: input.startDate,
        endDate: input.endDate,
        seasonName: input.seasonName,
        seasonStartDate: input.seasonStartDate,
        seasonEndDate: input.seasonEndDate,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        queriedAt: existing?.queriedAt ?? null,
        legacy: false,
      }
      if (existing) {
        database.prepare(`
          UPDATE guild_overview_records
          SET activity = ?, label = ?, start_date = ?, end_date = ?, season_name = ?,
              season_start_date = ?, season_end_date = ?, updated_at = ?, legacy = 0
          WHERE region_id = ? AND union_id = ? AND id = ?
        `).run(
          record.activity,
          record.label,
          record.startDate,
          record.endDate,
          record.seasonName,
          record.seasonStartDate,
          record.seasonEndDate,
          now,
          target.regionId,
          target.unionId,
          record.id,
        )
      } else {
        insertRow(database, target, record, null, null)
      }
      return record
    })
  }

  function saveSnapshot(
    target: OverviewRecordTarget,
    id: string,
    snapshot: unknown,
    queriedAt: string,
    updatedAt = queriedAt,
  ): OverviewRecordSummary {
    const snapshotJson = JSON.stringify(snapshot)
    if (typeof snapshotJson !== 'string') throw new GuildOverviewRecordStorageError('invalid')
    const hash = snapshotDigest(snapshotJson)
    return withDatabase(true, (database) => {
      const existing = selectOne(database, target, id)
      if (!existing) throw new GuildOverviewRecordStorageError('not_found')
      let storedActivity: unknown = null
      if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
        storedActivity = (snapshot as Record<string, unknown>).activity
      }
      if (storedActivity !== existing.activity) throw new GuildOverviewRecordStorageError('invalid')
      database.prepare(`
        UPDATE guild_overview_records
        SET snapshot_json = ?, snapshot_hash = ?, queried_at = ?, updated_at = ?, legacy = 0
        WHERE region_id = ? AND union_id = ? AND id = ?
      `).run(snapshotJson, hash, queriedAt, updatedAt, target.regionId, target.unionId, id)
      return { ...summaryOf(existing), queriedAt, updatedAt, legacy: false }
    })
  }

  function saveLegacySnapshot(target: OverviewRecordTarget, snapshot: unknown, now: string): OverviewRecordSummary {
    const snapshotJson = JSON.stringify(snapshot)
    if (typeof snapshotJson !== 'string') throw new GuildOverviewRecordStorageError('invalid')
    const hash = snapshotDigest(snapshotJson)
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
      throw new GuildOverviewRecordStorageError('invalid')
    }
    const value = snapshot as Record<string, unknown>
    const activity = value.activity
    const queriedAt = value.queriedAt
    if ((activity !== 'wanmeng' && activity !== 'weiyang') || typeof queriedAt !== 'string') {
      throw new GuildOverviewRecordStorageError('invalid')
    }
    const datePart = queriedAt.slice(0, 10)
    return withDatabase(true, (database) => {
      const duplicate = database.prepare(`
        SELECT region_id, union_id, id, activity, label, start_date, end_date,
               season_name, season_start_date, season_end_date, created_at, updated_at,
               queried_at, legacy, snapshot_json
        FROM guild_overview_records
        WHERE region_id = ? AND union_id = ? AND activity = ? AND snapshot_hash = ?
        ORDER BY legacy ASC, created_at ASC, id ASC
        LIMIT 1
      `).get(target.regionId, target.unionId, activity, hash)
      if (duplicate) {
        const row = parseRow(duplicate as Record<string, unknown>)
        if (row.snapshotJson === snapshotJson) return summaryOf(row)
      }
      const record: OverviewRecordSummary = {
        id: randomUUID(),
        activity,
        label: `待确认活动 ${datePart} ${hash.slice(0, 10)}`,
        startDate: null,
        endDate: null,
        seasonName: null,
        seasonStartDate: null,
        seasonEndDate: null,
        createdAt: now,
        updatedAt: now,
        queriedAt,
        legacy: true,
      }
      insertRow(database, target, record, snapshotJson, hash)
      return record
    })
  }

  return { list, get, saveMetadata, saveSnapshot, saveLegacySnapshot }
}
