import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { PlannerJob } from '../shared/alliancePlanner.ts'
import { createPlannerSavedStore } from './alliancePlannerSaved.ts'

const root = () => mkdtempSync(join(tmpdir(), 'planner-save-test-'))
const cleanup: (() => void)[] = []
afterEach(() => { while (cleanup.length) cleanup.pop()!(); vi.restoreAllMocks() })

function fixture() {
  const dir = root()
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'plans.sqlite3')
  const history = join(dir, 'history.sqlite3')
  return { file, history }
}
function plan(id: string, unionId = 'home', at = '2026-11-03T01:00:00Z'): PlannerJob {
  const target = { regionId:101, unionId }
  return { id, status:'succeeded', createdAt:at, completedAt:at, target,
    result: { asOfDay:'2026-11-03', target, status:'succeeded', complete:true,
      targetMode:'named', hypotheticalTargets:false, quotaSource:'site', month:1,
      holderCount:1, holdPersonDays:28, runtimeMs:10, checked:1, alternatives:[],
      optimality:{ bestFound:true, globalOptimalityProven:false },
      assumptions:{ holdGrowthPercentPer30Days:1.5, controlledGrowthIsUserScenario:true, unusedGrowthIsAutomaticReserve:false },
      snapshotVersion:'a'.repeat(64), modelVersion:'test', ruleVersion:'test', reason:null,
      finalRoster:[{ id:'a', name:'甲', power:'124' },{ id:'b', name:'乙', power:'456' }],
      verification:{ allTargetsPresent:true, powersNeverDecrease:true, monthlyTransitionsChecked:true,
        admissionsAndSlotsChecked:true, memberChoicesChecked:true },
      timeline:[{ month:1, date:'2026-12-01', holds:['a'], powers:{a:'124',b:'456'}, events:[{type:'arrival',id:'b'}],
        quotaBefore:[1,1,1,1],quotaAfter:[1,1,1,1], countsBefore:[0,1,0,0,0],countsAfter:[1,1,0,0,0] }] } }
}
it('isolates simulations by month without replacing the current plan or tracking hypothetical recruits', () => {
  const store = createPlannerSavedStore(fixture().file)
  cleanup.push(store.close)
  const home=plan('current')
  store.save(1,home)
  for (const month of ['2026-12','2027-01']) {
    const next=plan(month,'home','2026-11-05T01:00:00Z')
    next.target.mergeMonth=month
    next.result!.merge={month,offset:month==='2026-12'?1:2,size:32,local:'a',peer:'b',prefixes:[1,2,3,4]}
    store.save(1,next)
  }
  expect(store.read(1)?.id).toBe('current')
  expect(store.read(1,home.target)?.id).toBe('current')
  expect(store.read(1,{...home.target,mergeMonth:'2026-12'})?.id).toBe('2026-12')
  expect(store.read(1,{...home.target,mergeMonth:'2027-01'})?.id).toBe('2027-01')
    for (const date of ['2027-01-02','2027-01-16']) {
      const next = plan(date,'home','2026-11-05T01:00:00Z')
      next.target={...next.target,mergeMonth:'2027-01',mergeDate:date}
      next.result!.target=next.target
      next.result!.merge={month:'2027-01',date,offset:3,size:32,local:'a',peer:'b',prefixes:[1,2,3,4]}
      store.save(1,next)
    }
    expect(store.read(1,{...home.target,mergeMonth:'2027-01',mergeDate:'2027-01-02'})?.id).toBe('2027-01-02')
    expect(store.read(1,{...home.target,mergeMonth:'2027-01',mergeDate:'2027-01-16'})?.id).toBe('2027-01-16')
    expect(store.read(1,{...home.target,mergeMonth:'2027-01'})?.id).toBe('2027-01')
})
it('persists only the latest verified result per owner and target across service restart', () => {
  const {file} = fixture()
  const store = createPlannerSavedStore(file)
  cleanup.push(store.close)
  expect(store.read(1)).toBeNull()
  store.save(1,plan('first'))
  store.save(1,plan('other','away','2026-11-04T01:00:00Z'))
  store.save(2,plan('second-owner'))
  store.close()
  const restored = createPlannerSavedStore(file)
  cleanup.push(restored.close)
  const target = plan('unused').target
  expect(restored.read(1)?.id).toBe('other')
  expect(restored.read(1,target)?.id).toBe('first')
  expect(restored.read(2,target)?.id).toBe('second-owner')
  expect(restored.read(3,target)).toBeNull()
  expect(restored.read(1,{...target,regionId:102})).toBeNull()
  for (const status of ['cancelled','limited','failed','incomplete','blocked'] as const)
    restored.save(1,{...plan(status),status})
  const invalid = plan('invalid')
  invalid.result!.verification!.memberChoicesChecked = false
  restored.save(1,invalid)
  expect(restored.read(1,target)?.id).toBe('first')
  restored.save(1,plan('new','home','2026-11-05T01:00:00Z'))
  restored.save(1,plan('late'))
  expect(restored.read(1)?.id).toBe('new')
  expect(restored.read(1,plan('unused','away').target)?.id).toBe('other')
})

