import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { buildJiuyouPublicView, confirmJiuyouCapture, importJiuyouLocalPackage,
  isJiuyouGroupSettled, normalizeJiuyouCaptureStore, publishJiuyouCapture } from './jiuyou.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const python = process.env.XDDQ_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')

function actualFixtureFlow(mode: 'draft' | 'settled') {
  // Only protocol/login transport is mocked. Execute the real Python pool
  // entry, full collector, SQLite merge and MuMu-format package builder.
  return JSON.parse(execFileSync(python, ['-X', 'utf8', '-c', `
import json, sys
sys.path.insert(0, sys.argv[1])
from test_jiuyou_full_pool_flow import FullPoolFlowTests
import collect_jiuyou_admin_groups as collector
fixture=FullPoolFlowTests()
fixture.setUp()
try:
    if sys.argv[2]=='settled':
        fixture.test_existing_reviewed_group_is_backfilled_and_settled_without_unpublishing()
    else:
        fixture.patches()
        fixture.collect_pool()
    captures=fixture.saved()
    print(json.dumps({'store':{'version':1,'captures':captures},
                      'package':collector.build_local_import_package(captures[0])},ensure_ascii=False))
finally:
    fixture.doCleanups()
`, path.join(root, 'runtime/scripts'), mode], { encoding: 'utf8', windowsHide: true, timeout: 20000 }))
}

it('publishes complete pool data through the same import/review path as a MuMu package', () => {
  const fixture = actualFixtureFlow('draft')
  const imported = importJiuyouLocalPackage({ version: 1, captures: [] }, fixture.package,
    { id: 'fixture-import' })
  const capture = imported.capture
  expect(capture.groups).toHaveLength(1)
  expect(capture.groups[0].alliances.map(row => row.power)).toEqual(['1000', '2000', '3000', '4000'])
  expect(capture.groups[0].alliances.map(row => row.score)).toEqual([101, 102, 103, 104])
  expect(capture.groups[0].alliances.map(row => row.overallRank)).toEqual([4, 3, 2, 1])
  expect(capture.status).toBe('pending_review')
  expect(capture.publishedAt).toBeNull()
  expect(isJiuyouGroupSettled(capture.groups[0])).toBe(false)
  const published = publishJiuyouCapture(confirmJiuyouCapture(capture, '2026-10-10T14:02:00Z'), '2026-10-10T14:03:00Z')
  const view = buildJiuyouPublicView([published], { eventMonth: '2026-10', weekIndex: 2 })
  expect(view.rows[0].groups[0].alliances).toHaveLength(4)
  expect(view.rows[0].groups[0].alliances.map(row => row.power).sort()).toEqual(['1000', '2000', '3000', '4000'])
})

it('serves already-published groups with actual settled results after the pool merge', () => {
  const fixture = actualFixtureFlow('settled')
  const store = normalizeJiuyouCaptureStore(fixture.store)
  expect(store.captures).toHaveLength(1)
  const capture = store.captures[0]
  expect(capture.status).toBe('confirmed')
  expect(capture.publishedAt).toBe('2026-10-10T01:01:00Z')
  expect(isJiuyouGroupSettled(capture.groups[0])).toBe(true)
  const view = buildJiuyouPublicView(store.captures, { eventMonth: '2026-10', weekIndex: 2 })
  expect(view.rows[0].groups[0].resultAvailable).toBe(true)
  expect(view.rows[0].groups[0].alliances.map(row => row.finalRank).sort((a, b) => Number(a) - Number(b))).toEqual([9, 10, 11, 12])
  expect(capture.groups[0].alliances.map(row => row.settlementBaselineScore)).toEqual([100, 100, 100, 100])
  // Re-loading must recompute from real baselines, not trust a stale end rank.
  fixture.store.captures[0].groups[0].alliances[0].finalRank = 1
  const reloaded = normalizeJiuyouCaptureStore(fixture.store).captures[0]
  expect(reloaded.groups[0].alliances[0].finalRank).toBe(12)
  // Ambiguous deltas must not fabricate a fully settled group.
  fixture.store.captures[0].groups[0].alliances[0].settlementBaselineScore = 99
  expect(isJiuyouGroupSettled(normalizeJiuyouCaptureStore(fixture.store).captures[0].groups[0])).toBe(false)
  // Internal evidence is generated from trusted observed data, never accepted
  // as a new arbitrary field from a local upload.
  fixture.package.capture.groups[0].alliances[0].settlementBaselineScore = 100
  expect(() => importJiuyouLocalPackage({ version: 1, captures: [] }, fixture.package,
    { id: 'reject-evidence-in-upload' })).toThrow()
})
