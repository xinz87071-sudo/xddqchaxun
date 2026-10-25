import type { JiuyouAccountOption } from './jiuyou.ts'
import type { JiuyouAllGroupsPlanItem } from './jiuyouAllGroups.ts'

export function buildJiuyouScopeRunPlan(
  assignments: unknown,
  options: Array<JiuyouAccountOption & { status?: string }>,
  refreshLogin = false,
) {
  if (!assignments || typeof assignments !== 'object' || Array.isArray(assignments)) throw new Error('请选择要启动的战区范围')
  const entries = Object.entries(assignments)
  if (!entries.length || entries.length > 297) throw new Error('请配置 1–297 个战区范围')
  const byId = new Map(options.map(option => [option.accountId, option]))
  const accounts: JiuyouAllGroupsPlanItem[] = entries.map(([scopeKey, accountId], index) => {
    if (!/^[1-9]\d?:(upper|lower|final)$/.test(scopeKey) || typeof accountId !== 'string' || !accountId.trim()) {
      throw new Error('战区范围或账号配置无效')
    }
    const option = byId.get(accountId.trim())
    if (!option) throw new Error('只能选择跨服账号池中的账号')
    return {
      index: index + 1, accountId: option.accountId, scopeKey,
      label: option.crossServerName || option.label || `账号 ${index + 1}`,
      status: option.ready ? 'queued' : 'skipped',
      ...(!option.ready ? { reasonCode: option.status || 'account_not_ready', message: '账号暂不可用，请先刷新 JSON 或检查配置' } : {}),
    }
  })
  return { version: 1 as const, loginMode: refreshLogin ? 'refresh_credentials' as const : 'existing_json' as const, accounts }
}
