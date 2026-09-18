import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  closeLocalRankingConnections,
  compareAllianceTagRanges,
  parseLocalRankingBoard,
  parseLocalRankingSort,
  queryLatestAlliancePowerRows,
  queryLocalCatalogStats,
  queryLocalRankings,
} from './localRankings.ts'

const roots: string[] = []

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-rankings-'))
  roots.push(root)
  const dbPath = path.join(root, 'history.sqlite3')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    create table union_power_history (
      region_id integer, union_id text, union_name text, total_power text,
      member_count integer, leader_name text, recorded_at text
    );
    create table member_union_status (
      region_id integer, union_id text, player_id text, player_name text,
      union_name text, last_power text, realm_id integer, last_seen_at text,
      departed_at text
    );
    create table member_latest_attributes (
      player_id text, damage_buff text, damage_reduction text, updated_at text
    );

    insert into union_power_history values
      (2, '200', '乙盟', '900', 2, '乙盟主', '2026-07-31 20:00:00'),
      (1, '100', '甲盟', '1000', 3, '甲盟主', '2026-08-01 20:00:00'),
      (2, '200', '乙盟', '2000', 2, '乙盟主', '2026-08-01 20:00:00');

    insert into member_union_status values
      (1, '100', '1', '甲一', '甲盟', '5000', 100, '2026-08-01 20:00:00', null),
      (1, '100', '2', '甲二', '甲盟', '3000', 200, '2026-08-01 20:00:00', null),
      (1, '100', '3', '甲三', '甲盟', '1000', 300, '2026-08-01 20:00:00', null),
      (2, '200', '4', '乙一', '乙盟', '6000', 150, '2026-08-01 20:00:00', null),
      (2, '200', '5', '已退成员', '乙盟', '9999', 999, '2026-08-01 20:00:00', '2026-08-01 21:00:00');

    insert into member_latest_attributes values
      ('1', '100', '200', '2026-08-02 01:00:00'),
      ('2', '300', '400', '2026-08-02 01:00:00'),
      ('3', '500', '600', '2026-08-02 01:00:00'),
      ('4', '800', '900', '2026-08-02 01:00:00'),
      ('5', '9999', '9999', '2026-08-02 01:00:00');
  `)
  db.close()
  return dbPath
}

afterEach(() => {
  closeLocalRankingConnections()
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

const regionNames = new Map([[1, '一区'], [2, '二区']])

describe('local rankings', () => {
  it('ranks paired heal/spirit attributes, keeps zero and excludes incomplete or invalid pairs', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`alter table member_latest_attributes add column strong_heal text;
      alter table member_latest_attributes add column weak_heal text;
      alter table member_latest_attributes add column strong_spirit text;
      alter table member_latest_attributes add column weak_spirit text;
      update member_latest_attributes set strong_heal='0', weak_heal='100', strong_spirit='900', weak_spirit='100' where player_id='1';
      update member_latest_attributes set strong_heal='300', weak_heal='500', strong_spirit='100', weak_spirit='0' where player_id='2';
      update member_latest_attributes set strong_heal='99999', weak_heal='', strong_spirit='NaN', weak_spirit='500' where player_id='3';
      update member_latest_attributes set strong_heal='200', weak_heal='600', strong_spirit='1', weak_spirit='2' where player_id='4';
      update member_latest_attributes set strong_heal='99999', weak_heal='99999' where player_id='5';`)
    db.close()
    const average = queryLocalRankings(dbPath, { board: 'alliance_avg_bonus', limit: 100, attributeMode: 'heal' })
    expect(average.find(row => row.unionId === '100')).toMatchObject({ memberCount: 2, attributeMode: 'heal', attributeFirst: 150, attributeSecond: 300, attributeSum: 450 })
    const legacyAsc = queryLocalRankings(dbPath, { board: 'leader_bonus', limit: 100, attributeMode: 'heal', sort: 'buff', direction: 'asc' })
    expect(legacyAsc.map(row => 'playerId' in row && row.playerId)).toEqual(['2', '4', '1'])
    const allianceBuff = queryLocalRankings(dbPath, { board: 'alliance_avg_bonus', limit: 100, attributeMode: 'heal', sort: 'buff', direction: 'desc' })
    expect(allianceBuff[0]).toMatchObject({ unionId: '200', attributeFirst: 200, attributeSecond: 600, attributeSum: 800 })
    const allianceReduction = queryLocalRankings(dbPath, { board: 'alliance_avg_bonus', limit: 100, attributeMode: 'heal', sort: 'reduction', direction: 'desc' })
    expect(allianceReduction[0]).toMatchObject({ unionId: '200', attributeFirst: 200, attributeSecond: 600, attributeSum: 800 })
    const spirit = queryLocalRankings(dbPath, { board: 'leader_bonus', limit: 100, attributeMode: 'spirit' })
    expect(spirit.map(row => 'playerId' in row && row.playerId)).toEqual(['1', '2', '4'])
    expect(queryLocalRankings(dbPath, { board: 'alliance_avg_bonus', limit: 100, attributeMode: 'heal', trim: 1 })).toEqual([])
  })

  it('returns the latest persisted power row for every alliance as display fallback', () => {
    const rows = queryLatestAlliancePowerRows(fixture())

    expect(rows).toEqual([
      expect.objectContaining({
        status: 'success',
        source_region_id: 1,
        union_id: '100',
        alliance_name: '甲盟',
        total_power_raw: '1000',
        queried_at: '2026-08-01 20:00:00',
      }),
      expect.objectContaining({
        status: 'success',
        source_region_id: 2,
        union_id: '200',
        alliance_name: '乙盟',
        total_power_raw: '2000',
        queried_at: '2026-08-01 20:00:00',
      }),
    ])
  })

  it('orders alliance filters by their first mountain, then ending mountain', () => {
    const options = [
      { name: '晚盟', color: '#222222', minSid: 20, maxSid: 30 },
      { name: '同起点较晚', color: '#333333', minSid: 3, maxSid: 9 },
      { name: '首盟', color: '#111111', minSid: 3, maxSid: 8 },
      { name: '未知', color: '#444444', minSid: null, maxSid: null },
    ]
    expect(options.sort(compareAllianceTagRanges).map((item) => item.name)).toEqual([
      '首盟',
      '同起点较晚',
      '晚盟',
      '未知',
    ])
  })

  it('normalizes unsupported board and sort values', () => {
    expect(parseLocalRankingBoard('leader_bonus')).toBe('leader_bonus')
    expect(parseLocalRankingBoard('unknown')).toBe('alliance_power')
    expect(parseLocalRankingSort('buff')).toBe('buff')
    expect(parseLocalRankingSort('unknown')).toBe('sum')
  })

  it('uses each alliance latest power and sorts large numeric strings', () => {
    const rows = queryLocalRankings(fixture(), {
      board: 'alliance_power',
      limit: 100,
      regionNames,
    })
    expect(rows.map((row) => [row.allianceName, 'totalPower' in row && row.totalPower])).toEqual([
      ['乙盟', '2000'],
      ['甲盟', '1000'],
    ])
  })

  it('builds trimmed alliance bonus and level averages from current members', () => {
    const dbPath = fixture()
    const bonusRows = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus',
      sort: 'sum',
      trim: 1,
      limit: 100,
      regionNames,
    })
    const levelRows = queryLocalRankings(dbPath, {
      board: 'alliance_avg_level',
      trim: 1,
      limit: 100,
      regionNames,
    })
    expect(bonusRows).toHaveLength(1)
    expect(bonusRows[0]).toMatchObject({
      board: 'alliance_avg_bonus',
      allianceName: '甲盟',
      memberCount: 1,
      avgBonusSum: 700,
      avgDamageBuff: 300,
      avgDamageReduction: 400,
    })
    expect(levelRows[0]).toMatchObject({
      board: 'alliance_avg_level',
      allianceName: '甲盟',
      memberCount: 1,
      avgLevel: 200,
      maxLevel: 200,
    })
  })

  it('builds individual member power and bonus boards without departed members', () => {
    const dbPath = fixture()
    const powerRows = queryLocalRankings(dbPath, {
      board: 'leader_power',
      limit: 100,
      regionNames,
    })
    const bonusRows = queryLocalRankings(dbPath, {
      board: 'leader_bonus',
      limit: 100,
      regionNames,
    })
    expect(powerRows[0]).toMatchObject({
      board: 'leader_power',
      playerName: '乙一',
      allianceName: '乙盟',
      power: '6000',
    })
    expect(bonusRows[0]).toMatchObject({
      board: 'leader_bonus',
      playerName: '乙一',
      damageBuff: 800,
      damageReduction: 900,
      bonusSum: 1700,
    })
    expect(powerRows.some((row) => 'playerName' in row && row.playerName === '已退成员')).toBe(false)
  })

  it('filters individual boards by major realm before ranking and limiting', () => {
    const dbPath = fixture()
    const powerRows = queryLocalRankings(dbPath, {
      board: 'leader_power',
      limit: 1,
      regionNames,
      levelRange: { minLevel: 180, maxLevel: 320 },
    })
    const bonusRows = queryLocalRankings(dbPath, {
      board: 'leader_bonus',
      limit: 100,
      regionNames,
      levelRange: { minLevel: 180, maxLevel: 320 },
    })

    expect(powerRows).toHaveLength(1)
    expect(powerRows[0]).toMatchObject({ playerName: '甲二', roleLevel: 200 })
    expect(bonusRows.map((row) => 'roleLevel' in row && row.roleLevel)).toEqual([300, 200])
  })

  it('supports an open-ended level range for the divine-venerable realm', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      insert into member_union_status values
        (1, '100', '6', '甲神尊', '甲盟', '7000', 3501, '2026-08-02 20:00:00', null);
      insert into member_latest_attributes values
        ('6', '700', '800', '2026-08-02 20:00:00');
    `)
    db.close()

    const rows = queryLocalRankings(dbPath, {
      board: 'leader_power',
      limit: 100,
      levelRange: { minLevel: 3501, maxLevel: Infinity },
    })

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ playerName: '甲神尊', roleLevel: 3501 })
  })

  it('uses the latest alliance name for every member-based board', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.prepare('insert into union_power_history values (?, ?, ?, ?, ?, ?, ?)').run(
      1,
      '100',
      '甲盟新名',
      '1000',
      3,
      '甲盟主',
      '2026-08-02 12:00:00',
    )
    db.close()

    for (const board of ['alliance_avg_bonus', 'alliance_avg_level', 'leader_power', 'leader_bonus'] as const) {
      const row = queryLocalRankings(dbPath, {
        board,
        limit: 100,
        regionNames,
      }).find((item) => item.unionId === '100')
      expect(row?.allianceName).toBe('甲盟新名')
    }
  })

  it('filters alliance and member boards before ranking and limiting', () => {
    const dbPath = fixture()
    for (const board of ['alliance_power', 'alliance_avg_bonus', 'alliance_avg_level', 'leader_power', 'leader_bonus'] as const) {
      const rows = queryLocalRankings(dbPath, {
        board,
        limit: 100,
        regionNames,
        allianceFilter: { mode: 'include', keys: ['1:100'] },
      })
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.every((row) => row.regionId === 1 && row.unionId === '100')).toBe(true)
    }

    const untaggedRows = queryLocalRankings(dbPath, {
      board: 'leader_power',
      limit: 100,
      regionNames,
      allianceFilter: { mode: 'exclude', keys: ['1:100'] },
    })
    expect(untaggedRows.map((row) => row.unionId)).toEqual(['200'])
  })

  it('counts the complete current alliance and member catalog instead of ranking limits', () => {
    expect(queryLocalCatalogStats(fixture())).toEqual({
      allianceCount: 2,
      memberCount: 4,
      lastUpdated: '2026-08-01 20:00:00',
    })
  })

  it('prefers the current full-union catalog over incomplete member-history coverage', () => {
    expect(queryLocalCatalogStats(fixture(), {
      allianceCount: 2111,
      memberCount: 121911,
      lastUpdated: '2026-08-05T12:06:06+08:00',
    })).toEqual({
      allianceCount: 2111,
      memberCount: 121911,
      lastUpdated: '2026-08-05T12:06:06+08:00',
    })
  })
})
