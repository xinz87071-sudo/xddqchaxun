import { open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type {
  JiuyouAccountOption,
  JiuyouAccountRegion,
  JiuyouAccountUsage,
  JiuyouRuntimeAccountRow,
} from './jiuyou.ts'

const MAX_LOGIN_MATERIAL_BYTES = 4 * 1024 * 1024
const LOGIN_JSON_READ_CONCURRENCY = 8

type LoginMaterialStatus =
  | 'ready'
  | 'missing_login_material'
  | 'invalid_login_material'
  | 'login_material_account_mismatch'
  | 'login_material_outside_root'

interface ValidatedLoginMaterial {
  status: LoginMaterialStatus
}

interface GameServerRange {
  start: number
  end: number
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim()
}

function rowValue(row: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (row[key] != null) return row[key]
  }
  return undefined
}

function explicitValue(row: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    const value = row[key]
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) continue
    return value
  }
  return undefined
}

function positiveSafeInteger(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null
  }
  if (typeof value !== 'string' || !/^\d+$/u.test(value.trim())) return null
  const candidate = Number(value.trim())
  return Number.isSafeInteger(candidate) && candidate > 0 ? candidate : null
}

function safeInteger(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null
  if (typeof value !== 'string' || !value.trim()) return null
  const candidate = Number(value.trim())
  return Number.isSafeInteger(candidate) ? candidate : null
}

function gameServerId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 100_000 && value <= 9_999_999
      ? value
      : null
  }
  const raw = text(value)
  if (!/^\d{6,7}$/u.test(raw)) return null
  const candidate = Number(raw)
  return Number.isSafeInteger(candidate) && candidate >= 100_000 && candidate <= 9_999_999
    ? candidate
    : null
}

function isGameServerRange(startValue: unknown, endValue: unknown): GameServerRange | null {
  const start = gameServerId(startValue)
  const end = gameServerId(endValue)
  return start != null && end != null && end >= start ? { start, end } : null
}

function runtimeServerRange(runtime: Record<string, unknown>): GameServerRange | null {
  for (const [startKey, endKey] of [
    ['serverStart', 'serverEnd'],
    ['bid', 'eid'],
    ['min_sid', 'max_sid'],
  ]) {
    const range = isGameServerRange(runtime[startKey], runtime[endKey])
    if (range) return range
  }
  const match = text(rowValue(runtime, 'serverRange', 'server_range'))
    .match(/(\d{6,7})\s*[-–]\s*(\d{6,7})/u)
  return match ? isGameServerRange(match[1], match[2]) : null
}

function playerServerIdCandidates(playerId: number): number[] {
  const digits = String(playerId)
  if (!/^\d{6,}$/u.test(digits)) return []
  const lengths = digits.length >= 7 ? [7, 6] : [6]
  return lengths.map((length) => Number(digits.slice(0, length)))
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative !== ''
    && relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative)
}

function isWithinOrEqual(root: string, candidate: string): boolean {
  return path.relative(root, candidate) === '' || isWithin(root, candidate)
}

function hasCandidateLoginFields(value: Record<string, unknown>): boolean {
  return value.ret === 0
    && Boolean(value.playerId)
    && Boolean(value.token)
    && Boolean(value.wsAddress)
}

function selectedLoginResult(root: Record<string, unknown>): Record<string, unknown> | null {
  if (!Array.isArray(root.results)) return null
  for (const rawResult of root.results) {
    const result = record(rawResult)
    const parsed = record(result.parsed)
    if (hasCandidateLoginFields(parsed)) return parsed
  }
  return null
}

