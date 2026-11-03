import { expect, expectTypeOf, it } from 'vitest'
import type { PlannerReadiness } from '../shared/alliancePlanner.ts'

it('keeps data readiness separate from model availability', () => {
  const report = {
    status: 'blocked', dataState: 'ready', asOfDay: '2026-11-03',
    dataDay: '2026-11-03', ratingMonth: '2026-11',
    target: { regionId: 101, unionId: 'test-a' }, snapshotVersion: 'synthetic-v1',
    counts: { expectedGuilds: 2, completeGuilds: 2, activeMembers: 3, ratedMembers: 3,
      ownMembers: 2, backfillPoints: 0, projectedPoints: 0, unprovenPoints: 0 },
    populationEvidence: 'known-catalog-only',
    models: { growth: 'unavailable', rating: 'unavailable', rules: 'unverified' },
    issues: [{ code: 'growth_unavailable', message: '暂无已校验的本站成长模型' }],
  } satisfies PlannerReadiness
  expect(report.status).toBe('blocked')
  expectTypeOf<PlannerReadiness['dataDay']>().toEqualTypeOf<string | null>()
})
