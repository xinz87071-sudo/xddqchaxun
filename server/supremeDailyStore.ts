import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { GuildSupremeLinesData } from '../shared/supremeLines.ts'
import { decodeSupremeLines, type SupremeScope } from './supremeLinesService.ts'

export type SupremeDailyScope = SupremeScope & { sequenceKey: string }
export interface SupremeDailyRow { scope: SupremeDailyScope; payload: GuildSupremeLinesData }
export type SupremeDailyClaim = { status: 'claimed'; token: string } | { status: 'complete' | 'busy' }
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
      );`)
    return db
  } catch (error) { db.close(); throw error }
}

function rollback(db: DatabaseSync): void {
  try { db.exec('ROLLBACK') } catch { /* No transaction may have started. */ }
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
      if (!currentDay(day, now) || !Number.isSafeInteger(leaseMs) || leaseMs <= 0
        || !Number.isSafeInteger(now.getTime() + leaseMs)) throw new RangeError('Invalid current daily prediction lease')
      const db = openWriter(file)
      try {
        db.exec('BEGIN IMMEDIATE')
        const prior = db.prepare('SELECT status, lease_until FROM runs WHERE day=?').get(day)
        if (prior?.status === 'complete') { db.exec('COMMIT'); return { status: 'complete' } }
        if (prior?.status === 'running' && Number(prior.lease_until) > now.getTime()) {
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
      if (!currentDay(day, now) || typeof token !== 'string' || !token || !Array.isArray(rows) || !rows.length || !existsSync(file)) return false
      let sanitized: Array<{ scope: SupremeDailyScope; json: string }>
      try {
        const ids = new Set<number>()
        sanitized = rows.map(row => {
          if (!row || !validScope(row.scope) || ids.has(row.scope.id)) throw new Error('invalid daily scope')
          ids.add(row.scope.id)
          return { scope: row.scope, json: JSON.stringify(sanitizePayload(row.payload, row.scope, now)) }
        })
      } catch { return false }
      const db = openWriter(file)
      try {
        db.exec('BEGIN IMMEDIATE')
        const owner = db.prepare('SELECT status,token,lease_until FROM runs WHERE day=?').get(day)
        if (owner?.status !== 'running' || owner.token !== token || Number(owner.lease_until) <= now.getTime()) {
          db.exec('ROLLBACK'); return false
        }
        const insert = db.prepare(`INSERT INTO results(day,scope_id,sequence_key,bid,eid,merge_size,payload_json)
          VALUES(?,?,?,?,?,?,?)`)
        for (const { scope, json } of sanitized) insert.run(day, scope.id, scope.sequenceKey, scope.bid, scope.eid, scope.mergeSize, json)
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
