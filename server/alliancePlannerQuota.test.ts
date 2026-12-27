import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { readLatestPlannerQuota } from './alliancePlannerQuota.ts'

it('reads the latest complete current-month quota observation and fails closed', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'planner-quota-'))
  try {
    const file = path.join(root, 'history.sqlite3')
    const db = new DatabaseSync(file)
    db.exec(`create table union_rating_quota_observations (
      rating_month text, union_id text, server_id integer, source_region_id integer,
      observed_at text, member_count integer, grade_list_json text,
      primary key (rating_month, union_id, observed_at))`)
    const insert = db.prepare('insert into union_rating_quota_observations values (?,?,?,?,?,?,?)')
    insert.run('2026-12', 'u1', 1, 407, '2026-12-04T00:01:12+08:00', 65,
      JSON.stringify([{ rate: 4, current: 8, limit: 2 }, { rate: 3, current: 8, limit: 3 },
        { rate: 2, current: 13, limit: 5 }, { rate: 1, current: 13, limit: 5 }]))
    insert.run('2026-12', 'u1', 1, 407, '2026-12-20T00:01:12+08:00', 65,
      JSON.stringify([{ rate: 4, current: 0, limit: 0 }, { rate: 3, current: 1, limit: 3 },
        { rate: 2, current: 2, limit: 6 }, { rate: 1, current: 2, limit: 6 }]))
    insert.run('2026-11', 'u1', 1, 407, '2026-11-20T00:01:12+08:00', 65,
      JSON.stringify([{ rate: 4, limit: 9 }, { rate: 3, limit: 9 }, { rate: 2, limit: 9 }, { rate: 1, limit: 9 }]))
    db.close()
    expect(readLatestPlannerQuota(file, 'u1', '2026-12')).toEqual([0, 3, 6, 6])
    expect(readLatestPlannerQuota(file, 'u1', '2026-10')).toBeNull()
    expect(readLatestPlannerQuota(file, 'missing', '2026-12')).toBeNull()
    expect(readLatestPlannerQuota(path.join(root, 'missing.sqlite3'), 'u1', '2026-12')).toBeNull()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