it('follows real members through a transfer without saving role IDs and filters derived or missing observations', () => {
  const {file,history} = fixture()
  const db = new DatabaseSync(history)
  cleanup.push(() => db.close())
  db.exec(`CREATE TABLE member_daily_history(player_id TEXT,server_id INTEGER,region_id INTEGER,union_id TEXT,
      recorded_day TEXT,recorded_at TEXT,fight_power TEXT);
    INSERT INTO member_daily_history VALUES
      ('raw-a',10,101,'home','2026-11-03','2026-11-03 01:00','123'),
      ('raw-b',11,101,'away','2026-11-03','2026-11-03 01:00','456'),
      ('raw-a',10,101,'home','2026-11-04','2026-11-04 01:00','9007199254740993123456'),
      ('raw-b',11,101,'home','2026-11-04','2026-11-04 02:00','550'),
      ('raw-a',10,101,'home','2026-11-05','2026-11-05 01:00','991'),
      ('raw-b',11,101,'home','2026-11-05','2026-11-05 01:00','992'),
      ('raw-a',10,101,'home','2026-11-06','2026-11-06 01:00','993'),
      ('raw-b',15,101,'home','2026-11-06','2026-11-06 01:00','994')`)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(2_000_000)
  let day = '2026-11-04'
  const store = createPlannerSavedStore(file, { file:history, day:() => day, publicId:(_r,_u,p) => p.slice(4) })
  cleanup.push(store.close)
  store.save(1,plan('tracked'),[{id:'a',regionId:101,unionId:'home'},{id:'b',regionId:101,unionId:'away'},
    {id:'irrelevant',regionId:101,unionId:'away'}])
  store.tick()
  store.close()
  const persisted = new DatabaseSync(file,{readOnly:true})
  try {
    const row = persisted.prepare('SELECT * FROM planner_last').get()!
    expect(row.checked_day).toBe(day)
    expect(JSON.stringify(row)).not.toMatch(/raw-a|raw-b|irrelevant/)
  } finally { persisted.close() }
  expect(store.read(1)?.tracking).toEqual({day,powers:{a:'9007199254740993123456',b:'550'},inGuild:expect.arrayContaining(['a','b']),expected:2})
  db.exec(`CREATE TABLE member_daily_backfill_provenance(player_id,recorded_day);
    CREATE TABLE member_daily_projection_audit(player_id,target_day);
    INSERT INTO member_daily_backfill_provenance VALUES('raw-a','2026-11-05');
    INSERT INTO member_daily_projection_audit VALUES('raw-b','2026-11-05')`)
  day = '2026-11-05'
  clock.mockReturnValue(4_000_000)
  store.tick()
  expect(store.read(1)?.tracking).toEqual({day,powers:{},inGuild:[],expected:2})
  db.exec('DELETE FROM member_daily_projection_audit')
  clock.mockReturnValue(6_000_000)
  store.tick()
  expect(store.read(1)?.tracking?.powers).toEqual({b:'992'})
  day = '2026-11-06'
  expect(store.read(1)?.tracking?.powers).toEqual({a:'993'})
  day = '2026-12-09'
  expect(store.read(1)?.tracking?.day).toBe('2026-11-06')
  expect(store.read(1)?.id).toBe('tracked')
})
