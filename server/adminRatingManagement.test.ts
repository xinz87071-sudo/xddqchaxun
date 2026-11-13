import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildAdminRatingManagement,
  queryAdminRatingManagementCoverage,
  type AdminRatingManagementAccountInput,
  type AdminRatingManagementRegionInput,
  type AdminRatingManagementTargetInput,
  type RatingManagementUnionCoverage,
} from './adminRatingManagement.ts'

function region(
  key: string,
  regionId: number,
  serverStart: number,
  serverEnd: number,
  minSid: number,
  maxSid: number,
  sortOrder = regionId,
): AdminRatingManagementRegionInput {
  return {
    key,
    regionId,
    name: `跨区${regionId}`,
    minSid,
    maxSid,
    startMountainName: `山头${minSid}`,
    endMountainName: `山头${maxSid}`,
    serverStart,
    serverEnd,
    size: maxSid - minSid + 1,
    sortOrder,
  }
}

function target(
  unionId: string,
  regionKey: string | null,
  sourceRegionIds: number[],
  homeSid = 1,
): AdminRatingManagementTargetInput {
  return { unionId, name: `盟${unionId}`, regionKey, sourceRegionIds, homeSid }
}

function known(
  unionId: string,
  totalMembers: number,
  ratedMembers: number,
  lastRatedAt: string | null = '2026-10-05T12:00:00+08:00',
): RatingManagementUnionCoverage {
  return {
    unionId,
    rosterKnown: true,
    totalMembers,
    ratedMembers,
    missingMembers: totalMembers - ratedMembers,
    lastRatedAt: ratedMembers > 0 ? lastRatedAt : null,
  }
}

function unknown(unionId: string): RatingManagementUnionCoverage {
  return { unionId, rosterKnown: false, totalMembers: 0, ratedMembers: 0, missingMembers: 0, lastRatedAt: null }
}

function build(input: {
  regions: AdminRatingManagementRegionInput[]
  targets: AdminRatingManagementTargetInput[]
  coverage: Array<RatingManagementUnionCoverage>
  accounts?: AdminRatingManagementAccountInput[]
  dataAvailable?: boolean
}) {
  return buildAdminRatingManagement({
    ratingMonth: '2026-10',
    generatedAt: '2026-10-08T00:00:00.000Z',
    dataAvailable: input.dataAvailable ?? true,
    message: null,
    regions: input.regions,
    targets: input.targets,
    coverage: new Map(input.coverage.map((row) => [row.unionId, row])),
    accounts: input.accounts || [],
  })
}

const usableAccount = (
  id: string,
  regionId: number,
  serverStart: number,
  serverEnd: number,
  extra: Partial<AdminRatingManagementAccountInput> = {},
): AdminRatingManagementAccountInput => ({
  id,
  label: id,
  regionId,
  ratingAccount: true,
  tokenStatus: 'valid',
  hasLoginMaterial: true,
  serverStart,
  serverEnd,
  serverRange: `${serverStart}-${serverEnd}`,
  updatedAt: '2026-10-01T00:00:00+08:00',
  ...extra,
})

