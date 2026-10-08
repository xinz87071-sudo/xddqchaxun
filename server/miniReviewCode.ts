import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SiteAuthService, type MiniReviewGuild } from './siteAuth.ts'

const USAGE = `Usage:
  node dist-server/miniReviewCode.mjs create --auth-db <existing auth db> --history-db <history db> [--base-url https://xddqhub.xyz]
  node dist-server/miniReviewCode.mjs status --id <id> --auth-db <existing auth db> --history-db <history db>
  node dist-server/miniReviewCode.mjs revoke --id <id> --auth-db <existing auth db> --history-db <history db>

Host-only operator utility. Create prints the new review code once; never save its
output to logs. Only the code hash is persisted. No real website account is bound.
The display guild is pinned to the first public alliance-power row at creation.`

export interface MiniReviewCodeOptions {
  command: 'create' | 'status' | 'revoke'
  authDbPath: string
  historyDbPath: string
  baseUrl: string
  id?: number
}

export function parseMiniReviewCodeArguments(args: string[]): MiniReviewCodeOptions {
  const [command, ...rest] = args
  if (!['create', 'status', 'revoke'].includes(command)) throw new Error('Expected create, status or revoke')
  const values = new Map<string, string>()
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index]
    const value = rest[index + 1]
    if (!['--auth-db', '--history-db', '--base-url', '--id'].includes(key) || !value || value.startsWith('--') || values.has(key)) {
      throw new Error('Unknown, duplicate or incomplete option')
    }
    values.set(key, value)
  }
  if (!values.get('--auth-db') || !values.get('--history-db')) throw new Error('Explicit auth and history database paths are required')
  const baseUrl = new URL(values.get('--base-url') || 'https://xddqhub.xyz')
  if (baseUrl.protocol !== 'https:' || baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash || baseUrl.pathname !== '/') {
    throw new Error('Base URL must be an HTTPS origin without credentials, path, query or fragment')
  }
  const id = values.has('--id') ? Number(values.get('--id')) : undefined
  if (command === 'create' ? id !== undefined : !Number.isSafeInteger(id) || id! <= 0) throw new Error('A positive review code id is required only for status or revoke')
  return {
    command: command as MiniReviewCodeOptions['command'],
    authDbPath: path.resolve(values.get('--auth-db')!),
    historyDbPath: path.resolve(values.get('--history-db')!),
    baseUrl: baseUrl.origin,
    id,
  }
}

/** Use the API's authoritative first row; do not resort rows or match a name. */
export function reviewGuildFromRankings(payload: unknown): MiniReviewGuild {
  const value = payload as { board?: unknown; rows?: unknown[] } | null
  const first = value?.rows?.[0] as Record<string, unknown> | undefined
  if (value?.board !== 'alliance_power' || !first || first.board !== 'alliance_power') throw new Error('Alliance-power ranking has no first row')
  const regionId = Number(first.regionId)
  const unionId = String(first.unionId ?? '').trim()
  const allianceName = typeof first.allianceName === 'string' ? first.allianceName.trim() : ''
  const regionName = typeof first.regionName === 'string' ? first.regionName.trim() : ''
  if (!Number.isSafeInteger(regionId) || regionId <= 0 || !/^\d{1,32}$/.test(unionId) || !allianceName || !regionName || allianceName.length > 200 || regionName.length > 200) {
    throw new Error('Ranking first row has an invalid guild identity')
  }
  return { regionId, regionName, unionId, allianceName }
}

async function fetchFirstGuild(baseUrl: string): Promise<MiniReviewGuild> {
  const response = await fetch(`${baseUrl}/local-data/rankings?board=alliance_power`, {
    signal: AbortSignal.timeout(30_000), redirect: 'error', headers: { Accept: 'application/json' },
  })
  if (!response.ok) throw new Error(`Public ranking request failed: HTTP ${response.status}`)
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Public ranking response has no body')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const result = await reader.read()
      if (result.done) break
      size += result.value.byteLength
      if (size > 1_048_576) throw new Error('Public ranking response exceeds size limit')
      chunks.push(result.value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return reviewGuildFromRankings(JSON.parse(Buffer.concat(chunks).toString('utf8')))
}

export async function runMiniReviewCode(options: MiniReviewCodeOptions) {
  if (!fs.statSync(options.authDbPath).isFile() || !fs.statSync(options.historyDbPath).isFile()) {
    throw new Error('Use the existing application databases; new database paths are not allowed')
  }
  const guild = options.command === 'create' ? await fetchFirstGuild(options.baseUrl) : null
  const service = new SiteAuthService({ authDbPath: options.authDbPath, historyDbPath: options.historyDbPath })
  try {
    if (guild) return service.createMiniReviewBindingCode(guild)
    if (!service.getMiniReviewBindingCode(options.id!)) throw new Error('Review code id not found')
    if (options.command === 'revoke') service.revokeMiniReviewBindingCode(options.id!)
    return service.getMiniReviewBindingCode(options.id!)
  } finally {
    service.close()
  }
}

// Node resolves import.meta.url through the atomic deployment's `current`
// symlink, while argv[1] still contains that alias. Compare canonical paths.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv.includes('--help')) {
    process.stdout.write(`${USAGE}\n`)
  } else {
    try {
      const result = await runMiniReviewCode(parseMiniReviewCodeArguments(process.argv.slice(2)))
      process.stdout.write(`${JSON.stringify(result)}\n`)
    } catch (error) {
      process.stderr.write(`Review code operation failed: ${error instanceof Error ? error.message : 'unknown error'}\n`)
      process.exitCode = 1
    }
  }
}
