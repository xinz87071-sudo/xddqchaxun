import type { ManualRatingTarget } from './manualRatingBackfill.ts'

/**
 * The rating protocol exposes one account's member rates only for the server
 * range that contains its home server. Production attempts (historical 2519
 * attempts plus the 2026-12-27 full run across all blocks) show that the
 * visible ranges are aligned to 512-server units (16 current regions of 32
 * servers). The first seven ranges cover four units (2048 servers) each; the
 * remaining observed range ends are listed below, followed by the final tail.
 * Do not assume later ranges are 1540 servers wide: the 2026-12-27 live run
 * proved that blocks 10-14 are narrower and shifted.
 */
export const RATING_BLOCK_RANK_ENDS = [
  2048, 4096, 6144, 8192, 10240, 12288, 14336,
  15872, 17408, 18432, 18944, 19968, 20480, 20992,
] as const
export const RATING_BLOCK_MAX_CONCURRENCY = 12

export interface RatingBlockDefinition {
  block: number
  rankStart: number
  rankEnd: number
  serverStart: number
  serverEnd: number
  minSid: number
  maxSid: number
}

export interface RatingServerBand {
  sid: number
  bid: number
  eid: number
  rankStart: number
  rankEnd: number
}

export interface RatingBlockCatalog {
  totalServers: number
  blockCount: number
  blocks: RatingBlockDefinition[]
  bands: RatingServerBand[]
}

function cleanText(value: unknown): string {
  return value == null ? '' : String(value).trim()
}

function positiveInteger(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null
  if (typeof value === 'string' && /^[1-9]\d*$/u.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isSafeInteger(parsed) ? parsed : null
  }
  return null
}

function bandAtRank(bands: readonly RatingServerBand[], rank: number): RatingServerBand | null {
  let low = 0
  let high = bands.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    const band = bands[middle]
    if (rank < band.rankStart) high = middle - 1
    else if (rank > band.rankEnd) low = middle + 1
    else return band
  }
  return null
}

function blockAtRank(catalog: RatingBlockCatalog, rank: number): RatingBlockDefinition | null {
  for (const block of catalog.blocks) {
    if (rank < block.rankStart) return null
    if (rank <= block.rankEnd) return block
  }
  return null
}

/**
 * Build the deterministic server-rank block catalog from trusted mountain rows.
 * Missing/incomplete bounds are rejected instead of silently shifting ranks.
 */
export function buildRatingBlockCatalog(mountains: readonly unknown[]): RatingBlockCatalog {
  if (!Array.isArray(mountains) || !mountains.length) {
    throw new RangeError('山头对照目录缺少区服范围，无法划分评级区块')
  }
  const rows: Array<{ sid: number; bid: number; eid: number }> = []
  const seenSids = new Set<number>()
  for (const raw of mountains) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new RangeError('山头对照目录包含无效行，无法划分评级区块')
    }
    const row = raw as Record<string, unknown>
    const sid = positiveInteger(row.sid)
    const bid = positiveInteger(row.bid)
    const eid = positiveInteger(row.eid)
    if (sid == null || bid == null || eid == null || eid < bid) {
      throw new RangeError('山头对照目录缺少完整的起止区服，无法划分评级区块')
    }
    if (seenSids.has(sid)) throw new RangeError('山头对照目录包含重复山头编号，无法划分评级区块')
    seenSids.add(sid)
    rows.push({ sid, bid, eid })
  }
  rows.sort((left, right) => left.bid - right.bid || left.sid - right.sid)
  const bands: RatingServerBand[] = []
  let rank = 0
  for (const row of rows) {
    if (bands.length && row.bid <= bands[bands.length - 1].eid) {
      throw new RangeError('山头对照目录的区服范围重叠，无法划分评级区块')
    }
    const count = row.eid - row.bid + 1
    bands.push({ ...row, rankStart: rank + 1, rankEnd: rank + count })
    rank += count
  }
  const totalServers = rank
  const blocks: RatingBlockDefinition[] = []
  let rankStart = 1
  for (const end of RATING_BLOCK_RANK_ENDS) {
    if (rankStart > totalServers) break
    const rankEnd = Math.min(totalServers, end)
    blocks.push(buildBlock(blocks.length + 1, rankStart, rankEnd, bands))
    rankStart = rankEnd + 1
  }
  if (rankStart <= totalServers) {
    blocks.push(buildBlock(blocks.length + 1, rankStart, totalServers, bands))
  }
  return { totalServers, blockCount: blocks.length, blocks, bands }
}

