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
 * The SQLite file is authoritative. A legacy JSON store is imported only when
 * the database has no rows, so existing installations can migrate safely.
 */
export function loadJiuyouDatabaseStore(
  databasePath: string,
  legacyStore: JiuyouCaptureStore,
): JiuyouCaptureStore {
  mkdirSync(path.dirname(databasePath), { recursive: true })
  const db = new DatabaseSync(databasePath)
  try {
    prepareSchema(db)
    const count = Number((db.prepare('SELECT COUNT(*) AS count FROM jiuyou_captures').get() as { count?: number } | undefined)?.count || 0)
    if (count === 0 && legacyStore.captures.length) saveJiuyouDatabaseStore(db, legacyStore)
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
