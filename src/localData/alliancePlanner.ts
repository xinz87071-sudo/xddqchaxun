import type { PlannerJob, PlannerRosterMember, PlannerReadiness, PlannerRequest, PlannerTarget } from '../../shared/alliancePlanner'

export interface PlannerMembersResponse { readiness: PlannerReadiness; members: PlannerRosterMember[]; currentQuota: number[] | null }
const root = '/local-data/alliance-planner'
function query(target?: PlannerTarget, quota?: number[]) {
  const params = new URLSearchParams()
  if (target) { params.set('regionId', String(target.regionId)); params.set('unionId', target.unionId) }
  if (target?.mergeDate) params.set('mergeDate', target.mergeDate)
  else if (target?.mergeMonth) params.set('mergeMonth', target.mergeMonth)
  if (quota) params.set('quota', quota.join(','))
  return params.size ? '?' + params.toString() : ''
}
const messages: Record<string, string> = {
  authentication_required: '请先登录', membership_required: '此功能仅向会员开放', admin_required: '只能规划自己的妖盟',
  guild_target_required: '请先绑定妖盟，或从妖盟详情进入', invalid_guild_target: '请填写完整的区服和妖盟编号', guild_not_found: '没有找到所选妖盟',
  own_guild_required: '只能规划自己绑定的妖盟', planner_busy: '合盟规划队列已满，请稍后重试',
  planner_user_busy: '当前账号还有一份规划在处理，请等它完成或先取消。',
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
  if (!res.ok) {
    const error = Error(messages[data.error ?? ''] ?? '请求失败，请稍后重试')
    if (res.status === 408 && data.error === 'planner_timeout') error.name = 'TimeoutError'
    throw error
  }
  return data as T
}
export async function readPlannerMembers(target?: PlannerTarget, quota?: number[], signal?: AbortSignal, onRetry?: () => void) {
  const url = root + '/members' + query(target, quota)
  for (let attempt = 0; ; attempt++) {
    try {
      signal?.throwIfAborted()
      return await request<PlannerMembersResponse>(url, { signal })
    } catch (error) {
      if (signal?.aborted || !(error instanceof Error) || error.name !== 'TimeoutError') throw error
      // This is a read-only preflight, not an instruction to resubmit a plan.
      if (!target?.mergeMonth || attempt > 0) throw Error('成员预检超时，请点击「重新预检」。')
      onRetry?.()
    }
  }
}
export const readSavedPlannerJob = (target?: PlannerTarget, signal?: AbortSignal) =>
  request<{job: PlannerJob | null}>(root + '/saved' + query(target), { signal }).then(data => data.job)
export const startPlannerJob = (input: Omit<PlannerRequest, 'budgetMs'>, target?: PlannerTarget, signal?: AbortSignal) =>
  request<PlannerJob>(root + '/jobs' + query(target), { method: 'POST', body: JSON.stringify(input), signal })
export const readPlannerJob = (id: string, target?: PlannerTarget, signal?: AbortSignal) =>
  request<PlannerJob>(root + '/jobs/' + encodeURIComponent(id) + query(target), { signal })
export const cancelPlannerJob = (id: string, target?: PlannerTarget, signal?: AbortSignal) =>
  request<PlannerJob>(root + '/jobs/' + encodeURIComponent(id) + query(target), { method: 'DELETE', signal })
