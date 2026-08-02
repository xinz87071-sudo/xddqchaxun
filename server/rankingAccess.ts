import type { LocalRankingBoard } from '../src/localData/types.ts'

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
    limit: premium ? 100 : 20,
    limited: !premium,
    allianceTag: premium ? allianceTag || 'all' : 'all',
  }
}
