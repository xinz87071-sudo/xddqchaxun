import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildManualRatingAccountAliases,
  buildRatingBlockCatalog,
  deriveManualRatingBlockBatchStatus,
  manualRatingLoginHealth,
  normalizeManualRatingBlockNumbers,
  parseManualRatingBlockBatchInput,
  ratingBlockByNumber,
  ratingBlockOfServer,
  ratingTargetsForBlock,
  selectManualRatingBlockAccounts,
} from './manualRatingBlocks.ts'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const samples = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'samples', 'mountains.json'), 'utf8')) as {
  mountains: Array<{ sid: number; name: string; bid: number; eid: number; serverCount?: number; missingServerIds?: number[] }>
}

describe('rating block catalog', () => {
  it('maps the trusted mountain catalog into fifteen observed server-rank blocks', () => {
    const catalog = buildRatingBlockCatalog(samples.mountains)
    expect(catalog.totalServers).toBe(21230)
    expect(catalog.blockCount).toBe(15)
    expect(catalog.blocks.map((row) => [
      row.block, row.rankStart, row.rankEnd, row.serverStart, row.serverEnd, row.minSid, row.maxSid,
    ])).toEqual([
      [1, 1, 2048, 310001, 312048, 1, 103],
      [2, 2049, 4096, 312049, 314096, 103, 205],
      [3, 4097, 6144, 314097, 3106144, 205, 308],
      [4, 6145, 8192, 3106145, 3108192, 308, 410],
      [5, 8193, 10240, 3108193, 3110240, 410, 512],
      [6, 10241, 12288, 3110241, 3112288, 513, 615],
      [7, 12289, 14336, 3112289, 3114336, 615, 717],
      [8, 14337, 15872, 3114337, 3115872, 717, 794],
      [9, 15873, 17408, 3115873, 3117408, 794, 871],
      [10, 17409, 18432, 3117409, 3118432, 871, 922],
      [11, 18433, 18944, 3118433, 3118944, 922, 948],
      [12, 18945, 19968, 3118945, 3119968, 948, 999],
      [13, 19969, 20480, 3119969, 3120480, 999, 1024],
      [14, 20481, 20992, 3120481, 3120992, 1025, 1050],
      [15, 20993, 21230, 3120993, 3199999, 1050, 1064],
    ])
    expect(catalog.blocks.every((row, index) => row.block === index + 1)).toBe(true)
    expect(catalog.blocks.at(-1)?.serverEnd).toBe(3199999)
  })

  it('classifies boundary servers on each side of a split mountain', () => {
    const catalog = buildRatingBlockCatalog(samples.mountains)
    // Mountain 103 spans the first block boundary: rank 2048 is 312048, rank 2049 is 312049.
    expect(ratingBlockOfServer(catalog, 312048)).toBe(1)
    expect(ratingBlockOfServer(catalog, 312049)).toBe(2)
    expect(ratingBlockOfServer(catalog, 310001)).toBe(1)
    // Live 2026-12-27 runs showed 512-rank-aligned high blocks, with an extra split at 18944.
    expect(ratingBlockOfServer(catalog, 3118432)).toBe(10)
    expect(ratingBlockOfServer(catalog, 3118433)).toBe(11)
    expect(ratingBlockOfServer(catalog, 3118944)).toBe(11)
    expect(ratingBlockOfServer(catalog, 3118945)).toBe(12)
    expect(ratingBlockOfServer(catalog, 3119968)).toBe(12)
    expect(ratingBlockOfServer(catalog, 3119969)).toBe(13)
    expect(ratingBlockOfServer(catalog, 3120480)).toBe(13)
    expect(ratingBlockOfServer(catalog, 3120481)).toBe(14)
    expect(ratingBlockOfServer(catalog, 3120992)).toBe(14)
    expect(ratingBlockOfServer(catalog, 3120993)).toBe(15)
    expect(ratingBlockOfServer(catalog, 3199999)).toBe(15)
    expect(ratingBlockOfServer(catalog, 3299999)).toBeNull()
    expect(ratingBlockOfServer(catalog, 0)).toBeNull()
    expect(ratingBlockOfServer(catalog, '312048')).toBe(1)
    expect(ratingBlockByNumber(catalog, 12)).toMatchObject({ rankStart: 18945, rankEnd: 19968 })
    expect(ratingBlockByNumber(catalog, 16)).toBeNull()
  })

  it('keeps only targets whose home server belongs to the block, even inside one boundary mountain', () => {
    const catalog = buildRatingBlockCatalog(samples.mountains)
    const targets = [
      { targetSid: 103, targetRegionId: 10, targetUnionId: 'u1', targetServerId: 312048, unionName: '甲' },
      { targetSid: 103, targetRegionId: 10, targetUnionId: 'u2', targetServerId: 312049, unionName: '乙' },
      { targetSid: 2, targetRegionId: 10, targetUnionId: 'u3', targetServerId: 310021, unionName: '丙' },
      { targetSid: 999, targetRegionId: 10, targetUnionId: 'u4', targetServerId: 3119968, unionName: '丁' },
      { targetSid: 999, targetRegionId: 10, targetUnionId: 'u5', targetServerId: 3119969, unionName: '戊' },
      { targetSid: 1024, targetRegionId: 10, targetUnionId: 'u6', targetServerId: 3120480, unionName: '己' },
      { targetSid: 1025, targetRegionId: 10, targetUnionId: 'u7', targetServerId: 3120481, unionName: '庚' },
      { targetSid: 1064, targetRegionId: 10, targetUnionId: 'u8', targetServerId: 3199999, unionName: '辛' },
    ]
    expect(ratingTargetsForBlock(targets, catalog, 1).map((row) => row.targetUnionId)).toEqual(['u1', 'u3'])
    expect(ratingTargetsForBlock(targets, catalog, 2).map((row) => row.targetUnionId)).toEqual(['u2'])
    expect(ratingTargetsForBlock(targets, catalog, 12).map((row) => row.targetUnionId)).toEqual(['u4'])
    expect(ratingTargetsForBlock(targets, catalog, 13).map((row) => row.targetUnionId)).toEqual(['u5', 'u6'])
    expect(ratingTargetsForBlock(targets, catalog, 14).map((row) => row.targetUnionId)).toEqual(['u7'])
    expect(ratingTargetsForBlock(targets, catalog, 15).map((row) => row.targetUnionId)).toEqual(['u8'])
    expect(ratingTargetsForBlock(targets, catalog, 7)).toEqual([])
  })

  it('refuses incomplete or overlapping mountain data instead of shifting server ranks', () => {
    expect(() => buildRatingBlockCatalog([])).toThrow(/缺少区服范围/u)
    expect(() => buildRatingBlockCatalog([{ sid: 1, name: '甲' }])).toThrow(/缺少完整的起止区服/u)
    expect(() => buildRatingBlockCatalog([
      { sid: 1, bid: 310001, eid: 310020 },
      { sid: 1, bid: 310021, eid: 310040 },
    ])).toThrow(/重复山头编号/u)
    expect(() => buildRatingBlockCatalog([
      { sid: 1, bid: 310001, eid: 310020 },
      { sid: 2, bid: 310020, eid: 310040 },
    ])).toThrow(/重叠/u)
  })

  it('derives the tail block from shorter catalogs without inventing empty blocks', () => {
    const catalog = buildRatingBlockCatalog([
      { sid: 1, bid: 310001, eid: 312048 }, // 2048 servers: exactly one block
    ])
    expect(catalog.totalServers).toBe(2048)
    expect(catalog.blockCount).toBe(1)
    expect(catalog.blocks[0]).toMatchObject({ block: 1, rankStart: 1, rankEnd: 2048, minSid: 1, maxSid: 1 })
  })
})

