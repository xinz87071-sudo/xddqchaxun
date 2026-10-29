import { normalizeManualRatingScope, type ManualRatingScope } from './manualRatingBackfill.ts'

/** A concurrently changed saved scope must never silently replace the submitted one. */
export class ManualRatingScopeConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ManualRatingScopeConflictError'
  }
}

export function validateManualRatingCollectionScope(
  input: unknown,
  savedScope: ManualRatingScope | null | undefined,
  catalogMaxSid: number,
) {
  const requested = normalizeManualRatingScope(input, catalogMaxSid)
  if (!savedScope) throw new RangeError('请先保存当前山头范围，再启动采集')
  const saved = normalizeManualRatingScope(savedScope, catalogMaxSid)
  if (requested.minSid !== saved.minSid || requested.maxSid !== saved.maxSid) {
    throw new ManualRatingScopeConflictError(
      `请求范围为 ${requested.minSid}–${requested.maxSid}，已保存范围为 ${saved.minSid}–${saved.maxSid}；范围已变化，请重新保存后采集，任务未启动`,
    )
  }
  return requested
}
