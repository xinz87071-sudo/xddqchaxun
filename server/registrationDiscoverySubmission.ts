import { normalizeRegistrationUnionId } from './registrationDiscovery.ts'

export interface RegistrationDiscoverySubmissionDependencies {
  isExcluded: (unionId: string) => boolean
  activeJobId: (unionId: string) => string | undefined
  isBusy: () => boolean
  consumeRate: (clientKey: string) => boolean
  start: (unionId: string) => Promise<string>
  read: (jobId: string) => Promise<{ status: string } | null>
}

/** Both clients enter the same queue, exclusion checks and admission limits. */
export async function submitRegistrationDiscovery(
  input: unknown,
  clientKey: string,
  deps: RegistrationDiscoverySubmissionDependencies,
) {
  const unionId = normalizeRegistrationUnionId(input)
  if (!unionId) {
    return { status: 400, body: { error: 'invalid_union_id', message: '请输入正确的数字妖盟 ID' } }
  }
  if (deps.isExcluded(unionId)) {
    return { status: 403, body: { error: 'alliance_excluded', message: '该妖盟已被管理员暂停收录，请联系管理员恢复' } }
  }
  const activeJobId = deps.activeJobId(unionId)
  if (!activeJobId && deps.isBusy()) {
    return { status: 409, body: { error: 'collection_busy', message: '已有采集任务正在执行，请稍后重试' } }
  }
  if (!activeJobId && !deps.consumeRate(clientKey)) {
    return { status: 429, body: { error: 'registration_discovery_rate_limited', message: '提交过于频繁，每小时最多补录 3 个妖盟' } }
  }
  const jobId = activeJobId || await deps.start(unionId)
  const job = await deps.read(jobId)
  return { status: 202, body: { jobId, status: job?.status || 'queued' } }
}
