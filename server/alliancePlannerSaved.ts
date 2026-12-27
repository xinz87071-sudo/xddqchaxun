import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import type { PlannerDayCheck, PlannerJob, PlannerTarget } from '../shared/alliancePlanner.ts'

export type PlannerSource = { id: string; regionId: number; unionId: string }
type History = {
  file: string
  day: () => string
  publicId: (region: number, union: string, player: string) => string
}
type Stored = { job_id: string; payload: string; sources: string; check_json: string | null; as_of: string; through_day: string }

// ':' is not a valid guild-ID character. Simulations cannot replace live plans.
function guildKey(target: PlannerTarget) {
  return target.mergeMonth ? 'future:' + (target.mergeDate ?? target.mergeMonth) + ':' + target.unionId : target.unionId
}

// Resolve the original public ID against the plan-day history. A later transfer
// changes union-based public IDs, so subsequent checks use the same server/role
// inside this read transaction only. No raw player IDs are persisted or returned.
function checkDay(history: History, row: Stored, day: string): PlannerDayCheck {
  const db = new DatabaseSync(history.file, { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; BEGIN')
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
    const excludeBackfill = exists.get('member_daily_backfill_provenance')
      ? 'AND NOT EXISTS(SELECT 1 FROM member_daily_backfill_provenance b WHERE b.player_id=d.player_id AND b.recorded_day=d.recorded_day)' : ''
    let excludeProjection = ''
    if (exists.get('member_daily_projection_audit')) {
      // The current schema indexes (migration_id,player_id); older layouts
      // have no migration column or permit NULLs. Don't miss those rows.
      const migration = db.prepare('PRAGMA table_info(member_daily_projection_audit)').all().find(c => c.name === 'migration_id')
      const byRun = migration?.notnull && migration.pk === 1
        ? 'AND p.migration_id IN (SELECT DISTINCT migration_id FROM member_daily_projection_audit)' : ''
      excludeProjection = `AND NOT EXISTS(SELECT 1 FROM member_daily_projection_audit p
        WHERE p.player_id=d.player_id AND p.target_day=d.recorded_day ${byRun})`
    }
    const original = db.prepare('SELECT player_id,server_id FROM member_daily_history WHERE region_id=? AND union_id=? AND recorded_day=?')
    const sources: PlannerSource[] = JSON.parse(row.sources)
    const job: PlannerJob = JSON.parse(row.payload)
    const wanted = new Set(sources.map(s => s.id))
    const visited = new Set<string>()
    const roles = new Map<string, { id:string; server:string }>()
    const powers: Record<string,string> = {}
    const inGuild: string[] = []
    for (const s of sources) {
      const key = s.regionId + ':' + s.unionId
      if (visited.has(key)) continue
      visited.add(key)
      for (const member of original.all(s.regionId, s.unionId, row.as_of)) {
        const player = String(member.player_id)
        const id = history.publicId(s.regionId, s.unionId, player)
        if (!wanted.has(id)) continue
        roles.set(player, { id, server:String(member.server_id) })
      }
    }
    // Evaluate projection provenance once per plan, not once per role.
    // At most 200 existing and 200 incoming real members are tracked.
    if (roles.size) {
      const marks = Array(roles.size).fill('?').join(',')
      const observed = db.prepare(`SELECT player_id,server_id,fight_power,union_id FROM member_daily_history d
        WHERE player_id IN (${marks}) AND recorded_day=? AND substr(recorded_at,1,10)=recorded_day
        ${excludeBackfill} ${excludeProjection}`).all(...roles.keys(), day)
      for (const member of observed) {
        const role = roles.get(String(member.player_id))
        if (!role || String(member.server_id) !== role.server || !/^\d{1,80}$/.test(String(member.fight_power))) continue
        powers[role.id] = String(member.fight_power)
        if (String(member.union_id) === job.target.unionId) inGuild.push(role.id)
      }
    }
    return { day, powers, inGuild, expected: wanted.size }
  } finally { db.close() }
}

export function createPlannerSavedStore(file: string, history?: History) {
  let database: DatabaseSync | undefined
  function open() {
    if (database) return database
    mkdirSync(path.dirname(file), {recursive:true})
    const db = new DatabaseSync(file)
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS planner_last (
        owner INTEGER NOT NULL, region INTEGER NOT NULL, guild TEXT NOT NULL, job_id TEXT UNIQUE NOT NULL,
        completed TEXT NOT NULL, as_of TEXT NOT NULL, through_day TEXT NOT NULL, payload TEXT NOT NULL,
        sources TEXT NOT NULL, check_json TEXT, checked_day TEXT, attempted INTEGER DEFAULT 0,
        PRIMARY KEY(owner,region,guild))`)
      database = db
      return db
    } catch (error) { db.close(); throw error }
  }
  function refresh(row: Stored, day: string) {
    if (!history || row.sources === '[]' || day < row.as_of || day > row.through_day) return
    const db = open()
    db.prepare('UPDATE planner_last SET attempted=? WHERE job_id=?').run(Date.now(),row.job_id)
    const check = checkDay(history, row, day)
    const complete = Object.keys(check.powers).length === check.expected
    db.prepare('UPDATE planner_last SET check_json=?, checked_day=? WHERE job_id=?')
      .run(JSON.stringify(check), complete ? day : null, row.job_id)
    return check
  }
  return {
    save(owner: number, job: PlannerJob, sources: PlannerSource[] = []) {
      const result = job.result
      if (!Number.isSafeInteger(owner) || owner < 1 || job.status !== 'succeeded' || !result?.complete
          || result.status !== 'succeeded' || !job.completedAt
          || !['allTargetsPresent','powersNeverDecrease','monthlyTransitionsChecked','admissionsAndSlotsChecked','memberChoicesChecked']
            .every(k => result.verification?.[k] === true)
          || job.target.regionId !== result.target.regionId || job.target.unionId !== result.target.unionId
          || job.target.mergeMonth !== result.merge?.month || job.target.mergeDate !== result.merge?.date
          || job.target.mergeDate !== result.target.mergeDate) return
      const tracked = new Set(result.timeline.flatMap(s => [...s.holds, ...s.events.flatMap(e => e.id ? [e.id] : [])]))
      const refs = job.target.mergeMonth ? [] : sources.filter(s => tracked.has(s.id))
      const end = result.timeline.at(-1)?.date ?? result.asOfDay
      const through = new Date(Date.parse(end) + 7 * 86400000).toISOString().slice(0,10)
      open().prepare(`INSERT INTO planner_last(owner,region,guild,job_id,completed,as_of,through_day,payload,sources)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,region,guild) DO UPDATE SET job_id=excluded.job_id,
        completed=excluded.completed,as_of=excluded.as_of,through_day=excluded.through_day,payload=excluded.payload,
        sources=excluded.sources,check_json=NULL,checked_day=NULL,attempted=0
        WHERE excluded.completed>=planner_last.completed`)
        .run(owner,job.target.regionId,guildKey(job.target),job.id,job.completedAt,result.asOfDay,through,JSON.stringify(job),JSON.stringify(refs))
    },
    read(owner: number, target?: PlannerTarget): PlannerJob | null {
      if (!Number.isSafeInteger(owner) || owner < 1 || (!database && !existsSync(file))) return null
      const db = open()
      const row = (target ? db.prepare('SELECT * FROM planner_last WHERE owner=? AND region=? AND guild=?')
        .get(owner,target.regionId,guildKey(target)) : db.prepare("SELECT * FROM planner_last WHERE owner=? AND guild NOT LIKE 'future:%' ORDER BY completed DESC LIMIT 1").get(owner)) as (Stored & {attempted:number;checked_day:string|null}) | undefined
      if (!row) return null
      const job: PlannerJob = JSON.parse(row.payload)
      if (row.check_json) job.tracking = JSON.parse(row.check_json)
      if (history && row.checked_day !== history.day() && (job.tracking?.day !== history.day() || Date.now() - row.attempted > 60000)) {
        try { job.tracking = refresh(row,history.day()) ?? job.tracking } catch { /* history can be offline; retain original plan */ }
      }
      return job
    },
    // Bounded retries allow a late daily import without reading the whole history.
    tick() {
      if (!history || (!database && !existsSync(file))) return
      const day = history.day()
      const rows = open().prepare(`SELECT * FROM planner_last WHERE sources!='[]' AND as_of<=? AND through_day>=?
        AND (checked_day IS NULL OR checked_day!=?) AND attempted<? ORDER BY attempted LIMIT 4`)
        .all(day,day,day,Date.now()-1800000)
      for (const row of rows) {
        try { refresh(row as Stored,day) } catch { console.warn('[planner] daily history unavailable') }
      }
    },
    close() { database?.close(); database=undefined },
  }
}
