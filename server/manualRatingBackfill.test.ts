import { describe, expect, it } from 'vitest'
import {
  buildManualRatingCoverage,
  buildManualRatingTargetSnapshot,
  calculateCompleteMissingRanges,
  mergeManualRatingAttempts,
  normalizeManualRatingScope,
  resolveAccountHomeMountain,
  selectManualRatingAccounts,
  updateManualBackfillState,
  type ManualBackfillState,
  type ManualRatingAttempt,
  type ManualRatingTarget,
} from './manualRatingBackfill.ts'

describe('manual rating backfill domain model', () => {
  it('validates inclusive manual scope endpoints', () => {
    expect(normalizeManualRatingScope({ minSid: 1, maxSid: 8 }, 8)).toEqual({ minSid: 1, maxSid: 8 })
    expect(() => normalizeManualRatingScope({ minSid: 0, maxSid: 2 }, 8)).toThrow()
    expect(() => normalizeManualRatingScope({ minSid: 3, maxSid: 2 }, 8)).toThrow()
    expect(() => normalizeManualRatingScope({ minSid: 1.5, maxSid: 2 }, 8)).toThrow()
    expect(() => normalizeManualRatingScope({ minSid: 1, maxSid: 9 }, 8)).toThrow()
  })

  it('resolves six- and seven-digit complete server ids to one mountain', () => {
    const regions = [
      { id: 1, name: '蓬莱山1-方丈山12', bid: 310001, eid: 310032, minSid: 1, maxSid: 2 },
      { id: 2, name: '七曜山1-玄天山12', bid: 4310001, eid: 4310032, minSid: 3, maxSid: 4 },
    ]
    const mountains = [
      { sid: 1, name: '蓬莱山' },
      { sid: 2, name: '方丈山' },
      { sid: 3, name: '七曜山' },
      { sid: 4, name: '玄天山' },
    ]

    expect(resolveAccountHomeMountain({ serverId: 310001 }, regions, mountains)).toEqual({ sid: 1, name: '蓬莱山' })
    expect(resolveAccountHomeMountain({ serverId: 310032 }, regions, mountains)).toEqual({ sid: 2, name: '方丈山' })
    expect(resolveAccountHomeMountain({ serverId: 4310001 }, regions, mountains)).toEqual({ sid: 3, name: '七曜山' })
  })

  it('keeps an X placeholder span positional while leaving only X servers unresolved', () => {
    const regions = [{ id: 3, name: '天机山13-飞雪山-X4', bid: 3120673, eid: 3120704 }]
    const mountains = [{ sid: 3, name: '天机山' }, { sid: 4, name: '飞雪山' }]

    expect(resolveAccountHomeMountain({ serverId: 3120673 }, regions, mountains)).toEqual({ sid: 3, name: '天机山' })
    expect(resolveAccountHomeMountain({ serverId: 3120681 }, regions, mountains)).toEqual({ sid: 4, name: '飞雪山' })
    expect(resolveAccountHomeMountain({ serverId: 3120701 }, regions, mountains)).toBeNull()
  })

  it('returns unknown when the complete server id is missing or ambiguous', () => {
    const mountains = [{ sid: 1, name: '蓬莱山' }, { sid: 2, name: '方丈山' }]
    expect(resolveAccountHomeMountain({ serverId: 12345 }, [
      { id: 1, name: '蓬莱山1-方丈山12', bid: 310001, eid: 310032, minSid: 1, maxSid: 2 },
    ], mountains)).toBeNull()
    expect(resolveAccountHomeMountain({ serverId: 399999 }, [
      { id: 1, name: '蓬莱山1-方丈山12', bid: 310001, eid: 310032, minSid: 1, maxSid: 2 },
    ], mountains)).toBeNull()
    expect(resolveAccountHomeMountain({ serverId: 310005 }, [
      { id: 1, name: '蓬莱山1-方丈山12', bid: 310001, eid: 310032, minSid: 1, maxSid: 2 },
      { id: 2, name: '方丈山1-蓬莱山12', bid: 310001, eid: 310032, minSid: 1, maxSid: 2 },
    ], mountains)).toBeNull()
  })

  it('deduplicates target snapshot keys and keeps a stable sorted digest', () => {
    const first: ManualRatingTarget = {
      targetSid: 2, targetRegionId: 20, targetUnionId: 'b', targetServerId: 310021, unionName: '乙盟',
    }
    const duplicate: ManualRatingTarget = { ...first }
    const second: ManualRatingTarget = {
      targetSid: 1, targetRegionId: 10, targetUnionId: 'a', targetServerId: 310001, unionName: '甲盟',
    }
    const input = {
      schemaVersion: 1,
      jobId: 'job-1',
      generatedAt: '2026-09-20T00:00:00.000Z',
      requestedMinSid: 1,
      requestedMaxSid: 2,
      catalogDigest: 'catalog-digest',
      exclusionDigest: 'exclusion-digest',
      targets: [first, duplicate, second],
    }
    const snapshot = buildManualRatingTargetSnapshot(input)
    const reordered = buildManualRatingTargetSnapshot({ ...input, targets: [second, first, duplicate] })

    expect(snapshot.targets).toEqual([second, first])
    expect(snapshot.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(snapshot.sha256).toBe(reordered.sha256)
    expect(snapshot).not.toBe(input)
  })

  it('filters targets before de-duplication so an out-of-range duplicate cannot evict an in-range target', () => {
    const snapshot = buildManualRatingTargetSnapshot({
      jobId: 'job-range', generatedAt: '2026-09-20T00:00:00.000Z', requestedMinSid: 2, requestedMaxSid: 2,
      targets: [
        { targetSid: 1, targetRegionId: 10, targetUnionId: 'same', targetServerId: 310001, unionName: '旧' },
        { targetSid: 2, targetRegionId: 10, targetUnionId: 'same', targetServerId: 310017, unionName: '新' },
      ],
    })

    expect(snapshot.targets).toEqual([{
      targetSid: 2, targetRegionId: 10, targetUnionId: 'same', targetServerId: 310017, unionName: '新',
    }])
  })

  it('selects every eligible account whose responsibility intersects the requested range', () => {
    const accounts = [
      { id: 'a', label: '甲', ratingAccount: true, tokenStatus: 'valid' as const, hasLoginMaterial: true, manualRatingScope: { minSid: 1, maxSid: 4, updatedAt: 'a' } },
      { id: 'b', label: '乙', ratingAccount: true, tokenStatus: 'valid' as const, hasLoginMaterial: true, manualRatingScope: { minSid: 4, maxSid: 8, updatedAt: 'b' } },
      { id: 'c', label: '丙', ratingAccount: true, tokenStatus: 'valid' as const, hasLoginMaterial: false, manualRatingScope: { minSid: 1, maxSid: 8, updatedAt: 'c' } },
      { id: 'd', label: '丁', ratingAccount: true, tokenStatus: 'valid' as const, hasLoginMaterial: true, manualRatingScope: null },
      { id: 'e', label: '戊', ratingAccount: false, tokenStatus: 'valid' as const, hasLoginMaterial: true, manualRatingScope: { minSid: 1, maxSid: 8, updatedAt: 'e' } },
      { id: 'f', label: '己', ratingAccount: true, tokenStatus: 'expired' as const, hasLoginMaterial: true, manualRatingScope: { minSid: 1, maxSid: 8, updatedAt: 'f' } },
      { id: 'g', label: '庚', ratingAccount: true, tokenStatus: 'valid' as const, hasLoginMaterial: false, manualRatingScope: { minSid: 1, maxSid: 8, updatedAt: 'g' } },
    ]

    expect(selectManualRatingAccounts(accounts, 4, 5).map((account) => account.id)).toEqual(['a', 'b'])
  })

  it('reports target, account-covered, unassigned, and no-target mountain ranges', () => {
    const targets: ManualRatingTarget[] = [
      { targetSid: 1, targetRegionId: 10, targetUnionId: 'a', targetServerId: 310001, unionName: '甲盟' },
      { targetSid: 3, targetRegionId: 30, targetUnionId: 'c', targetServerId: 310033, unionName: '丙盟' },
    ]
    const coverage = buildManualRatingCoverage({
      minSid: 1,
      maxSid: 4,
      targets,
      accounts: [{
        id: 'a', label: '甲', ratingAccount: true, tokenStatus: 'valid', hasLoginMaterial: true,
        manualRatingScope: { minSid: 1, maxSid: 2, updatedAt: 'now' },
      }],
    })

    expect(coverage.targets).toEqual(targets)
    expect(coverage.accounts.map((account) => account.id)).toEqual(['a'])
    expect(coverage.coveredRanges).toEqual([{ minSid: 1, maxSid: 2 }])
    expect(coverage.unassignedRanges).toEqual([{ minSid: 3, maxSid: 4 }])
    expect(coverage.noTargetRanges).toEqual([{ minSid: 2, maxSid: 2 }, { minSid: 4, maxSid: 4 }])
  })

  it('merges overlapping attempts with success precedence and latest member observations', () => {
    const attempts: ManualRatingAttempt[] = [
      {
        accountId: 'a', targetSid: 1, targetRegionId: 10, targetUnionId: 'u', targetServerId: 310001, unionName: '甲盟',
        status: 'failed', finishedAt: '2026-09-20T00:01:00Z', attemptSequence: 1,
        memberRatings: [{ playerId: 'p2', rate: 0 }],
      },
      {
        accountId: 'b', targetSid: 1, targetRegionId: 10, targetUnionId: 'u', targetServerId: 310001, unionName: '甲盟',
        status: 'success', finishedAt: '2026-09-20T00:02:00Z', attemptSequence: 2,
        persisted: true,
        memberRatings: [{ playerId: 'p1', rate: 1 }, { playerId: 'p2', rate: 2 }],
      },
      {
        accountId: 'a', targetSid: 1, targetRegionId: 10, targetUnionId: 'u', targetServerId: 310001, unionName: '甲盟',
        status: 'success', finishedAt: '2026-09-20T00:02:00Z', attemptSequence: 3,
        persisted: true,
        memberRatings: [{ playerId: 'p1', rate: 4 }],
      },
      {
        accountId: 'c', targetSid: 1, targetRegionId: 10, targetUnionId: 'u', targetServerId: 310001, unionName: '甲盟',
        status: 'success', finishedAt: '2026-09-20T00:03:00Z', attemptSequence: 1,
        persisted: true, memberRatings: [{ playerId: 'p1', rate: 3 }],
      },
      {
        accountId: 'a', targetSid: 2, targetRegionId: 20, targetUnionId: 'v', targetServerId: 310021, unionName: '乙盟',
        status: 'failed', finishedAt: '2026-09-20T00:03:00Z', attemptSequence: 4, memberRatings: [],
      },
    ]

    const merged = mergeManualRatingAttempts(attempts)
    expect(merged.map((result) => [result.targetRegionId, result.targetUnionId, result.status])).toEqual([
      [10, 'u', 'success'],
      [20, 'v', 'failed'],
    ])
    expect(merged[0]?.memberRatings).toEqual([{ playerId: 'p1', rate: 3 }, { playerId: 'p2', rate: 2 }])
  })

  it('does not treat empty or illegal ratings, or an unpersisted response, as success', () => {
    const attempts: ManualRatingAttempt[] = [
      {
        targetSid: 1, targetRegionId: 10, targetUnionId: 'u', targetServerId: 310001, unionName: '甲盟',
        status: 'success', persisted: true, finishedAt: '2026-09-20T00:01:00Z', attemptSequence: 1,
        memberRatings: [{ playerId: 'p1', rate: 5 }],
      },
      {
        targetSid: 1, targetRegionId: 10, targetUnionId: 'u', targetServerId: 310001, unionName: '甲盟',
        status: 'success', persisted: false, finishedAt: '2026-09-20T00:02:00Z', attemptSequence: 2,
        memberRatings: [{ playerId: 'p1', rate: 1 }],
      },
    ]

    expect(mergeManualRatingAttempts(attempts)[0]).toMatchObject({ status: 'failed', memberRatings: [] })
  })

  it('classifies only fully unsuccessful targets as complete missing and excludes no-target mountains', () => {
    const targets: ManualRatingTarget[] = [
      { targetSid: 1, targetRegionId: 10, targetUnionId: 'a', targetServerId: 310001, unionName: '甲盟' },
      { targetSid: 2, targetRegionId: 20, targetUnionId: 'b', targetServerId: 310017, unionName: '乙盟' },
      { targetSid: 4, targetRegionId: 40, targetUnionId: 'd', targetServerId: 310049, unionName: '丁盟' },
    ]
    const summary = calculateCompleteMissingRanges(targets, new Set(['10:a']), 1, 5)
    expect(summary.completeMissingRanges).toEqual([{ minSid: 2, maxSid: 2 }, { minSid: 4, maxSid: 4 }])
    expect(summary.noTargetRanges).toEqual([{ minSid: 3, maxSid: 3 }, { minSid: 5, maxSid: 5 }])
    expect(JSON.stringify(summary)).not.toContain('partial_missing')
  })

  it('compresses adjacent fully missing mountains', () => {
    const targets = [1, 2, 3, 5].map((sid) => ({
      targetSid: sid, targetRegionId: sid, targetUnionId: String(sid), targetServerId: 310000 + sid, unionName: `${sid}盟`,
    }))
    const summary = calculateCompleteMissingRanges(targets, new Set(['1:1']), 1, 5)
    expect(summary.completeMissingRanges).toEqual([{ minSid: 2, maxSid: 3 }, { minSid: 5, maxSid: 5 }])
  })

  it('does not update long-lived mountain state for failed jobs', () => {
    const previous: ManualBackfillState = {
      schemaVersion: 1,
      updatedAt: '2026-09-19T00:00:00Z',
      mountains: {
        '1': { sid: 1, status: 'has_success', jobId: 'old', checkedAt: '2026-09-19T00:00:00Z', targetUnionCount: 1, successUnionCount: 1, targetSnapshotSha256: 'old-digest' },
      },
    }
    const failed = updateManualBackfillState(previous, {
      jobId: 'new', status: 'failed', phase: 'collecting', checkedAt: '2026-09-20T00:00:00Z',
      requestedMinSid: 1, requestedMaxSid: 2, targetSnapshotSha256: 'a'.repeat(64), targets: [], successfulKeys: new Set<string>(),
    })

    expect(failed).toEqual(previous)
    expect(failed).not.toBe(previous)
  })

  it('requires summarizing phase and a valid snapshot digest before updating state', () => {
    const previous: ManualBackfillState = {
      schemaVersion: 1, updatedAt: '2026-09-19T00:00:00Z', mountains: {},
    }
    const base = {
      jobId: 'new', status: 'completed' as const, phase: 'summarizing', checkedAt: '2026-09-20T00:00:00Z',
      requestedMinSid: 1, requestedMaxSid: 1, targets: [], successfulKeys: new Set<string>(),
    }
    expect(updateManualBackfillState(previous, { ...base, targetSnapshotSha256: 'not-a-digest' })).toEqual(previous)
    expect(updateManualBackfillState(previous, { ...base, phase: undefined, targetSnapshotSha256: 'a'.repeat(64) })).toEqual(previous)
  })

  it('updates only summarized completed mountains and preserves outside-range state', () => {
    const previous: ManualBackfillState = {
      schemaVersion: 1,
      updatedAt: '2026-09-19T00:00:00Z',
      mountains: {
        '5': { sid: 5, status: 'has_success', jobId: 'old', checkedAt: '2026-09-19T00:00:00Z', targetUnionCount: 1, successUnionCount: 1, targetSnapshotSha256: 'old-digest' },
      },
    }
    const updated = updateManualBackfillState(previous, {
      jobId: 'new', status: 'completed_with_failures', phase: 'summarizing', checkedAt: '2026-09-20T00:00:00Z',
      requestedMinSid: 1, requestedMaxSid: 3, targetSnapshotSha256: 'b'.repeat(64),
      targets: [
        { targetSid: 1, targetRegionId: 10, targetUnionId: 'a', targetServerId: 310001, unionName: '甲盟' },
        { targetSid: 2, targetRegionId: 20, targetUnionId: 'b', targetServerId: 310017, unionName: '乙盟' },
      ],
      successfulKeys: new Set(['10:a']),
    })

    expect(updated.mountains).toMatchObject({
      '1': { sid: 1, status: 'has_success', targetUnionCount: 1, successUnionCount: 1, jobId: 'new' },
      '2': { sid: 2, status: 'complete_missing', targetUnionCount: 1, successUnionCount: 0, jobId: 'new' },
      '5': { sid: 5, status: 'has_success', jobId: 'old' },
    })
    expect(updated.updatedAt).toBe('2026-09-20T00:00:00Z')
  })
})
