import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deleteJiuyouDatabaseCaptureAtPath, loadJiuyouDatabaseStore, saveJiuyouDatabaseStoreAtPath } from './jiuyouDatabase.ts'
import { normalizeJiuyouCaptureStore } from './jiuyou.ts'

const temporaryFiles: string[] = []

afterEach(() => {
  for (const file of temporaryFiles.splice(0)) fs.rmSync(file, { force: true })
})

function databasePath() {
  const file = path.join(os.tmpdir(), `jiuyou-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite3`)
  temporaryFiles.push(file)
  return file
}

function capture(id: string, settlementAccountIds?: string[]) {
  return normalizeJiuyouCaptureStore({
    version: 1,
    captures: [{
      id,
      eventMonth: '2026-08',
      weekIndex: 1,
      resultWeekIndex: 1,
      createdAt: '2026-08-19T00:00:00.000Z',
      reviewedAt: '2026-08-19T00:00:00.000Z',
      publishedAt: '2026-08-19T00:00:00.000Z',
      status: 'confirmed',
      zone: 1,
      half: 'upper',
      detectedZone: 1,
      detectedHalf: 'upper',
      primaryGameType: 1,
      primaryGroupId: 1,
      hasSettledScores: false,
      accountId: 'legacy-account-id',
      settlementAccountIds,
      groups: [],
    }],
  }).captures[0]
}

describe('Jiuyou SQLite store', () => {
  it('migrates the legacy store once and reads it back from SQLite', () => {
    const file = databasePath()
    const legacy = { version: 1 as const, captures: [capture('legacy')] }
    expect(loadJiuyouDatabaseStore(file, legacy).captures.map((item) => item.id)).toEqual(['legacy'])

    const db = new DatabaseSync(file)
    expect((db.prepare('SELECT COUNT(*) AS count FROM jiuyou_captures').get() as { count: number }).count).toBe(1)
    db.close()
    expect(loadJiuyouDatabaseStore(file, { version: 1, captures: [] }).captures[0].id).toBe('legacy')
  })

  it('keeps later writes authoritative over the legacy JSON input', () => {
    const file = databasePath()
    loadJiuyouDatabaseStore(file, { version: 1, captures: [capture('legacy')] })
    saveJiuyouDatabaseStoreAtPath(file, { version: 1, captures: [capture('database')] })
    expect(loadJiuyouDatabaseStore(file, { version: 1, captures: [capture('stale')] }).captures.map((item) => item.id)).toEqual(['database'])
  })

  it('deletes only the requested SQLite capture', () => {
    const file = databasePath()
    saveJiuyouDatabaseStoreAtPath(file, { version: 1, captures: [capture('delete-me'), capture('keep-me')] })

    expect(deleteJiuyouDatabaseCaptureAtPath(file, 'delete-me')).toBe(true)
    expect(deleteJiuyouDatabaseCaptureAtPath(file, 'missing')).toBe(false)
    expect(loadJiuyouDatabaseStore(file, { version: 1, captures: [] }).captures.map((item) => item.id)).toEqual(['keep-me'])
  })

  it('keeps an intentionally empty database empty despite stale legacy captures', () => {
    const file = databasePath()
    const legacy = { version: 1 as const, captures: [capture('last-card')] }
    expect(loadJiuyouDatabaseStore(file, legacy).captures.map((item) => item.id)).toEqual(['last-card'])

    expect(deleteJiuyouDatabaseCaptureAtPath(file, 'last-card')).toBe(true)
    expect(loadJiuyouDatabaseStore(file, legacy).captures).toEqual([])
    expect(loadJiuyouDatabaseStore(file, legacy).captures).toEqual([])
  })

  it('does not migrate legacy captures over an explicitly saved empty store', () => {
    const file = databasePath()
    const legacy = { version: 1 as const, captures: [capture('stale-legacy')] }
    saveJiuyouDatabaseStoreAtPath(file, { version: 1, captures: [] })

    expect(loadJiuyouDatabaseStore(file, legacy).captures).toEqual([])
  })

  it('preserves normalized settlement source ids through JSON normalization and SQLite persistence', () => {
    const file = databasePath()
    const sourced = capture('sourced', ['  pool-a  ', 'pool-a', '', 'pool-b'])
    expect(sourced).toMatchObject({
      accountId: 'legacy-account-id',
      settlementAccountIds: ['pool-a', 'pool-b'],
    })

    saveJiuyouDatabaseStoreAtPath(file, { version: 1, captures: [sourced] })
    expect(loadJiuyouDatabaseStore(file, { version: 1, captures: [] }).captures[0]).toMatchObject({
      accountId: 'legacy-account-id',
      settlementAccountIds: ['pool-a', 'pool-b'],
    })
  })
})
