import { describe, expect, it } from 'vitest'
import { resolveGuildOverviewPoolAccount, type GuildOverviewAccountReference } from './guildOverviewAccounts.ts'

const target = { regionId: 407, unionId: '3111542378' }
const pool = [
  { id: 'shared-a', regionId: 407, serverId: 311176, ratingAccount: true, label: 'private-login-name' },
  { id: 'shared-b', regionId: 407, serverId: 311177, ratingAccount: false },
  { id: 'other-region', regionId: 408, serverId: 311188, ratingAccount: true },
]
const rows = [
  { account_id: 'shared-a', region_id: '407', account: 'login-a', password: 'password-a' },
  { account_id: 'shared-b', region_id: '407', account: 'login-b', password: 'password-b' },
  { account_id: 'other-region', region_id: '408', account: 'login-other', password: 'password-other' },
]
const ref: GuildOverviewAccountReference = { accountId: 'shared-b', serverId: '311179', selectionGeneration: 'fixture-selection', label: '本盟共用号' }

describe('guild overview shared rating account resolution', () => {
  it('reuses exactly one current region rating account and does not expose the pool login label', () => {
    expect(resolveGuildOverviewPoolAccount(target, null, pool, rows)).toMatchObject({
      accountId: 'shared-a', username: 'login-a', password: 'password-a', serverId: '311176', label: '共用评级账号',
    })
  })
  it('uses the selected shared account server, not the guild reference server', () => {
    expect(resolveGuildOverviewPoolAccount(target, ref, pool, rows)).toMatchObject({
      accountId: 'shared-b', username: 'login-b', serverId: '311177', label: '本盟共用号',
    })
  })
  it('does not fall back to a guild reference when the selected account has no server', () => {
    const accountsWithoutServer = pool.map(row => row.id === 'shared-b' ? { ...row, serverId: null } : row)
    expect(resolveGuildOverviewPoolAccount(target, ref, accountsWithoutServer, rows)).toBeNull()
  })
  it('never falls back after a missing/cross-region reference, duplicate match or absent credential ID', () => {
    expect(resolveGuildOverviewPoolAccount(target, { ...ref, accountId: 'missing' }, pool, rows)).toBeNull()
    expect(resolveGuildOverviewPoolAccount(target, { ...ref, accountId: 'other-region' }, pool, rows)).toBeNull()
    expect(resolveGuildOverviewPoolAccount(target, null, pool.map(row => ({ ...row, ratingAccount: true })), rows)).toBeNull()
    expect(resolveGuildOverviewPoolAccount(target, null, pool, [...rows, rows[0]])).toBeNull()
    expect(resolveGuildOverviewPoolAccount(target, null, pool, [{ ...rows[0], account_id: '' }])).toBeNull()
    expect(resolveGuildOverviewPoolAccount(target, null, pool, [{ ...rows[0], region_id: '408' }])).toBeNull()
  })
  it('changes snapshot generation for shared credentials and selection, not guild reference server', () => {
    const current = resolveGuildOverviewPoolAccount(target, ref, pool, rows)!
    expect(current.generation).toMatch(/^[a-f0-9]{64}$/)
    expect(resolveGuildOverviewPoolAccount(target, ref, pool, rows)?.generation).toBe(current.generation)
    expect(resolveGuildOverviewPoolAccount(target, ref, pool, rows.map(row => ({ ...row, password: 'updated-password' })))?.generation).not.toBe(current.generation)
    expect(resolveGuildOverviewPoolAccount(target, { ...ref, serverId: '311180' }, pool, rows)?.generation).toBe(current.generation)
    expect(resolveGuildOverviewPoolAccount(target, { ...ref, selectionGeneration: 'new-selection' }, pool, rows)?.generation).not.toBe(current.generation)
  })
})