describe('admin rating management projection', () => {
  it('retains confirmed cap gaps when the member roster is unknown without inventing an account estimate', () => {
    const output = build({
      regions: [region('unknown-roster', 1, 310001, 310004, 1, 4)],
      targets: [target('u', 'unknown-roster', [1])],
      coverage: [{ ...unknown('u'), quotaStatus: 'missing', quotaLimits: null, quotaObservedAt: null }],
    })
    expect(output.regions[0]).toMatchObject({ state: 'unknown', missingUnions: 1,
      unknownUnions: 1, totalMembers: 0, suggestedAccountCount: null })
    expect(output.summary).toMatchObject({ missingRegions: 1, unknownRegions: 1, estimatedAccounts: 0 })
  })

  it('keeps quota gaps and unknown caps out of complete summaries and account estimates', () => {
    const cases = [
      { quotaStatus: 'missing' as const, missing: 0, reason: 'quota_missing', state: 'partial' },
      { quotaStatus: 'complete' as const, missing: 1, reason: 'rating_missing', state: 'partial' },
      { quotaStatus: 'missing' as const, missing: 1, reason: 'both_missing', state: 'partial' },
      { quotaStatus: 'unknown' as const, missing: 0, reason: 'unknown', state: 'unknown' },
      { quotaStatus: 'complete' as const, missing: 0, reason: 'complete', state: 'complete' },
    ]
    for (const testCase of cases) {
      const output = build({
        regions: [region('caps', 1, 310001, 310004, 1, 4)],
        targets: [target('u', 'caps', [1])],
        coverage: [{ ...known('u', 10, 10 - testCase.missing), quotaStatus: testCase.quotaStatus,
          quotaLimits: testCase.quotaStatus === 'complete' ? [0, 3, 5, 5] : null,
          quotaObservedAt: testCase.quotaStatus === 'complete' ? '2026-10-05T12:00:00+08:00' : null }],
        accounts: [usableAccount('candidate', 1, 310001, 310004)],
      })
      expect(output.regions[0].unions[0].backfillReason).toBe(testCase.reason)
      expect(output.regions[0].state, testCase.reason).toBe(testCase.state)
      expect(output.summary.completeRegions).toBe(Number(testCase.state === 'complete'))
      expect(output.summary.missingRegions).toBe(Number(testCase.state === 'partial'))
      expect(output.summary.unknownRegions).toBe(Number(testCase.state === 'unknown'))
      expect(output.summary.estimatedAccounts).toBe(Number(testCase.state === 'partial'))
      expect(output.regions[0].missingUnions).toBe(Number(testCase.state === 'partial'))
      expect(output.regions[0].unknownUnions).toBe(Number(testCase.state === 'unknown'))
    }
  })

  it('estimates one account per missing physical cross, not one per union', () => {
    const output = build({
      regions: [
        region('range-a', 10, 310001, 310004, 1, 4, 2),
        region('range-b', 20, 310005, 310008, 5, 8, 1),
      ],
      targets: [
        target('a1', 'range-a', [10], 1),
        target('a2', 'range-a', [10], 2),
        target('b1', 'range-b', [20], 5),
      ],
      coverage: [known('a1', 10, 10), known('a2', 10, 4), known('b1', 10, 0)],
    })

    expect(output.regions.map((row) => row.key)).toEqual(['range-b', 'range-a'])
    expect(output.regions.map((row) => row.state)).toEqual(['missing', 'partial'])
    expect(output.summary.totalUnions).toBe(3)
    expect(output.summary.missingRegions).toBe(2)
    expect(output.summary.estimatedAccounts).toBe(2)
  })

  it('marks a fully known cross complete at zero through three missing members, but not at four', () => {
    const results = [0, 1, 2, 3, 4].map((missingMembers) => build({
      regions: [region('threshold', 1, 310001, 310004, 1, 4)],
      targets: [target('u', 'threshold', [1])],
      coverage: [known('u', 6, 6 - missingMembers)],
      accounts: [usableAccount('candidate', 1, 310001, 310004)],
    }))

    for (const [index, missingMembers] of [0, 1, 2, 3].entries()) {
      expect(results[index].regions[0]).toMatchObject({
        state: 'complete',
        totalMembers: 6,
        ratedMembers: 6 - missingMembers,
        missingMembers,
        missingUnions: missingMembers > 0 ? 1 : 0,
        suggestedAccountCount: 0,
        candidateAccountCount: 0,
      })
      expect(results[index].summary).toMatchObject({
        completeRegions: 1,
        missingRegions: 0,
        missingMembers,
        estimatedAccounts: 0,
        candidateAccounts: 0,
      })
    }

    expect(results[4].regions[0]).toMatchObject({
      state: 'partial',
      totalMembers: 6,
      ratedMembers: 2,
      missingMembers: 4,
      missingUnions: 1,
      suggestedAccountCount: 1,
      candidateAccountCount: 1,
    })
    expect(results[4].summary).toMatchObject({
      completeRegions: 0,
      missingRegions: 1,
      missingMembers: 4,
      estimatedAccounts: 1,
      candidateAccounts: 1,
    })
  })

  it('applies the three-member threshold to the combined deficit across all known unions', () => {
    const output = build({
      regions: [region('combined', 1, 310001, 310004, 1, 4)],
      targets: [target('u1', 'combined', [1]), target('u2', 'combined', [1])],
      // Each union is individually short by only two, but the cross is short by four total.
      coverage: [known('u1', 4, 2), known('u2', 4, 2)],
      accounts: [usableAccount('candidate', 1, 310001, 310004)],
    })

    expect(output.regions[0]).toMatchObject({
      state: 'partial',
      totalUnions: 2,
      totalMembers: 8,
      ratedMembers: 4,
      missingMembers: 4,
      missingUnions: 2,
      suggestedAccountCount: 1,
      candidateAccountCount: 1,
    })
    expect(output.summary).toMatchObject({
      missingRegions: 1,
      completeRegions: 0,
      missingMembers: 4,
      estimatedAccounts: 1,
    })
  })

  it('keeps a fully known but entirely unrated cross missing even when its deficit is at most three', () => {
    const output = build({
      regions: [region('unrated', 1, 310001, 310004, 1, 4)],
      targets: [target('u1', 'unrated', [1]), target('u2', 'unrated', [1])],
      coverage: [known('u1', 1, 0), known('u2', 1, 0)],
    })

    expect(output.regions[0]).toMatchObject({
      state: 'missing',
      totalMembers: 2,
      ratedMembers: 0,
      missingMembers: 2,
      missingUnions: 2,
      suggestedAccountCount: 1,
    })
    expect(output.summary).toMatchObject({ missingRegions: 1, completeRegions: 0, missingMembers: 2 })
  })

  it('uses no_targets for empty canonical ranges and unknown for any unknown roster', () => {
    const output = build({
      regions: [region('empty', 1, 310001, 310001, 1, 1), region('unknown', 2, 310002, 310002, 2, 2)],
      targets: [target('u', 'unknown', [2], 2)],
      coverage: [unknown('u')],
    })
    expect(output.regions[0]).toMatchObject({ key: 'empty', state: 'no_targets', suggestedAccountCount: 0 })
    expect(output.regions[1]).toMatchObject({ key: 'unknown', state: 'unknown', suggestedAccountCount: null })
    expect(output.summary.completeRegions).toBe(0)
  })

  it('keeps a cross unknown when any roster is unknown, while preserving confirmed deficits', () => {
    const output = build({
      regions: [region('mixed', 1, 310001, 310004, 1, 4)],
      targets: [target('known-missing', 'mixed', [1], 1), target('unknown-roster', 'mixed', [1], 2)],
      coverage: [known('known-missing', 5, 3), unknown('unknown-roster')],
      accounts: [usableAccount('candidate', 1, 310001, 310004)],
    })
    expect(output.regions[0]).toMatchObject({ state: 'unknown', missingMembers: 2, missingUnions: 1, suggestedAccountCount: null, candidateAccountCount: 0 })
    expect(output.summary).toMatchObject({ missingRegions: 1, unknownRegions: 1, missingMembers: 2, estimatedAccounts: 0, candidateAccounts: 0 })
  })

  it('keeps unmapped roster deficits visible without fabricating a range or account estimate', () => {
    const output = build({
      regions: [region('known', 1, 310001, 310002, 1, 2)],
      targets: [target('orphan', 'not-current', [77], 1)],
      coverage: [known('orphan', 8, 3)],
    })
    expect(output.summary.unmappedUnions).toBe(1)
    expect(output.summary.missingMembers).toBe(5)
    expect(output.summary.estimatedAccounts).toBe(0)
    expect(output.regions.at(-1)).toMatchObject({
      key: 'unmapped', regionId: null, state: 'unknown', minSid: null, serverStart: null,
      totalMembers: 8, ratedMembers: 3, missingMembers: 5, suggestedAccountCount: null,
    })
  })

  it('does not use a mismatched region key or an unrelated source id as first-match mapping', () => {
    const output = build({
      regions: [region('canonical', 1, 310001, 310002, 1, 2)],
      targets: [target('u', 'stale-key', [1, 88], 1)],
      coverage: [known('u', 2, 0)],
    })
    expect(output.summary.unmappedUnions).toBe(1)
    expect(output.summary.estimatedAccounts).toBe(0)
    expect(output.regions[0].totalUnions).toBe(0)
  })

  it('does not select the first of conflicting duplicate target alias definitions', () => {
    const output = build({
      regions: [region('a', 1, 310001, 310002, 1, 2), region('b', 2, 310003, 310004, 3, 4)],
      targets: [target('same', 'a', [1]), target('same', 'b', [2])],
      coverage: [known('same', 4, 0)],
    })
    expect(output.summary.totalUnions).toBe(1)
    expect(output.summary.unmappedUnions).toBe(1)
    expect(output.summary.estimatedAccounts).toBe(0)
  })

  it('counts only the latest usable exact-range route slot and complete manual scopes on missing ranges', () => {
    const output = build({
      regions: [region('a', 1, 310001, 310004, 1, 4), region('b', 2, 310005, 310008, 5, 8)],
      targets: [target('a1', 'a', [1], 1), target('b1', 'b', [2], 5)],
      coverage: [known('a1', 5, 0), known('b1', 5, 2)],
      accounts: [
        usableAccount('old-slot', 1, 310001, 310004, { updatedAt: '2026-09-01T00:00:00Z' }),
        usableAccount('latest-slot', 1, 310001, 310004, { updatedAt: '2026-10-01T00:00:00Z' }),
        usableAccount('partial', 1, 310001, 310002),
        usableAccount('wide', 1, 310000, 310010),
        usableAccount('bad-text', 1, 310001, 310004, { serverRange: '310001-310004;310005-310008' }),
        usableAccount('mismatched-id', 9, 310001, 310004),
        usableAccount('expired', 1, 310001, 310004, { tokenStatus: 'expired' }),
        usableAccount('no-material', 1, 310001, 310004, { hasLoginMaterial: false }),
        {
          id: 'manual-both', tokenStatus: 'valid', hasLoginMaterial: true,
          manualRatingScope: { minSid: 1, maxSid: 8, updatedAt: '2026-10-01' },
        },
        {
          id: 'manual-partial', tokenStatus: 'valid', hasLoginMaterial: true,
          manualRatingScope: { minSid: 2, maxSid: 4, updatedAt: '2026-10-01' },
        },
      ],
    })

    expect(output.regions[0]).toMatchObject({ key: 'a', candidateAccountCount: 2 })
    expect(output.regions[1]).toMatchObject({ key: 'b', state: 'complete', missingMembers: 3, suggestedAccountCount: 0, candidateAccountCount: 0 })
    // The manual scope spans both crosses, but is only considered where a suggestion remains; summary deduplicates account IDs.
    expect(output.summary.candidateAccounts).toBe(2)
    expect(output.summary.estimatedAccounts).toBe(1)
  })

  it('does not count candidates on complete, invalid, or duplicate-ambiguous canonical ranges', () => {
    const output = build({
      regions: [
        region('complete', 1, 310001, 310002, 1, 2),
        region('ambiguous-a', 2, 310003, 310004, 3, 4),
        region('ambiguous-b', 3, 310003, 310004, 5, 6),
        { ...region('bad', 4, 310005, 310006, 7, 8), serverEnd: null },
      ],
      targets: [
        target('done', 'complete', [1], 1),
        target('x', 'ambiguous-a', [2], 3),
        target('y', 'ambiguous-b', [3], 5),
        target('z', 'bad', [4], 7),
      ],
      coverage: [known('done', 1, 1), known('x', 1, 0), known('y', 1, 0), known('z', 1, 0)],
      accounts: [
        usableAccount('complete-candidate', 1, 310001, 310002),
        usableAccount('ambiguous-candidate', 2, 310003, 310004),
        usableAccount('bad-candidate', 4, 310005, 310006),
      ],
    })
    expect(output.regions.map((row) => row.candidateAccountCount)).toEqual([0, 0, 0, 0])
    expect(output.regions.filter((row) => row.key.startsWith('ambiguous')).map((row) => row.suggestedAccountCount)).toEqual([null, null])
    expect(output.regions.find((row) => row.key === 'bad')?.suggestedAccountCount).toBeNull()
    expect(output.summary.candidateAccounts).toBe(0)
    expect(output.summary.estimatedAccounts).toBe(0)
  })

  it('keeps explicit numeric server bounds valid across a server-id prefix boundary', () => {
    const output = build({
      regions: [region('cross-prefix', 1, 319999, 320001, 1, 3)],
      targets: [target('u', 'cross-prefix', [1])],
      coverage: [known('u', 3, 0)],
      accounts: [usableAccount('exact', 1, 319999, 320001)],
    })
    expect(output.regions[0]).toMatchObject({ suggestedAccountCount: 1, candidateAccountCount: 1 })
  })

  it('does not fall back to an older route slot when the latest range is broad', () => {
    const output = build({
      regions: [region('a', 1, 310001, 310004, 1, 4)],
      targets: [target('u', 'a', [1])],
      coverage: [known('u', 2, 0)],
      accounts: [
        usableAccount('old', 1, 310001, 310004, { updatedAt: '2026-09-01T00:00:00Z' }),
        usableAccount('new', 1, 310000, 310010, { updatedAt: '2026-10-01T00:00:00Z' }),
      ],
    })
    expect(output.regions[0].candidateAccountCount).toBe(0)
  })

  it('does not choose an arbitrary tied duplicate route configuration', () => {
    const tiedTime = '2026-10-01T00:00:00Z'
    const output = build({
      regions: [region('a', 1, 310001, 310004, 1, 4)],
      targets: [target('u', 'a', [1])],
      coverage: [known('u', 2, 0)],
      accounts: [
        usableAccount('same-id', 1, 310001, 310004, { updatedAt: tiedTime }),
        usableAccount('same-id', 1, 310000, 310010, { updatedAt: tiedTime }),
      ],
    })
    expect(output.regions[0].candidateAccountCount).toBe(0)
  })

  it('does not turn unavailable coverage into complete regions', () => {
    const output = build({
      regions: [region('a', 1, 310001, 310002, 1, 2)],
      targets: [target('u', 'a', [1])],
      coverage: [known('u', 5, 5)],
      dataAvailable: false,
    })
    expect(output.dataAvailable).toBe(false)
    expect(output.regions[0]).toMatchObject({ state: 'unknown', unknownUnions: 1, suggestedAccountCount: null })
  })
})