describe('rating block account selection', () => {
  const catalog = buildRatingBlockCatalog(samples.mountains)
  const blockByNumber = (block: number) => catalog.blocks[block - 1]
  const accountFor = (id: string, serverId: number, overrides: Record<string, unknown> = {}) => ({
    id,
    label: `账号-${id}`,
    serverId,
    tokenStatus: 'valid',
    hasLoginMaterial: true,
    homeMountainSid: 1,
    ...overrides,
  })

  it('assigns every requested block one account from that block and reports missing blocks', () => {
    const accounts = [
      accountFor('a1', blockByNumber(1).serverStart),
      accountFor('a2', blockByNumber(2).serverStart),
      accountFor('a4', blockByNumber(4).serverStart),
      accountFor('bad-token', blockByNumber(3).serverStart, { tokenStatus: 'expired' }),
      accountFor('no-login', blockByNumber(3).serverStart, { hasLoginMaterial: false }),
      accountFor('no-server', blockByNumber(3).serverStart, { serverId: null }),
      accountFor('unknown-server', 3299999),
    ]
    const result = selectManualRatingBlockAccounts({ catalog, accounts, blockNumbers: [1, 2, 3, 4, 12] })
    expect(result.accounts.map((row) => [row.block, row.accountId])).toEqual([[1, 'a1'], [2, 'a2'], [4, 'a4']])
    expect(result.missingBlocks).toEqual([3, 12])
    expect(result.candidateCounts.get(4)).toBe(1)
    expect(result.candidateCounts.get(3)).toBe(0)
    expect(result.eligibleAccountCount).toBe(3)
  })

  it('excludes busy accounts and still selects the next candidate in the same block', () => {
    const accounts = [
      accountFor('busy', blockByNumber(1).serverStart),
      accountFor('free', blockByNumber(1).serverEnd),
    ]
    const result = selectManualRatingBlockAccounts({
      catalog, accounts, blockNumbers: [1], unavailableAccountIds: new Set(['busy']),
    })
    expect(result.accounts.map((row) => row.accountId)).toEqual(['free'])
    expect(result.missingBlocks).toEqual([])
  })

  it('reserves a shared login for the constrained block and prefers a distinct alias elsewhere', () => {
    const accounts = [
      accountFor('shared-block-1', blockByNumber(1).serverStart),
      accountFor('shared-block-2', blockByNumber(2).serverStart),
      accountFor('alt-block-2', blockByNumber(2).serverStart),
      accountFor('block-3', blockByNumber(3).serverStart),
    ]
    const aliases = new Map<string, string[]>([
      ['shared-block-1', ['login:shared', 'player:1']],
      ['shared-block-2', ['login:shared', 'player:2']],
      ['alt-block-2', ['login:alt', 'player:3']],
      ['block-3', ['login:shared', 'player:4']],
    ])
    const result = selectManualRatingBlockAccounts({
      catalog, accounts, blockNumbers: [1, 2, 3], accountAliases: aliases,
    })
    // Block 1 and block 3 each only have login:shared on different server ranks;
    // both are still selected (scheduling serializes shared aliases), while the
    // flexible block 2 takes the distinct login alias.
    expect(result.accounts.map((row) => [row.block, row.accountId])).toEqual([
      [1, 'shared-block-1'], [2, 'alt-block-2'], [3, 'block-3'],
    ])
    expect(result.missingBlocks).toEqual([])
  })

  it('keeps shared logins selectable for different blocks because the scheduler serializes them', () => {
    const accounts = [
      accountFor('only-1', blockByNumber(1).serverStart),
      accountFor('only-2', blockByNumber(2).serverStart),
    ]
    const aliases = new Map<string, string[]>([
      ['only-1', ['login:same']],
      ['only-2', ['login:same']],
    ])
    const result = selectManualRatingBlockAccounts({
      catalog, accounts, blockNumbers: [1, 2], accountAliases: aliases,
    })
    expect(result.accounts.map((row) => [row.block, row.accountId])).toEqual([[1, 'only-1'], [2, 'only-2']])
  })

  it('deprioritizes accounts whose latest login evidence shows a game WSS login failure', () => {
    expect(manualRatingLoginHealth({})).toBe('unknown')
    expect(manualRatingLoginHealth({
      loginDiagnostics: { version: 1, stages: { wss_login: { status: 'passed', at: '2026-12-26T16:44:51Z' } } },
    })).toBe('passed')
    expect(manualRatingLoginHealth({
      loginDiagnostics: {
        version: 1,
        stages: { wss_login: { status: 'no_response', at: '2026-12-27T07:56:46Z' } },
        lastFailure: { phase: 'wss_login', status: 'no_response', at: '2026-12-27T07:56:46Z' },
      },
    })).toBe('failed')
    expect(manualRatingLoginHealth({
      loginDiagnostics: { version: 1, stages: { wss_login: { status: 'passed' } }, lastFailure: { phase: 'wss_login', status: 'no_response' } },
    })).toBe('failed')

    const accounts = [
      // Alphabetically first account has a failed latest login and must not win.
      accountFor('a-failed', blockByNumber(1).serverStart, { loginHealth: 'failed' }),
      accountFor('b-unknown', blockByNumber(1).serverStart, { loginHealth: 'unknown' }),
      accountFor('c-passed', blockByNumber(1).serverStart, { loginHealth: 'passed' }),
    ]
    const result = selectManualRatingBlockAccounts({ catalog, accounts, blockNumbers: [1] })
    expect(result.accounts.map((row) => [row.accountId, row.loginHealth])).toEqual([['c-passed', 'passed']])

    const fallback = selectManualRatingBlockAccounts({
      catalog,
      accounts: [accountFor('only-failed', blockByNumber(1).serverStart, { loginHealth: 'failed' })],
      blockNumbers: [1],
    })
    expect(fallback.accounts.map((row) => [row.accountId, row.loginHealth])).toEqual([['only-failed', 'failed']])
  })

  it('builds lower-cased login and player aliases from private account rows', () => {
    const aliases = buildManualRatingAccountAliases(
      [{ id: 'a', playerId: 311001 }, { id: 'b', playerId: null }, { id: 'c', playerId: 311003 }],
      [
        { account_id: 'a', account: 'Login-A', player_id: '' },
        { account_id: 'b', account: ' Login-B ', player_id: '311002' },
        { account_id: '', account: 'ignored' },
      ],
    )
    expect(aliases.get('a')).toEqual(['login:login-a', 'player:311001'])
    expect(aliases.get('b')).toEqual(['login:login-b', 'player:311002'])
    expect(aliases.get('c')).toEqual(['player:311003'])
    expect(aliases.has('')).toBe(false)
  })
})