function buildBlock(block: number, rankStart: number, rankEnd: number, bands: readonly RatingServerBand[]): RatingBlockDefinition {
  const first = bandAtRank(bands, rankStart)
  const last = bandAtRank(bands, rankEnd)
  if (!first || !last) throw new RangeError('评级区块落在山头对照目录之外')
  return {
    block,
    rankStart,
    rankEnd,
    serverStart: first.bid + (rankStart - first.rankStart),
    serverEnd: last.bid + (rankEnd - last.rankStart),
    minSid: first.sid,
    maxSid: last.sid,
  }
}

export function ratingBlockOfServer(catalog: RatingBlockCatalog, serverId: unknown): number | null {
  const id = positiveInteger(serverId)
  if (id == null) return null
  let low = 0
  let high = catalog.bands.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    const band = catalog.bands[middle]
    if (id < band.bid) high = middle - 1
    else if (id > band.eid) low = middle + 1
    else {
      const rank = band.rankStart + (id - band.bid)
      return blockAtRank(catalog, rank)?.block ?? null
    }
  }
  return null
}

export function ratingBlockByNumber(catalog: RatingBlockCatalog, block: number): RatingBlockDefinition | null {
  return catalog.blocks.find((row) => row.block === block) || null
}

/** Keep only targets whose own home server belongs to this block. */
export function ratingTargetsForBlock(
  targets: readonly ManualRatingTarget[],
  catalog: RatingBlockCatalog,
  block: number,
): ManualRatingTarget[] {
  return targets.filter((target) => ratingBlockOfServer(catalog, target.targetServerId) === block)
}

export function normalizeManualRatingBlockNumbers(input: unknown, blockCount: number): number[] {
  if (input == null) return Array.from({ length: blockCount }, (_, index) => index + 1)
  if (!Array.isArray(input) || !input.length) {
    throw new RangeError('区块编号必须是非空数组')
  }
  const values = new Set<number>()
  for (const value of input) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > blockCount) {
      throw new RangeError(`区块编号必须是 1–${blockCount} 的整数`)
    }
    values.add(value)
  }
  return [...values].sort((left, right) => left - right)
}

export function parseManualRatingBlockBatchInput(
  input: unknown,
  blockCount: number,
  defaultConcurrency: number,
): { blocks: number[]; concurrency: number } {
  if (input == null) {
    return {
      blocks: normalizeManualRatingBlockNumbers(undefined, blockCount),
      concurrency: clampBlockConcurrency(defaultConcurrency, blockCount),
    }
  }
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new RangeError('区块采集请求格式无效')
  }
  const row = input as Record<string, unknown>
  if (Object.keys(row).some((key) => key !== 'blocks' && key !== 'concurrency')) {
    throw new RangeError('区块采集请求包含未知参数')
  }
  const blocks = normalizeManualRatingBlockNumbers(row.blocks, blockCount)
  const concurrency = row.concurrency === undefined
    ? clampBlockConcurrency(defaultConcurrency, blockCount)
    : row.concurrency
  if (
    typeof concurrency !== 'number'
    || !Number.isInteger(concurrency)
    || concurrency < 1
    || concurrency > RATING_BLOCK_MAX_CONCURRENCY
  ) {
    throw new RangeError(`并发数必须是 1–${RATING_BLOCK_MAX_CONCURRENCY} 的整数`)
  }
  return { blocks, concurrency }
}

function clampBlockConcurrency(value: number, blockCount: number): number {
  return Math.min(
    Math.max(1, blockCount || 1),
    RATING_BLOCK_MAX_CONCURRENCY,
    Math.max(1, Number.isFinite(value) ? Math.floor(value) : 1),
  )
}

export type ManualRatingLoginHealth = 'passed' | 'unknown' | 'failed'

const LOGIN_FAILURE_STATUSES = new Set([
  'failed', 'risk_control', 'captcha_required', 'rejected', 'expired',
  'no_response', 'network_error', 'invalid_response', 'storage_error',
])

/**
 * Rank an account's latest persisted login evidence. A recent game WSS login
 * failure is ranked below both a confirmed pass and accounts without WSS stage
 * evidence, so the launcher does not keep picking a stale account first.
 */
