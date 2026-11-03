import { expect, it, vi } from 'vitest'
import type { PlannerScopeEnvelope } from './alliancePlannerScope.ts'
import type { PlannerDataAudit } from './alliancePlannerDataRunner.ts'
import { createPlannerReadinessService, plannerShanghaiDay } from './alliancePlannerReadiness.ts'

const scope: PlannerScopeEnvelope = { target: { regionId: 101, unionId: 'test-a' },
  asOfDay: '2026-11-03', ratingMonth: '2026-11', catalogVersion: 'synthetic-v1', scopeKey: 'synthetic',
  physicalBounds: { sequenceKey: 'fixture', bid: 310001, eid: 310016 }, sourceRegionIds: [101],
  guilds: [{ unionId: 'test-a', sourceRegionIds: [101], homeServerId: 310001, expectedMembers: 2,
    disposition: 'active', queriedAt: '2026-11-03 10:00:00' }], currentQuota: [2, 3, 5, 5],
  populationEvidence: 'known-catalog-only', issues: [] }
const data: PlannerDataAudit = { schemaVersion: 1, dataDay: '2026-11-03', snapshotVersion: 'a'.repeat(64),
  dataState: 'ready', counts: { expectedGuilds: 1, completeGuilds: 1, activeMembers: 2, ratedMembers: 2,
    ownMembers: 2, backfillPoints: 0, projectedPoints: 0, unprovenPoints: 0 }, issues: [] }
function fixture() { return { resolveScope: vi.fn(async () => structuredClone(scope)), audit: vi.fn(async () => structuredClone(data)),
  currentDay: () => '2026-11-03', readSourceVersion: vi.fn(async () => 'v1') } }
it('never publishes a model just because data is ready, and strips private extras', async () => {
  const deps = fixture()
  deps.audit.mockResolvedValue({ ...data, privatePath: 'private-secret' } as PlannerDataAudit)
  const service = createPlannerReadinessService(deps)
  const result = await service.inspect(scope.target)
  expect(result.dataState).toBe('ready')
  expect(result.status).toBe('blocked')
  expect(result.models).toEqual({ growth: 'unavailable', rating: 'unavailable', rules: 'unverified' })
  expect(result.issues.map(i => i.code)).toEqual(['growth_unavailable', 'rating_model_unavailable', 'rule_profile_unverified'])
  expect(JSON.stringify(result)).not.toContain('private-secret')
  await service.close()
})
it('blocks a source version change instead of mixing generations', async () => {
  const deps = fixture()
  deps.readSourceVersion.mockResolvedValueOnce('v1').mockResolvedValueOnce('v2')
  const result = await createPlannerReadinessService(deps).inspect(scope.target)
  expect(result.dataState).toBe('blocked')
  expect(result.issues.map(i => i.code)).toContain('snapshot_changed')
})
it('cannot discard scope gaps when the reader reports ready', async () => {
  const deps = fixture()
  deps.resolveScope.mockResolvedValue({ ...scope, issues: [{ code: 'pool_incomplete', message: 'internal path' }] })
  const result = await createPlannerReadinessService(deps).inspect(scope.target)
  expect(result.dataState).toBe('blocked')
  expect(result.issues.map(i => i.code)).toContain('pool_incomplete')
  expect(JSON.stringify(result)).not.toContain('internal path')
})
it('waits for live cancellation, rejects concurrency and stays closed', async () => {
  const deps = fixture()
  let started!: () => void
  let ended = false
  const active = new Promise<void>(resolve => { started = resolve })
  const service = createPlannerReadinessService({ ...deps,
    audit: (_scope, signal) => new Promise((_resolve, reject) => {
      signal!.addEventListener('abort', () => { ended = true; reject(new Error('cancelled')) }, { once: true })
      started()
    }) })
  const task = service.inspect(scope.target).catch(error => error)
  await active
  await expect(service.inspect(scope.target)).rejects.toMatchObject({ code: 'planner_busy' })
  await service.close()
  expect(ended).toBe(true)
  await task
  await expect(service.inspect(scope.target)).rejects.toMatchObject({ code: 'planner_closed' })
  await service.close()
})
it('sanitizes internal errors and recovers its occupancy', async () => {
  const deps = fixture()
  deps.audit.mockRejectedValueOnce(new Error('private-path-secret'))
  const service = createPlannerReadinessService(deps)
  await expect(service.inspect(scope.target)).rejects.toMatchObject({ message: 'planner_unavailable' })
  expect((await service.inspect(scope.target)).status).toBe('blocked')
})
it('uses the Beijing calendar across UTC midnight boundaries', () => {
  expect(plannerShanghaiDay(new Date('2026-11-02T16:00:00Z'))).toBe('2026-11-03')
  expect(plannerShanghaiDay(new Date('2026-11-02T15:59:59Z'))).toBe('2026-11-02')
})
