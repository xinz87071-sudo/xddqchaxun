import type { CollectionJob, JiuyouScheduleAccount, SafeCrossAccount } from '../localData/types'

type Account = SafeCrossAccount | JiuyouScheduleAccount

/** Keep only a snapshot of displayed identity. Names, readiness and timestamps are not identity. */
export function loginTaskTarget(account: Account) {
  const accountId = 'accountId' in account ? account.accountId : account.id
  const { serverId, regionId } = account
  const playerId = 'playerId' in account ? account.playerId : null
  const revision = 'roleRevision' in account ? account.roleRevision : null
  return { accountId, serverId, regionId, playerId, key: JSON.stringify([accountId, regionId, serverId, playerId, revision]) }
}

export type LoginTaskTarget = ReturnType<typeof loginTaskTarget>

export function matchesLoginTask(job: CollectionJob, jobId: string, target: LoginTaskTarget, selectedServerId?: number) {
  return (!job.type || job.type === 'login-gateway') && matchesAccountTask(job, jobId, target, selectedServerId)
}

export function matchesAccountTask(job: CollectionJob, jobId: string, target: LoginTaskTarget, selectedServerId?: number) {
  if (job.id !== jobId) return false
  // Old job responses can omit accountId. A v2 projection must positively identify the account.
  if ((job.schemaVersion === 2 || job.accountId != null) && job.accountId !== target.accountId) return false
  if (job.regionId && target.regionId && job.regionId !== target.regionId) return false
  const expectedServer = selectedServerId ?? target.serverId
  if (job.server?.serverId && expectedServer && job.server.serverId !== expectedServer) return false
  // Masked IDs can disprove a match; never use them as a unique role key.
  const player = String(target.playerId ?? '')
  const mask = job.material?.playerIdMasked
  if (mask && player.length >= 6 && mask !== `${player.slice(0, 3)}***${player.slice(-2)}`) return false
  return true
}
