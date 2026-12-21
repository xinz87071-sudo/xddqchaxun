import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildPhysicalServerIndex } from '../src/localData/physicalServerIndex.ts'
import type { MountainReference } from '../src/localData/types.ts'
import {
  buildFailedManualRatingBackfillJob,
  buildManualRatingCoverage,
  buildManualRatingTargets,
  buildManualRatingTargetSnapshot,
  buildPendingManualRatingBackfillJob,
  buildManualRatingCurrentStateSummary,
  calculateCompleteMissingRanges,
  createAccountHomeMountainResolver,
  mergeManualRatingAttempts,
  normalizeManualRatingScope,
  parseManualRatingQueryRange,
  projectManualRatingBackfillJob,
  projectManualRatingCoverage,
  resolveAccountHomeMountain,
  selectManualRatingAccounts,
  updateManualBackfillState,
  type ManualBackfillState,
  type ManualRatingAttempt,
  type ManualRatingTarget,
} from './manualRatingBackfill.ts'

describe('manual rating backfill domain model', () => {
  it('publishes combined pending ranges separately from completely missing member ratings', () => {
    const coverage = buildManualRatingCoverage({ minSid: 1, maxSid: 4, accounts: [], targets: [
      { targetSid: 1, targetRegionId: 10, targetUnionId: 'a', targetServerId: 310001, unionName: '甲盟' },
      { targetSid: 3, targetRegionId: 10, targetUnionId: 'b', targetServerId: 310003, unionName: '乙盟' },
    ] })
    const result = projectManualRatingCoverage(coverage, 4, { pendingBackfillSids: [3, 1, 3] })
    expect(result.pendingBackfillRanges).toEqual([{ minSid: 1, maxSid: 1 }, { minSid: 3, maxSid: 3 }])
    expect(result.currentCompleteMissingRanges).toEqual([])
    expect(result.noTargetRanges).toEqual([{ minSid: 2, maxSid: 2 }, { minSid: 4, maxSid: 4 }])
    expect(projectManualRatingCoverage(coverage, 4, { pendingBackfillSids: [] }).pendingBackfillRanges).toEqual([])
    expect(projectManualRatingCoverage(coverage, 4).pendingBackfillRanges).toBeUndefined()
  })

  it('keeps only real target mountains pending when combined coverage is unavailable', () => {
    const coverage = buildManualRatingCoverage({ minSid: 1, maxSid: 4, accounts: [], targets: [
      { targetSid: 1, targetRegionId: 10, targetUnionId: 'a', targetServerId: 310001, unionName: '甲盟' },
      { targetSid: 3, targetRegionId: 10, targetUnionId: 'b', targetServerId: 310003, unionName: '乙盟' },
      { targetSid: 5, targetRegionId: 10, targetUnionId: 'c', targetServerId: 310005, unionName: '范围外' },
    ] })
    const result = projectManualRatingCoverage(coverage, 5, { backfillDataAvailable: false,
      currentState: { currentCompleteMissingRanges: [], currentNoTargetRanges: [], uncheckedRanges: [],
        lastCheckedAt: '2026-11-13T00:00:00Z', ratingMonth: '2026-11' } })
    expect(result.backfillDataAvailable).toBe(false)
    expect(result.pendingBackfillRanges).toEqual([{ minSid: 1, maxSid: 1 }, { minSid: 3, maxSid: 3 }])
    expect(result.currentCompleteMissingRanges).toEqual([])
    expect(result.uncheckedRanges).toEqual([])
    expect(result.lastCheckedAt).toBe('2026-11-13T00:00:00Z')
    expect(projectManualRatingCoverage(coverage, 5, { backfillDataAvailable: true,
      pendingBackfillSids: [] })).toMatchObject({ backfillDataAvailable: true, pendingBackfillRanges: [] })
    expect(projectManualRatingCoverage(coverage, 5).backfillDataAvailable).toBeUndefined()
  })

  it('strictly parses administrator query ranges against the live catalog bound', () => {
    expect(parseManualRatingQueryRange('1', '32', 32)).toEqual({ minSid: 1, maxSid: 32 })
    expect(() => parseManualRatingQueryRange(null, '32', 32)).toThrow()
    expect(() => parseManualRatingQueryRange('1.5', '2', 32)).toThrow()
    expect(() => parseManualRatingQueryRange('01', '2', 32)).toThrow()
    expect(() => parseManualRatingQueryRange('2', '1', 32)).toThrow()
    expect(() => parseManualRatingQueryRange('1', '33', 32)).toThrow()
  })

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

  it('builds one reusable server-to-mountain resolver without rereading mutated catalogs', () => {
    const regions = [
      { id: 1, name: '蓬莱山1-方丈山12', bid: 310001, eid: 310032 },
      { id: 2, name: '方丈山1-蓬莱山12', bid: 399001, eid: 399032 },
    ]
    const mountains = [
      { sid: 1, name: '蓬莱山' },
      { sid: 2, name: '方丈山' },
    ]
    const resolve = createAccountHomeMountainResolver(regions, mountains)

    regions.splice(0, regions.length)
    mountains.splice(0, mountains.length)

    expect(resolve({ serverId: 310001 })).toEqual({ sid: 1, name: '蓬莱山' })
    expect(resolve({ serverId: 310032 })).toEqual({ sid: 2, name: '方丈山' })
    expect(resolve({ serverId: 399005 })).toEqual({ sid: 2, name: '方丈山' })
    expect(resolve({ serverId: 310001 })).toEqual({ sid: 1, name: '蓬莱山' })
  })

  it('infers exact high-mountain server bands from sparse reference regions', () => {
    const regions = [
      // These bid/eid values are observed alliance servers, not the complete
      // 16-server region bounds.  The old resolver discarded every row whose
      // observed span did not equal the label span.
      { id: 1069, name: '玄竹山9-镜花山4', bid: 3114770, eid: 3114778, min_sid: 739, max_sid: 740 },
      { id: 1070, name: '镜花山5-镜花山20', bid: 3114785, eid: 3114785, min_sid: 740, max_sid: 740 },
      { id: 1071, name: '泛灵山1-泛灵山16', bid: 3114816, eid: 3114816, min_sid: 741, max_sid: 741 },
    ]
    const mountains = [
      { sid: 739, name: '玄竹山' },
      { sid: 740, name: '镜花山' },
      { sid: 741, name: '泛灵山' },
    ]
    const resolve = createAccountHomeMountainResolver(regions, mountains)

    expect(resolve({ serverId: 3114770 })).toEqual({ sid: 739, name: '玄竹山' })
    expect(resolve({ serverId: 3114782 })).toEqual({ sid: 740, name: '镜花山' })
    expect(resolve({ serverId: 3114795 })).toEqual({ sid: 740, name: '镜花山' })
    expect(resolve({ serverId: 3114805 })).toEqual({ sid: 741, name: '泛灵山' })
  })

  it('resolves real seven-digit target servers through the maintained physical mountain index', () => {
    const reference = JSON.parse(fs.readFileSync(
      fileURLToPath(new URL('../samples/mountains.json', import.meta.url)),
      'utf8',
    )) as MountainReference
    const mountains = (reference.mountains || []).flatMap((row) => (
      Number.isSafeInteger(Number(row.sid)) && row.name
        ? [{ sid: Number(row.sid), name: row.name }]
        : []
    ))
    const physicalServers = buildPhysicalServerIndex(reference)

    expect(resolveAccountHomeMountain({ serverId: 3120781 }, [], mountains, physicalServers))
      .toEqual({ sid: 1040, name: '若月山' })
    expect(resolveAccountHomeMountain({ serverId: 3120923 }, [], mountains, physicalServers))
      .toEqual({ sid: 1047, name: '混元山' })
    expect(resolveAccountHomeMountain({ serverId: 3120870 }, [], mountains, physicalServers))
      .toEqual({ sid: 1044, name: '陈伯' })
    expect(resolveAccountHomeMountain({ serverId: 3121131 }, [], mountains, physicalServers))
      .toEqual({ sid: 1057, name: '区服3121121' })

    expect(buildManualRatingTargets({
      catalog: [
        { unionId: '31207818833', regionId: 911, serverId: 3120781, unionName: '若月测试盟' },
        { unionId: '31209232549', regionId: 912, serverId: 3120923, unionName: '混元测试盟' },
      ],
      // The source-region row is deliberately stale and does not cover either target.
      regions: [{ id: 911, name: '陈伯山1-陈伯山12', bid: 3120361, eid: 3120372, min_sid: 1019, max_sid: 1019 }],
      mountains,
      physicalServers,
    })).toEqual([
      { targetSid: 1040, targetRegionId: 911, targetUnionId: '31207818833', targetServerId: 3120781, unionName: '若月测试盟' },
      { targetSid: 1047, targetRegionId: 912, targetUnionId: '31209232549', targetServerId: 3120923, unionName: '混元测试盟' },
    ])
  })

  it('fails closed with a supplied physical index for missing, conflicting, special, or mismatched identities', () => {
    const regions = [{ id: 1, name: '蓬莱山1-蓬莱山20', bid: 310001, eid: 310020, minSid: 1, maxSid: 1 }]
    const mountains = [{ sid: 1, name: '蓬莱山' }, { sid: 2, name: '方丈山' }]
    const legacy = resolveAccountHomeMountain({ serverId: 310001 }, regions, mountains)
    expect(legacy).toEqual({ sid: 1, name: '蓬莱山' })
    expect(resolveAccountHomeMountain({ serverId: 310001 }, regions, mountains, new Map())).toBeNull()

    const mismatch = new Map([[310001, {
      id: 310001, label: '方丈山1服', mountainSid: 1, kind: 'mountain' as const,
    }]])
    expect(resolveAccountHomeMountain({ serverId: 310001 }, regions, mountains, mismatch)).toBeNull()

    const special = new Map([[3120855, {
      id: 3120855, label: '陈伯1服', mountainSid: null, kind: 'special-linked' as const,
    }]])
    expect(resolveAccountHomeMountain({ serverId: 3120855 }, regions, mountains, special)).toBeNull()
    expect(resolveAccountHomeMountain({ serverId: 3999999 }, regions, mountains, special)).toBeNull()

    const conflictingIndex = buildPhysicalServerIndex({
      mountains: [
        { sid: 1, name: '蓬莱山', bid: 310001, eid: 310020 },
        { sid: 2, name: '方丈山', bid: 310001, eid: 310020 },
      ],
    })
    expect(conflictingIndex.has(310001)).toBe(false)
    expect(resolveAccountHomeMountain({ serverId: 310001 }, regions, mountains, conflictingIndex)).toBeNull()

    const duplicatedMountainSid = new Map([[310001, {
      id: 310001, label: '蓬莱山1服', mountainSid: 1, kind: 'mountain' as const,
    }]])
    expect(resolveAccountHomeMountain(
      { serverId: 310001 }, regions, [...mountains, { sid: 1, name: '蓬莱山' }], duplicatedMountainSid,
    )).toBeNull()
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

  it('builds targets only from the canonical catalog DTO and uniquely resolved mountains', () => {
    const regions = [
      { id: 10, name: '蓬莱山1-方丈山12', bid: 310001, eid: 310032 },
      { id: 11, name: '方丈山1-蓬莱山12', bid: 310001, eid: 310016 },
      { id: 20, name: '七曜山1-玄天山12', bid: 4310001, eid: 4310032 },
    ]
    const mountains = [
      { sid: 1, name: '蓬莱山', bid: 310001, eid: 310016 },
      { sid: 2, name: '方丈山', bid: 310001, eid: 310016 },
      { sid: 3, name: '七曜山' },
      { sid: 4, name: '玄天山' },
    ]

    expect(buildManualRatingTargets({
      catalog: [
        { unionId: '43100320001', regionId: 20, serverId: 4310032, unionName: '乙盟' },
        { unionId: '3100320001', regionId: 10, serverId: 310032, unionName: '甲盟' },
        { unionId: '3100010001', regionId: 10, serverId: 310001, unionName: '重叠' },
        { unionId: '', regionId: 10, serverId: 310032, unionName: '非法' },
        // Aliases are intentionally not accepted by the integration DTO.
        { union_id: 'alias', region_id: 10, server_id: 310032, alliance_name: '别名' },
      ],
      regions,
      mountains,
    })).toEqual([
      { targetSid: 2, targetRegionId: 10, targetUnionId: '3100320001', targetServerId: 310032, unionName: '甲盟' },
      { targetSid: 4, targetRegionId: 20, targetUnionId: '43100320001', targetServerId: 4310032, unionName: '乙盟' },
    ])
  })

  it('creates a safe pending job and projects only whitelisted task and attempt fields', () => {
    const snapshot = buildManualRatingTargetSnapshot({
      jobId: 'job-safe',
      generatedAt: '2026-09-20T00:00:00.000Z',
      requestedMinSid: 1,
      requestedMaxSid: 2,
      catalog: [{ canonical: true }],
      exclusions: ['excluded'],
      targets: [{
        targetSid: 1, targetRegionId: 10, targetUnionId: 'u', targetServerId: 310001, unionName: '甲盟',
      }],
    })
    const pending = buildPendingManualRatingBackfillJob(snapshot)
    expect(pending).toMatchObject({
      schemaVersion: 1,
      type: 'manual-rating-backfill',
      jobId: 'job-safe',
      status: 'pending',
      phase: 'planning',
      requestedMinSid: 1,
      requestedMaxSid: 2,
      targetMountainTotal: 1,
      targetUnionTotal: 1,
      targetSnapshotSha256: snapshot.sha256,
    })

    const projected = projectManualRatingBackfillJob({
      ...pending,
      status: 'running',
      phase: 'token=secret',
      createdAt: 'C:/secret/job.json',
      token: 'must-not-leak',
      loginMaterialPath: 'C:/secret/login.json',
      requestSentCount: 3,
      successWithoutRateCount: 1,
      serverRejectedCount: 2,
      suspectedRateLimitCount: 1,
      notExecutedAfterStopCount: 4,
      loginUnavailableCount: 0,
      participatingAccounts: [{
        accountId: 'account-1',
        accountLabel: '一号',
        homeMountainSid: 1,
        responsibilityMinSid: 1,
        responsibilityMaxSid: 2,
        targetUnionCount: 1,
        attemptCount: 1,
        token: 'nested-secret',
      }],
    }, [{
      accountId: 'account-1',
      accountLabel: '一号',
      targetSid: 1,
      targetRegionId: 10,
      targetUnionId: 'u',
      status: 'success',
      errorCategory: '',
      message: '完成',
      attemptSequence: 1,
      requestId: 22106,
      responseId: 2106,
      queryMethod: 'union_detail',
      requestSent: true,
      requestCount: 1,
      token: 'attempt-secret',
      loginMaterialPath: 'C:/secret/login.json',
      members: [{ playerId: 'p', rate: 4 }],
    }])
    expect(projected).toMatchObject({
      jobId: 'job-safe',
      status: 'running',
      phase: 'planning',
      createdAt: null,
      participatingAccounts: [{ accountId: 'account-1', accountLabel: '一号' }],
      attempts: [{ accountId: 'account-1', targetUnionId: 'u', status: 'success' }],
      requestSentCount: 3,
      successWithoutRateCount: 1,
      serverRejectedCount: 2,
      suspectedRateLimitCount: 1,
      notExecutedAfterStopCount: 4,
      loginUnavailableCount: 0,
    })
    expect(projected?.attempts[0]).toMatchObject({
      requestId: 22106,
      responseId: 2106,
      queryMethod: 'union_detail',
      requestSent: true,
      requestCount: 1,
    })
    expect(JSON.stringify(projected)).not.toMatch(/token|loginMaterialPath|members|C:\/secret/i)
  })

  it('refuses to create a pending task from an empty target snapshot', () => {
    const snapshot = buildManualRatingTargetSnapshot({
      jobId: 'job-empty',
      generatedAt: '2026-09-21T00:00:00.000Z',
      requestedMinSid: 740,
      requestedMaxSid: 800,
      targets: [],
    })

    expect(() => buildPendingManualRatingBackfillJob(snapshot))
      .toThrowError(new RangeError('山头 740–800：当前网站目录未找到可采集的妖盟目标，任务未启动。'))
  })

  it('projects historical completed 0/0 artifacts as not executed', () => {
    expect(projectManualRatingBackfillJob({
      schemaVersion: 1,
      type: 'manual-rating-backfill',
      jobId: 'job-old-empty',
      status: 'completed',
      phase: 'summarizing',
      createdAt: '2026-09-21T00:00:00.000Z',
      updatedAt: '2026-09-21T00:01:00.000Z',
      finishedAt: '2026-09-21T00:01:00.000Z',
      requestedMinSid: 740,
      requestedMaxSid: 800,
      targetUnionTotal: 0,
      targetUnionCompleted: 0,
      attemptTotal: 0,
      attemptCompleted: 0,
    })).toMatchObject({
      status: 'failed',
      message: '无有效目标，任务未执行',
      targetUnionTotal: 0,
      attemptTotal: 0,
    })
  })

  it('projects unique guild backfill buckets without exposing extra fields', () => {
    const job = projectManualRatingBackfillJob({
      type: 'manual-rating-backfill',
      jobId: 'job-quota',
      status: 'completed_with_failures',
      requestedMinSid: 740,
      requestedMaxSid: 800,
      targetUnionTotal: 8,
      attemptTotal: 20,
      backfillCounts: { complete: 2, rating_missing: 1, quota_missing: 2, both_missing: 1, unknown: 1, token: 'private' },
    })
    expect(job?.backfillCounts).toEqual({ complete: 2, rating_missing: 1, quota_missing: 2, both_missing: 1, unknown: 1 })
    expect(job?.attemptTotal).toBe(20)
  })

  it.each([
    undefined,
    { complete: 0, rating_missing: 0, quota_missing: 0, both_missing: 0 },
    { complete: 0, rating_missing: 0, quota_missing: '1', both_missing: 0, unknown: 0 },
    { complete: 0, rating_missing: 0, quota_missing: -1, both_missing: 0, unknown: 0 },
    { complete: 0, rating_missing: 0, quota_missing: 0, both_missing: 0, unknown: 0 },
    { complete: 0, rating_missing: 0, quota_missing: 2, both_missing: 1, unknown: 1 },
  ])('omits an absent, malformed or inconsistent quota summary (%j)', (backfillCounts) => {
    const job = projectManualRatingBackfillJob({
      type: 'manual-rating-backfill',
      jobId: 'job-quota',
      status: 'completed_with_failures',
      requestedMinSid: 740,
      requestedMaxSid: 800,
      targetUnionTotal: 3,
      backfillCounts,
    })
    expect(job).not.toBeNull()
    expect(job).not.toHaveProperty('backfillCounts')
  })

  it('marks an unfinished job failed while preserving public progress only', () => {
    const failed = buildFailedManualRatingBackfillJob({
      schemaVersion: 1,
      type: 'manual-rating-backfill',
      jobId: 'job-failed',
      status: 'running',
      phase: 'persisting',
      createdAt: '2026-09-20T00:00:00.000Z',
      updatedAt: '2026-09-20T00:01:00.000Z',
      requestedMinSid: 1,
      requestedMaxSid: 2,
      targetUnionTotal: 3,
      targetUnionCompleted: 2,
      attemptTotal: 4,
      attemptCompleted: 3,
      token: 'must-not-leak',
    }, 'job-failed', '2026-09-20T00:02:00.000Z', '采集器异常退出')

    expect(failed).toMatchObject({
      jobId: 'job-failed',
      status: 'failed',
      phase: 'persisting',
      targetUnionTotal: 3,
      targetUnionCompleted: 2,
      attemptTotal: 4,
      attemptCompleted: 3,
      finishedAt: '2026-09-20T00:02:00.000Z',
      message: '采集器异常退出',
    })
    expect(failed).not.toHaveProperty('token')
  })

  it('summarizes only durable mountain evidence and keeps unchecked mountains explicit', () => {
    expect(buildManualRatingCurrentStateSummary({
      schemaVersion: 1,
      updatedAt: '2026-09-20T05:00:00.000Z',
      mountains: {
        '1': { sid: 1, status: 'complete_missing', checkedAt: '2026-09-20T01:00:00.000Z' },
        '2': { sid: 2, status: 'complete_missing', checkedAt: '2026-09-20T02:00:00.000Z' },
        '3': { sid: 3, status: 'has_success', checkedAt: '2026-09-20T03:00:00.000Z' },
        '4': { sid: 4, status: 'no_target', checkedAt: '2026-09-20T04:00:00.000Z' },
        '5': { sid: 99, status: 'complete_missing', checkedAt: '2026-09-20T05:00:00.000Z' },
        '6': { sid: 6, status: 'complete_missing', checkedAt: 'not-a-timestamp' },
      },
    }, 1, 7, '2026-09')).toEqual({
      currentCompleteMissingRanges: [{ minSid: 1, maxSid: 2 }],
      currentNoTargetRanges: [{ minSid: 4, maxSid: 4 }],
      uncheckedRanges: [{ minSid: 5, maxSid: 7 }],
      lastCheckedAt: '2026-09-20T04:00:00.000Z',
      ratingMonth: expect.any(String),
    })
  })

  it('isolates current-month missing ranges from the previous month', () => {
    expect(buildManualRatingCurrentStateSummary({
      schemaVersion: 2,
      months: {
        '2026-09': { mountains: { '7': { sid: 7, status: 'complete_missing', checkedAt: '2026-09-20T00:00:00.000Z' } } },
        '2026-10': { mountains: { '8': { sid: 8, status: 'complete_missing', checkedAt: '2026-10-02T00:00:00.000Z' } } },
      },
    }, 7, 8, '2026-10')).toEqual({
      currentCompleteMissingRanges: [{ minSid: 8, maxSid: 8 }],
      currentNoTargetRanges: [],
      uncheckedRanges: [{ minSid: 7, maxSid: 7 }],
      lastCheckedAt: '2026-10-02T00:00:00.000Z',
      ratingMonth: '2026-10',
    })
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

    expect(selectManualRatingAccounts(accounts, 4, 5).map((account) => account.id)).toEqual(['a', 'b', 'e'])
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