function loginMaterialBindingStatus(
  parsed: Record<string, unknown>,
  artifact: Record<string, unknown>,
  runtime: Record<string, unknown>,
): LoginMaterialStatus {
  const playerId = positiveSafeInteger(parsed.playerId)
  const token = typeof parsed.token === 'string' ? parsed.token.trim() : ''
  const wsAddress = typeof parsed.wsAddress === 'string' ? parsed.wsAddress.trim() : ''
  if (!playerId || !token || !wsAddress || isTruthyCreatePlayer(parsed.createPlayer)) return 'invalid_login_material'

  const configuredPlayerId = explicitValue(runtime, 'playerId', 'player_id')
  if (configuredPlayerId !== undefined && positiveSafeInteger(configuredPlayerId) !== playerId) {
    return 'login_material_account_mismatch'
  }

  const rawArtifactServerId = explicitValue(artifact, 'serverId', 'server_id')
  const artifactServerId = rawArtifactServerId === undefined ? null : gameServerId(rawArtifactServerId)
  if (rawArtifactServerId !== undefined && artifactServerId === null) {
    return 'login_material_account_mismatch'
  }

  const rawConfiguredServerId = explicitValue(runtime, 'serverId', 'server_id')
  const configuredServerId = rawConfiguredServerId === undefined ? null : gameServerId(rawConfiguredServerId)
  if (rawConfiguredServerId !== undefined && configuredServerId === null) {
    return 'login_material_account_mismatch'
  }
  if (artifactServerId !== null && configuredServerId !== null && artifactServerId !== configuredServerId) {
    return 'login_material_account_mismatch'
  }

  const selectedServerId = artifactServerId ?? configuredServerId
  const prefixCandidates = playerServerIdCandidates(playerId)
  if (selectedServerId !== null && !prefixCandidates.includes(selectedServerId)) {
    return 'login_material_account_mismatch'
  }

  const range = runtimeServerRange(runtime)
  if (range) {
    const serverId = selectedServerId
      ?? prefixCandidates.find((candidate) => candidate >= range.start && candidate <= range.end)
    if (serverId === undefined || serverId < range.start || serverId > range.end) {
      return 'login_material_account_mismatch'
    }
  }

  return 'ready'
}

function isTruthyCreatePlayer(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  return ['1', 'true', 'yes'].includes(text(value).toLowerCase())
}

async function readBoundedUtf8File(filePath: string): Promise<string | null> {
  const handle = await open(filePath, 'r')
  try {
    const details = await handle.stat()
    if (!details.isFile() || details.size > MAX_LOGIN_MATERIAL_BYTES) return null

    const chunks: Buffer[] = []
    let total = 0
    while (total <= MAX_LOGIN_MATERIAL_BYTES) {
      const buffer = Buffer.alloc(Math.min(64 * 1024, MAX_LOGIN_MATERIAL_BYTES + 1 - total))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (!bytesRead) break
      chunks.push(buffer.subarray(0, bytesRead))
      total += bytesRead
    }
    if (total > MAX_LOGIN_MATERIAL_BYTES) return null
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total))
  } finally {
    await handle.close()
  }
}

async function validateExistingLoginMaterial(
  rawPath: unknown,
  runtime: Record<string, unknown>,
  secretsRoot: string,
): Promise<ValidatedLoginMaterial> {
  const configuredPath = text(rawPath)
  if (!configuredPath) return { status: 'missing_login_material' }

  const absoluteSecretsRoot = path.resolve(secretsRoot)
  const loginMaterialsRoot = path.resolve(absoluteSecretsRoot, 'login_materials')
  const candidate = path.resolve(absoluteSecretsRoot, configuredPath)
  if (!isWithin(loginMaterialsRoot, candidate)) {
    return { status: 'login_material_outside_root' }
  }
  if (path.extname(candidate).toLowerCase() !== '.json') return { status: 'invalid_login_material' }

  let realSecretsRoot: string
  let realLoginMaterialsRoot: string
  let realCandidate: string
  try {
    [realSecretsRoot, realLoginMaterialsRoot, realCandidate] = await Promise.all([
      realpath(absoluteSecretsRoot),
      realpath(loginMaterialsRoot),
      realpath(candidate),
    ])
  } catch (error) {
    return { status: isMissingPath(error) ? 'missing_login_material' : 'invalid_login_material' }
  }

  const expectedRealLoginRoot = path.resolve(realSecretsRoot, 'login_materials')
  if (!isWithinOrEqual(expectedRealLoginRoot, realLoginMaterialsRoot)
    || !isWithin(realLoginMaterialsRoot, realCandidate)
    || !isWithin(expectedRealLoginRoot, realCandidate)) {
    return { status: 'login_material_outside_root' }
  }

  try {
    const beforeOpen = await stat(realCandidate)
    if (!beforeOpen.isFile() || beforeOpen.size > MAX_LOGIN_MATERIAL_BYTES) {
      return { status: 'invalid_login_material' }
    }
    const raw = await readBoundedUtf8File(realCandidate)
    if (raw === null) return { status: 'invalid_login_material' }
    const document = JSON.parse(raw.replace(/^\uFEFF/u, '')) as unknown
    const artifact = document && typeof document === 'object' && !Array.isArray(document)
      ? document as Record<string, unknown>
      : null
    if (!artifact) return { status: 'invalid_login_material' }
    const parsed = selectedLoginResult(artifact)
    if (!parsed) return { status: 'invalid_login_material' }
    return { status: loginMaterialBindingStatus(parsed, artifact, runtime) }
  } catch {
    return { status: 'invalid_login_material' }
  }
}

function isMissingPath(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error
    && ((error as { code?: unknown }).code === 'ENOENT'
      || (error as { code?: unknown }).code === 'ENOTDIR'))
}

