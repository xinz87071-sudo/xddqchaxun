import { createHash } from 'node:crypto'

export interface GuildOverviewAccountTarget { regionId: number; unionId: string }
export interface GuildOverviewAccountInput {
  username: string
  password: string
  serverId: string
  label?: string
}

/** Only this non-secret pointer is persisted with the guild's overview grant. */
export interface GuildOverviewAccountReference {
  accountId: string
  serverId: string
  label?: string
  selectionGeneration: string
}

/** Resolved from the existing rating/collection account pool, never sent to a browser. */
export interface GuildOverviewSharedAccount extends GuildOverviewAccountInput {
  accountId: string
  generation: string
}

export interface GuildOverviewAccountStore {
  /** A null reference means the current region's unique default rating account. */
  resolve(target: GuildOverviewAccountTarget, reference: GuildOverviewAccountReference | null): Promise<GuildOverviewSharedAccount | null>
  /** Save into the existing shared pool and return its stable ID and actual login server. */
  save(target: GuildOverviewAccountTarget, input: GuildOverviewAccountInput): Promise<{ accountId: string; serverId?: string }>
}

export function guildOverviewAccountGeneration(account: Omit<GuildOverviewSharedAccount, 'generation'>, selectionGeneration = '') {
  return createHash('sha256').update(JSON.stringify([
    account.accountId, account.username, account.password, account.serverId, selectionGeneration,
  ])).digest('hex')
}

interface PoolAccount {
  id: string
  regionId?: number | null
  serverId?: number | null
  ratingAccount?: boolean
}

/** Exact IDs only: do not guess a credential from a same-region name or row order. */
export function resolveGuildOverviewPoolAccount(
  target: GuildOverviewAccountTarget,
  reference: GuildOverviewAccountReference | null,
  accounts: PoolAccount[],
  credentials: Record<string, string>[],
): GuildOverviewSharedAccount | null {
  const candidates = accounts.filter(row => row.regionId === target.regionId
    && (reference ? row.id === reference.accountId : row.ratingAccount === true))
  if (candidates.length !== 1) return null
  const account = candidates[0]
  const matches = credentials.filter(row => row.account_id?.trim() === account.id
    && Number(row.region_id) === target.regionId)
  if (matches.length !== 1) return null
  const row = matches[0]
  // The guild reference identifies the guild's home server for protocol
  // queries, not the login endpoint for this shared account. The account
  // pool's serverId is the account's actual cross-server login server.
  const serverId = Number(account.serverId)
  const username = row.account?.trim()
  const password = row.password
  if (!username || !password || !Number.isSafeInteger(serverId) || serverId <= 0) return null
  const result = {
    accountId: account.id, username, password, serverId: String(serverId),
    // Existing pool labels contain login names; never reuse them in the browser.
    label: reference?.label || '共用评级账号',
  }
  return { ...result, generation: guildOverviewAccountGeneration(result, reference?.selectionGeneration) }
}
