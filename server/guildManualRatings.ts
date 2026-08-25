export type ManualGuildRating = 0 | 1 | 2 | 3 | 4

export interface GuildRatingCounts {
  supreme: number
  peak: number
  elite: number
  carefree: number
}

export interface GuildRatingProjectionInput {
  members: Array<{
    playerId: string
    gameRate: unknown
  }>
  manualRatings: Map<string, ManualGuildRating>
  gameRatingAvailable: boolean
}

export function normalizeManualGuildRating(value: unknown): ManualGuildRating | null {
  const rating = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^\d+$/.test(value.trim())
      ? Number(value)
      : Number.NaN
  return Number.isInteger(rating) && rating >= 0 && rating <= 4
    ? rating as ManualGuildRating
    : null
}

export function countGuildRatings(ratings: Iterable<ManualGuildRating | null>): GuildRatingCounts {
  const counts: GuildRatingCounts = { supreme: 0, peak: 0, elite: 0, carefree: 0 }
  for (const rating of ratings) {
    if (rating === 4) counts.supreme += 1
    else if (rating === 3) counts.peak += 1
    else if (rating === 2) counts.elite += 1
    else if (rating === 1) counts.carefree += 1
  }
  return counts
}

export function projectGuildRatings(input: GuildRatingProjectionInput) {
  const ratings = new Map<string, ManualGuildRating | null>()
  for (const member of input.members) {
    ratings.set(member.playerId, normalizeManualGuildRating(member.gameRate))
  }
  return {
    ratings,
    counts: countGuildRatings(ratings.values()),
  }
}
