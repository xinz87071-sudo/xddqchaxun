import type { PlannerJob, PlannerRosterMember, PlannerReadiness, PlannerRequest, PlannerResult, PlannerTarget } from '../../shared/alliancePlanner'

export interface PlannerMembersResponse { readiness: PlannerReadiness; members: PlannerRosterMember[]; currentQuota: number[] | null }
const root = '/local-data/alliance-planner'
function query(target?: PlannerTarget, quota?: number[]) {
  const params = new URLSearchParams()
  if (target) { params.set('regionId', String(target.regionId)); params.set('unionId', target.unionId) }
  if (quota) params.set('quota', quota.join(','))
  return params.size ? '?' + params.toString() : ''
}
const messages: Record<string, string> = {
  authentication_required: '请先登录', membership_required: '此功能仅向会员开放', admin_required: '只能规划自己的妖盟',
  guild_target_required: '请先绑定妖盟，或从妖盟详情进入', invalid_guild_target: '请填写完整的区服和妖盟编号', guild_not_found: '没有找到所选妖盟',
  own_guild_required: '只能规划自己绑定的妖盟', planner_busy: '已有预检或规划任务运行，请稍后重试',
  planner_invalid_input: '参数无效，请检查人数、容量和名额', planner_snapshot_changed: '数据或模型已更新，请重新预检',
  planner_timeout: '任务超时，请缩小目标后重试', planner_unavailable: '规划服务暂不可用，请稍后重试',
  planner_input_limit: '请求过大，请减少选中成员', planner_output_limit: '结果超出限制，请缩小目标',
  planner_job_not_found: '任务已过期或当前账号无权查看，请重新规划', rate_limited: '请求过于频繁，请稍后重试',
}
async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { ...init, credentials: 'include', cache: 'no-store',
    signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(35000)]) : AbortSignal.timeout(35000),
    headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers } })
  const data = await res.json() as { error?: string }
  if (!res.ok) throw Error(messages[data.error ?? ''] ?? '请求失败，请稍后重试')
  return data as T
}
export const readPlannerMembers = (target?: PlannerTarget, quota?: number[], signal?: AbortSignal) =>
  request<PlannerMembersResponse>(root + '/members' + query(target, quota), { signal })
export const readSavedPlannerJob = (target?: PlannerTarget, signal?: AbortSignal) =>
  request<{job: PlannerJob | null}>(root + '/saved' + query(target), { signal }).then(data => data.job)
export const startPlannerJob = (input: Omit<PlannerRequest, 'budgetMs'>, target?: PlannerTarget, signal?: AbortSignal) =>
  request<PlannerJob>(root + '/jobs' + query(target), { method: 'POST', body: JSON.stringify(input), signal })
export const readPlannerJob = (id: string, target?: PlannerTarget, signal?: AbortSignal) =>
  request<PlannerJob>(root + '/jobs/' + encodeURIComponent(id) + query(target), { signal })
export const cancelPlannerJob = (id: string, target?: PlannerTarget, signal?: AbortSignal) =>
  request<PlannerJob>(root + '/jobs/' + encodeURIComponent(id) + query(target), { method: 'DELETE', signal })
export function downloadPlannerJson(result: PlannerResult) {
  const blob = new Blob([JSON.stringify({ schemaVersion: 1, kind: 'wendingtai-alliance-plan', result }, null, 2)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob), a = document.createElement('a')
  a.href = url; a.download = `合盟规划-${result.asOfDay}.json`; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