export function manualRatingLoginHealth(account: { loginDiagnostics?: unknown }): ManualRatingLoginHealth {
  const diagnostics = account.loginDiagnostics
  if (!diagnostics || typeof diagnostics !== 'object' || Array.isArray(diagnostics)) return 'unknown'
  const row = diagnostics as Record<string, unknown>
  const stages = row.stages && typeof row.stages === 'object' && !Array.isArray(row.stages)
    ? row.stages as Record<string, unknown>
    : {}
  const wss = stages.wss_login && typeof stages.wss_login === 'object' && !Array.isArray(stages.wss_login)
    ? stages.wss_login as Record<string, unknown>
    : null
  const failure = row.lastFailure && typeof row.lastFailure === 'object' && !Array.isArray(row.lastFailure)
    ? row.lastFailure as Record<string, unknown>
    : null
  const wssStatus = cleanText(wss?.status)
  const failureStatus = cleanText(failure?.status)
  if (LOGIN_FAILURE_STATUSES.has(wssStatus) || LOGIN_FAILURE_STATUSES.has(failureStatus)) return 'failed'
  return wssStatus === 'passed' ? 'passed' : 'unknown'
}

function loginHealthRank(value: unknown): number {
  if (value === 'passed') return 0
  if (value === 'failed') return 2
  return 1
}

export interface ManualRatingBlockAccountCandidate {
  id?: unknown
  label?: unknown
  serverId?: unknown
  tokenStatus?: unknown
  hasLoginMaterial?: unknown
  homeMountainSid?: unknown
  loginHealth?: unknown
}

export interface ManualRatingBlockSelectionAccount {
  block: number
  accountId: string
  label: string
  serverId: number
  homeMountainSid: number | null
  loginHealth: ManualRatingLoginHealth
}

export interface ManualRatingBlockSelection {
  accounts: ManualRatingBlockSelectionAccount[]
  missingBlocks: number[]
  candidateCounts: Map<number, number>
  eligibleAccountCount: number
}

/**
 * Group the cross-server runtime accounts by their verified home-server block.
 * A shared login identity is reserved for blocks with fewer alternatives so
 * distinct login identities stay available for concurrent blocks.
 */
export function selectManualRatingBlockAccounts(input: {
  catalog: RatingBlockCatalog
  accounts: readonly ManualRatingBlockAccountCandidate[]
  blockNumbers?: readonly number[]
  accountAliases?: ReadonlyMap<string, readonly string[]>
  unavailableAccountIds?: ReadonlySet<string>
}): ManualRatingBlockSelection {
  const requested = normalizeManualRatingBlockNumbers(
    input.blockNumbers === undefined ? undefined : [...input.blockNumbers],
    input.catalog.blockCount,
  )
  const requestedSet = new Set(requested)
  const candidates = new Map<number, Array<ManualRatingBlockAccountCandidate & { accountId: string; label: string; serverId: number; homeMountainSid: number | null; loginHealth: ManualRatingLoginHealth }>>()
  const seenIds = new Set<string>()
  let eligibleAccountCount = 0
  for (const account of input.accounts) {
    const accountId = cleanText(account.id)
    if (!accountId || seenIds.has(accountId)) continue
    seenIds.add(accountId)
    if (
      account.tokenStatus !== 'valid'
      || account.hasLoginMaterial !== true
      || input.unavailableAccountIds?.has(accountId)
    ) continue
    const serverId = positiveInteger(account.serverId)
    if (serverId == null) continue
    const block = ratingBlockOfServer(input.catalog, serverId)
    if (block == null || !requestedSet.has(block)) continue
    const homeMountainSid = positiveInteger(account.homeMountainSid)
    const list = candidates.get(block) || []
    list.push({
      ...account,
      accountId,
      label: cleanText(account.label) || accountId,
      serverId,
      homeMountainSid,
      loginHealth: account.loginHealth === 'passed' || account.loginHealth === 'failed'
        ? account.loginHealth
        : 'unknown',
    })
    candidates.set(block, list)
    eligibleAccountCount += 1
  }
  const aliasesOf = (accountId: string): string[] => {
    const aliases = input.accountAliases?.get(accountId)
    const normalized = aliases?.map(cleanText).filter(Boolean) || []
    return normalized.length ? normalized : [`account:${accountId}`]
  }
  const conflicts = (aliases: readonly string[], used: ReadonlySet<string>) => (
    aliases.some((alias) => used.has(alias))
  )
  const candidateCounts = new Map<number, number>()
  const missingBlocks: number[] = []
  for (const block of requested) {
    const rows = [...(candidates.get(block) || [])].sort((left, right) => (
      loginHealthRank(left.loginHealth) - loginHealthRank(right.loginHealth)
      || left.accountId.localeCompare(right.accountId)
    ))
    candidates.set(block, rows)
    candidateCounts.set(block, rows.length)
    if (!rows.length) missingBlocks.push(block)
  }
  const constraintScore = (block: number): number => {
    const groups: string[][] = []
    for (const row of candidates.get(block) || []) {
      const aliases = aliasesOf(row.accountId)
      if (groups.some((group) => conflicts(aliases, new Set(group)))) continue
      groups.push(aliases)
    }
    return groups.length
  }
  const blockOrder = requested
    .filter((block) => (candidates.get(block) || []).length > 0)
    .sort((left, right) => constraintScore(left) - constraintScore(right) || left - right)
  const usedAliases = new Set<string>()
  const selected = new Map<number, ManualRatingBlockSelectionAccount>()
  for (const block of blockOrder) {
    const rows = candidates.get(block) || []
    const preferred = rows.find((row) => !conflicts(aliasesOf(row.accountId), usedAliases)) || rows[0]
    for (const alias of aliasesOf(preferred.accountId)) usedAliases.add(alias)
    selected.set(block, {
      block,
      accountId: preferred.accountId,
      label: preferred.label,
      serverId: preferred.serverId,
      homeMountainSid: preferred.homeMountainSid,
      loginHealth: preferred.loginHealth,
    })
  }
  return {
    accounts: requested.flatMap((block) => selected.get(block) ? [selected.get(block)!] : []),
    missingBlocks,
    candidateCounts,
    eligibleAccountCount,
  }
}

