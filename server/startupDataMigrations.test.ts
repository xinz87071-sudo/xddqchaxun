import { afterEach, describe, expect, test, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStartupDataMigrations } from './startupDataMigrations.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function fixtureDatabase() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-data-migrations-'))
  roots.push(root)
  const dbPath = path.join(root, 'history.sqlite3')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    create table member_daily_history (
      player_id text not null, recorded_day text not null, recorded_at text not null,
      region_id integer not null, union_id text not null, server_id integer,
      player_name text, union_name text, fight_power text not null, realm_id integer,
      position text, rate text, primary key (player_id, recorded_day)
    );
    create table member_union_status (
      region_id integer not null, union_id text not null, player_id text not null,
      server_id integer, player_name text, union_name text, last_power text not null,
      realm_id integer, position text, rate text, first_seen_at text not null,
      last_seen_at text not null, departed_at text,
      primary key (region_id, union_id, player_id)
    );
    create table member_latest_attributes (
      player_id text primary key, server_id integer, region_id integer not null,
      union_id text not null, player_name text, union_name text, damage_buff text,
      damage_reduction text, strong_heal text, weak_heal text, strong_spirit text,
      weak_spirit text, updated_at text not null, last_error text
    );
    insert into member_daily_history values
      ('p1','2026-08-14','2026-08-14 12:00:00',408,'3111907704',40801,'甲','无极','100',9,'2','6'),
      ('p1','2026-08-15','2026-08-15 12:00:00',408,'3111907704',40801,'甲','无极','130',9,'2','6');
  `)
  db.close()
  return dbPath
}

describe('runStartupDataMigrations', () => {
  test('does nothing outside production', () => {
    const log = vi.fn()
    expect(runStartupDataMigrations({ nodeEnv: 'test', historyDbPath: 'missing.sqlite3', log })).toEqual([])
    expect(log).not.toHaveBeenCalled()
  })

  test('applies the fixed production projection and emits only a summary', () => {
    const dbPath = fixtureDatabase()
    const log = vi.fn()

    const reports = runStartupDataMigrations({
      nodeEnv: 'production',
      historyDbPath: dbPath,
      now: new Date('2026-08-16T14:30:00Z'),
      log,
    })

    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({
      migrationId: 'project-member-power-2026-08-16-v1',
      projectedPlayers: 1,
      integrityCheck: 'ok',
    })
    expect(log).toHaveBeenCalledOnce()
    expect(String(log.mock.calls[0][0])).not.toContain('p1')

    const nextDay = runStartupDataMigrations({
      nodeEnv: 'production',
      historyDbPath: dbPath,
      now: new Date('2026-08-17T01:00:00Z'),
      log,
    })
    expect(nextDay[0].alreadyApplied).toBe(true)
  })

  test('can perform a historical repair after the target day', () => {
    const dbPath = fixtureDatabase()
    const reports = runStartupDataMigrations({
      nodeEnv: 'production',
      historyDbPath: dbPath,
      now: new Date('2026-08-17T01:00:00Z'),
      log: vi.fn(),
    })

    expect(reports[0]).toMatchObject({ alreadyApplied: false, targetDay: '2026-08-16' })
  })
})
