import { afterEach, describe, expect, test } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  applyMemberDailyProjection,
  type MemberDailyProjectionOptions,
} from './memberDailyProjection.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function createDatabase() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'member-daily-projection-'))
  roots.push(root)
  const dbPath = path.join(root, 'history.sqlite3')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    create table member_daily_history (
      player_id text not null,
      recorded_day text not null,
      recorded_at text not null,
      region_id integer not null,
      union_id text not null,
      server_id integer,
      player_name text,
      union_name text,
      fight_power text not null,
      realm_id integer,
      position text,
      rate text,
      primary key (player_id, recorded_day)
    );
    create table member_union_status (
      region_id integer not null,
      union_id text not null,
      player_id text not null,
      server_id integer,
      player_name text,
      union_name text,
      last_power text not null,
      realm_id integer,
      position text,
      rate text,
      first_seen_at text not null,
      last_seen_at text not null,
      departed_at text,
      primary key (region_id, union_id, player_id)
    );
    create table member_latest_attributes (
      player_id text primary key,
      server_id integer,
      region_id integer not null,
      union_id text not null,
      player_name text,
      union_name text,
      damage_buff text,
      damage_reduction text,
      strong_heal text,
      weak_heal text,
      strong_spirit text,
      weak_spirit text,
      updated_at text not null,
      last_error text
    );
    create table member_attr_history (
      region_id integer not null,
      union_id text not null,
      player_id text not null,
      server_id integer,
      player_name text,
      union_name text,
      fight_power text,
      realm_id integer,
      position text,
      rate text,
      damage_buff text,
      damage_reduction text,
      strong_heal text,
      weak_heal text,
      strong_spirit text,
      weak_spirit text,
      ok integer,
      error text,
      recorded_at text not null,
      source_path text not null,
      primary key (region_id, union_id, player_id, recorded_at)
    );
  `)
  return { db, dbPath }
}

function insertDaily(
  db: DatabaseSync,
  playerId: string,
  day: string,
  power: string,
  overrides: { regionId?: number; unionId?: string; name?: string } = {},
) {
  db.prepare(`
    insert into member_daily_history values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    playerId,
    day,
    `${day} 12:00:00`,
    overrides.regionId ?? 408,
    overrides.unionId ?? '3111907704',
    40801,
    overrides.name ?? `player-${playerId}`,
    '无极',
    power,
    9,
    '2',
    '6',
  )
}

function options(dbPath: string): MemberDailyProjectionOptions {
  return {
    dbPath,
    migrationId: 'project-member-power-2026-08-16-v1',
    previousDay: '2026-08-14',
    sourceDay: '2026-08-15',
    targetDay: '2026-08-16',
    appliedAt: '2026-08-16 22:30:00',
  }
}