/**
 * Resolve login/player aliases shared with account_task_lock.  Only kept in
 * memory for scheduling; these aliases never enter batch artifacts or HTTP.
 */
export function buildManualRatingAccountAliases(
  accounts: readonly { id?: unknown; playerId?: unknown }[],
  privateRows: readonly Record<string, unknown>[],
): Map<string, string[]> {
  const aliases = new Map<string, Set<string>>()
  const add = (accountId: string, alias: string) => {
    if (!accountId || !alias) return
    const set = aliases.get(accountId) || new Set<string>()
    set.add(alias)
    aliases.set(accountId, set)
  }
  for (const account of accounts) {
    const accountId = cleanText(account.id)
    const playerId = positiveInteger(account.playerId)
    if (accountId && playerId != null) add(accountId, `player:${playerId}`)
  }
  for (const row of privateRows) {
    const accountId = cleanText(row.account_id)
    if (!accountId) continue
    const login = cleanText(row.account).toLowerCase()
    if (login) add(accountId, `login:${login}`)
    const playerId = cleanText(row.player_id)
    if (playerId) add(accountId, `player:${playerId}`)
  }
  return new Map(
    [...aliases.entries()]
      .map(([accountId, set]) => [accountId, [...set].sort()] as const)
      .sort(([left], [right]) => left.localeCompare(right)),
  )
}

export type ManualRatingBlockStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'completed_with_failures'
  | 'failed'
  | 'skipped'

export type ManualRatingBlockBatchStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'completed_with_failures'
  | 'failed'

export interface ManualRatingBlockBatchBlock {
  block: number
  rankStart: number
  rankEnd: number
  serverStart: number
  serverEnd: number
  minSid: number
  maxSid: number
  targetUnionCount: number
  targetMountainCount: number
  jobId: string | null
  accountId: string | null
  accountLabel: string | null
  status: ManualRatingBlockStatus
  message: string | null
  startedAt: string | null
  finishedAt: string | null
}

export interface ManualRatingBlockBatch {
  schemaVersion: 1
  type: 'manual-rating-block-batch'
  batchId: string
  status: ManualRatingBlockBatchStatus
  concurrency: number
  createdAt: string
  updatedAt: string
  finishedAt: string | null
  blocks: ManualRatingBlockBatchBlock[]
}

export function deriveManualRatingBlockBatchStatus(
  blocks: readonly Pick<ManualRatingBlockBatchBlock, 'status'>[],
): ManualRatingBlockBatchStatus {
  if (!blocks.length) return 'failed'
  if (blocks.some((row) => row.status === 'running')) return 'running'
  if (blocks.some((row) => row.status === 'queued')) return 'pending'
  if (blocks.some((row) => row.status === 'failed')) {
    return blocks.every((row) => row.status === 'failed' || row.status === 'skipped')
      ? 'failed'
      : 'completed_with_failures'
  }
  if (blocks.some((row) => row.status === 'completed_with_failures')) return 'completed_with_failures'
  if (blocks.some((row) => row.status === 'completed')) return 'completed'
  return 'completed'
}

export function isManualRatingBlockStatusTerminal(status: unknown): boolean {
  return status === 'completed'
    || status === 'completed_with_failures'
    || status === 'failed'
    || status === 'skipped'
}

export function isManualRatingBlockBatchTerminal(status: unknown): boolean {
  return status === 'completed' || status === 'completed_with_failures' || status === 'failed'
}
