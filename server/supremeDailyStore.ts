import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { GuildSupremeLinesData } from '../shared/supremeLines.ts'
import { decodeSupremeLines, type SupremeScope } from './supremeLinesService.ts'

export type SupremeDailyScope = SupremeScope & { sequenceKey: string }
export interface SupremeDailyRow { scope: SupremeDailyScope; payload: GuildSupremeLinesData }
export type SupremeDailyClaim = { status: 'claimed'; token: string } | { status: 'complete' | 'busy' }
export type SupremeDailyRecalculationClaim = { status: 'claimed'; token: string } | { status: 'busy' }
export interface SupremeDailyRecalculationStatus {
  day: string
  status: 'idle' | 'running' | 'complete' | 'failed'
  startedAt: string | null
  finishedAt: string | null
}
const DEFAULT_LEASE_MS = 2 * 60 * 60_000
const SHANGHAI_OFFSET_MS = 8 * 60 * 60_000
const MERGE_SIZES = new Set([1, 4, 8, 16, 32])

function validDay(day: string): boolean {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const instant = Date.parse(`${day}T00:00:00Z`)
  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === day
}

function currentDay(day: string, now: Date): boolean {
  if (!validDay(day) || !(now instanceof Date) || !Number.isFinite(now.getTime())) return false
  const local = new Date(now.getTime() + SHANGHAI_OFFSET_MS)
  return Number.isFinite(local.getTime()) && local.toISOString().slice(0, 10) === day
}

function validateLease(day: string, now: Date, leaseMs: number): void {
  if (!currentDay(day, now) || !Number.isSafeInteger(leaseMs) || leaseMs <= 0
    || !Number.isSafeInteger(now.getTime() + leaseMs) || !Number.isFinite(new Date(now.getTime() + leaseMs).getTime())) {
    throw new RangeError('Invalid current daily prediction lease')
  }
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function validScope(value: unknown): value is SupremeDailyScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return positive(row.id) && typeof row.name === 'string'
    && positive(row.bid) && positive(row.eid) && positive(row.mergeSize) && MERGE_SIZES.has(row.mergeSize)
    && row.eid - row.bid + 1 === row.mergeSize
    && typeof row.sequenceKey === 'string' && row.sequenceKey.length > 0
    && Array.isArray(row.sourceRegionIds) && row.sourceRegionIds.length > 0 && row.sourceRegionIds.every(positive)
}

/** Rebuild the public DTO rather than persisting or returning arbitrary model output. */
function sanitizePayload(value: unknown, scope: SupremeDailyScope, now: Date): GuildSupremeLinesData {
  const result = decodeSupremeLines(value, scope, now, true)
  const model = (value as Record<string, unknown>).model
  if (model === undefined) return result
  if (!model || typeof model !== 'object' || Array.isArray(model)) throw new Error('invalid daily model')
  const row = model as Record<string, unknown>
  const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  if (row.method !== 'shared_segments_v1' || !Array.isArray(row.segment) || !Array.isArray(row.flags)
    || !count(row.localSampleCount) || !count(row.anchorBackcastCount)) throw new Error('invalid daily model')
  result.model = {
    method: 'shared_segments_v1',
    segment: row.segment.filter((value): value is number => typeof value === 'number' && Number.isSafeInteger(value)).slice(0, 128),
    flags: row.flags.filter((value): value is string => typeof value === 'string').slice(0, 64).map(value => value.slice(0, 320)),
    balancedError: typeof row.balancedError === 'number' && Number.isFinite(row.balancedError) ? row.balancedError : null,
    localSampleCount: row.localSampleCount,
    anchorBackcastCount: row.anchorBackcastCount,
  }
  return result
}

function openWriter(file: string): DatabaseSync {
  mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  try {
    db.exec(`PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS runs (
        day TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('running', 'complete')),
        token TEXT NOT NULL,
        lease_until INTEGER NOT NULL,
        generated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS results (
        day TEXT NOT NULL REFERENCES runs(day),
        scope_id INTEGER NOT NULL,
        sequence_key TEXT NOT NULL,
        bid INTEGER NOT NULL,
        eid INTEGER NOT NULL,
        merge_size INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (day, scope_id)
      );
      CREATE TABLE IF NOT EXISTS manual_recalculations (
        day TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('running', 'complete', 'failed')),
        token TEXT NOT NULL,
        lease_until INTEGER NOT NULL,
        started_at INTEGER NOT NULL,
        finished_at INTEGER
      );`)
    return db
  } catch (error) { db.close(); throw error }
}

function rollback(db: DatabaseSync): void {
  try { db.exec('ROLLBACK') } catch { /* No transaction may have started. */ }
}

function readScheduledLease(db: DatabaseSync, day: string) {
  return db.prepare('SELECT status, token, lease_until FROM runs WHERE day=?').get(day)
}