describe('rating block batch input and status', () => {
  it('validates block subsets and concurrency strictly', () => {
    expect(parseManualRatingBlockBatchInput({}, 12, 4)).toEqual({
      blocks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], concurrency: 4,
    })
    expect(parseManualRatingBlockBatchInput({ blocks: [3, 1, 3], concurrency: 2 }, 12, 4)).toEqual({
      blocks: [1, 3], concurrency: 2,
    })
    expect(() => parseManualRatingBlockBatchInput({ blocks: [] }, 12, 4)).toThrow()
    expect(() => parseManualRatingBlockBatchInput({ blocks: [13] }, 12, 4)).toThrow()
    expect(() => parseManualRatingBlockBatchInput({ blocks: ['1'] }, 12, 4)).toThrow()
    expect(() => parseManualRatingBlockBatchInput({ concurrency: 13 }, 12, 4)).toThrow()
    expect(() => parseManualRatingBlockBatchInput({ concurrency: 0 }, 12, 4)).toThrow()
    expect(() => parseManualRatingBlockBatchInput({ unknown: true }, 12, 4)).toThrow()
    expect(() => parseManualRatingBlockBatchInput([], 12, 4)).toThrow()
    expect(normalizeManualRatingBlockNumbers(undefined, 3)).toEqual([1, 2, 3])
  })

  it('derives a batch status from block terminal states', () => {
    expect(deriveManualRatingBlockBatchStatus([])).toBe('failed')
    expect(deriveManualRatingBlockBatchStatus([{ status: 'queued' }, { status: 'completed' }])).toBe('pending')
    expect(deriveManualRatingBlockBatchStatus([{ status: 'queued' }, { status: 'running' }])).toBe('running')
    expect(deriveManualRatingBlockBatchStatus([{ status: 'completed' }, { status: 'skipped' }])).toBe('completed')
    expect(deriveManualRatingBlockBatchStatus([{ status: 'completed' }, { status: 'completed_with_failures' }]))
      .toBe('completed_with_failures')
    expect(deriveManualRatingBlockBatchStatus([{ status: 'completed' }, { status: 'failed' }]))
      .toBe('completed_with_failures')
    expect(deriveManualRatingBlockBatchStatus([{ status: 'failed' }, { status: 'skipped' }])).toBe('failed')
  })
})