describe('queryAdminRatingManagementCoverage process bridge', () => {
  it('uses a bounded no-shell child process and returns only validated aggregate rows', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'rating-coverage-'))
    const scriptPath = path.join(directory, 'fixture.mjs')
    await writeFile(scriptPath, "process.stdout.write(JSON.stringify({dataAvailable:true,message:null,rows:[{unionId:'u-1',rosterKnown:true,totalMembers:3,ratedMembers:1,missingMembers:2,lastRatedAt:'2026-10-03T00:00:00Z'}]}))")
    try {
      const result = await queryAdminRatingManagementCoverage({
        pythonCommand: process.execPath,
        scriptPath,
        dbPath: 'opaque-path-not-returned',
        ratingMonth: '2026-10',
        targets: [target('u-1', 'a', [1])],
      })
      expect(result.dataAvailable).toBe(true)
      expect(result.message).toBeNull()
      expect(result.coverage.get('u-1')).toMatchObject({ totalMembers: 3, ratedMembers: 1, missingMembers: 2 })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('rejects out-of-contract input without starting a process', async () => {
    const result = await queryAdminRatingManagementCoverage({
      pythonCommand: '',
      scriptPath: 'unused',
      dbPath: 'unused',
      ratingMonth: '2026-10',
      targets: [],
    })
    expect(result).toEqual({ dataAvailable: false, message: 'rating_coverage_invalid_request', coverage: new Map() })
  })
})
