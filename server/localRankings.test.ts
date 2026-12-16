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
import {
  parseRankingAttributeMode,
  rankingAttributeLabels,
} from '../src/localData/rankingAttributes.ts'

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
      (1, '100', '甲盟', '1000', 41, '甲盟主', '2026-08-01 20:00:00'),
      (2, '200', '乙盟', '2000', 55, '乙盟主', '2026-08-01 20:00:00');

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
  it('describes paired and scalar member attribute modes', () => {
    expect(parseRankingAttributeMode('universe')).toBe('universe')
    expect(parseRankingAttributeMode('spinal')).toBe('spinal')
    expect(parseRankingAttributeMode('unknown')).toBe('damage')
    expect(rankingAttributeLabels('damage')).toMatchObject({ kind: 'paired', unit: '%' })
    expect(rankingAttributeLabels('universe')).toMatchObject({
      kind: 'scalar',
      label: '小世界',
      unit: '级',
    })
    expect(rankingAttributeLabels('spinal')).toMatchObject({
      kind: 'scalar',
      label: '神脊',
      unit: '阶',
    })
  })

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
    expect(average.find(row => row.unionId === '100')).toMatchObject({ sampleCount: 2, attributeMode: 'heal', attributeFirst: 150, attributeSecond: 300, attributeSum: 450 })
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

  it('ranks parry and armor as exact raw paired values independent of damage attributes', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      alter table member_latest_attributes add column parry text;
      alter table member_latest_attributes add column reduce_parry text;
      alter table member_latest_attributes add column breaking_armor text;
      alter table member_latest_attributes add column reduce_breaking_armor text;
      update member_latest_attributes set
        damage_buff='NaN', damage_reduction='',
        parry='9007199254740993', reduce_parry='1',
        breaking_armor='30.5', reduce_breaking_armor='2.25'
      where player_id='1';
      update member_latest_attributes set
        damage_buff='invalid', damage_reduction='NaN',
        parry='9007199254740992', reduce_parry='1',
        breaking_armor='20.5', reduce_breaking_armor='9.75'
      where player_id='2';
      update member_latest_attributes set
        damage_buff='', damage_reduction='missing',
        parry='0', reduce_parry='0', breaking_armor='0', reduce_breaking_armor='0'
      where player_id='3';
      update member_latest_attributes set
        parry='0', reduce_parry='999999999999999999999999999999',
        breaking_armor='50.5', reduce_breaking_armor='0.25'
      where player_id='4';
      update member_latest_attributes set
        parry='99999999999999999999', reduce_parry='99999999999999999999',
        breaking_armor='99999999999999999999', reduce_breaking_armor='99999999999999999999'
      where player_id='5';
      insert into member_union_status values
        (2, '200', '6', '缺失属性成员', '乙盟', '7000', 160, '2026-08-02 20:00:00', null);
      insert into member_latest_attributes
        (player_id, damage_buff, damage_reduction, updated_at,
         parry, reduce_parry, breaking_armor, reduce_breaking_armor)
      values ('6', '', '', '2026-08-02 20:00:00', null, '1', '', '1');
    `)
    db.close()

    const parrySum = queryLocalRankings(dbPath, {
      board: 'leader_bonus', limit: 100, attributeMode: 'parry', sort: 'sum',
    })
    expect(parrySum.map((row) => 'playerId' in row && row.playerId)).toEqual(['4', '1', '2', '3'])
    expect(parrySum.map((row) => 'attributeSum' in row && row.attributeSum)).toEqual([
      '999999999999999999999999999999', '9007199254740994', '9007199254740993', '0',
    ])
    expect(parrySum[1]).toMatchObject({
      attributeMode: 'parry',
      attributeFirst: '9007199254740993',
      attributeSecond: '1',
      damageBuff: '9007199254740993',
      damageReduction: '1',
      bonusSum: '9007199254740994',
    })
    const parryBuff = queryLocalRankings(dbPath, {
      board: 'leader_bonus', limit: 100, attributeMode: 'parry', sort: 'buff',
    })
    expect(parryBuff.map((row) => 'playerId' in row && row.playerId)).toEqual(['1', '2', '3', '4'])
    const parryReduction = queryLocalRankings(dbPath, {
      board: 'leader_bonus', limit: 100, attributeMode: 'parry', sort: 'reduction',
    })
    expect(parryReduction.map((row) => 'playerId' in row && row.playerId)).toEqual(['4', '1', '2', '3'])

    const parryAverage = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus', limit: 100, attributeMode: 'parry',
    })
    expect(parryAverage).toHaveLength(2)
    expect(parryAverage.find((row) => row.unionId === '100')).toMatchObject({
      unionId: '100',
      sampleCount: 3,
      attributeMode: 'parry',
      attributeFirst: '6004799503160661.67',
      attributeSecond: '0.67',
      attributeSum: '6004799503160662.33',
      avgBonusSum: '6004799503160662.33',
      avgDamageBuff: '6004799503160661.67',
      avgDamageReduction: '0.67',
    })
    expect(parryAverage[0]).toMatchObject({ unionId: '200', attributeSum: '999999999999999999999999999999' })
    const parryAverageBuff = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus', limit: 100, attributeMode: 'parry', sort: 'buff',
    })
    const parryAverageReduction = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus', limit: 100, attributeMode: 'parry', sort: 'reduction',
    })
    expect(parryAverageBuff[0].unionId).toBe('100')
    expect(parryAverageReduction[0].unionId).toBe('200')
    const trimmedParry = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus', limit: 100, attributeMode: 'parry', trim: 1,
    })
    expect(trimmedParry[0]).toMatchObject({
      sampleCount: 1,
      attributeFirst: '9007199254740992',
      attributeSecond: '1',
      attributeSum: '9007199254740993',
    })

    const armorSum = queryLocalRankings(dbPath, {
      board: 'leader_bonus', limit: 100, attributeMode: 'armor', sort: 'sum',
    })
    expect(armorSum.map((row) => 'playerId' in row && row.playerId)).toEqual(['4', '1', '2', '3'])
    expect(armorSum.map((row) => 'attributeSum' in row && row.attributeSum)).toEqual([
      '50.75', '32.75', '30.25', '0',
    ])
    const armorBuff = queryLocalRankings(dbPath, {
      board: 'leader_bonus', limit: 100, attributeMode: 'armor', sort: 'buff',
    })
    expect(armorBuff.map((row) => 'playerId' in row && row.playerId)).toEqual(['4', '1', '2', '3'])
    const armorReduction = queryLocalRankings(dbPath, {
      board: 'leader_bonus', limit: 100, attributeMode: 'armor', sort: 'reduction',
    })
    expect(armorReduction.map((row) => 'playerId' in row && row.playerId)).toEqual(['2', '1', '4', '3'])
    const armorAverage = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus', limit: 100, attributeMode: 'armor',
    })
    expect(armorAverage.find((row) => row.unionId === '100')).toMatchObject({
      sampleCount: 3,
      attributeFirst: '17',
      attributeSecond: '4',
      attributeSum: '21',
    })
    expect(armorAverage[0]).toMatchObject({ unionId: '200', sampleCount: 1, attributeSum: '50.75' })
    const armorAverageBuff = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus', limit: 100, attributeMode: 'armor', sort: 'buff',
    })
    const armorAverageReduction = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus', limit: 100, attributeMode: 'armor', sort: 'reduction',
    })
    expect(armorAverageBuff[0].unionId).toBe('200')
    expect(armorAverageReduction[0].unionId).toBe('100')

    const included = queryLocalRankings(dbPath, {
      board: 'leader_bonus', limit: 100, attributeMode: 'armor',
      allianceFilter: { mode: 'include', keys: ['1:100'] },
      levelRange: { minLevel: 100, maxLevel: 200 },
    })
    expect(included.map((row) => 'playerId' in row && row.playerId)).toEqual(['1', '2'])
    const excluded = queryLocalRankings(dbPath, {
      board: 'leader_bonus', limit: 100, attributeMode: 'armor',
      allianceFilter: { mode: 'exclude', keys: ['1:100'] },
    })
    expect(excluded.map((row) => 'playerId' in row && row.playerId)).toEqual(['4'])
  })

  it('returns empty combat rankings for databases that do not yet have the new columns', () => {
    const dbPath = fixture()
    expect(queryLocalRankings(dbPath, {
      board: 'leader_bonus', limit: 100, attributeMode: 'parry',
    })).toEqual([])
    expect(queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus', limit: 100, attributeMode: 'armor',
    })).toEqual([])
  })

  it('orders exact fractional decimal strings numerically across different scales', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      alter table member_latest_attributes add column parry text;
      alter table member_latest_attributes add column reduce_parry text;
      update member_latest_attributes set parry='0.2', reduce_parry='0' where player_id='1';
      update member_latest_attributes set parry='0.19', reduce_parry='0' where player_id='2';
      update member_latest_attributes set parry='0.2001', reduce_parry='0' where player_id='3';
      update member_latest_attributes set parry='0.020', reduce_parry='0' where player_id='4';
    `)
    db.close()

    const rows = queryLocalRankings(dbPath, {
      board: 'leader_bonus', limit: 100, attributeMode: 'parry', sort: 'buff',
    })
    expect(rows.map((row) => 'playerId' in row && row.playerId)).toEqual(['3', '1', '2', '4'])
  })

  it('orders alliance averages by exact means before display rounding', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      alter table member_latest_attributes add column parry text;
      alter table member_latest_attributes add column reduce_parry text;
      update member_latest_attributes set parry='1', reduce_parry='0' where player_id='1';
      update member_latest_attributes set parry='0', reduce_parry='0' where player_id in ('2', '3');
      update member_latest_attributes set parry='0.331', reduce_parry='0' where player_id='4';
      insert into union_power_history values (3, '300', '丙盟', '3000', 50, '丙盟主', '2026-08-02 20:00:00');
    `)
    const status = db.prepare(`
      insert into member_union_status
        (region_id, union_id, player_id, player_name, union_name, last_power, realm_id, last_seen_at, departed_at)
      values (?, ?, ?, ?, ?, '1000', 100, '2026-08-02 20:00:00', null)
    `)
    const attribute = db.prepare(`
      insert into member_latest_attributes
        (player_id, damage_buff, damage_reduction, updated_at, parry, reduce_parry)
      values (?, '0', '0', '2026-08-02 20:00:00', ?, '0')
    `)
    for (const playerId of ['6', '7', '8']) {
      status.run(2, '200', playerId, `乙${playerId}`, '乙盟')
      attribute.run(playerId, '0.331')
    }
    for (const playerId of ['9', '10', '11', '12', '13']) {
      status.run(3, '300', playerId, `丙${playerId}`, '丙盟')
      attribute.run(playerId, '0.334')
    }
    db.close()

    const rows = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus', limit: 100, attributeMode: 'parry', sort: 'sum',
    })
    expect(rows.map((row) => row.unionId)).toEqual(['300', '100', '200'])
    expect(rows.find((row) => row.unionId === '100')).toMatchObject({
      sampleCount: 3,
      attributeSum: '0.33',
    })
    expect(rows.find((row) => row.unionId === '200')).toMatchObject({
      sampleCount: 4,
      attributeSum: '0.331',
    })
    expect(rows.find((row) => row.unionId === '300')).toMatchObject({
      sampleCount: 5,
      attributeSum: '0.334',
    })
  })

  it('ranks scalar levels, keeps zero, excludes null, and uses power then player id as tie breakers', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      alter table member_latest_attributes add column universe_level integer;
      alter table member_latest_attributes add column divine_spinal_level integer;
      update member_union_status set last_power='900719925474099312345' where player_id='1';
      update member_union_status set last_power='900719925474099412345' where player_id='2';
      update member_latest_attributes set universe_level=18, divine_spinal_level=0 where player_id='1';
      update member_latest_attributes set universe_level=18, divine_spinal_level=null where player_id='2';
      update member_latest_attributes set universe_level=0, divine_spinal_level=3 where player_id='3';
      update member_latest_attributes set universe_level=null, divine_spinal_level=3 where player_id='4';
      insert into member_union_status values
        (1, '100', '6', '同级甲', '甲盟', '7777', 210, '2026-08-02 20:00:00', null),
        (1, '100', '7', '同级乙', '甲盟', '7777', 220, '2026-08-02 20:00:00', null);
      insert into member_latest_attributes
        (player_id, damage_buff, damage_reduction, updated_at, universe_level, divine_spinal_level)
      values
        ('6', '10', '20', '2026-08-02 20:00:00', 17, 2),
        ('7', '10', '20', '2026-08-02 20:00:00', 17, 2);
    `)
    db.close()

    const universe = queryLocalRankings(dbPath, {
      board: 'leader_bonus',
      limit: 100,
      attributeMode: 'universe',
    })
    expect(universe.map((row) => 'playerId' in row && row.playerId)).toEqual(['2', '1', '6', '7', '3'])
    expect(universe.map((row) => 'attributeValue' in row && row.attributeValue)).toEqual([18, 18, 17, 17, 0])
    expect(universe[0]).not.toHaveProperty('attributeFirst')
    expect(universe[0]).not.toHaveProperty('attributeSecond')
    expect(universe[0]).not.toHaveProperty('attributeSum')

    const spinal = queryLocalRankings(dbPath, {
      board: 'leader_bonus',
      limit: 100,
      attributeMode: 'spinal',
    })
    expect(spinal.map((row) => 'playerId' in row && row.playerId)).toEqual(['4', '3', '6', '7', '1'])
    expect(spinal.map((row) => 'attributeValue' in row && row.attributeValue)).toEqual([3, 3, 2, 2, 0])
  })

  it('caps scalar member rankings at 100 rows', () => {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`alter table member_latest_attributes add column universe_level integer;
      alter table member_latest_attributes add column divine_spinal_level integer;`)
    const status = db.prepare(`
      insert into member_union_status
        (region_id, union_id, player_id, player_name, union_name, last_power, realm_id, last_seen_at, departed_at)
      values (1, '100', ?, ?, '甲盟', ?, 100, '2026-08-02 20:00:00', null)
    `)
    const attrs = db.prepare(`
      insert into member_latest_attributes
        (player_id, damage_buff, damage_reduction, updated_at, universe_level, divine_spinal_level)
      values (?, '1', '1', '2026-08-02 20:00:00', ?, null)
    `)
    for (let index = 0; index < 105; index += 1) {
      const playerId = String(1000 + index)
      status.run(playerId, `成员${index}`, String(1000 + index))
      attrs.run(playerId, index)
    }
    db.close()

    const rows = queryLocalRankings(dbPath, {
      board: 'leader_bonus',
      limit: 999,
      attributeMode: 'universe',
    })
    expect(rows).toHaveLength(100)
    expect(rows[0]).toMatchObject({ playerId: '1104', attributeValue: 104 })
    expect(rows.at(-1)).toMatchObject({ playerId: '1005', attributeValue: 5 })
  })

  it('falls back to damage when a scalar mode is requested for alliance averages', () => {
    const rows = queryLocalRankings(fixture(), {
      board: 'alliance_avg_bonus',
      limit: 100,
      attributeMode: 'universe',
    })

    expect(rows[0]).toMatchObject({
      attributeMode: 'damage',
      attributeFirst: 800,
      attributeSecond: 900,
      attributeSum: 1700,
    })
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
      sampleCount: 1,
      avgBonusSum: 700,
      avgDamageBuff: 300,
      avgDamageReduction: 400,
    })
    expect(levelRows[0]).toMatchObject({
      board: 'alliance_avg_level',
      allianceName: '甲盟',
      sampleCount: 1,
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
      41,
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

describe('extra attribute rankings', () => {
  function extraFixture() {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      alter table member_latest_attributes add column extra_attributes text;
      update member_latest_attributes set extra_attributes = '{"闪避":"10","攻击":"58416263291927"}' where player_id = '1';
      update member_latest_attributes set extra_attributes = '{"闪避":"20","攻击":"900719925474099312345"}' where player_id = '2';
      update member_latest_attributes set extra_attributes = '{"闪避":"21","攻击":"100"}' where player_id = '3';
      update member_latest_attributes set extra_attributes = '{"dodge":"19050.5","attack":"200"}' where player_id = '4';
      update member_latest_attributes set extra_attributes = '{"闪避":"99999"}' where player_id = '5';
      insert into member_union_status values
        (1, '100', '6', '坏快照成员', '甲盟', '4000', 180, '2026-08-02 20:00:00', null),
        (1, '100', '7', '缺值成员', '甲盟', '4000', 180, '2026-08-02 20:00:00', null);
      insert into member_latest_attributes (player_id, damage_buff, damage_reduction, updated_at, extra_attributes)
      values
        ('6', '1', '1', '2026-08-02 20:00:00', '{broken json'),
        ('7', '1', '1', '2026-08-02 20:00:00', '{"闪避": null, "攻击": ["9"]}');
    `)
    db.close()
    return dbPath
  }

  it('ranks member extra attributes by exact decimal with big integers intact', () => {
    const dbPath = extraFixture()
    const dodge = queryLocalRankings(dbPath, {
      board: 'leader_bonus',
      limit: 100,
      attributeMode: 'dodge',
    })
    expect(dodge.map((row) => 'playerId' in row && row.playerId)).toEqual(['4', '3', '2', '1'])
    expect(dodge[0]).toMatchObject({
      attributeMode: 'dodge',
      attributeValue: '19050.5',
    })
    expect(dodge.every((row) => row.board === 'leader_bonus')).toBe(true)

    const attack = queryLocalRankings(dbPath, {
      board: 'leader_bonus',
      limit: 100,
      attributeMode: 'attack',
    })
    expect(attack.map((row) => 'playerId' in row && row.playerId)).toEqual(['2', '1', '4', '3'])
    expect(attack.map((row) => 'attributeValue' in row && row.attributeValue)).toEqual([
      '900719925474099312345',
      '58416263291927',
      '200',
      '100',
    ])
  })

  it('averages extra attributes per alliance and supports trimming outliers', () => {
    const dbPath = extraFixture()
    const rows = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus',
      limit: 100,
      attributeMode: 'dodge',
    })
    expect(rows.map((row) => row.unionId)).toEqual(['200', '100'])
    expect(rows[0]).toMatchObject({
      board: 'alliance_avg_bonus',
      attributeMode: 'dodge',
      attributeValue: '19050.5',
    })
    expect(rows[1]).toMatchObject({
      sampleCount: 3,
      attributeMode: 'dodge',
      attributeValue: '17',
    })
    expect(queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus',
      limit: 100,
      attributeMode: 'dodge',
      trim: 1,
    })).toMatchObject([
      { unionId: '100', sampleCount: 1, attributeMode: 'dodge', attributeValue: '20' },
    ])
  })

  it('returns empty extra rankings for databases without the extra_attributes column', () => {
    const dbPath = fixture()
    expect(queryLocalRankings(dbPath, {
      board: 'leader_bonus', limit: 100, attributeMode: 'dodge',
    })).toEqual([])
    expect(queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus', limit: 100, attributeMode: 'dodge',
    })).toEqual([])
  })
})

describe('alliance average attribute growth ranking', () => {
  function growthFixture() {
    const dbPath = fixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      create table member_daily_history (
        player_id text not null,
        recorded_day text not null,
        recorded_at text not null,
        region_id integer not null,
        union_id text not null,
        union_name text,
        damage_buff text,
        damage_reduction text,
        strong_heal text,
        weak_heal text,
        strong_spirit text,
        weak_spirit text,
        parry text,
        reduce_parry text,
        breaking_armor text,
        reduce_breaking_armor text,
        universe_level integer,
        divine_spinal_level integer,
        extra_attributes text,
        primary key (player_id, recorded_day)
      );
      alter table member_latest_attributes add column strong_heal text;
      alter table member_latest_attributes add column weak_heal text;
      alter table member_latest_attributes add column strong_spirit text;
      alter table member_latest_attributes add column weak_spirit text;
      alter table member_latest_attributes add column parry text;
      alter table member_latest_attributes add column reduce_parry text;
      alter table member_latest_attributes add column breaking_armor text;
      alter table member_latest_attributes add column reduce_breaking_armor text;
      alter table member_latest_attributes add column universe_level integer;
      alter table member_latest_attributes add column divine_spinal_level integer;
      alter table member_latest_attributes add column extra_attributes text;
      update member_latest_attributes set
        updated_at = '2026-08-02 10:00:00',
        damage_buff = '100', damage_reduction = '200',
        universe_level = 10, divine_spinal_level = 20,
        extra_attributes = '{"闪避":"100","攻击":"900719925474099312345"}'
      where player_id = '1';
      update member_latest_attributes set
        updated_at = '2026-08-02 10:00:00',
        damage_buff = '10', damage_reduction = '10',
        universe_level = 5, divine_spinal_level = 20,
        extra_attributes = '{"闪避":"20","攻击":"100"}'
      where player_id = '2';
      update member_latest_attributes set
        updated_at = '2026-08-02 10:00:00',
        damage_buff = '500', damage_reduction = '500',
        universe_level = 9, divine_spinal_level = 20,
        extra_attributes = '{"闪避":"50","攻击":"500"}'
      where player_id = '3';
      update member_latest_attributes set
        updated_at = '2026-08-02 09:00:00',
        damage_buff = '500', damage_reduction = '500',
        universe_level = 9, divine_spinal_level = 20,
        extra_attributes = '{"闪避":"100","攻击":"900719925474099312345"}'
      where player_id = '4';
      update member_latest_attributes set
        updated_at = '2026-08-01 09:00:00',
        damage_buff = '9999', damage_reduction = '9999'
      where player_id = '5';

      insert into member_daily_history
        (player_id, recorded_day, recorded_at, region_id, union_id, union_name,
         damage_buff, damage_reduction, universe_level, divine_spinal_level, extra_attributes)
      values
        ('1', '2026-07-03', '2026-07-03 20:00:00', 1, '100', '甲盟', '40', '120', 7, 18, '{"闪避":"60","攻击":"900719925474099300000"}'),
        ('2', '2026-07-03', '2026-07-03 20:00:00', 1, '100', '甲盟', '30', '30', 4, 20, '{"闪避":"30","攻击":"200"}'),
        ('3', '2026-07-03', '2026-07-03 20:00:00', 1, '100', '甲盟', '480', '500', 8, 20, '{"闪避":"50","攻击":"450"}'),
        ('4', '2026-07-03', '2026-07-03 20:00:00', 2, '200', '乙盟', '100', '100', 6, 20, '{"闪避":"50","攻击":"900719925474099312000"}'),
        ('5', '2026-07-03', '2026-07-03 20:00:00', 2, '200', '乙盟', '1', '1', 1, 1, '{"闪避":"1","攻击":"1"}'),
        ('1', '2026-07-26', '2026-07-26 20:00:00', 1, '100', '甲盟', '90', '190', 9, 20, '{"闪避":"80","攻击":"900719925474099312300"}'),
        ('2', '2026-07-26', '2026-07-26 20:00:00', 1, '100', '甲盟', '10', '10', 5, 20, '{"闪避":"20","攻击":"100"}');
    `)
    db.close()
    return dbPath
  }

  it('ranks alliances by exact average growth over the default 30 days', () => {
    const dbPath = growthFixture()
    const rows = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus_growth',
      attributeMode: 'damage',
      limit: 100,
    })
    expect(rows.map((row) => row.unionId)).toEqual(['200', '100'])
    expect(rows[0]).toMatchObject({
      board: 'alliance_avg_bonus_growth',
      growthDays: 30,
      sampleCount: 1,
      attributeMode: 'damage',
      attributeFirst: '400',
      attributeSecond: '400',
      attributeSum: '800',
      attributeValue: '800',
    })
    expect(rows[1]).toMatchObject({
      board: 'alliance_avg_bonus_growth',
      sampleCount: 3,
      attributeMode: 'damage',
      attributeFirst: '20',
      attributeSecond: '20',
      attributeSum: '40',
      attributeValue: '40',
    })
    const buffRows = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus_growth',
      attributeMode: 'damage',
      sort: 'buff',
      limit: 100,
    })
    expect(buffRows[1]).toMatchObject({ attributeFirst: '20', attributeValue: '20' })
  })

  it('honors a custom growth window and excludes members without a baseline', () => {
    const dbPath = growthFixture()
    const rows = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus_growth',
      attributeMode: 'damage',
      growthDays: 7,
      limit: 100,
    })
    expect(rows).toMatchObject([
      {
        unionId: '100',
        growthDays: 7,
        sampleCount: 2,
        attributeFirst: '5',
        attributeSecond: '5',
        attributeSum: '10',
        attributeValue: '10',
      },
    ])
    // No row near the 14-day cutoff (grace window) means no baseline baseline.
    expect(queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus_growth',
      attributeMode: 'damage',
      growthDays: 14,
      limit: 100,
    })).toEqual([])
  })

  it('trims extreme member growth before averaging', () => {
    const rows = queryLocalRankings(growthFixture(), {
      board: 'alliance_avg_bonus_growth',
      attributeMode: 'damage',
      trim: 1,
      limit: 100,
    })
    expect(rows).toMatchObject([
      {
        unionId: '100',
        sampleCount: 1,
        attributeFirst: '20',
        attributeSecond: '0',
        attributeSum: '20',
        attributeValue: '20',
      },
    ])
  })

  it('uses the most recent roster before ranking, independently of sample count and member boards', () => {
    const dbPath = growthFixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      insert into union_power_history values
        (2, '200', '乙盟', '9999', 40, '乙盟主', '2026-08-03 20:00:00');
      update member_union_status set realm_id = 900 where player_id = '4';
      update member_latest_attributes set parry = '1', reduce_parry = '2';
    `)
    db.close()
    for (const board of ['alliance_power', 'alliance_avg_bonus', 'alliance_avg_level', 'alliance_avg_bonus_growth'] as const) {
      const rows = queryLocalRankings(dbPath, { board, limit: 1 })
      expect(rows).toMatchObject([{ unionId: '100', memberCount: 41 }])
      expect(queryLocalRankings(dbPath, {
        board, limit: 100, allianceFilter: { mode: 'include', keys: ['2:200'] },
      })).toEqual([])
    }
    for (const attributeMode of ['damage', 'parry', 'dodge'] as const) {
      expect(queryLocalRankings(dbPath, { board: 'alliance_avg_bonus', attributeMode, trim: 1, limit: 100 }))
        .toMatchObject([{ unionId: '100', memberCount: 41, sampleCount: 1 }])
    }
    expect(queryLocalRankings(dbPath, { board: 'leader_power', limit: 1 })[0].unionId).toBe('200')
    expect(queryLocalRankings(dbPath, { board: 'leader_bonus', limit: 100 }).some(row => row.unionId === '200')).toBe(true)
    expect(queryLatestAlliancePowerRows(dbPath)).toHaveLength(2)
  })

  it('applies alliance include/exclude filters on growth rankings', () => {
    const dbPath = growthFixture()
    const included = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus_growth',
      attributeMode: 'damage',
      limit: 100,
      allianceFilter: { mode: 'include', keys: ['1:100'] },
    })
    expect(included.map((row) => row.unionId)).toEqual(['100'])
    expect(included[0]).toMatchObject({ sampleCount: 3, attributeValue: '40' })

    const excluded = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus_growth',
      attributeMode: 'damage',
      limit: 100,
      allianceFilter: { mode: 'exclude', keys: ['1:100'] },
    })
    expect(excluded.map((row) => row.unionId)).toEqual(['200'])

    const unmatched = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus_growth',
      attributeMode: 'damage',
      limit: 100,
      allianceFilter: { mode: 'include', keys: ['9:999'] },
    })
    expect(unmatched).toEqual([])
  })

  it('supports any extra attribute and signed decimal averages exactly', () => {
    const dbPath = growthFixture()
    const dodge = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus_growth',
      attributeMode: 'dodge',
      limit: 100,
    })
    expect(dodge.map((row) => row.unionId)).toEqual(['200', '100'])
    expect(dodge[0]).toMatchObject({ attributeMode: 'dodge', attributeValue: '50' })
    expect(dodge[1]).toMatchObject({ attributeMode: 'dodge', attributeValue: '10' })

    const attack = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus_growth',
      attributeMode: 'attack',
      limit: 100,
    })
    expect(attack[0]).toMatchObject({ unionId: '100', attributeMode: 'attack', attributeValue: '4098.33' })
    expect(attack[1]).toMatchObject({ unionId: '200', attributeMode: 'attack', attributeValue: '345' })

    const universe = queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus_growth',
      attributeMode: 'universe',
      limit: 100,
    })
    expect(universe[1]).toMatchObject({ unionId: '100', attributeMode: 'universe', attributeValue: '1.67' })
  })

  it('preserves numeric JSON above the JS and SQLite integer limits, preferring canonical keys', () => {
    const dbPath = growthFixture()
    const db = new DatabaseSync(dbPath)
    db.exec(`
      update member_latest_attributes set extra_attributes = '{"攻击":"1","attack":900719925474099312346}' where player_id = '1';
      update member_daily_history set extra_attributes = '{"攻击":900719925474099312345}' where player_id = '1';
      update member_daily_history set extra_attributes = 'not json' where player_id != '1';
    `)
    db.close()
    expect(queryLocalRankings(dbPath, {
      board: 'alliance_avg_bonus_growth', attributeMode: 'attack', limit: 10,
    })).toMatchObject([{ unionId: '100', attributeValue: '1' }])
  })

  it('returns empty growth rankings when the history tables lack required columns', () => {
    expect(queryLocalRankings(fixture(), {
      board: 'alliance_avg_bonus_growth',
      attributeMode: 'damage',
      limit: 100,
    })).toEqual([])
    expect(parseLocalRankingBoard('alliance_avg_bonus_growth')).toBe('alliance_avg_bonus_growth')
  })
})
