import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { chinaCalendarDay, queryAdminDailyUpdateStatus } from './adminDailyUpdateStatus.ts'

const roots: string[] = []

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-daily-status-'))
  roots.push(root)
  const dbPath = path.join(root, 'history.sqlite3')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    create table union_power_history (
      region_id integer, union_id text, recorded_at text
    );
    create table member_union_status (
      region_id integer, union_id text, player_id text, departed_at text
    );
    create table member_daily_history (
      region_id integer, union_id text, player_id text,
      recorded_day text, recorded_at text
    );

    insert into union_power_history values
      (1, '100', '2026-08-01 23:00:00'),
      (1, '100', '2026-08-02 12:00:00'),
      (2, '200', '2026-08-01 20:00:00'),
      (9, 'old', '2026-08-02 13:00:00');

    insert into member_union_status values
      (1, '100', 'p1', null),
      (1, '100', 'p2', null),
      (2, '200', 'p3', null),
      (2, '200', 'left', '2026-08-01 20:00:00'),
      (9, 'old', 'ignored', null);

    insert into member_daily_history values
      (1, '100', 'p1', '2026-08-02', '2026-08-02 12:10:00'),
      (1, '100', 'p2', '2026-08-01', '2026-08-01 12:10:00'),
      (2, '200', 'left', '2026-08-02', '2026-08-02 12:20:00'),
      (9, 'old', 'ignored', '2026-08-02', '2026-08-02 12:30:00');
  `)
  db.close()
  return dbPath
}

afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

describe('admin daily update status', () => {
  it('counts only current targets and active members updated on the selected day', () => {
    const status = queryAdminDailyUpdateStatus(fixture(), [
      { regionId: 1, unionId: '100' },
      { regionId: 2, unionId: '200' },
      { regionId: 2, unionId: '200' },
      { regionId: 3, unionId: '300' },
    ], '2026-08-02')

    expect(status.alliances).toEqual({
      updated: 1,
      total: 3,
      remaining: 2,
      percent: 33.3,
      lastUpdatedAt: '2026-08-02 12:00:00',
    })
    expect(status.members).toEqual({
      updated: 1,
      total: 3,
      remaining: 2,
      percent: 33.3,
      lastUpdatedAt: '2026-08-02 12:10:00',
    })
  })

  it('uses the China calendar day across UTC boundaries', () => {
    expect(chinaCalendarDay(new Date('2026-08-01T16:30:00Z'))).toBe('2026-08-02')
  })
})
