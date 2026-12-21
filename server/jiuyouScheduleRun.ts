import type { JiuyouAccountOption } from './jiuyou.ts'
import type { JiuyouAllGroupsPlanItem } from './jiuyouAllGroups.ts'

export function buildJiuyouScopeRunPlan(
  assignments: unknown,
  options: Array<JiuyouAccountOption & { status?: string }>,
  refreshLogin = false,
  mode: 'scopes' | 'block' = 'scopes',
) {
  if (!assignments || typeof assignments !== 'object' || Array.isArray(assignments)) throw new Error('请选择要启动的战区范围')
  const entries = Object.entries(assignments)
  if (!entries.length || entries.length > 297) throw new Error('请配置 1–297 个战区范围')
  if (mode !== 'scopes' && mode !== 'block') throw new Error('采集范围模式无效')
  if (mode === 'block') {
    // One weekly role can read its whole four-range block (= two adjacent war
    // zones, four half zones); the capture script expands it on its own.
    if (entries.length !== 1) throw new Error('区块采集只需选择一个角色账号，一次采集覆盖相邻两个战区的四个半区')
    const [scopeKey, accountId] = entries[0]
    if (!/^[1-9]\d?:(upper|lower)$/.test(scopeKey)) throw new Error('区块采集仅支持周赛上下半区')
    if (typeof accountId !== 'string' || !accountId.trim()) throw new Error('区块采集必须选择角色账号')
  }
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
  return {
    version: 1 as const,
    loginMode: refreshLogin ? 'refresh_credentials' as const : 'existing_json' as const,
    accounts,
  }
}