function readRecalculationLease(db: DatabaseSync, day: string) {
  return db.prepare('SELECT status, token, lease_until, started_at, finished_at FROM manual_recalculations WHERE day=?').get(day)
}

function activeLease(row: ReturnType<typeof readScheduledLease>, now: Date): boolean {
  return row?.status === 'running' && Number(row.lease_until) > now.getTime()
}

function encodeBatch(day: string, now: Date, rows: readonly SupremeDailyRow[]) {
  if (!currentDay(day, now) || !Array.isArray(rows) || !rows.length) return null
  const ids = new Set<number>()
  try {
    return rows.map(row => {
      if (!row || !validScope(row.scope) || ids.has(row.scope.id)) throw new Error('invalid daily scope')
      ids.add(row.scope.id)
      return { scope: row.scope, json: JSON.stringify(sanitizePayload(row.payload, row.scope, now)) }
    })
  } catch { return null }
}

function insertBatch(db: DatabaseSync, day: string, batch: NonNullable<ReturnType<typeof encodeBatch>>): void {
  const insert = db.prepare(`INSERT INTO results(day,scope_id,sequence_key,bid,eid,merge_size,payload_json)
    VALUES(?,?,?,?,?,?,?)`)
  for (const { scope, json } of batch) insert.run(day, scope.id, scope.sequenceKey, scope.bid, scope.eid, scope.mergeSize, json)
}

function readPublished(file: string, day: string, scope: SupremeDailyScope, now: Date): GuildSupremeLinesData | null {
  if (!validDay(day) || !validScope(scope) || !existsSync(file)) return null
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(file, { readOnly: true })
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000')
    const row = db.prepare(`SELECT r.generated_at, v.payload_json FROM runs r JOIN results v ON r.day=v.day
      WHERE r.day=? AND r.status='complete' AND v.scope_id=? AND v.sequence_key=?
        AND v.bid=? AND v.eid=? AND v.merge_size=?`).get(day, scope.id, scope.sequenceKey, scope.bid, scope.eid, scope.mergeSize)
    if (!row || typeof row.generated_at !== 'string' || typeof row.payload_json !== 'string') return null
    const generatedAt = new Date(row.generated_at)
    if (!currentDay(day, generatedAt) || generatedAt.getTime() > now.getTime()) return null
    return sanitizePayload(JSON.parse(row.payload_json), scope, generatedAt)
  } catch { return null } finally { db?.close() }
}

