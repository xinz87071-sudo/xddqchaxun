import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  chinaCalendarDay,
  queryAdminDailyUpdateStatus,
  type AdminAllianceTarget,
} from './adminDailyUpdateStatus.ts'
import type { AdminDailyUpdateStatus } from '../src/localData/types.ts'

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
      region_id integer, union_id text, player_id text, departed_at text,
      rate integer, last_seen_at text
    );
    create table member_daily_history (
      region_id integer, union_id text, player_id text,
      recorded_day text, recorded_at text,
      fight_power text, realm_id integer,
      universe_level integer, divine_spinal_level integer
    );
    create table member_rating_observations (
      region_id integer, union_id text, player_id text,
      rate integer, recorded_at text
    );
    insert into member_rating_observations values
      (1, '100', 'p1', 4, '2026-08-02 12:10:00'),
      (2, '200', 'p3', 0, '2026-08-01 12:20:00');

    insert into union_power_history values
      (1, '100', '2026-08-01 23:00:00'),
      (1, '100', '2026-08-02 12:00:00'),
      (2, '200', '2026-08-01 20:00:00'),
      (9, 'old', '2026-08-02 13:00:00');

    insert into member_union_status values
      (1, '100', 'p1', null, 4, '2026-08-02 12:10:00'),
      (1, '100', 'p2', null, null, '2026-08-02 12:10:00'),
      (2, '200', 'p3', null, 0, '2026-08-01 12:20:00'),
      (2, '200', 'left', '2026-08-01 20:00:00', 3, '2026-08-02 12:20:00'),
      (9, 'old', 'ignored', null, 4, '2026-08-02 12:30:00');

    insert into member_daily_history values
      (1, '100', 'p1', '2026-08-02', '2026-08-02 12:10:00', '100', 1, 0, 0),
      (1, '100', 'p2', '2026-08-01', '2026-08-01 12:10:00', '90', 1, 1, 1),
      (2, '200', 'left', '2026-08-02', '2026-08-02 12:20:00', '80', 1, 1, 1),
      (9, 'old', 'ignored', '2026-08-02', '2026-08-02 12:30:00', '70', 1, 1, 1);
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
    expect(status.ratings).toEqual({
      updated: 2,
      total: 3,
      remaining: 1,
      percent: 66.7,
      lastUpdatedAt: '2026-08-02 12:10:00',
    })
  })

  it('never reports 100 percent while an alliance remains uncollected', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      begin;
      ${Array.from({ length: 1999 }, (_, index) => (
        `insert into union_power_history values (4, '${index + 1}', '2026-08-02 12:00:00');`
      )).join('\n')}
      commit;
    `)
    db.close()

    const status = queryAdminDailyUpdateStatus(
      dbPath,
      Array.from({ length: 2000 }, (_, index) => ({ regionId: 4, unionId: String(index + 1) })),
      '2026-08-02',
    )

    expect(status.alliances).toMatchObject({
      updated: 1999,
      total: 2000,
      remaining: 1,
      percent: 99.9,
    })
  })

  it('deduplicates repeated active member rows in the coverage denominator', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      insert into member_union_status values
        (1, '100', 'p1', null, 4, '2026-08-02 12:10:00'),
        (1, '100', 'p2', null, null, '2026-08-02 12:10:00');
    `)
    db.close()

    const status = queryAdminDailyUpdateStatus(dbPath, [
      { regionId: 1, unionId: '100' },
    ], '2026-08-02')

    expect(status.members.total).toBe(2)
    expect(status.ratings.total).toBe(2)
  })

  it('uses the monthly rating snapshot when it is available', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      create table member_monthly_ratings (
        rating_month text not null, region_id integer not null, union_id text not null,
        player_id text not null, rate integer not null, first_success_at text not null,
        source text, primary key (rating_month, region_id, union_id, player_id)
      );
      insert into member_monthly_ratings values
        ('2026-08', 1, '100', 'p1', 4, '2026-08-02 12:10:00', 'game');
    `)
    db.close()

    const status = queryAdminDailyUpdateStatus(dbPath, [
      { regionId: 1, unionId: '100' },
    ], '2026-08-02')

    expect(status.ratings).toMatchObject({ updated: 1, total: 2, remaining: 1 })
  })

  it('filters ratings before the latest current-month region cutoff and keeps only fresh evidence', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      alter table member_daily_history add column rate integer;
      alter table member_union_status add column server_id integer;
      create table member_monthly_ratings (
        rating_month text, region_id integer, union_id text, player_id text,
        rate integer, first_success_at text
      );
      create table rating_merge_invalidations (
        region_id integer not null, invalidated_at text not null, event_key text not null
      );
      delete from member_rating_observations where region_id = 1;
      insert into member_monthly_ratings values
        ('2026-08', 1, '100', 'p1', 4, '2026-08-02T11:59:00.000Z'),
        ('2026-08', 1, '100', 'p2', 0, '2026-08-02T14:00:00.000Z');
      insert into member_rating_observations values
        (1, '100', 'p1', 4, '2026-08-02T12:30:00.000Z');
      insert into rating_merge_invalidations values
        (1, '2026-08-02T13:00:00.000Z', 'upgrade-4-to-8'),
        (1, '2026-09-01T00:00:00.000Z', 'future-month-upgrade');
      update member_union_status
        set rate = 4, last_seen_at = '2026-08-02T15:00:00.000Z'
        where region_id = 1 and union_id = '100' and player_id = 'p1';
      update member_daily_history
        set rate = 4, recorded_at = '2026-08-02T15:00:00.000Z'
        where region_id = 1 and union_id = '100' and player_id = 'p1';
    `)
    db.close()

    const status = queryAdminDailyUpdateStatus(dbPath, [
      { regionId: 1, unionId: '100' },
    ], '2026-08-02')

    // p1's snapshot and observation both predate the actual upgrade; later
    // daily/status timestamps do not make them fresh. p2's explicit zero is
    // a real post-upgrade snapshot. The next-month event is outside this month.
    expect(status.ratings).toMatchObject({ updated: 1, total: 2, remaining: 1 })
  })

  it('applies server-specific cutoffs without hiding another member in the same region', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      alter table member_union_status add column server_id integer;
      create table member_monthly_ratings (
        rating_month text, region_id integer, union_id text, player_id text,
        rate integer, first_success_at text
      );
      create table rating_merge_server_invalidations (
        server_id integer not null, invalidated_at text not null, event_key text not null
      );
      update member_union_status set server_id = 101 where player_id = 'p1';
      update member_union_status set server_id = 102 where player_id = 'p2';
      insert into member_monthly_ratings values
        ('2026-08', 1, '100', 'p1', 4, '2026-08-01T09:00:00.000Z'),
        ('2026-08', 1, '100', 'p2', 0, '2026-08-01T09:00:00.000Z');
      insert into rating_merge_server_invalidations values
        (101, '2026-08-02T13:00:00.000Z', 'server-upgrade-4-to-8');
    `)
    db.close()

    const status = queryAdminDailyUpdateStatus(dbPath, [
      { regionId: 1, unionId: '100' },
    ], '2026-08-02')

    expect(status.ratings).toMatchObject({ updated: 1, total: 2, remaining: 1 })
  })

  it('keeps this month covered after a retry returns no rating, including explicit zero', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      delete from member_rating_observations;
      create table member_monthly_ratings (
        rating_month text, region_id integer, union_id text, player_id text,
        rate integer, first_success_at text
      );
      insert into member_monthly_ratings values
        ('2026-08', 1, '100', 'p1', 0, '2026-08-01 00:10:00');
      update member_union_status set rate = null, last_seen_at = '2026-08-02 13:00:00'
        where region_id = 1;
    `)
    db.close()
    expect(queryAdminDailyUpdateStatus(dbPath, [{ regionId: 1, unionId: '100' }], '2026-08-02').ratings)
      .toMatchObject({ updated: 1, total: 2, remaining: 1, lastUpdatedAt: '2026-08-01 00:10:00' })
  })

  it('rescues current-month observations when the monthly table has just been created', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`create table member_monthly_ratings (
      rating_month text, region_id integer, union_id text, player_id text,
      rate integer, first_success_at text
    );`)
    db.close()
    expect(queryAdminDailyUpdateStatus(dbPath, [{ regionId: 1, unionId: '100' }], '2026-08-02').ratings)
      .toMatchObject({ updated: 1, total: 2, remaining: 1 })
  })

  it('materializes only the ratings target list once and preserves monthly rating sources', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      alter table member_daily_history add column rate integer;
      create table member_monthly_ratings (
        rating_month text, region_id integer, union_id text, player_id text,
        rate integer, first_success_at text
      );
      insert into member_monthly_ratings values
        ('2026-08', 1, '100', 'p1', 0, '2026-08-01 00:10:00');
      insert into member_rating_observations values
        (1, '100', 'p2', 3, '2026-08-02 14:00:00');
      insert into member_union_status values
        (1, '100', 'p3', null, 4, '2026-08-02 15:00:00');
      insert into member_daily_history values
        (1, '100', 'p3', '2026-08-01', '2026-08-01 14:00:00', '50', 1, 1, 1, 4);
    `)
    db.close()

    type HookStatement = { get: (...params: unknown[]) => unknown }
    type HookDatabase = {
      prepare: (this: DatabaseSync, query: string) => HookStatement
    }
    const hookedPrototype = DatabaseSync.prototype as unknown as HookDatabase
    const originalPrepare = hookedPrototype.prepare
    const metricQueries: string[] = []
    let capturedRatingQuery: { sql: string; params: unknown[] } | undefined
    hookedPrototype.prepare = function (query: string) {
      const statement = originalPrepare.call(this, query)
      if (!/^\s*with\s+targets\s*\(/i.test(query)) return statement
      metricQueries.push(query)
      if (!/\)\s*,\s*monthly_ratings\s+as\s*\(/i.test(query)) return statement

      const originalGet = statement.get.bind(statement)
      statement.get = (...params: unknown[]) => {
        capturedRatingQuery = { sql: query, params }
        return originalGet(...params)
      }
      return statement
    }

    let status: AdminDailyUpdateStatus
    try {
      status = queryAdminDailyUpdateStatus(dbPath, [
        { regionId: 1, unionId: '100' },
      ], '2026-08-02')
    } finally {
      hookedPrototype.prepare = originalPrepare
    }

    expect(metricQueries).toHaveLength(5)
    expect(metricQueries.slice(0, 4).every((query) => !/\bas\s+materialized\b/i.test(query))).toBe(true)
    expect(metricQueries[4]).toBe(capturedRatingQuery?.sql)
    expect(capturedRatingQuery?.sql.match(/\bas\s+materialized\b/gi)).toHaveLength(1)
    expect(capturedRatingQuery?.sql).toMatch(/with\s+targets\(region_id, union_id\)\s+as\s+materialized\s*\(/i)
    expect(status.ratings).toMatchObject({
      updated: 2,
      total: 3,
      remaining: 1,
      lastUpdatedAt: '2026-08-02 14:00:00',
    })

    if (!capturedRatingQuery) throw new Error('The monthly ratings query was not captured')
    const planDb = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const planRows = planDb.prepare(`explain query plan ${capturedRatingQuery.sql}`).all(
        ...(capturedRatingQuery.params as string[]),
      ) as unknown as Array<{ detail?: unknown }>
      const plan = planRows.map((row) => String(row.detail || ''))
      expect(plan).toContain('MATERIALIZE targets')
      expect(plan.filter((detail) => /\bSCAN json_each\b/i.test(detail))).toHaveLength(1)
      expect(plan.some((detail) => /\bSEARCH targets USING AUTOMATIC\b.*\bINDEX\b/i.test(detail))).toBe(true)
    } finally {
      planDb.close()
    }
  })

  it('deduplicates repeated observations without inflating the roster denominator', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`insert into member_rating_observations values
      (1, '100', 'p1', 4, '2026-08-02 13:00:00'),
      (1, '100', 'p1', 4, '2026-08-02 14:00:00');`)
    db.close()
    expect(queryAdminDailyUpdateStatus(dbPath, [{ regionId: 1, unionId: '100' }], '2026-08-02').ratings)
      .toMatchObject({ updated: 1, total: 2, remaining: 1 })
  })

  it('never uses stale status or daily ratings as evidence for a new month', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      alter table member_daily_history add column rate integer;
      update member_daily_history set rate = 4, recorded_at = '2026-09-01 12:00:00';
      update member_union_status set rate = 4, last_seen_at = '2026-09-01 12:00:00';
    `)
    db.close()
    expect(queryAdminDailyUpdateStatus(dbPath, [{ regionId: 1, unionId: '100' }], '2026-09-01').ratings)
      .toMatchObject({ updated: 0, total: 2, remaining: 2 })
  })

  it('returns each incomplete alliance with an evidence-based reason', () => {
    const status = queryAdminDailyUpdateStatus(fixture(), [
      { regionId: 1, unionId: '100', regionName: '第一战区', allianceName: '玄天盟' },
      { regionId: 2, unionId: '200', regionName: '第二战区', allianceName: '青云盟' },
      { regionId: 3, unionId: '300', regionName: '第三战区', allianceName: '凌霄盟' },
    ], '2026-08-02')

    expect(status).toMatchObject({
      failures: expect.arrayContaining([
        expect.objectContaining({
          scope: 'alliance-power',
          regionId: 2,
          allianceName: '青云盟',
          missingCount: 1,
          reason: '今日尚未写入妖盟总战力（上次成功：2026-08-01 20:00:00）',
        }),
        expect.objectContaining({
          scope: 'alliance-power',
          regionId: 3,
          allianceName: '凌霄盟',
          missingCount: 1,
          reason: '今日没有该妖盟的采集结果',
        }),
        expect.objectContaining({
          scope: 'member-data',
          regionId: 1,
          allianceName: '玄天盟',
          missingCount: 1,
          reason: expect.stringContaining('今日未写入成员记录 1 人'),
        }),
      ]),
    })
  })

  it('requires battle power, realm, universe and spinal levels while treating zero as collected', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      insert into member_daily_history values
        (1, '100', 'p2', '2026-08-02', '2026-08-02 13:00:00', '90', 2, null, 3),
        (2, '200', 'p3', '2026-08-02', '2026-08-02 13:01:00', '80', 3, 4, null);
    `)
    db.close()

    const status = queryAdminDailyUpdateStatus(dbPath, [
      { regionId: 1, unionId: '100', regionName: '第一战区', allianceName: '玄天盟' },
      { regionId: 2, unionId: '200', regionName: '第二战区', allianceName: '青云盟' },
    ], '2026-08-02')

    expect(status.members).toMatchObject({
      updated: 1,
      total: 3,
      remaining: 2,
      percent: 33.3,
    })
    expect(status.failures).toEqual(expect.arrayContaining([
      expect.objectContaining({
        scope: 'member-data',
        unionId: '100',
        missingCount: 1,
        reason: expect.stringContaining('小世界未返回 1 人'),
      }),
      expect.objectContaining({
        scope: 'member-data',
        unionId: '200',
        missingCount: 1,
        reason: expect.stringContaining('神脊未返回 1 人'),
      }),
    ]))
  })

  it('does not crash on an older member history schema and reports its records as incomplete', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-daily-status-legacy-'))
    roots.push(root)
    const dbPath = path.join(root, 'history.sqlite3')
    const db = new DatabaseSync(dbPath)
    db.exec(`
      create table member_union_status (
        region_id integer, union_id text, player_id text, departed_at text,
        rate integer, last_seen_at text
      );
      create table member_daily_history (
        region_id integer, union_id text, player_id text,
        recorded_day text, recorded_at text
      );
      insert into member_union_status values
        (1, '100', 'p1', null, 4, '2026-08-02 12:10:00');
      insert into member_daily_history values
        (1, '100', 'p1', '2026-08-02', '2026-08-02 12:10:00');
    `)
    db.close()

    const status = queryAdminDailyUpdateStatus(dbPath, [
      { regionId: 1, unionId: '100', regionName: '第一战区', allianceName: '玄天盟' },
    ], '2026-08-02')

    expect(status.members).toMatchObject({ updated: 0, total: 1, remaining: 1, percent: 0 })
    expect(status.failures).toEqual(expect.arrayContaining([
      expect.objectContaining({
        scope: 'member-data',
        unionId: '100',
        missingCount: 1,
        reason: expect.stringContaining('小世界未返回 1 人'),
      }),
    ]))
  })

  it('prefers collection evidence when an incomplete alliance has a recorded error', () => {
    const queryWithEvidence = queryAdminDailyUpdateStatus as unknown as (
      dbPath: string,
      targets: Array<AdminAllianceTarget>,
      day: string,
      evidence: unknown,
    ) => AdminDailyUpdateStatus
    const status = queryWithEvidence(fixture(), [
      { regionId: 1, unionId: '100', regionName: '第一战区', allianceName: '玄天盟' },
      { regionId: 2, unionId: '200', regionName: '第二战区', allianceName: '青云盟' },
    ], '2026-08-02', {
      allianceResults: [{
        status: 'failed',
        union_id: '200',
        source_region_id: 2,
        error: '请求超时',
      }],
      memberFailures: [{
        union_id: '200',
        region_id: 2,
        error: '成员详情返回错误',
      }],
    })

    expect(status.failures).toEqual(expect.arrayContaining([
      expect.objectContaining({
        scope: 'alliance-power',
        unionId: '200',
        reason: '采集失败：请求超时',
      }),
      expect.objectContaining({
        scope: 'member-data',
        unionId: '200',
        reason: expect.stringContaining('成员清单采集失败：成员详情返回错误'),
      }),
    ]))
  })

  it('lists a member collection failure even without prior member records', () => {
    const status = queryAdminDailyUpdateStatus(fixture(), [
      { regionId: 3, unionId: '300', regionName: '第三战区', allianceName: '凌霄盟' },
    ], '2026-08-02', {
      memberFailures: [{
        union_id: '300',
        region_id: 3,
        error: '妖盟成员列表为空',
      }],
    })

    expect(status.failures).toEqual(expect.arrayContaining([
      expect.objectContaining({
        scope: 'member-data',
        unionId: '300',
        missingCount: 0,
        reason: '成员清单采集失败：妖盟成员列表为空',
      }),
    ]))
  })

  it('redacts credential-shaped fragments from displayed failure details', () => {
    const status = queryAdminDailyUpdateStatus(fixture(), [
      { regionId: 2, unionId: '200', regionName: '第二战区', allianceName: '青云盟' },
    ], '2026-08-02', {
      allianceResults: [{
        status: 'failed',
        union_id: '200',
        source_region_id: 2,
        error: 'websocket timeout; token="do-not-display"',
      }],
    })

    const failure = status.failures.find((item) => item.scope === 'alliance-power')
    expect(failure?.reason).toContain('采集失败：websocket timeout')
    expect(failure?.reason).not.toContain('do-not-display')
  })

  it('uses the China calendar day across UTC boundaries', () => {
    expect(chinaCalendarDay(new Date('2026-08-01T16:30:00Z'))).toBe('2026-08-02')
  })
})
