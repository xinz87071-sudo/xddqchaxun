import type { CurrentRegionCatalog } from '../src/localData/types.ts'
import type { ManualRatingTarget } from './manualRatingBackfill.ts'
import { createCurrentRegionGuildResolver } from './regionMergeProjection.ts'

/** Bridge explicit historical source aliases without copying success to neighbors. */
export function projectMonthlyRatingKeys(
  keys: readonly string[],
  targets: readonly ManualRatingTarget[],
  catalog: CurrentRegionCatalog,
): Set<string> {
  const successful = new Set(keys)
  const byUnion = new Map<string, number[]>()
  for (const key of keys) {
    const separator = key.indexOf(':')
    const regionId = Number(key.slice(0, separator))
    const unionId = key.slice(separator + 1)
    if (separator <= 0 || !Number.isSafeInteger(regionId) || regionId <= 0 || !unionId) continue
    const sources = byUnion.get(unionId) || []
    sources.push(regionId)
    byUnion.set(unionId, sources)
  }
  const resolve = createCurrentRegionGuildResolver(catalog)
  for (const target of targets) {
    const current = resolve(target.targetRegionId, target.targetUnionId, target.targetServerId)
    if (!current) continue
    if ((byUnion.get(target.targetUnionId) || []).some((sourceId) => (
      resolve(sourceId, target.targetUnionId, target.targetServerId) === current
    ))) successful.add(`${target.targetRegionId}:${target.targetUnionId}`)
  }
  return successful
}
