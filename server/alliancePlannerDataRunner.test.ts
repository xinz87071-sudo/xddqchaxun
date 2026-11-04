import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { expect, it } from 'vitest'
import type { PlannerScopeEnvelope } from './alliancePlannerScope.ts'
import { createPlannerDataRunner } from './alliancePlannerDataRunner.ts'

it('executes the real read-only Python protocol on an isolated fixture', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'planner-runner-'))
  try {
    execFileSync('python', ['-B', '-c', `from pathlib import Path
import sys,json
from planner_test_support import PlannerFixture,seed_current_scope,planner_fixture
from history_db import init_db
import sqlite3
root=Path(sys.argv[1]); db=root/'history.sqlite3'; evidence=root/'evidence'; evidence.mkdir()
with sqlite3.connect(db) as c: init_db(c)
with planner_fixture() as template:
 f=PlannerFixture(db,evidence,template.scope)
 seed_current_scope(f)
 (root/'scope.json').write_text(json.dumps(f.scope),encoding='utf-8')`, dir], { cwd: path.resolve('runtime/scripts'), windowsHide: true })
    const scope = JSON.parse(await readFile(path.join(dir, 'scope.json'), 'utf8')) as PlannerScopeEnvelope
    const config = { python: 'python', scriptPath: path.resolve('runtime/scripts/planner_local_data.py'),
      dbPath: path.join(dir, 'history.sqlite3'), evidenceRoot: path.join(dir, 'evidence'), cwd: process.cwd() }
    const report = await createPlannerDataRunner(config).audit(scope)
    expect(report.dataState).toBe('ready')
    expect(report.counts).toMatchObject({ activeMembers: 3, ratedMembers: 3, ownMembers: 2 })
    expect(JSON.stringify(report)).not.toContain('synthetic-1')
    const loaded = await createPlannerDataRunner(config).snapshot(scope)
    expect(loaded.audit).toEqual(report)
    expect(loaded.snapshot?.members).toHaveLength(3)
    expect(loaded.snapshot?.snapshotVersion).toBe(report.snapshotVersion)
    expect(loaded.snapshot?.members.filter(m => m.own)).toHaveLength(2)
    await expect(createPlannerDataRunner({ ...config, dbPath: path.join(dir, 'missing.sqlite3') }).audit(scope))
      .rejects.toMatchObject({ code: 'planner_unavailable' })
    const wrong = path.join(dir, 'wrong.py')
    await writeFile(wrong, `print('{"type":"result","value":{"dataState":"ready"}}')`)
    await expect(createPlannerDataRunner({ ...config, scriptPath: wrong }).audit(scope))
      .rejects.toMatchObject({ code: 'planner_invalid_result' })
  } finally { await rm(dir, { recursive: true, force: true }) }
})
