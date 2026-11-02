import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import type { JiuyouCapture, JiuyouCaptureStore } from './jiuyou.ts'
import { normalizeJiuyouCaptureStore } from './jiuyou.ts'

type JiuyouCaptureRow = {
  id: string
  event_month: string
  week_index: number
  zone: number
  half: string
  status: string
  published_at: string | null
  created_at: string
  payload: string
}

function prepareSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS jiuyou_captures (
      id TEXT PRIMARY KEY,
      event_month TEXT NOT NULL,
      week_index INTEGER NOT NULL,
      zone INTEGER NOT NULL,
      half TEXT NOT NULL,
      status TEXT NOT NULL,
      published_at TEXT,
      created_at TEXT NOT NULL,
      payload TEXT NOT NULL
    )
  `)
  db.exec(`
    CREATE TABLE IF NOT EXISTS jiuyou_database_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `)
}

const LEGACY_IMPORT_META_KEY = 'legacy_json_import_completed'

function legacyImportCompleted(db: DatabaseSync) {
  const row = db.prepare('SELECT value FROM jiuyou_database_meta WHERE key = ?').get(LEGACY_IMPORT_META_KEY) as { value?: string } | undefined
  return row?.value === '1'
}

function markLegacyImportCompleted(db: DatabaseSync) {
  db.prepare('INSERT OR IGNORE INTO jiuyou_database_meta (key, value) VALUES (?, ?)')
    .run(LEGACY_IMPORT_META_KEY, '1')
}

function insertCaptures(db: DatabaseSync, captures: JiuyouCapture[]) {
  const statement = db.prepare(`
    INSERT OR IGNORE INTO jiuyou_captures (
      id, event_month, week_index, zone, half, status, published_at, created_at, payload
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  for (const capture of captures) {
    const row = captureRow(capture)
    statement.run(
      row.id,
      row.eventMonth,
      row.weekIndex,
      row.zone,
      row.half,
      row.status,
      row.publishedAt,
      row.createdAt,
      row.payload,
    )
  }
}

function captureRow(capture: JiuyouCapture) {
  return {
    id: capture.id,
    eventMonth: capture.eventMonth,
    weekIndex: capture.weekIndex,
    zone: capture.zone,
    half: capture.half,
    status: capture.status,
    publishedAt: capture.publishedAt || null,
    createdAt: capture.createdAt,
    payload: JSON.stringify(capture),
  }
}

function readRows(db: DatabaseSync): JiuyouCapture[] {
  const rows = db.prepare(`
    SELECT id, event_month, week_index, zone, half, status, published_at, created_at, payload
    FROM jiuyou_captures
    ORDER BY created_at ASC, id ASC
  `).all() as unknown as JiuyouCaptureRow[]
  const captures = rows.flatMap((row) => {
    try {
      const value = JSON.parse(row.payload) as JiuyouCapture
      return value && typeof value === 'object' && value.id === row.id ? [value] : []
    } catch {
      return []
    }
  })
  return normalizeJiuyouCaptureStore({ version: 1, captures }).captures
}

/**
 * The SQLite file is authoritative. Import legacy JSON only for an empty,
 * uninitialized database; an intentionally emptied database stays empty.
 */
export function loadJiuyouDatabaseStore(
  databasePath: string,
  legacyStore: JiuyouCaptureStore,
): JiuyouCaptureStore {
  mkdirSync(path.dirname(databasePath), { recursive: true })
  const db = new DatabaseSync(databasePath)
  try {
    prepareSchema(db)
    if (legacyStore.captures.length && !legacyImportCompleted(db)) {
      const hasRows = Boolean(db.prepare('SELECT 1 FROM jiuyou_captures LIMIT 1').get())
      if (!hasRows) {
        db.exec('BEGIN IMMEDIATE')
        try {
          const stillEmpty = !db.prepare('SELECT 1 FROM jiuyou_captures LIMIT 1').get()
          if (stillEmpty && !legacyImportCompleted(db)) {
            const normalized = normalizeJiuyouCaptureStore(legacyStore)
            insertCaptures(db, normalized.captures)
            markLegacyImportCompleted(db)
          }
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      }
    }
    return { version: 1, captures: readRows(db) }
  } finally {
    db.close()
  }
}

function saveJiuyouDatabaseStore(db: DatabaseSync, store: JiuyouCaptureStore) {
  const normalized = normalizeJiuyouCaptureStore(store)
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec('DELETE FROM jiuyou_captures')
    const statement = db.prepare(`
      INSERT INTO jiuyou_captures (
        id, event_month, week_index, zone, half, status, published_at, created_at, payload
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    for (const capture of normalized.captures) {
      const row = captureRow(capture)
      statement.run(
        row.id,
        row.eventMonth,
        row.weekIndex,
        row.zone,
        row.half,
        row.status,
        row.publishedAt,
        row.createdAt,
        row.payload,
      )
    }
    markLegacyImportCompleted(db)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function saveJiuyouDatabaseStoreAtPath(databasePath: string, store: JiuyouCaptureStore) {
  mkdirSync(path.dirname(databasePath), { recursive: true })
  const db = new DatabaseSync(databasePath)
  try {
    prepareSchema(db)
    saveJiuyouDatabaseStore(db, store)
  } finally {
    db.close()
  }
}

/** Delete one persisted capture without rewriting neighboring rows. */
export function deleteJiuyouDatabaseCaptureAtPath(databasePath: string, captureId: string) {
  mkdirSync(path.dirname(databasePath), { recursive: true })
  const db = new DatabaseSync(databasePath)
  try {
    prepareSchema(db)
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = db.prepare('DELETE FROM jiuyou_captures WHERE id = ?').run(captureId)
      if (Number(result.changes) > 0) markLegacyImportCompleted(db)
      db.exec('COMMIT')
      return Number(result.changes) > 0
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  } finally {
    db.close()
  }
}
