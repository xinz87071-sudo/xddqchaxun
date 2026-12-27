import { DatabaseSync } from 'node:sqlite'

/**
 * Read the latest observed current-month grade quotas for one guild.
 * Values are returned in grade 4 -> 1 order (至尊 → 逍遥); null means no
 * complete observation is available, never a guessed fallback.
 */
export function readLatestPlannerQuota(
  historyDb: string,
  unionId: string,
  ratingMonth: string,
): [number, number, number, number] | null {
  if (!/^\d{4}-\d{2}$/.test(ratingMonth) || !unionId || unionId.length > 128) return null
  try {
    const db = new DatabaseSync(historyDb, { readOnly: true })
    try {
      const row = db.prepare(
        'SELECT grade_list_json FROM union_rating_quota_observations WHERE rating_month=? AND union_id=? ORDER BY observed_at DESC LIMIT 1',
      ).get(ratingMonth, unionId) as { grade_list_json?: unknown } | undefined
      if (!row || typeof row.grade_list_json !== 'string') return null
      const list = JSON.parse(row.grade_list_json) as unknown
      if (!Array.isArray(list)) return null
      const values = [4, 3, 2, 1].map(rate => {
        const matches = list.filter(item => item && typeof item === 'object'
          && Number((item as Record<string, unknown>).rate) === rate)
        if (matches.length !== 1) return null
        const raw = (matches[0] as Record<string, unknown>).limit
        const limit = typeof raw === 'number' ? raw
          : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN
        return Number.isSafeInteger(limit) && limit >= 0 && limit <= 200 ? limit : null
      })
      if (!values.every((value): value is number => value !== null)) return null
      return values as [number, number, number, number]
    } finally {
      db.close()
    }
  } catch {
    return null
  }
}
