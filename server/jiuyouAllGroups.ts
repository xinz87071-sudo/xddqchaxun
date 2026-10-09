import type { JiuyouAccountOption } from '../src/localData/types.ts'

export interface JiuyouAllGroupsPlanItem {
  index: number
  accountId: string
  label: string
  status: 'queued' | 'skipped'
  reasonCode?: string
  message?: string
}

const skipMessages: Record<string, string> = {
  missing_account: '未配置游戏账号，已跳过',
  missing_password: '未配置游戏密码，已跳过',
  missing_region: '跨服归属未确认，已跳过',
  missing_server_range: '服号范围未确认，已跳过',
  duplicate_config: '账号配置重复，已跳过',
  missing_private_config: '未配置采集登录信息，已跳过',
}

/** Snapshot the complete main catalog, not a browser filter or schedule whitelist. */
export function buildJiuyouAllGroupsPlan(
  options: Array<JiuyouAccountOption & { status?: string }>,
  runtimeAccounts: Array<{ id?: unknown; crossServerName?: unknown; regionId?: unknown }> = [],
) {
  const accounts: JiuyouAllGroupsPlanItem[] = []
  const ids = new Set<string>()
  for (const option of options) {
    if (!option.accountId || ids.has(option.accountId)) continue
    ids.add(option.accountId)
    const reasonCode = option.ready ? undefined : option.status || 'unavailable'
    accounts.push({
      index: accounts.length + 1,
      accountId: option.accountId,
      label: option.crossServerName || option.label || `账号 ${accounts.length + 1}`,
      status: option.ready ? 'queued' : 'skipped',
      ...(reasonCode ? { reasonCode, message: skipMessages[reasonCode] || '账号配置暂不可用，已跳过' } : {}),
    })
  }
  // Stored rows missing private credentials must be visible as skips, not silently
  // disappear from the denominator or receive fabricated credentials.
  for (const row of runtimeAccounts) {
    const accountId = String(row.id || '').trim()
    if (!accountId || ids.has(accountId)) continue
    ids.add(accountId)
    const regionId = Number(row.regionId)
    accounts.push({
      index: accounts.length + 1,
      accountId,
      label: String(row.crossServerName || '').trim() || (regionId > 0 ? `跨服 ${regionId}` : `账号 ${accounts.length + 1}`),
      status: 'skipped',
      reasonCode: 'missing_private_config',
      message: skipMessages.missing_private_config,
    })
  }
  return { version: 1 as const, accounts }
}

const publicJobFields = [
  'id', 'type', 'status', 'createdAt', 'finishedAt', 'message', 'progress',
  'accountTotal', 'accountCompleted', 'accountSuccess', 'accountFailed', 'accountSkipped',
  'concurrency', 'activeAccountCount',
  'groupCount', 'addedGroupCount', 'duplicateGroupCount', 'partial', 'requiresAdminAttention',
  'failureCode', 'failureStage', 'failureType',
] as const
const publicItemFields = ['index', 'label', 'status', 'groupCount', 'message', 'failureCode'] as const

/** Never serialize a plan, account IDs, credentials or arbitrary collector fields. */
export function sanitizeJiuyouAllGroupsJob(job: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const key of publicJobFields) {
    const value = job[key]
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) result[key] = value
  }
  result.accounts = Array.isArray(job.accounts) ? job.accounts.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const row: Record<string, unknown> = {}
    for (const key of publicItemFields) {
      const value = (item as Record<string, unknown>)[key]
      if (['string', 'number'].includes(typeof value)) row[key] = value
    }
    return [row]
  }) : []
  return result
}

export function failInterruptedJiuyouAllGroupsJob(job: Record<string, unknown>, finishedAt: string) {
  if (job.status === 'success' || job.status === 'failed' || job.status === 'duplicate') return null
  const accounts = (Array.isArray(job.accounts) ? job.accounts : []).filter((item): item is Record<string, unknown> => (
    Boolean(item) && typeof item === 'object' && !Array.isArray(item)
  )).map((item) => (
    item.status === 'queued' || item.status === 'running'
      ? { ...item, status: 'skipped', message: '任务中断，未完成采集', failureCode: 'collector_interrupted' }
      : item
  ))
  return {
    ...job,
    accounts,
    accountCompleted: accounts.length,
    accountSkipped: accounts.filter(row => row.status === 'skipped').length,
    activeAccountCount: 0,
    status: 'failed',
    finishedAt,
    message: '全部账号分组任务已中断，已获取的分组保留，请检查后重试',
    failureCode: 'collector_interrupted',
    partial: true,
    requiresAdminAttention: true,
    progress: 100,
  }
}