describe('applyMemberDailyProjection', () => {
  test('projects arbitrary-size power, copies source identity, and preserves target-only players', () => {
    const { db, dbPath } = createDatabase()
    insertDaily(db, 'projected', '2026-08-14', '999999999999999999999999999990')
    insertDaily(db, 'projected', '2026-08-15', '1000000000000000000000000000000', { name: '十五日名字' })
    insertDaily(db, 'projected', '2026-08-16', '1', { name: '不完整采集名字' })
    insertDaily(db, 'new-today', '2026-08-16', '777')
    db.close()

    const report = applyMemberDailyProjection(options(dbPath))

    expect(report.projectedPlayers).toBe(1)
    expect(report.targetOnlyPreserved).toBe(1)
    expect(report.missingPreviousDay).toBe(0)
    const verify = new DatabaseSync(dbPath, { readOnly: true })
    expect(verify.prepare(`select fight_power, player_name from member_daily_history where player_id='projected' and recorded_day='2026-08-16'`).get()).toEqual({
      fight_power: '1000000000000000000000000000010',
      player_name: '十五日名字',
    })
    expect(verify.prepare(`select fight_power from member_daily_history where player_id='new-today' and recorded_day='2026-08-16'`).get()).toEqual({ fight_power: '777' })
    expect(verify.prepare(`select last_power from member_union_status where player_id='projected'`).get()).toEqual({
      last_power: '1000000000000000000000000000010',
    })
    verify.close()
  })

  test('uses source power when the previous day is missing', () => {
    const { db, dbPath } = createDatabase()
    insertDaily(db, 'source-only', '2026-08-15', '123456789012345678901234567890')
    db.close()

    const report = applyMemberDailyProjection(options(dbPath))

    expect(report.missingPreviousDay).toBe(1)
    const verify = new DatabaseSync(dbPath, { readOnly: true })
    expect(verify.prepare(`select fight_power from member_daily_history where player_id='source-only' and recorded_day='2026-08-16'`).get()).toEqual({
      fight_power: '123456789012345678901234567890',
    })
    expect(verify.prepare(`select formula_kind from member_daily_projection_audit where player_id='source-only'`).get()).toEqual({
      formula_kind: 'same-as-source-missing-previous',
    })
    verify.close()
  })

  test('restores complete source-day attributes and leaves unproven attributes alone', () => {
    const { db, dbPath } = createDatabase()
    insertDaily(db, 'from-latest', '2026-08-14', '10')
    insertDaily(db, 'from-latest', '2026-08-15', '20')
    insertDaily(db, 'from-history', '2026-08-14', '30')
    insertDaily(db, 'from-history', '2026-08-15', '40')
    insertDaily(db, 'unproven', '2026-08-14', '50')
    insertDaily(db, 'unproven', '2026-08-15', '60')
    db.prepare(`insert into member_latest_attributes values ('from-latest',40801,408,'3111907704','甲','无极','1','2','3','4','5','6','2026-08-15 23:00:00','')`).run()
    db.prepare(`insert into member_latest_attributes values ('from-history',40801,408,'3111907704','乙','无极','90','90','90','90','90','90','2026-08-16 09:00:00','')`).run()
    db.prepare(`insert into member_latest_attributes values ('unproven',40801,408,'3111907704','丙','无极','80','80','80','80','80','80','2026-08-15 09:00:00','failed')`).run()
    db.prepare(`
      insert into member_attr_history values (408,'3111907704','from-history',40801,'乙','无极','40',9,'2','6','11','12','13','14','15','16',1,'','2026-08-15 22:00:00','fixture')
    `).run()
    db.close()

    const report = applyMemberDailyProjection(options(dbPath))

    expect(report.attributesRestored).toBe(2)
    expect(report.attributesMissingSource).toBe(1)
    const verify = new DatabaseSync(dbPath, { readOnly: true })
    expect(verify.prepare(`select damage_buff, weak_spirit, updated_at from member_latest_attributes where player_id='from-latest'`).get()).toEqual({
      damage_buff: '1', weak_spirit: '6', updated_at: '2026-08-16 22:30:00',
    })
    expect(verify.prepare(`select damage_buff, weak_spirit, updated_at from member_latest_attributes where player_id='from-history'`).get()).toEqual({
      damage_buff: '11', weak_spirit: '16', updated_at: '2026-08-16 22:30:00',
    })
    expect(verify.prepare(`select damage_buff, updated_at from member_latest_attributes where player_id='unproven'`).get()).toEqual({
      damage_buff: '80', updated_at: '2026-08-15 09:00:00',
    })
    verify.close()
  })

  test('projects world and spinal levels from the source-day attribute evidence, including explicit zero', () => {
    const { db, dbPath } = createDatabase()
    insertDaily(db, 'from-latest-levels', '2026-08-14', '10')
    insertDaily(db, 'from-latest-levels', '2026-08-15', '20')
    insertDaily(db, 'from-history-levels', '2026-08-14', '30')
    insertDaily(db, 'from-history-levels', '2026-08-15', '40')
    db.exec(`
      alter table member_daily_history add column universe_level integer;
      alter table member_daily_history add column universe_puzzle_level integer;
      alter table member_daily_history add column divine_spinal_level integer;
      alter table member_latest_attributes add column universe_level integer;
      alter table member_latest_attributes add column universe_puzzle_level integer;
      alter table member_latest_attributes add column divine_spinal_level integer;
      alter table member_attr_history add column universe_level integer;
      alter table member_attr_history add column universe_puzzle_level integer;
      alter table member_attr_history add column divine_spinal_level integer;
    `)
    db.prepare(`
      insert into member_latest_attributes (
        player_id, server_id, region_id, union_id, player_name, union_name,
        damage_buff, damage_reduction, strong_heal, weak_heal,
        strong_spirit, weak_spirit, updated_at, last_error
      ) values ('from-latest-levels',40801,408,'3111907704','甲','无极',
        '1','2','3','4','5','6','2026-08-15 23:00:00','')
    `).run()
    db.prepare(`
      update member_latest_attributes
      set damage_buff='1', damage_reduction='2', strong_heal='3', weak_heal='4',
          strong_spirit='5', weak_spirit='6', universe_level=18,
          universe_puzzle_level=0, divine_spinal_level=7, updated_at='2026-08-15 23:00:00', last_error=''
      where player_id='from-latest-levels'
    `).run()
    db.prepare(`
      insert into member_latest_attributes (
        player_id, server_id, region_id, union_id, player_name, union_name,
        damage_buff, damage_reduction, strong_heal, weak_heal, strong_spirit,
        weak_spirit, universe_level, universe_puzzle_level, divine_spinal_level,
        updated_at, last_error
      ) values ('from-history-levels',40801,408,'3111907704','乙','无极',
        '90','90','90','90','90','90',99,99,99,'2026-08-15 23:00:00','')
    `).run()
    db.prepare(`
      insert into member_attr_history (
        region_id, union_id, player_id, server_id, player_name, union_name,
        fight_power, realm_id, position, rate, damage_buff, damage_reduction,
        strong_heal, weak_heal, strong_spirit, weak_spirit, universe_level,
        universe_puzzle_level, divine_spinal_level, ok, error, recorded_at, source_path
      ) values (408,'3111907704','from-history-levels',40801,'乙','无极','40',9,'2','6',
        '11','12','13','14','15','16',19,0,8,1,'','2026-08-15 22:00:00','fixture')
    `).run()
    db.close()

    const report = applyMemberDailyProjection(options(dbPath))

    expect(report.attributesRestored).toBe(2)
    const verify = new DatabaseSync(dbPath, { readOnly: true })
    expect(verify.prepare(`
      select universe_level, universe_puzzle_level, divine_spinal_level
      from member_latest_attributes where player_id='from-latest-levels'
    `).get()).toEqual({ universe_level: 18, universe_puzzle_level: 0, divine_spinal_level: 7 })
    expect(verify.prepare(`
      select universe_level, universe_puzzle_level, divine_spinal_level
      from member_latest_attributes where player_id='from-history-levels'
    `).get()).toEqual({ universe_level: 19, universe_puzzle_level: 0, divine_spinal_level: 8 })
    expect(verify.prepare(`
      select universe_level, universe_puzzle_level, divine_spinal_level
      from member_daily_history where player_id='from-history-levels' and recorded_day='2026-08-16'
    `).get()).toEqual({ universe_level: 19, universe_puzzle_level: 0, divine_spinal_level: 8 })
    verify.close()
  })

  test('prefers successful source-day history and does not reactivate departed members', () => {
    const { db, dbPath } = createDatabase()
    insertDaily(db, 'departed', '2026-08-14', '100')
    insertDaily(db, 'departed', '2026-08-15', '120')
    db.prepare(`insert into member_latest_attributes values ('departed',40801,408,'3111907704','甲','无极','91','92','93','94','95','96','2026-08-15 23:00:00','')`).run()
    db.prepare(`
      insert into member_attr_history values (408,'3111907704','departed',40801,'甲','无极','120',9,'2','6','21','22','23','24','25','26',1,'','2026-08-15 22:00:00','fixture')
    `).run()
    db.prepare(`
      insert into member_union_status values (408,'3111907704','departed',40801,'甲','无极','120',9,'2','6','2026-08-14','2026-08-15','2026-08-16 08:00:00')
    `).run()
    db.close()

    const report = applyMemberDailyProjection(options(dbPath))

    expect(report.statusRowsUpdated).toBe(0)
    const verify = new DatabaseSync(dbPath, { readOnly: true })
    expect(verify.prepare(`select damage_buff, weak_spirit from member_latest_attributes where player_id='departed'`).get()).toEqual({
      damage_buff: '21', weak_spirit: '26',
    })
    expect(verify.prepare(`select departed_at from member_union_status where player_id='departed'`).get()).toEqual({
      departed_at: '2026-08-16 08:00:00',
    })
    verify.close()
  })

  test('rolls back every write when a projection would be negative', () => {
    const { db, dbPath } = createDatabase()
    insertDaily(db, 'negative', '2026-08-14', '100')
    insertDaily(db, 'negative', '2026-08-15', '40')
    db.close()

    expect(() => applyMemberDailyProjection(options(dbPath))).toThrow(/negative projection/i)

    const verify = new DatabaseSync(dbPath, { readOnly: true })
    expect(verify.prepare(`select count(*) as count from member_daily_history where recorded_day='2026-08-16'`).get()).toEqual({ count: 0 })
    expect(verify.prepare(`select name from sqlite_master where type='table' and name='member_daily_projection_runs'`).get()).toBeUndefined()
    verify.close()
  })

  test('is idempotent after a completed migration', () => {
    const { db, dbPath } = createDatabase()
    insertDaily(db, 'repeat', '2026-08-14', '100')
    insertDaily(db, 'repeat', '2026-08-15', '130')
    db.close()

    const first = applyMemberDailyProjection(options(dbPath))
    const second = applyMemberDailyProjection({ ...options(dbPath), appliedAt: '2026-08-16 23:00:00' })

    expect(first.alreadyApplied).toBe(false)
    expect(second.alreadyApplied).toBe(true)
    const verify = new DatabaseSync(dbPath, { readOnly: true })
    expect(verify.prepare(`select count(*) as count from member_daily_projection_runs`).get()).toEqual({ count: 1 })
    expect(verify.prepare(`select count(*) as count from member_daily_projection_audit`).get()).toEqual({ count: 1 })
    expect(verify.prepare(`select fight_power from member_daily_history where player_id='repeat' and recorded_day='2026-08-16'`).get()).toEqual({ fight_power: '160' })
    verify.close()
  })

  test('does not report an existing migration as successful after target data is changed', () => {
    const { db, dbPath } = createDatabase()
    insertDaily(db, 'changed-later', '2026-08-14', '100')
    insertDaily(db, 'changed-later', '2026-08-15', '130')
    db.close()
    applyMemberDailyProjection(options(dbPath))
    const changed = new DatabaseSync(dbPath)
    changed.prepare(`update member_daily_history set fight_power='999' where player_id='changed-later' and recorded_day='2026-08-16'`).run()
    changed.close()

    expect(() => applyMemberDailyProjection(options(dbPath))).toThrow(/completed projection verification failed/i)
  })
})