/** Dedicated prediction database. No business-history connection or on-read initialization. */
export function createSupremeDailyStore(options: { file: string }) {
  const file = path.resolve(options.file)
  return {
    claim(day: string, now: Date, leaseMs = DEFAULT_LEASE_MS): SupremeDailyClaim {
      validateLease(day, now, leaseMs)
      const db = openWriter(file)
      try {
        db.exec('BEGIN IMMEDIATE')
        if (activeLease(readRecalculationLease(db, day), now)) { db.exec('COMMIT'); return { status: 'busy' } }
        const prior = readScheduledLease(db, day)
        if (prior?.status === 'complete') { db.exec('COMMIT'); return { status: 'complete' } }
        if (activeLease(prior, now)) {
          db.exec('COMMIT'); return { status: 'busy' }
        }
        const token = randomUUID()
        db.prepare('DELETE FROM results WHERE day=?').run(day)
        db.prepare(`INSERT INTO runs(day,status,token,lease_until,generated_at) VALUES(?,'running',?,?,NULL)
          ON CONFLICT(day) DO UPDATE SET status='running', token=excluded.token,
            lease_until=excluded.lease_until, generated_at=NULL`).run(day, token, now.getTime() + leaseMs)
        db.exec('COMMIT')
        return { status: 'claimed', token }
      } catch (error) { rollback(db); throw error } finally { db.close() }
    },

    publish(day: string, token: string, now: Date, rows: readonly SupremeDailyRow[]): boolean {
      if (typeof token !== 'string' || !token || !existsSync(file)) return false
      const batch = encodeBatch(day, now, rows)
      if (!batch) return false
      const db = openWriter(file)
      try {
        db.exec('BEGIN IMMEDIATE')
        const owner = readScheduledLease(db, day)
        if (owner?.token !== token || !activeLease(owner, now) || activeLease(readRecalculationLease(db, day), now)) {
          db.exec('ROLLBACK'); return false
        }
        insertBatch(db, day, batch)
        db.prepare("UPDATE runs SET status='complete', generated_at=? WHERE day=? AND token=? AND status='running'")
          .run(now.toISOString(), day, token)
        db.exec('COMMIT')
        return true
      } catch { rollback(db); return false } finally { db.close() }
    },

    fail(day: string, token: string): void {
      if (!validDay(day) || typeof token !== 'string' || !token || !existsSync(file)) return
      const db = openWriter(file)
      try { db.prepare("UPDATE runs SET lease_until=0 WHERE day=? AND token=? AND status='running'").run(day, token) }
      finally { db.close() }
    },

    claimRecalculation(day: string, now: Date, leaseMs = DEFAULT_LEASE_MS): SupremeDailyRecalculationClaim {
      validateLease(day, now, leaseMs)
      const db = openWriter(file)
      try {
        db.exec('BEGIN IMMEDIATE')
        if (activeLease(readScheduledLease(db, day), now) || activeLease(readRecalculationLease(db, day), now)) {
          db.exec('COMMIT'); return { status: 'busy' }
        }
        const token = randomUUID()
        db.prepare(`INSERT INTO manual_recalculations(day,status,token,lease_until,started_at,finished_at)
          VALUES(?,'running',?,?,?,NULL) ON CONFLICT(day) DO UPDATE SET
            status='running', token=excluded.token, lease_until=excluded.lease_until,
            started_at=excluded.started_at, finished_at=NULL`).run(day, token, now.getTime() + leaseMs, now.getTime())
        db.exec('COMMIT')
        return { status: 'claimed', token }
      } catch (error) { rollback(db); throw error } finally { db.close() }
    },

    recalculationStatus(day: string, now: Date): SupremeDailyRecalculationStatus {
      const idle = { day, status: 'idle', startedAt: null, finishedAt: null } as const
      if (!currentDay(day, now) || !existsSync(file)) return idle
      let db: DatabaseSync | undefined
      try {
        db = new DatabaseSync(file, { readOnly: true })
        db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=5000; BEGIN')
        if (activeLease(readScheduledLease(db, day), now)) return { ...idle, status: 'running' }
        // An existing publication DB may not have seen any writer since this feature was installed.
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='manual_recalculations'").get()) return idle
        const prior = readRecalculationLease(db, day)
        if (!prior) return idle
        const startedAt = new Date(Number(prior.started_at)).toISOString()
        if (prior.status === 'running') {
          if (activeLease(prior, now)) return { day, status: 'running', startedAt, finishedAt: null }
          return { day, status: 'failed', startedAt, finishedAt: new Date(Number(prior.lease_until)).toISOString() }
        }
        if (prior.status !== 'complete' && prior.status !== 'failed') return idle
        return { day, status: prior.status, startedAt, finishedAt: new Date(Number(prior.finished_at)).toISOString() }
      } catch { return idle } finally { db?.close() }
    },

    publishRecalculation(day: string, token: string, now: Date, rows: readonly SupremeDailyRow[]): boolean {
      if (typeof token !== 'string' || !token || !existsSync(file)) return false
      const batch = encodeBatch(day, now, rows)
      if (!batch) return false
      const db = openWriter(file)
      try {
        db.exec('BEGIN IMMEDIATE')
        const owner = readRecalculationLease(db, day)
        if (owner?.token !== token || !activeLease(owner, now) || Number(owner.started_at) > now.getTime()
          || activeLease(readScheduledLease(db, day), now)) {
          db.exec('ROLLBACK'); return false
        }
        // The current publication remains readable until a complete replacement commits.
        db.prepare(`INSERT INTO runs(day,status,token,lease_until,generated_at) VALUES(?,'complete',?,0,?)
          ON CONFLICT(day) DO UPDATE SET status='complete', token=excluded.token, lease_until=0,
            generated_at=excluded.generated_at`).run(day, token, now.toISOString())
        db.prepare('DELETE FROM results WHERE day=?').run(day)
        insertBatch(db, day, batch)
        db.prepare("UPDATE manual_recalculations SET status='complete', finished_at=? WHERE day=? AND token=?")
          .run(now.getTime(), day, token)
        db.exec('COMMIT')
        return true
      } catch { rollback(db); return false } finally { db.close() }
    },

    failRecalculation(day: string, token: string, now: Date): void {
      if (!validDay(day) || typeof token !== 'string' || !token || !(now instanceof Date)
        || !Number.isFinite(now.getTime()) || !existsSync(file)) return
      const db = openWriter(file)
      try {
        db.prepare(`UPDATE manual_recalculations SET status='failed', finished_at=?
          WHERE day=? AND token=? AND status='running' AND started_at<=? AND lease_until>?`)
          .run(now.getTime(), day, token, now.getTime(), now.getTime())
      } finally { db.close() }
    },

    read(day: string, scope: SupremeDailyScope, now: Date): GuildSupremeLinesData | null {
      return currentDay(day, now) ? readPublished(file, day, scope, now) : null
    },

    /** Explicit yesterday-only fallback; retain the original publication and target dates. */
    readPreviousDay(scope: SupremeDailyScope, now: Date): GuildSupremeLinesData | null {
      if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return null
      const yesterday = new Date(now.getTime() + SHANGHAI_OFFSET_MS - 24 * 60 * 60_000)
      if (!Number.isFinite(yesterday.getTime())) return null
      return readPublished(file, yesterday.toISOString().slice(0, 10), scope, now)
    },
  }
}
