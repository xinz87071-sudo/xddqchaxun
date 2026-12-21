import { MANUAL_GAME_LOGIN_HEADERS } from '../../shared/manualGameLogin'

export async function startJiuyouScopeRun(
  primaryAccounts: Record<string, string>,
  refreshLogin = false,
  mode: 'scopes' | 'block' = 'scopes',
): Promise<{ jobId: string }> {
  const response = await fetch('/local-admin/jiuyou/schedule/runs', {
    method: 'POST', credentials: 'include',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...MANUAL_GAME_LOGIN_HEADERS },
    body: JSON.stringify({ primaryAccounts, refreshLogin, mode }),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new Error(payload?.message || `启动失败（HTTP ${response.status}）`)
  if (!payload?.jobId) throw new Error('服务器未返回采集任务编号')
  return payload
}