function accountUsage(captureUsage: JiuyouAccountUsage[]) {
  const usageByAccountId = new Map<string, { count: number; lastCaptureAt: string | null }>()
  for (const capture of captureUsage) {
    const row = record(capture)
    const accountId = text(row.accountId || row.account_id)
    if (!accountId) continue
    const status = text(row.status)
    const type = text(row.type)
    const completed = type === 'jiuyou-local-export'
      ? status === 'success'
      : type === 'jiuyou-group-capture'
        ? status === 'success' || status === 'duplicate'
        : !type
    if (!completed) continue
    const current = usageByAccountId.get(accountId) || { count: 0, lastCaptureAt: null }
    current.count += 1
    const capturedAt = text(row.finishedAt) || text(row.createdAt)
    if (capturedAt && (!current.lastCaptureAt || capturedAt > current.lastCaptureAt)) {
      current.lastCaptureAt = capturedAt
    }
    usageByAccountId.set(accountId, current)
  }
  return usageByAccountId
}

function boundedMap<T, R>(values: T[], concurrency: number, map: (value: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(values.length)
  let nextIndex = 0
  const workerCount = Math.min(values.length, concurrency)
  return Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex
      nextIndex += 1
      if (index >= values.length) return
      results[index] = await map(values[index])
    }
  })).then(() => results)
}

/**
 * Build a secret-free existing-login-JSON catalog from the configured runtime
 * pool only. It intentionally does not consult credentials or enforce a TTL.
 */
export async function buildJiuyouExistingJsonPoolOptions(
  runtimeAccounts: JiuyouRuntimeAccountRow[],
  regions: JiuyouAccountRegion[],
  secretsRoot: string,
  captureUsage: JiuyouAccountUsage[] = [],
): Promise<JiuyouAccountOption[]> {
  const runtimeById = new Map<string, JiuyouRuntimeAccountRow>()
  const runtimeCountById = new Map<string, number>()
  for (const runtimeAccount of runtimeAccounts) {
    const runtime = record(runtimeAccount)
    const id = text(rowValue(runtime, 'id', 'accountId', 'account_id'))
    if (!id) continue
    runtimeCountById.set(id, (runtimeCountById.get(id) || 0) + 1)
    if (!runtimeById.has(id)) runtimeById.set(id, runtimeAccount)
  }

  const regionsById = new Map<number, JiuyouAccountRegion>()
  for (const region of regions) {
    const id = safeInteger(region.id)
    if (id != null && !regionsById.has(id)) regionsById.set(id, region)
  }

  const runtimeRows = [...runtimeById].map(([id, value]) => ({ id, runtime: record(value) }))
  const usageById = accountUsage(captureUsage)
  const statuses = await boundedMap(runtimeRows, LOGIN_JSON_READ_CONCURRENCY, async ({ runtime }) => {
    if ((runtimeCountById.get(text(rowValue(runtime, 'id', 'accountId', 'account_id'))) || 0) > 1) {
      return { status: 'duplicate_config' as const }
    }
    if (text(rowValue(runtime, 'tokenStatus', 'token_status')).toLowerCase() === 'disabled') {
      return { status: 'disabled' as const }
    }
    return validateExistingLoginMaterial(
      rowValue(runtime, 'loginMaterialPath', 'login_material_path'),
      runtime,
      secretsRoot,
    )
  })

  return runtimeRows.map(({ id, runtime }, index) => {
    const regionId = safeInteger(rowValue(runtime, 'regionId', 'region_id'))
    const region = regionId != null ? regionsById.get(regionId) : undefined
    const crossServerName = text(rowValue(runtime, 'crossServerName', 'cross_server_name'))
      || text(region?.display_name)
      || text(region?.displayName)
      || text(region?.name)
      || (regionId != null && regionId > 0 ? `跨服 ${regionId}` : '未知跨服')
    const status = statuses[index].status
    const usage = usageById.get(id)
    return {
      accountId: id,
      regionId: regionId != null && regionId > 0 ? regionId : null,
      crossServerName,
      maskedAccount: '',
      label: crossServerName,
      ready: status === 'ready',
      status,
      lastVerifiedAt: text(rowValue(runtime, 'lastVerifiedAt', 'last_verified_at')) || null,
      captureCount: usage?.count || 0,
      lastCaptureAt: usage?.lastCaptureAt || null,
    }
  }).sort((left, right) => (
    (left.regionId ?? Number.MAX_SAFE_INTEGER) - (right.regionId ?? Number.MAX_SAFE_INTEGER)
    || left.crossServerName.localeCompare(right.crossServerName, 'zh-CN')
    || left.accountId.localeCompare(right.accountId)
  ))
}
