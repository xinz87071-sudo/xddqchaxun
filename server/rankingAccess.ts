import type { LocalRankingBoard } from '../src/localData/types.ts'
import type { MountainCatalog } from '../src/localData/ownedCrossRegions.ts'
import { normalizeRankingAlliances } from '../src/localData/rankingAlliances.ts'
import { normalizeRankingMountainRange, type RankingMountainRange } from './rankingMountainRange.ts'

export function resolveRankingMountainRangeForAccess(
  premium: boolean,
  requested: boolean,
  minSid: unknown,
  maxSid: unknown,
  catalog: Pick<MountainCatalog, 'minSid' | 'maxSid'>,
): RankingMountainRange | undefined {
  return premium && requested
    ? normalizeRankingMountainRange(minSid, maxSid, catalog)
    : undefined
}

export function buildRankingAllianceFilter(
  selection: readonly string[],
  keysByTag: ReadonlyMap<string, readonly string[]>,
  taggedKeys: Iterable<string>,
  excludedKeys: ReadonlySet<string>,
): { mode: 'include' | 'exclude'; keys: string[] } | undefined {
  const selected = normalizeRankingAlliances(selection)
  if (selected.includes('all')) {
    return excludedKeys.size ? { mode: 'exclude', keys: [...excludedKeys].sort() } : undefined
  }
  const included = new Set(selected.flatMap(key => keysByTag.get(key) || []))
  if (selected.includes('none')) {
    return {
      mode: 'exclude',
      keys: [...new Set([...taggedKeys].filter(key => !included.has(key)).concat([...excludedKeys]))].sort(),
    }
  }
  return { mode: 'include', keys: [...included].filter(key => !excludedKeys.has(key)).sort() }
}

export type RankingAccessRole = 'admin' | 'member' | 'user' | null | undefined

export function resolveRankingAccess(
  role: RankingAccessRole,
  board: LocalRankingBoard,
  allianceTag: string,
) {
  const premium = role === 'member' || role === 'admin'
  return {
    allowed: premium || board === 'alliance_power',
    premium,
    limit: premium ? 100 : 10,
    limited: !premium,
    allianceTag: premium ? allianceTag || 'all' : 'all',
  }
}
